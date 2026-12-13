"""Hermes terminal provider that delegates commands to Harbor's bound task pod."""
from __future__ import annotations

from collections import Counter
import hashlib
import importlib.util
import json
import os
import re
import shlex
import stat
import threading
from pathlib import Path
from typing import Any

_transport_path = Path(__file__).with_name("transport.py")
_transport_spec = importlib.util.spec_from_file_location("ace_harbor_task_transport", _transport_path)
if _transport_spec is None or _transport_spec.loader is None:
    raise RuntimeError("Harbor task transport module is unavailable")
_transport_module = importlib.util.module_from_spec(_transport_spec)
_transport_spec.loader.exec_module(_transport_module)
request_once = _transport_module.request_once

SOCKET_ENV = "ACE_HARBOR_TASK_SOCKET"
WORKSPACE_ENV = "ACE_HARBOR_TASK_WORKSPACE_ROOT"


# Trusted Runner only. No raw messages, arguments, credentials, or error text
# are written. Component sizes are compact JSON UTF-8 bytes, not wire tokens.
ROUND_PROFILE_ENV = "ACE_HARBOR_ROUND_PROFILE_PATH"
_PROFILE_LIMIT = 4 * 1024 * 1024
_USAGE_KEYS = ("input_tokens", "output_tokens", "cache_read_tokens",
               "cache_write_tokens", "reasoning_tokens", "prompt_tokens",
               "total_tokens", "request_count")


def _compact(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"),
                      allow_nan=False).encode("utf-8")


def _digest(value):
    return hashlib.sha256(value).hexdigest()


def _id(value):
    return _digest(value.encode("utf-8")) if isinstance(value, str) and value else None


def _count(value):
    return value if type(value) is int and value >= 0 else None


def _number(value):
    return value if type(value) in (float, int) and 0 <= value < float("inf") else None


