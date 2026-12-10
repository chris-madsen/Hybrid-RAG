"""Hermes terminal provider that delegates commands to Harbor's bound task pod."""
from __future__ import annotations

import importlib.util
import json
import os
import re
import shlex
import stat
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
                "VAULT_TOKEN", "KUBECONFIG", SOCKET_ENV,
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
            git = "git --no-optional-locks -C " + shlex.quote(root)
            command = (
                f'test "$({git} rev-parse --show-toplevel)" = {shlex.quote(root)} && '
                f'test "$({git} rev-parse HEAD)" = {shlex.quote(binding["sourceCommit"])} && '
                f'test "$({git} rev-parse "HEAD^{{tree}}")" = {shlex.quote(binding["sourceTree"])} && '
                f'test -z "$({git} status --porcelain=v1 --untracked-files=all)" && '
                "printf ACE_TASK_SOURCE_BOUND"
            )
            result = request_once(
                Path(os.environ[SOCKET_ENV]),
                {"version": 1, "command": command, "cwd": root,
                 "timeoutSec": 20, "stdinData": None},
                timeout_seconds=30,
                workspace_root=root,
            )
            return result["returnCode"] == 0 and result["stdout"].strip() == "ACE_TASK_SOURCE_BOUND"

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
