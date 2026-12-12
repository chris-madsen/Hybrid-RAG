"""Stream pinned native CBM operations between the trusted Runner and its task pod."""
from __future__ import annotations

import argparse
import json
import os
import posixpath
import re
import shlex
import sys
import threading
from typing import Any

TASK_NAMESPACE = "ACE_HARBOR_TASK_NAMESPACE"
TASK_POD = "ACE_HARBOR_TASK_POD"
TASK_UID = "ACE_HARBOR_TASK_POD_UID"
MAX_HOOK_REQUEST_BYTES = 8 * 1024 * 1024
_REMOTE_BINARY = "/usr/local/bin/codebase-memory-mcp"
_TASK_PRIVATE_ROOT = "/root/.cache/ace-harbor"
_TASK_HERMES_HOME = f"{_TASK_PRIVATE_ROOT}/hermes"
_TASK_CBM_CACHE_DIR = f"{_TASK_PRIVATE_ROOT}/cbm-cache"
_NAME = re.compile(r"[a-z0-9](?:[-a-z0-9]{0,61}[a-z0-9])?\Z")
_ALLOWED_CLI_TOOLS = {"index_repository", "index_status", "search_graph"}


def _identity(environment: dict[str, str]) -> tuple[str, str, str]:
    namespace = environment.get(TASK_NAMESPACE, "")
    pod = environment.get(TASK_POD, "")
    uid = environment.get(TASK_UID, "")
    if not _NAME.fullmatch(namespace) or not _NAME.fullmatch(pod) or not re.fullmatch(r"[a-f0-9-]{36}", uid):
        raise ValueError("Harbor task Kubernetes identity is malformed")
    return namespace, pod, uid


def _workspace(environment: dict[str, str]) -> str:
    root = environment.get("CBM_ALLOWED_ROOT", "")
    if (not root.startswith("/") or posixpath.normpath(root) != root
            or any(part in {"", ".", ".."} for part in root.split("/")[1:])):
        raise ValueError("Native CBM workspace is outside the task root")
    return root


def _remote_environment(environment: dict[str, str], root: str) -> dict[str, str]:
    cache = environment.get("ACE_HARBOR_REMOTE_CBM_CACHE_DIR", "")
    if cache != _TASK_CBM_CACHE_DIR:
        raise ValueError("Native CBM cache is not bound to the task pod")
    if environment.get("HERMES_HOME") != "/run/ace/hermes":
        raise ValueError("Trusted Hermes profile is not in the Runner memory directory")
    return {
        "CBM_ALLOWED_ROOT": root,
        "CBM_CACHE_DIR": cache,
        "CBM_RUNTIME_DIR": "/tmp",
        "CBM_DIAGNOSTICS": "1",
        "HERMES_HOME": _TASK_HERMES_HOME,
        "PATH": "/usr/local/bin:/usr/bin:/bin",
    }


def remote_command(mode: str, environment: dict[str, str], tool: str | None = None) -> list[str]:
    if mode not in {"mcp", "hook", "cli", "snapshot"}:
        raise ValueError("Unsupported native CBM proxy mode")
    if mode == "cli" and tool not in _ALLOWED_CLI_TOOLS:
        raise ValueError("Native CBM CLI tool is not allowlisted")
    _identity(environment)
    root = _workspace(environment)
    if mode == "snapshot":
        shell = (
            f"git -C {shlex.quote(root)} rev-parse --show-toplevel && "
            f"git -C {shlex.quote(root)} rev-parse HEAD && "
            f"git -C {shlex.quote(root)} status --porcelain=v1 --untracked-files=all"
        )
        return ["/bin/sh", "-c", shell]
    remote_env = _remote_environment(environment, root)
    if mode == "mcp":
        executable, arguments = _REMOTE_BINARY, []
    elif mode == "hook":
        # The native two-second default is intended for local hooks. Remote
        # task pods may contend for CPU or start the daemon cold. Leave ample
        # margin below Hermes' existing 60-second shell-hook timeout; keep
        # this fixed and scoped to the trusted hook, not task-controlled env.
        remote_env["CBM_HOOK_DEADLINE_MS"] = "15000"
        executable, arguments = _REMOTE_BINARY, ["hook-augment", "--dialect", "hermes"]
    else:
        executable, arguments = _REMOTE_BINARY, ["cli", "--quiet", tool or ""]
    assignments = " ".join(
        shlex.quote(f"{key}={value}") for key, value in sorted(remote_env.items())
    )
    prefix = f"cd -- {shlex.quote(root)} && "
    invocation = f"env {assignments} {shlex.join([executable, *arguments])}"
    if mode in {"hook", "cli"}:
        shell = prefix + "IFS= read -r ACE_CBM_REQUEST || exit 2; printf '%s\\n' \"$ACE_CBM_REQUEST\" | " + invocation
    else:
        shell = prefix + "exec " + invocation
    return ["/bin/sh", "-c", shell]


