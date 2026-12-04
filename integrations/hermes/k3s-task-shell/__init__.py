"""Read-only local K3s task workspace over Hermes' pinned SSH environment.

The SSH transport stays on the host. OAuth, Gateway and ACE credentials are
stripped from the remote shell, and ~/.hermes is never synchronized.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
import re
import shlex
import shutil
import stat

from agent.terminal_env_provider import TerminalEnvironmentProvider
from tools.environments.ssh import SSHEnvironment
from tools.environments.base_output import _popen_bash
from tools.environments.remote_common import bash_argv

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

    def __init__(self, *, workspace_root: str, source_commit: str, **kwargs):
        self._workspace_root = workspace_root
        self._source_commit = source_commit
        super().__init__(**kwargs)

    def execute(self, command: str, cwd: str = "", **kwargs):
        return super().execute(command, _remote_cwd(cwd, self._workspace_root), **kwargs)

    def _build_ssh_command(self, extra_args=None, send_env=()):
        # This fixed task boundary never forwards operator environment or
        # agent credentials, and cannot attach to a pre-existing SSH master.
        # Keep upstream connection/authentication and command construction.
        command = super()._build_ssh_command(extra_args=extra_args, send_env=())
        return [command[0], "-F", "/dev/null",
                "-o", "ForwardAgent=no", "-o", "IdentityAgent=none",
                "-o", "IdentitiesOnly=yes", "-o", "ClearAllForwardings=yes",
                "-o", "StrictHostKeyChecking=yes",
                "-o", "ControlMaster=no", "-o", "ControlPath=none",
                "-o", "ControlPersist=no", *command[1:]]

    def _run_bash(self, cmd_string, *, login=False, timeout=120, stdin_data=None):
        # The pinned generic SSH backend intentionally loads and forwards
        # skill/profile passthrough values. That is not this provider's contract.
        # Check the frozen benchmark checkout inside the very same remote
        # invocation, before the upstream wrapper or model command runs.
        root = shlex.quote(self._workspace_root)
        commit = shlex.quote(self._source_commit)
        git = f"git --no-optional-locks -C {root}"
        guard = (
            f'test "$({git} rev-parse --show-toplevel)" = {root} && '
            f'test "$({git} rev-parse HEAD)" = {commit} && '
            f'ace_status="$({git} status --porcelain --untracked-files=all)" && '
            'test -z "$ace_status" || '
            "{ printf '%s\\n' 'ACE_TASK_SOURCE_BINDING_MISMATCH' >&2; exit 126; }\n"
            'unset ace_status\n'
        )
        return _popen_bash(
            self._build_ssh_command() + bash_argv(shlex.quote(guard + cmd_string), login), stdin_data)

    def cleanup(self):
        # No file synchronization or multiplex master is created by this
        # provider; the remote task pod's lifecycle belongs to its operator.
        # Do not let upstream SSH cleanup close another environment's master.
        return None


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
    def source_binding(self) -> dict:
        binding = json.loads((Path(__file__).parent / "task-binding.json").read_text())
        if not isinstance(binding, dict):
            raise RuntimeError("ACE_TASK_SOURCE_BINDING_INVALID")
        root = binding.get("hostRoot")
        commit = binding.get("sourceCommit")
        remote = binding.get("remoteRoot")
        if (not isinstance(root, str) or not Path(root).is_absolute()
                or str(Path(root).resolve(strict=True)) != root
                or not isinstance(commit, str) or not re.fullmatch(r"[a-f0-9]{40}(?:[a-f0-9]{24})?", commit)
                or remote != self.default_cwd):
            raise RuntimeError("ACE_TASK_SOURCE_BINDING_INVALID")
        return binding

    @property
    def strip_env_keys(self) -> frozenset[str]:
        return _STRIPPED_ENV

    @property
    def skip_container_guards(self) -> bool:
        # The task pod has a host source mount. Keep ordinary command guards.
        return False

    @property
    def session_isolated_when_nonpersistent(self) -> bool:
        # A new SSH environment is not a separate pod or filesystem.
        return False

    def is_available(self) -> bool:
        host = os.environ.get(_HOST, "")
        user = os.environ.get(_USER, "")
        key_name = os.environ.get(_KEY, "")
        cwd = self.default_cwd
        try:
            port = int(os.environ.get(_PORT, ""))
        except ValueError:
            return False
        if host != "127.0.0.1" or not re.fullmatch(r"[a-zA-Z_][a-zA-Z0-9_-]*", user) or not (1 <= port <= 65535):
            return False
        if not cwd.startswith("/workspace/") or ".." in Path(cwd).parts:
            return False
        if not shutil.which("ssh") or not shutil.which("scp") or not key_name:
            return False
        try:
            self.source_binding
            key_path = Path(key_name)
            info = key_path.stat(follow_symlinks=False)
        except (OSError, ValueError, RuntimeError):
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
        binding = self.source_binding
        return K3sSSHEnvironment(
            workspace_root=binding["remoteRoot"],
            source_commit=binding["sourceCommit"],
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
