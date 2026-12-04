"""Read-only local K3s task workspace over Hermes' pinned SSH environment.

The SSH transport stays on the host. OAuth, Gateway and ACE credentials are
stripped from the remote shell, and ~/.hermes is never synchronized.
"""
from __future__ import annotations

import os
from pathlib import Path
import shutil
import stat

from agent.terminal_env_provider import TerminalEnvironmentProvider
from tools.environments.ssh import SSHEnvironment

_HOST = "ACE_AGENT_TASK_SHELL_HOST"
_USER = "ACE_AGENT_TASK_SHELL_USER"
_PORT = "ACE_AGENT_TASK_SHELL_PORT"
_KEY = "ACE_AGENT_TASK_SHELL_KEY"
_CWD = "ACE_AGENT_TASK_SHELL_CWD"

_STRIPPED_ENV = frozenset({
    "HERMES_HOME",
    "HERMES_AUTH_JSON_PATH",
    "CODEX_HOME",
    "OPENAI_API_KEY",
    "OPENAI_BASE_URL",
    "HERMES_CODEX_BASE_URL",
    "ACE_AGENT_GATEWAY_BASE_URL",
    "ACE_AGENT_GATEWAY_BASE_URL_SHA256",
    "ACE_AGENT_GATEWAY_ALLOWED_HOSTS",
    "TERMINAL_CWD",
    "TMPDIR",
    "TMP",
    "TEMP",
    _HOST,
    _USER,
    _PORT,
    _KEY,
    _CWD,
})


def _remote_cwd(requested: str | None, default: str) -> str:
    """Keep Hermes host paths and path traversal out of the task workspace."""
    root = Path(default)
    candidate = Path(str(requested or ""))
    if not candidate.is_absolute() or ".." in candidate.parts:
        return default
    if candidate.parts[:len(root.parts)] == root.parts:
        return str(candidate)
    return default


class K3sSSHEnvironment(SSHEnvironment):
    """Reuse Hermes SSH lifecycle while translating host cwd values to the mounted pod root."""

    def __init__(self, *, workspace_root: str, **kwargs):
        self._workspace_root = workspace_root
        super().__init__(**kwargs)

    def execute(self, command: str, cwd: str = "", **kwargs):
        return super().execute(command, _remote_cwd(cwd, self._workspace_root), **kwargs)


class K3sTaskShell(TerminalEnvironmentProvider):
    @property
    def name(self) -> str:
        return "k3s-task-shell"

    @property
    def display_name(self) -> str:
        return "K3s task shell"

    @property
    def default_cwd(self) -> str:
        return os.environ.get(_CWD, "/workspace")

    @property
    def strip_env_keys(self) -> frozenset[str]:
        return _STRIPPED_ENV

    @property
    def session_isolated_when_nonpersistent(self) -> bool:
        return True

    def is_available(self) -> bool:
        host = os.environ.get(_HOST, "")
        user = os.environ.get(_USER, "")
        key_name = os.environ.get(_KEY, "")
        cwd = self.default_cwd
        try:
            port = int(os.environ.get(_PORT, ""))
        except ValueError:
            return False
        if host != "127.0.0.1" or not user or not (1 <= port <= 65535):
            return False
        if not cwd.startswith("/workspace/") or ".." in Path(cwd).parts:
            return False
        if not shutil.which("ssh") or not shutil.which("scp") or not key_name:
            return False
        try:
            key_path = Path(key_name)
            info = key_path.stat(follow_symlinks=False)
        except OSError:
            return False
        return (
            stat.S_ISREG(info.st_mode)
            and info.st_uid == os.getuid()
            and stat.S_IMODE(info.st_mode) == 0o600
        )

    def create_environment(self, *, cwd: str, timeout: int, task_id: str = "default",
                           image: str | None = None, container_config: dict | None = None,
                           **kwargs):
        if not self.is_available():
            raise RuntimeError("K3S_TASK_SHELL_CONFIG_INCOMPLETE")
        return K3sSSHEnvironment(
            workspace_root=self.default_cwd,
            host=os.environ[_HOST],
            user=os.environ[_USER],
            port=int(os.environ[_PORT]),
            key_path=os.environ[_KEY],
            cwd=_remote_cwd(cwd, self.default_cwd),
            timeout=timeout,
            persistent=False,
            sync_files=False,
        )


def register(ctx):
    ctx.register_terminal_environment_provider(K3sTaskShell())