def _validate_pod(api: Any, namespace: str, pod_name: str, expected_uid: str) -> None:
    pod = api.read_namespaced_pod(name=pod_name, namespace=namespace)
    metadata = pod.metadata
    spec = pod.spec
    containers = spec.containers or []
    container = containers[0] if len(containers) == 1 else None
    pod_security = getattr(spec, "security_context", None)
    container_security = getattr(container, "security_context", None)
    run_as_user = getattr(container_security, "run_as_user", None)
    if run_as_user is None:
        run_as_user = getattr(pod_security, "run_as_user", None)
    # The task-side CBM paths are under /root; do not rely on the image USER.
    checks = [
        ("namespace", metadata.namespace == namespace),
        ("uid", metadata.uid == expected_uid),
        ("service_account_name", spec.service_account_name == "ace-harbor-task"),
        ("automount_service_account_token", spec.automount_service_account_token is False),
        ("container_count", container is not None),
        ("run_as_user", run_as_user == 0),
        (
            "image_digest",
            container is not None
            and isinstance(container.image, str)
            and re.fullmatch(r".+@sha256:[a-f0-9]{64}", container.image) is not None,
        ),
        # Harbor's GKE pod leaves this unset; Kubernetes defaults a digest-pinned
        # image to IfNotPresent. Both policies keep the image identity immutable.
        (
            "image_pull_policy",
            container is not None
            and container.image_pull_policy in {"Never", "IfNotPresent"},
        ),
        ("volumes", not spec.volumes),
    ]
    mismatches = [name for name, matches in checks if not matches]
    if mismatches:
        raise RuntimeError(
            "Harbor task pod identity does not match the workspace-only contract: "
            + ", ".join(mismatches)
        )


def _update(ws: Any, timeout: float) -> None:
    """Drain TLS plaintext already buffered by OpenSSL before polling the fd."""
    transport = getattr(getattr(ws, "sock", None), "sock", None)
    pending = getattr(transport, "pending", None)
    if not ws.is_open() or pending is None or not pending():
        ws.update(timeout=timeout)
        return

    # Kubernetes SDK 35.0.0 WSClient.update polls only the underlying fd.
    # Reuse websocket-client's frame decoder; retain the SDK channel buffers
    # and exit-status contract when the next frame is already in TLS memory.
    from kubernetes.stream.ws_client import STDERR_CHANNEL, STDOUT_CHANNEL
    from websocket import ABNF

    opcode, frame = ws.sock.recv_data_frame(True)
    if opcode == ABNF.OPCODE_CLOSE:
        ws._connected = False
    elif opcode in (ABNF.OPCODE_BINARY, ABNF.OPCODE_TEXT) and len(frame.data) > 1:
        channel, data = frame.data[0], frame.data[1:]
        if channel in (STDOUT_CHANNEL, STDERR_CHANNEL):
            ws._all.write(data)
        ws._channels[channel] = ws._channels.get(channel, b"") + data


def _stdio(ws: Any, mode: str, *, workspace_root: str | None = None) -> int:
    input_done = threading.Event()
    input_error: list[BaseException] = []

    def send_input() -> None:
        try:
            if mode in {"hook", "cli"}:
                data = sys.stdin.buffer.read(MAX_HOOK_REQUEST_BYTES + 1)
                if len(data) > MAX_HOOK_REQUEST_BYTES:
                    raise ValueError("Native CBM request exceeds limit")
                if mode == "hook":
                    payload = json.loads(data)
                    if (not workspace_root or not isinstance(payload, dict)
                            or payload.get("hook_event_name") != "pre_llm_call"):
                        raise ValueError("Unexpected native CBM hook payload")
                    # The upstream hook resolves cwd in the task pod, not the Runner.
                    # Its Hermes dialect only needs the event and bound workspace.
                    data = json.dumps({"hook_event_name": "pre_llm_call",
                                       "cwd": workspace_root}).encode("utf-8")
                ws.write_stdin(data + b"\n")
            else:
                while data := sys.stdin.buffer.read1(65536):
                    ws.write_stdin(data)
        except BaseException as error:
            input_error.append(error)
        finally:
            input_done.set()

    sender = threading.Thread(target=send_input, name="ace-harbor-cbm-stdin", daemon=True)
    sender.start()
    try:
        while ws.is_open():
            # A rejected hook/CLI request never reaches the remote read.
            # Close promptly instead of waiting indefinitely for its output.
            if input_done.is_set() and input_error:
                raise RuntimeError("Native CBM task stream failed") from input_error[0]
            _update(ws, timeout=0.25)
            # SDK reads default to an unbounded wait when a channel is empty.
            output = ws.read_stdout(timeout=0)
            error_output = ws.read_stderr(timeout=0)
            if output:
                sys.stdout.buffer.write(output)
                sys.stdout.buffer.flush()
            if error_output:
                sys.stderr.buffer.write(error_output)
                sys.stderr.buffer.flush()
            if mode == "mcp" and input_done.is_set():
                ws.close()
        if input_error:
            raise RuntimeError("Native CBM task stream failed") from input_error[0]
        return_code = ws.returncode
        if type(return_code) is not int:
            raise RuntimeError("Native CBM task stream returned no exit status")
        return return_code
    finally:
        if ws.is_open():
            ws.close()


def run(mode: str, *, tool: str | None = None, environment: dict[str, str] | None = None,
        api: Any = None, stream_fn=None) -> int:
    env = dict(os.environ if environment is None else environment)
    namespace, pod_name, pod_uid = _identity(env)
    command = remote_command(mode, env, tool)
    if api is None or stream_fn is None:
        from kubernetes import client, config
        from kubernetes.stream import stream
        config.load_incluster_config()
        api = client.CoreV1Api()
        stream_fn = stream
    _validate_pod(api, namespace, pod_name, pod_uid)
    ws = stream_fn(
        api.connect_get_namespaced_pod_exec,
        pod_name,
        namespace,
        command=command,
        stdin=True,
        stdout=True,
        stderr=True,
        tty=False,
        _preload_content=False,
        binary=True,
    )
    return _stdio(ws, mode, workspace_root=_workspace(env))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("mcp", "hook", "cli", "snapshot"))
    parser.add_argument("--quiet", action="store_true")
    parser.add_argument("tool", nargs="?")
    arguments = parser.parse_args()
    try:
        code = run(arguments.mode, tool=arguments.tool)
    except Exception:
        sys.stderr.write("Native CBM task stream failed closed.\n")
        raise SystemExit(1)
    raise SystemExit(code)


if __name__ == "__main__":
    main()
