"""Hermes terminal provider that delegates commands to Harbor's bound task pod."""
from __future__ import annotations

import importlib.util
import os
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


class HarborTaskEnvironment:
    def __init__(self, cwd: str, timeout: int) -> None:
        self.cwd = cwd
        self.timeout = timeout
        self.socket_path = Path(os.environ.get(SOCKET_ENV, ""))
        self.workspace_root = os.environ.get(WORKSPACE_ENV, "/workspace")

    def execute(
        self,
        command: str,
        cwd: str = "",
        *,
        timeout: int | None = None,
        stdin_data: str | None = None,
        **kwargs: Any,
    ) -> dict[str, Any]:
        if kwargs:
            raise ValueError("Harbor task terminal does not accept local execution options")
        effective_timeout = timeout or self.timeout
        result = request_once(
            self.socket_path,
            {"version": 1, "command": command, "cwd": cwd or self.cwd,
             "timeoutSec": effective_timeout, "stdinData": stdin_data},
            timeout_seconds=effective_timeout + 10,
            workspace_root=self.workspace_root,
        )
        self.cwd = cwd or self.cwd
        return {"output": result["stdout"] + result["stderr"], "exit_code": result["returnCode"]}

    def cleanup(self) -> None:
        return None


def register(ctx: Any) -> None:
    from agent.terminal_env_provider import TerminalEnvironmentProvider

    class HarborTaskTerminalProvider(TerminalEnvironmentProvider):
        name = "ace_harbor_task"
        display_name = "ACE Harbor task"
        is_remote = True
        is_container = True

        @property
        def default_cwd(self) -> str:
            return os.environ.get(WORKSPACE_ENV, "/workspace")

        @property
        def strip_env_keys(self) -> frozenset[str]:
            return frozenset({
                "OPENAI_API_KEY", "HERMES_AUTH_JSON_PATH", "BAO_ADDR", "BAO_TOKEN",
                "VAULT_TOKEN", "KUBECONFIG", SOCKET_ENV,
            })

        def is_available(self) -> bool:
            try:
                return stat.S_ISSOCK(Path(os.environ[SOCKET_ENV]).stat().st_mode)
            except (KeyError, OSError):
                return False

        def create_environment(
            self,
            *,
            cwd: str,
            timeout: int,
            task_id: str = "default",
            image: str | None = None,
            container_config: dict[str, Any] | None = None,
            **kwargs: Any,
        ) -> HarborTaskEnvironment:
            workspace_root = self.default_cwd
            return HarborTaskEnvironment(cwd=cwd or workspace_root, timeout=timeout)

    ctx.register_terminal_environment_provider(HarborTaskTerminalProvider())