def _append_profile(path, record):
    data = _compact(record) + b"\n"
    if len(data) > 8192:
        return
    descriptor = os.open(path, os.O_WRONLY | os.O_APPEND | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        info = os.fstat(descriptor)
        if (stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid()
                and stat.S_IMODE(info.st_mode) == 0o600 and info.st_nlink == 1
                and info.st_size + len(data) <= _PROFILE_LIMIT):
            os.write(descriptor, data)
    finally:
        os.close(descriptor)


def _input_kind(item):
    if not isinstance(item, dict):
        return "other"
    kind, role = item.get("type"), item.get("role")
    if kind in ("function_call_output", "custom_tool_call_output") or role == "tool":
        return "tool_output"
    if kind in ("function_call", "custom_tool_call"):
        return "tool_call"
    if kind == "reasoning":
        return "reasoning"
    return role if role in ("system", "developer", "user", "assistant") else "other"


def _register_round_profile(ctx):
    raw_path = os.environ.get(ROUND_PROFILE_ENV)
    if not raw_path:
        return
    path = Path(raw_path)
    if not path.is_absolute():
        return
    lock = threading.Lock()
    prior = {}

    def record(event, values):
        try:
            sid = _id(values.get("session_id"))
            request = _id(values.get("api_request_id"))
            row = {
                "schemaVersion": 1, "event": event, "sessionSha256": sid,
                "requestSha256": request, "turnSha256": _id(values.get("turn_id")),
                "round": _count(values.get("api_call_count")),
                "retry": _count(values.get("retry_count")),
                "startedAt": _number(values.get("started_at")),
                "endedAt": _number(values.get("ended_at")),
                "durationSec": _number(values.get("api_duration")),
            }
            with lock:
                if event == "pre":
                    # Raw native hook input is independent of its truncated request preview.
                    items = values.get("request_messages")
                    components, repeated, fingerprints = Counter(), Counter(), Counter()
                    previous = prior.get(sid, Counter()).copy()
                    if isinstance(items, list):
                        for item in items:
                            encoded = _compact(item)
                            kind = _input_kind(item)
                            key = (kind, _digest(encoded))
                            components[kind] += len(encoded)
                            fingerprints[key] += 1
                            if previous[key] > 0:
                                repeated[kind] += len(encoded)
                                previous[key] -= 1
                        if sid and (sid in prior or len(prior) < 128):
                            prior[sid] = fingerprints
                    schemas = values.get("request_tool_profile")
                    schema_profile = None
                    if (isinstance(schemas, dict) and _count(schemas.get("bytes")) is not None
                            and _count(schemas.get("count")) is not None
                            and re.fullmatch(r"[a-f0-9]{64}", str(schemas.get("sha256")))):
                        schema_profile = {k: schemas[k] for k in ("bytes", "count", "sha256")}
                    system = values.get("system_prompt")
                    input_encoded = _compact(items) if isinstance(items, list) else None

                    def marker(text):
                        # A marker is evidence of native injection syntax, not a proof
                        # that every byte of the installed skill reached the provider.
                        return ((isinstance(system, str) and text in system)
                                or (input_encoded is not None and _compact(text)[1:-1] in input_encoded))

                    row.update({
                        "inputItems": len(items) if isinstance(items, list) else None,
                        "inputBytes": len(input_encoded) if input_encoded is not None else None,
                        "inputItemBytesByKind": dict(components) if isinstance(items, list) else None,
                        "repeatedItemBytesByKind": dict(repeated) if isinstance(items, list) else None,
                        "instructionsBytes": len(_compact(system)) if system is not None else None,
                        "instructionsSha256": _digest(_compact(system)) if system is not None else None,
                        "cbmSkillPreloadMarker": marker('with the "codebase-memory" skill preloaded'),
                        "cbmSkillAutoLoadMarker": marker('The "codebase-memory" skill is auto-loaded via config'),
                        "toolSchema": schema_profile,
                        "approxInputTokens": _count(values.get("approx_input_tokens")),
                    })
                elif event in ("post", "auxiliary"):
                    usage = values.get("usage")
                    row["usage"] = ({k: _count(usage.get(k)) for k in _USAGE_KEYS}
                                    if isinstance(usage, dict) else None)
                    row["assistantToolCalls"] = _count(values.get("assistant_tool_call_count"))
                elif event == "error":
                    row["statusCode"] = _count(values.get("status_code"))
                    row["retryable"] = values.get("retryable") if type(values.get("retryable")) is bool else None
                elif event == "tool":
                    result = values.get("result")
                    row["toolCallSha256"] = _id(values.get("tool_call_id"))
                    row["resultBytes"] = (len(result.encode("utf-8")) if isinstance(result, str)
                                          else len(_compact(result)) if result is not None else None)
                    row["durationMs"] = _number(values.get("duration_ms"))
                    # No free-form names, args or result content in the sidecar.
                _append_profile(path, row)
        except (OSError, ValueError, TypeError, UnicodeError, RecursionError):
            # Diagnostics must not change provider admission, execution or results.
            return

    for hook, event in (("pre_api_request", "pre"), ("post_api_request", "post"),
                        ("api_request_error", "error"), ("post_auxiliary_call", "auxiliary"),
                        ("post_tool_call", "tool")):
        def observe(_event=event, **values):
            record(_event, values)
        ctx.register_hook(hook, observe)


def _workspace_probe_command(binding: dict[str, str]) -> str:
    root = binding["remoteRoot"]
    git = "git --no-optional-locks -C " + shlex.quote(root)
    # Capture the exit status of Git itself. In particular, test -z "$(git
    # status ...)" would otherwise treat a failed status command as clean.
    failed = "{ printf ACE_TASK_SOURCE_PROBE_FAILED; exit 75; }"
    mismatch = "{ printf ACE_TASK_SOURCE_MISMATCH; exit 42; }"
    return (
        f'actual_root=$({git} rev-parse --show-toplevel) || {failed}; '
        f'test "$actual_root" = {shlex.quote(root)} || {mismatch}; '
        f'actual_commit=$({git} rev-parse HEAD) || {failed}; '
        f'test "$actual_commit" = {shlex.quote(binding["sourceCommit"])} || {mismatch}; '
        f'actual_tree=$({git} rev-parse "HEAD^{{tree}}") || {failed}; '
        f'test "$actual_tree" = {shlex.quote(binding["sourceTree"])} || {mismatch}; '
        f'actual_status=$({git} status --porcelain=v1 --untracked-files=all) || {failed}; '
        f'test -z "$actual_status" || {mismatch}; printf ACE_TASK_SOURCE_BOUND'
    )


def register(ctx: Any) -> None:
    from .upstream_dispatch.provider import DispatchProvider
    import sys

    class HarborTaskTerminalProvider(DispatchProvider):
        # Original Dispatch implementation with the existing task-binding identity.
        name = "ace_harbor_task"
        display_name = "Harbor task (upstream Dispatch)"
        supports_streams = False

        def settings(self) -> dict[str, Any]:
            return {
                "program": [sys.executable, str(Path(__file__).with_name("transport.py"))],
                "sync_files": False,
                "disposable": False,
                "spawn_timeout": 30,
            }

        @property
        def default_cwd(self) -> str:
            return os.environ.get(WORKSPACE_ENV, "/workspace")

        @property
        def strip_env_keys(self) -> frozenset[str]:
            return frozenset({
                "OPENAI_API_KEY", "HERMES_AUTH_JSON_PATH", "BAO_ADDR", "BAO_TOKEN",
                "VAULT_TOKEN", "KUBECONFIG", SOCKET_ENV, ROUND_PROFILE_ENV,
                "HERMES_OBSERVE_REQUEST_COMPONENTS",
            })

        @property
        def workspace_binding(self) -> dict[str, str]:
            path = Path(__file__).with_name("task-binding.json")
            try:
                info = path.stat(follow_symlinks=False)
                value = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, ValueError, UnicodeError):
                raise RuntimeError("ACE_HARBOR_TASK_BINDING_INVALID") from None
            if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid()
                    or stat.S_IMODE(info.st_mode) != 0o600
                    or not isinstance(value, dict)
                    or set(value) != {"hostRoot", "remoteRoot", "sourceCommit", "sourceTree", "taskPodUid"}
                    or value.get("hostRoot") != "/workspace"
                    or value.get("remoteRoot") != self.default_cwd
                    or not re.fullmatch(r"[a-f0-9-]{36}", str(value.get("taskPodUid", "")))
                    or value.get("taskPodUid") != os.environ.get("ACE_HARBOR_TASK_POD_UID")
                    or not re.fullmatch(r"[a-f0-9]{40,64}", str(value.get("sourceCommit", "")))
                    or not re.fullmatch(r"[a-f0-9]{40}", str(value.get("sourceTree", "")))):
                raise RuntimeError("ACE_HARBOR_TASK_BINDING_INVALID")
            return value

        def verify_workspace_binding(self) -> bool:
            binding = self.workspace_binding
            root = binding["remoteRoot"]
            command = _workspace_probe_command(binding)
            request = {"version": 1, "command": command, "cwd": root,
                       "timeoutSec": 30, "stdinData": None}
            # Retry a read-only probe, never a confirmed source mismatch.
            # Admission still requires a fresh, complete successful check.
            for attempt in range(2):
                try:
                    result = request_once(Path(os.environ[SOCKET_ENV]), request,
                                          timeout_seconds=40, workspace_root=root)
                except (OSError, ValueError):
                    continue
                code, marker = result["returnCode"], result["stdout"].strip()
                if code == 0 and marker == "ACE_TASK_SOURCE_BOUND":
                    return True
                if code == 42 and marker == "ACE_TASK_SOURCE_MISMATCH":
                    return False
                # A failed Git command, timeout or transport failure is
                # unavailable evidence, not proof of a modified checkout.
                if code == 75 and marker == "ACE_TASK_SOURCE_PROBE_FAILED":
                    continue
                if code == 124 or (code == 1 and not marker):
                    continue
                raise RuntimeError("ACE_HERMES_HARBOR_WORKSPACE_PROBE_INVALID")
            raise RuntimeError("ACE_HERMES_HARBOR_WORKSPACE_PROBE_UNAVAILABLE")

        def is_available(self) -> bool:
            try:
                self.workspace_binding
                return stat.S_ISSOCK(Path(os.environ[SOCKET_ENV]).stat().st_mode)
            except (KeyError, OSError, RuntimeError):
                return False

        def create_environment(self, **kwargs):
            if not self.is_available():
                raise RuntimeError("ACE_HARBOR_TASK_BINDING_INVALID")
            # Harbor owns the pod lifecycle. Dispatch owns the native shell.
            return super().create_environment(**kwargs)

    ctx.register_terminal_environment_provider(HarborTaskTerminalProvider())

    def ensure_remote_environment(*, task_id: str, **_kwargs: Any) -> None:
        # MCP may be the first call. Let Hermes's own spillover code see the
        # active sandbox instead of treating an uninitialized backend as local.
        from tools.terminal_tool_lifecycle import ensure_task_env
        if ensure_task_env(task_id) is None:
            raise RuntimeError("Harbor task terminal environment is unavailable")

    ctx.register_hook("pre_llm_call", ensure_remote_environment)
    _register_round_profile(ctx)
