"""Harbor Hermes adapter using ChatGPT/Codex subscription OAuth.

Harbor 0.27.0's built-in Hermes adapter is incompatible with the mandated
subscription-only Gateway route. This custom class must be selected by\nimport_path; it never uses the built-in provider fallback. It preserves Harbor's Hermes runtime and
session/ATIF behavior while selecting Hermes's native openai-codex provider and
staging a dedicated host Hermes auth store into the ephemeral task container
for owner-authorized local R&D, including native-CBM paired trials.
This is not production credential-boundary qualification. Offline native
activation is separate. Hermes owns the refresh-token chain; Codex CLI / VS
Code credentials are never borrowed. Credential bytes are never written to
Harbor logs or artifacts.
"""

from __future__ import annotations

import json
import fcntl
import hashlib
import os
import re
import shlex
import subprocess
import stat
import tempfile
from collections.abc import Mapping
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Literal, override
from urllib.parse import urlsplit

import yaml
from pydantic import BaseModel, ConfigDict, Field

from harbor.agents.installed.base import NonZeroAgentExitCodeError, with_prompt_template
from harbor.agents.installed.hermes import Hermes, HermesOptions
from harbor.environments.base import BaseEnvironment
from harbor.models.agent.context import AgentContext

# Harbor 0.27.0's pinned Kubernetes backend runs task pods as uid 0. Keep
# Hermes and CBM state under that account's private home tree; upstream CBM
# refuses activation below shared world-writable ancestors such as /tmp.
HERMES_PRIVATE_ROOT = "/root/.cache/ace-harbor"
HERMES_HOME = f"{HERMES_PRIVATE_ROOT}/hermes"
CBM_CACHE_DIR = f"{HERMES_PRIVATE_ROOT}/cbm-cache"
CBM_RUNTIME_DIR = f"{HERMES_PRIVATE_ROOT}/cbm-runtime"


class NativeCbmOptions(BaseModel):
    model_config = ConfigDict(extra="forbid")

    enabled: bool = False
    version: Literal["0.12.1"] | None = None
    binary_sha256: str | None = None
    project_name: str | None = None
    workspace_root: str | None = None
    source_commit: str | None = None
    representative_symbol: str | None = None


class HermesCodexOAuthOptions(HermesOptions):
    reasoning_effort: Literal["low", "medium", "high", "xhigh"] = Field(
        default="high",
        description="Reasoning effort forwarded to Hermes openai-codex.",
    )
    ace_context_enabled: bool = Field(
        default=False,
        description="Retired ACE native context mode (always rejected); configure Bifrost Gateway instead.",
    )
    bifrost_endpoint_sha256: str = Field(
        default="",
        description="SHA-256 identity of the explicitly configured Bifrost Responses endpoint.",
    )
    ace_workspace_root: str = Field(default="/workspace")
    ace_allowed_roots: str = Field(default="/workspace")
    ace_evidence_source_commit: str = ""
    ace_evidence_source_manifest_sha256: str = ""
    ace_context_bridge_sha256: str = ""
    context_plugin_sha256: str = ""
    # Omitted is the historical route. Explicit disabled/enabled are the two
    # paired treatments using the same existing local OAuth lifecycle.
    cbm_native: NativeCbmOptions | None = None


class HermesCodexOAuth(Hermes):
    capabilities = Hermes.capabilities.model_copy(update={"reasoning_effort": True})
    options_model = HermesCodexOAuthOptions
    options: HermesCodexOAuthOptions

    def __init__(self, *args: Any, version: str | None = None, **kwargs: Any) -> None:
        super().__init__(*args, version=version, **kwargs)
        # Harbor setup may replace _version when skip_install is configured.
        # Retain the requested identity independently of detected metadata.
        self._requested_version = version
        if version is not None:
            self._version = version
            self._version_was_pinned = True

    def get_version_command(self) -> str | None:
        return 'export PATH="$HOME/.local/bin:$PATH"; hermes --version'

    @staticmethod
    def _validate_bifrost_endpoint(endpoint: str | None, expected_sha256: str | None,
                                   allowed_hosts: str = "") -> str:
        if not endpoint or not expected_sha256 or not re.fullmatch(r"[a-f0-9]{64}", expected_sha256):
            raise ValueError("Hermes Bifrost endpoint and pinned SHA-256 identity are required")
        normalized = endpoint.strip().rstrip("/")
        try:
            # Reject ambiguous URLs before either parser or SDK normalizes them.
            if not re.fullmatch(r"https?://[^/?#\s\\]+/chatgpt_passthrough/backend-api/codex",
                                normalized, re.IGNORECASE):
                raise ValueError("unsafe endpoint")
            parsed = urlsplit(normalized)
            _ = parsed.port  # urlsplit validates the port only on access
            hostname = (parsed.hostname or "").lower().rstrip(".")
            if (parsed.scheme not in ("http", "https") or not hostname
                    or parsed.username is not None or parsed.password is not None
                    or parsed.query or parsed.fragment):
                raise ValueError("unsafe endpoint")
        except ValueError as exc:
            raise ValueError("Hermes Bifrost endpoint is not a safe HTTP(S) URL") from exc
        # Hermes passes the base to OpenAI; its SDK appends only /responses.
        # Require the complete Codex base, never the gateway prefix alone.
        if parsed.path != "/chatgpt_passthrough/backend-api/codex":
            raise ValueError("Hermes openai-codex requires Bifrost /chatgpt_passthrough/backend-api/codex base path")
        if (hostname == "openai.com" or hostname.endswith(".openai.com")
                or hostname == "chatgpt.com" or hostname.endswith(".chatgpt.com")):
            raise ValueError("direct OpenAI/Codex endpoints bypass Bifrost and are prohibited")
        # A matching hash of an attacker-supplied URL is only a configuration
        # fingerprint; it does NOT prove Bifrost. Refuse arbitrary public hosts
        # unless the deployment owner explicitly allowlists that exact host.
        local_hosts = {"localhost", "127.0.0.1", "::1", "host.docker.internal",
                       "bifrost", "bifrost-gateway"}
        extra_hosts = {entry.strip().lower().rstrip(".") for entry in allowed_hosts.split(",")
                       if entry.strip()}
        if hostname not in local_hosts and hostname not in extra_hosts:
            raise ValueError("Bifrost endpoint host is not explicitly permitted")
        actual_sha256 = hashlib.sha256(normalized.encode("utf-8")).hexdigest()
        if actual_sha256 != expected_sha256:
            raise ValueError("Hermes Bifrost endpoint does not match the pinned experiment identity")
        return normalized

    @staticmethod
    def _agent_gateway_environment(gateway_endpoint: str) -> dict[str, str]:
        """Bind both native main and auxiliary Codex routes to the Gateway."""
        # The singleton auxiliary credential path does not consult model.base_url;
        # the pinned Hermes provider-wide override also wins over pooled row URLs.
        return {"ACE_AGENT_GATEWAY_BASE_URL": gateway_endpoint,
                "HERMES_CODEX_BASE_URL": gateway_endpoint}

    async def _requested_runtime_is_installed(self, environment: BaseEnvironment) -> bool:
        """Check the agent-owned runtime, not just a successful CLI invocation."""
        try:
            if self._requested_version is None:
                await self.exec_as_agent(environment, command=self.get_version_command(), timeout_sec=30)
                return True
            env = {"HERMES_HOME": HERMES_HOME}
            program = (
                "from hermes_cli.version_info import get_version_info; "
                "import json; info = get_version_info(); "
                "print(json.dumps({'base_version': info.base_version, 'commit': info.commit, "
                "'distance': info.distance, 'dirty': info.dirty}))"
            )
            command = await self._native_runtime_program(environment, env, program, [])
            result = await self.exec_as_agent(environment, command=command, env=env, timeout_sec=30)
            info = json.loads(result.stdout)
        except (NonZeroAgentExitCodeError, RuntimeError, ValueError):
            return False
        if not isinstance(info, dict) or info.get("dirty") is not False:
            return False
        requested = self._requested_version.removeprefix("v")
        commit = info.get("commit")
        if not isinstance(commit, str) or not re.fullmatch(r"[a-f0-9]{40}", commit):
            return False
        if re.fullmatch(r"[a-f0-9]{40}", requested):
            return commit == requested
        if requested == "0.22.3":
            # The selected feedback tag resolves to this exact upstream commit.
            return commit == "5b147ab036d6d19131bff8d20701b5001eab844a"
        return (info.get("base_version") == requested
                and info.get("distance") == 0)

    async def install(self, environment: BaseEnvironment) -> None:
        """Reuse Harbor's installer and verify the requested native Hermes identity.

        Harbor 0.27.0 ends its installer with the retired `hermes version`
        command. Recover only if the resulting actual runtime matches the pin.
        """
        if await self._requested_runtime_is_installed(environment):
            return
        try:
            await super().install(environment)
        except NonZeroAgentExitCodeError:
            if not await self._requested_runtime_is_installed(environment):
                raise
        else:
            if not await self._requested_runtime_is_installed(environment):
                raise RuntimeError("Installed Hermes runtime does not match the requested version")

    @staticmethod
    def _default_auth_path() -> Path:
        configured = os.environ.get("HERMES_AUTH_JSON_PATH")
        if configured:
            return Path(configured).expanduser()
        hermes_home = os.environ.get("HERMES_HOME")
        return (Path(hermes_home).expanduser() if hermes_home else Path.home() / ".hermes") / "auth.json"

    @classmethod
    @override
    def preflight(cls, kwargs: dict[str, Any] | None = None, env: Mapping[str, str] | None = None) -> None:
        cls._native_cbm_config((kwargs or {}).get("cbm_native"))
        super().preflight(kwargs, env)
        options = kwargs or {}
        bifrost_endpoint = (env or {}).get("ACE_AGENT_GATEWAY_BASE_URL") or os.environ.get("ACE_AGENT_GATEWAY_BASE_URL")
        endpoint_sha256 = options.get("bifrost_endpoint_sha256")
        cls._validate_bifrost_endpoint(
            bifrost_endpoint, endpoint_sha256,
            (env or {}).get("ACE_AGENT_GATEWAY_ALLOWED_HOSTS")
            or os.environ.get("ACE_AGENT_GATEWAY_ALLOWED_HOSTS", ""),
        )
        configured = (env or {}).get("HERMES_AUTH_JSON_PATH") or os.environ.get("HERMES_AUTH_JSON_PATH")
        auth_path = Path(configured).expanduser() if configured else cls._default_auth_path()
        if not auth_path.is_file():
            raise ValueError(
                f"Hermes openai-codex requires a dedicated Hermes OAuth store: {auth_path}. "
                "Run hermes auth add openai-codex; do not share ~/.codex/auth.json."
            )

    @staticmethod
    def _native_cbm_config(value: Any) -> dict[str, Any] | None:
        if value is None:
            return None
        if isinstance(value, NativeCbmOptions):
            config = value.model_dump(exclude_none=True)
        elif isinstance(value, Mapping):
            config = dict(value)
        else:
            raise ValueError("Native CBM job option must be a mapping")
        enabled = config.get("enabled", False)
        if not isinstance(enabled, bool):
            raise ValueError("Native CBM enabled flag must be boolean")
        if not enabled:
            if set(config) != {"enabled"}:
                raise ValueError("Disabled native CBM treatment must not carry runtime identity")
            return None
        expected_fields = {"enabled", "version", "binary_sha256", "project_name", "workspace_root", "source_commit", "representative_symbol"}
        if set(config) != expected_fields:
            raise ValueError("Enabled native CBM treatment requires its complete pinned identity")
        if config["version"] != "0.12.1":
            raise ValueError("Native CBM version must be pinned to 0.12.1")
        if not isinstance(config["binary_sha256"], str) or not re.fullmatch(r"[a-f0-9]{64}", config["binary_sha256"]):
            raise ValueError("Native CBM binary requires a SHA-256 pin")
        if not isinstance(config["project_name"], str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,199}", config["project_name"]):
            raise ValueError("Native CBM expected session project must be a valid native identifier")
        workspace_root = config["workspace_root"]
        if (not isinstance(workspace_root, str) or not workspace_root.startswith("/")
                or workspace_root.endswith("/") or "//" in workspace_root or ".." in Path(workspace_root).parts):
            raise ValueError("Native CBM workspace must be an absolute normalized path")
        if not isinstance(config["source_commit"], str) or not re.fullmatch(r"[a-f0-9]{40,64}", config["source_commit"]):
            raise ValueError("Native CBM task source commit must be pinned")
        if not isinstance(config["representative_symbol"], str) or not re.fullmatch(r"[A-Za-z_$][A-Za-z0-9_$]{0,127}", config["representative_symbol"]):
            raise ValueError("Native CBM representative symbol must be exact")
        return config

    @staticmethod
    def _verify_native_cbm_runtime(config: Mapping[str, Any]) -> tuple[Path, Path, Path]:
        ace_root = Path(__file__).resolve().parents[1]
        binary = ace_root / "runtime" / "native" / "codebase-memory-mcp"
        activation = ace_root / "scripts" / "activate_harbor_native_cbm.py"
        bootstrap = ace_root / "integrations" / "hermes" / "ace-workspace-routing" / "native_bootstrap.py"
        manifest_path = ace_root / "runtime-manifest.json"
        try:
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            actual = {
                "nativeBinarySha256": hashlib.sha256(binary.read_bytes()).hexdigest(),
                "agentAdapterSha256": hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
                "activationHelperSha256": hashlib.sha256(activation.read_bytes()).hexdigest(),
                "nativeBootstrapSha256": hashlib.sha256(bootstrap.read_bytes()).hexdigest(),
            }
            version = subprocess.run(
                [str(binary), "--version"], capture_output=True, text=True, timeout=15, check=True,
            ).stdout.strip()
        except (OSError, ValueError, subprocess.SubprocessError) as error:
            raise RuntimeError("Pinned native CBM runner runtime is unavailable") from error
        expected = {
            "codebaseMemoryVersion": config["version"],
            "nativeBinarySha256": config["binary_sha256"],
            "agentAdapterSha256": actual["agentAdapterSha256"],
            "activationHelperSha256": actual["activationHelperSha256"],
            "nativeBootstrapSha256": actual["nativeBootstrapSha256"],
        }
        if any(manifest.get(name) != value or actual.get(name, value) != value for name, value in expected.items()):
            raise RuntimeError("Native CBM job identity does not match the Harbor runner image")
        if version != "codebase-memory-mcp 0.12.1" or actual["nativeBinarySha256"] != config["binary_sha256"]:
            raise RuntimeError("Native CBM binary version or digest does not match the Harbor job")
        return binary, activation, bootstrap

    async def _native_runtime_program(
        self, environment: BaseEnvironment, env: dict[str, str], program: str, args: list[str],
    ) -> str:
        # Hermes' launcher selects its isolated interpreter and dependency
        # generation. Reuse that exact runtime, replacing only its terminal
        # module entry with the trusted helper program supplied by this adapter.
        resolved = await self.exec_as_agent(
            environment,
            command='export PATH="$HOME/.local/bin:$PATH"; hermes --print-runtime-command',
            env=env,
            timeout_sec=30,
        )
        argv = json.loads(resolved.stdout)
        entry = "runpy.run_module('hermes_cli.main', run_name='__main__', alter_sys=True)"
        if (not isinstance(argv, list) or len(argv) != 4
                or not all(isinstance(value, str) for value in argv)):
            raise RuntimeError("Unrecognized pinned Hermes runtime argv shape")
        if not Path(argv[0]).is_absolute() or argv[1:3] != ["-I", "-c"]:
            raise RuntimeError("Unrecognized pinned Hermes interpreter arguments")
        if not argv[3].endswith(entry):
            raise RuntimeError("Unrecognized pinned Hermes runtime entry")
        return shlex.join([*argv[:3], argv[3][:-len(entry)] + program, *args])

    async def _verify_native_gateway_profile(
        self, environment: BaseEnvironment, env: dict[str, str],
    ) -> None:
        """Check effective native routing without resolving or transmitting OAuth."""
        program = """
import os
from agent.auxiliary_client import _codex_base_url_override, _resolve_task_provider_model
from hermes_cli.auth_codex import _codex_base_url, _codex_pool_route_base_url
from hermes_cli.config import load_config_readonly, load_env
from hermes_cli.fallback_config import get_fallback_chain
from hermes_cli.runtime_provider import _pool_entry_mode_and_url
expected = os.environ["ACE_AGENT_GATEWAY_BASE_URL"]
config = load_config_readonly()
model = config.get("model")
compression = config.get("compression", {})
delegation = config.get("delegation", {})
if (not isinstance(model, dict) or model.get("provider") != "openai-codex"
        or model.get("base_url") != expected
        or model.get("openai_runtime") == "codex_app_server"
        or compression.get("codex_responses_native") is not False
        or compression.get("codex_app_server_auto") != "off"
        or delegation.get("worktree_isolation") or get_fallback_chain(config)):
    raise RuntimeError("Hermes Gateway profile binding changed")
profile_env = load_env()
if profile_env.get("HERMES_CODEX_BASE_URL", expected) != expected:
    raise RuntimeError("Hermes Gateway profile override changed")
# No credential selection, token refresh, provider call or model request.
# Exercise the exact native routing decisions for singleton and pooled OAuth,
# including a credential row that would otherwise point away from the Gateway.
row_base = "https://chatgpt.com/backend-api/codex"
mode, pool_base = _pool_entry_mode_and_url("openai-codex", None, model, "", row_base)
if (mode != "codex_responses" or pool_base != expected
        or _codex_pool_route_base_url(row_base) != expected
        or _codex_base_url() != expected or _codex_base_url_override() != expected):
    raise RuntimeError("Hermes native Gateway routing does not match the pin")
auxiliary = config.get("auxiliary") or {}
if not isinstance(auxiliary, dict):
    raise RuntimeError("Hermes auxiliary route configuration is invalid")
for task in auxiliary.values():
    if not isinstance(task, dict):
        continue
    if (task.get("provider") not in (None, "", "auto", "openai-codex")
            or task.get("base_url") not in (None, "", expected)
            or task.get("api_key") or task.get("key_env") or task.get("api_key_env")
            or task.get("api_mode") not in (None, "", "auto", "codex_responses", "responses")
            or task.get("fallback_chain")):
        raise RuntimeError("Hermes auxiliary route binding changed")
# Unlike text auto-routing, native vision can discover unrelated providers
# even with a selected main provider. Its unavailable-client rescue also
# falls back to auto unless an explicit endpoint is present.
vision = auxiliary.get("vision")
if (not isinstance(vision, dict) or vision.get("provider") != "openai-codex"
        or vision.get("base_url") != expected):
    raise RuntimeError("Hermes vision route binding changed")
vision_provider, _, vision_base, vision_key, vision_mode = _resolve_task_provider_model("vision")
if (vision_provider != "openai-codex" or vision_base != expected
        or vision_key or vision_mode != "codex_responses"):
    raise RuntimeError("Hermes native vision route does not match the pin")
"""
        command = await self._native_runtime_program(environment, env, program, [])
        await self.exec_as_agent(environment, command=command, env=env, timeout_sec=30)

    @staticmethod
    def _pinned_native_program(pins: Mapping[str, str], program: str) -> str:
        """Check staged runtime identity before running its Python helpers.

        This detects stale or modified task artifacts, including on Resume.
        It is not a security boundary against a concurrent same-UID writer.
        """
        if not pins or any(not re.fullmatch(r"[a-f0-9]{64}", digest) for digest in pins.values()):
            raise RuntimeError("Pinned native CBM artifact identity unavailable")
        return (
            "import hashlib\nfrom pathlib import Path\n"
            f"pins = {tuple(pins.items())!r}\n"
            "try:\n"
            "    valid = all(Path(path).is_file() and Path(path).resolve(strict=True) == Path(path) "
            "and hashlib.sha256(Path(path).read_bytes()).hexdigest() == digest for path, digest in pins)\n"
            "except OSError:\n"
            "    valid = False\n"
            "if not valid:\n"
            "    raise RuntimeError('Staged native CBM runtime identity changed')\n"
            + program
        )

    async def _activate_native_cbm(
        self, environment: BaseEnvironment, agent_environment: dict[str, str],
    ) -> dict[str, str]:
        config = self._native_cbm_config(getattr(self.options, "cbm_native", None))
        self._native_cbm_artifact_pins = {}
        if config is None:
            return agent_environment
        binary, activation, bootstrap = self._verify_native_cbm_runtime(config)
        await self._prepare_native_workspace_git(environment, config, agent_environment)
        remote_binary = f"{HERMES_HOME}/native/codebase-memory-mcp"
        # Preserve the same relative layout in the task as in the Runner.
        # The activation helper resolves the bootstrap relative to its file.
        remote_activation = f"{HERMES_HOME}/ace-runtime/scripts/activate_harbor_native_cbm.py"
        remote_bootstrap = f"{HERMES_HOME}/ace-runtime/integrations/hermes/ace-workspace-routing/native_bootstrap.py"
        # The Runner manifest has just validated these host artifacts. Check
        # their task copies before activation and again before native chat.
        self._native_cbm_artifact_pins = {
            remote_binary: config["binary_sha256"],
            remote_activation: hashlib.sha256(activation.read_bytes()).hexdigest(),
            remote_bootstrap: hashlib.sha256(bootstrap.read_bytes()).hexdigest(),
        }
        if not self._resume:
            await self.exec_as_agent(
                environment,
                command=(f"mkdir -p -m 700 {HERMES_PRIVATE_ROOT} {HERMES_HOME}/native "
                         f"{HERMES_HOME}/ace-runtime {CBM_CACHE_DIR} {CBM_RUNTIME_DIR} "
                         f"{str(Path(remote_activation).parent)} {str(Path(remote_bootstrap).parent)} "
                         f"&& chmod 700 {HERMES_PRIVATE_ROOT} {HERMES_HOME} {HERMES_HOME}/native "
                         f"{CBM_CACHE_DIR} {CBM_RUNTIME_DIR} {HERMES_HOME}/ace-runtime"),
                env=agent_environment,
                timeout_sec=10,
            )
            for source, target in (
                (binary, remote_binary),
                (activation, remote_activation),
                (bootstrap, remote_bootstrap),
            ):
                await self._upload_agent_owned_file(environment, source, target)
            await self.exec_as_agent(
                environment,
                command=f"chmod 700 {remote_binary} {remote_activation} {remote_bootstrap}",
                env=agent_environment,
                timeout_sec=10,
            )
        native_env = {
            **agent_environment,
            "CBM_ALLOWED_ROOT": config["workspace_root"],
            "CBM_CACHE_DIR": "/tmp/cbm-cache",
            "CBM_RUNTIME_DIR": "/tmp/cbm-run",
            "CBM_DIAGNOSTICS": "1",
        }
        args = [
            remote_activation, "--binary", remote_binary, "--profile", HERMES_HOME,
            "--cache", CBM_CACHE_DIR, "--runtime", CBM_RUNTIME_DIR,
            "--workspace-root", config["workspace_root"], "--project-name", config["project_name"],
            "--source-commit", config["source_commit"], "--representative-symbol", config["representative_symbol"],
            "--expected-version", config["version"], "--expected-binary-sha256", config["binary_sha256"],
        ]
        if self._resume:
            args.append("--resume")
        command = await self._native_runtime_program(
            environment, native_env,
            self._pinned_native_program(self._native_cbm_artifact_pins,
                "sys.argv = sys.argv[1:]; runpy.run_path(sys.argv[0], run_name='__main__')"), args,
        )
        await self.exec_as_agent(environment, command=command, env=native_env, timeout_sec=600)
        receipt_result = await self.exec_as_agent(
            environment,
            command="cat /logs/agent/cbm-native-activation.json",
            env=agent_environment,
            timeout_sec=10,
        )
        output = getattr(receipt_result, "stdout", "")
        receipt = None
        for line in reversed(output.splitlines() if isinstance(output, str) else []):
            try:
                candidate = json.loads(line)
            except json.JSONDecodeError:
                continue
            if isinstance(candidate, dict):
                receipt = candidate
                break
        if (receipt is None or receipt.get("schemaVersion") != 1 or receipt.get("status") != "READY"
                or receipt.get("integration") != "upstream-native-hermes"
                or receipt.get("version") != config["version"]
                or receipt.get("binarySha256") != config["binary_sha256"]
                or receipt.get("projectName") != config["project_name"]
                or receipt.get("workspaceRootSha256") != hashlib.sha256(config["workspace_root"].encode("utf-8")).hexdigest()
                or receipt.get("sourceCommit") != config["source_commit"]
                or receipt.get("representativeSymbol") != config["representative_symbol"]
                or receipt.get("representativeQuery") != "PASS"
                or receipt.get("diagnosticsEnabled") is not True
                or receipt.get("indexStatus") != "ready"
                or receipt.get("upstreamSkillPresent") is not True
                or receipt.get("upstreamHookApproved") is not True):
            raise RuntimeError("Native CBM activation receipt did not match the pinned Harbor treatment")
        return {
            **agent_environment,
            "CBM_ALLOWED_ROOT": config["workspace_root"],
            "CBM_CACHE_DIR": CBM_CACHE_DIR,
            "CBM_RUNTIME_DIR": CBM_RUNTIME_DIR,
            "CBM_DIAGNOSTICS": "1",
        }

    async def _prepare_native_workspace_git(
        self,
        environment: BaseEnvironment,
        config: dict[str, Any],
        agent_environment: Mapping[str, str],
    ) -> None:
        # Harbor's Kubernetes provider starts the pod as root and runs the
        # agent as its configured default user. CBM deliberately strips Git
        # config overrides before its own Git subprocesses, so the checkout
        # root and .git directory must be owned by the actual agent UID. Only
        # directory ownership changes; source files and Git objects stay intact.
        identity = await self.exec_as_agent(
            environment, command="id -u && id -g", env=dict(agent_environment), timeout_sec=10,
        )
        raw_identity = getattr(identity, "stdout", "")
        fields = raw_identity.strip().splitlines() if isinstance(raw_identity, str) else []
        if len(fields) != 2 or any(not field.isascii() or not field.isdigit() for field in fields):
            raise RuntimeError("Harbor task agent identity is unavailable for native CBM workspace binding")
        uid, gid = fields
        workspace_root = config["workspace_root"]
        git_directory = f"{workspace_root}/.git"
        command = (
            f"test -d {shlex.quote(workspace_root)} && test ! -L {shlex.quote(workspace_root)} && "
            f"test -d {shlex.quote(git_directory)} && test ! -L {shlex.quote(git_directory)} && "
            f"chown {uid}:{gid} -- {shlex.quote(workspace_root)} {shlex.quote(git_directory)}"
        )
        await self.exec_as_root(environment, command=command, timeout_sec=10)

    async def _stage_gateway_workspace_binding(
        self, environment: BaseEnvironment, agent_environment: Mapping[str, str],
    ) -> dict[str, str]:
        """Install the existing signed workspace-routing hook for this task profile."""
        key_path_value = (
            self._extra_env.get("ACE_AGENT_GATEWAY_WORKSPACE_ROUTING_KEY_FILE")
            or os.environ.get("ACE_AGENT_GATEWAY_WORKSPACE_ROUTING_KEY_FILE")
        )
        workspace_id = (
            self._extra_env.get("ACE_AGENT_GATEWAY_WORKSPACE_ID")
            or os.environ.get("ACE_AGENT_GATEWAY_WORKSPACE_ID", "")
        )
        if not key_path_value or not re.fullmatch(r"[A-Za-z0-9._-]{1,128}", workspace_id):
            raise RuntimeError("Bifröst workspace-routing key or workspace identity is unavailable")
        key_path = Path(key_path_value)
        try:
            fd = os.open(key_path, os.O_RDONLY | os.O_NOFOLLOW)
            with os.fdopen(fd, "rb") as stream:
                if not stat.S_ISREG(os.fstat(stream.fileno()).st_mode):
                    raise RuntimeError("Bifröst workspace-routing key is not a regular file")
                routing_key = stream.read(65)
        except OSError as error:
            raise RuntimeError("Bifröst workspace-routing key is unavailable") from error
        if not re.fullmatch(rb"[0-9a-f]{64}", routing_key):
            raise RuntimeError("Bifröst workspace-routing key is malformed")

        result = await self.exec_as_agent(
            environment, command="git rev-parse --show-toplevel",
            env=dict(agent_environment), timeout_sec=10,
        )
        lines = getattr(result, "stdout", "").strip().splitlines()
        if len(lines) != 1:
            raise RuntimeError("Harbor task workspace root is unavailable for Bifröst binding")
        workspace_root = lines[0]
        if (not workspace_root.startswith("/") or Path(workspace_root).as_posix() != workspace_root
                or ".." in Path(workspace_root).parts):
            raise RuntimeError("Harbor task workspace root is not canonical")

        source_root = Path(__file__).resolve().parents[1]
        plugin_source = source_root / "integrations" / "hermes" / "ace-workspace-routing"
        plugin_target = f"{HERMES_HOME}/plugins/ace-workspace-routing"
        key_target = f"{plugin_target}/routing-key"
        binding_target = f"{plugin_target}/binding.json"
        await self.exec_as_agent(
            environment,
            command=(f"test -d {shlex.quote(HERMES_HOME)} && test ! -L {shlex.quote(HERMES_HOME)} && "
                     f"mkdir -p -m 700 {shlex.quote(plugin_target)} && "
                     f"test -d {shlex.quote(plugin_target)} && test ! -L {shlex.quote(plugin_target)} && "
                     f"chmod 700 {shlex.quote(plugin_target)}"),
            env=dict(agent_environment), timeout_sec=10,
        )
        binding = {
            "root": workspace_root,
            "workspaceId": workspace_id,
            "endpoint": agent_environment["ACE_AGENT_GATEWAY_BASE_URL"],
            "routingKeyFile": key_target,
        }
        with tempfile.TemporaryDirectory(prefix="ace-gateway-binding-") as temporary:
            temporary_root = Path(temporary)
            local_key = temporary_root / "routing-key"
            fd = os.open(local_key, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
            with os.fdopen(fd, "wb") as stream:
                stream.write(routing_key)
            local_binding = temporary_root / "binding.json"
            local_binding.write_text(json.dumps(binding, sort_keys=True), encoding="utf-8")
            local_binding.chmod(0o600)
            for name in ("__init__.py", "plugin.yaml"):
                await self._upload_agent_owned_file(
                    environment, plugin_source / name, f"{plugin_target}/{name}")
            await self._upload_agent_owned_file(environment, local_key, key_target)
            await self._upload_agent_owned_file(environment, local_binding, binding_target)
        await self.exec_as_agent(
            environment,
            command=(f"chmod 600 {shlex.quote(plugin_target + '/__init__.py')} "
                     f"{shlex.quote(plugin_target + '/plugin.yaml')} "
                     f"{shlex.quote(key_target)} {shlex.quote(binding_target)}"),
            env=dict(agent_environment), timeout_sec=10,
        )
        return {**agent_environment, "ACE_AGENT_TASK_WORKSPACE_ROOT": workspace_root}

    def _host_auth_path(self) -> Path:
        configured = self._extra_env.get("HERMES_AUTH_JSON_PATH") or os.environ.get("HERMES_AUTH_JSON_PATH")
        return Path(configured).expanduser() if configured else self._default_auth_path()

    @contextmanager
    def _auth_store_lease(self):
        """Hold Hermes' existing cross-process auth lock across the delegated turn.

        Hermes locks auth_path.with_suffix(".lock") using exclusive flock on
        Linux. Staging a copy extends the transaction across the task boundary:
        an atomic copy-back alone cannot serialize refresh-token rotation.
        Never wait in the asyncio event loop or unlink the shared lock inode.
        """
        source = self._host_auth_path()
        if source.is_symlink() or not source.is_file():
            raise RuntimeError("Dedicated Hermes OAuth store is not a regular file")
        lock_path = source.with_suffix(".lock")
        fd = os.open(lock_path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        try:
            if not stat.S_ISREG(os.fstat(fd).st_mode):
                raise RuntimeError("Dedicated Hermes OAuth lock is not a regular file")
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError as exc:
                raise RuntimeError("Dedicated Hermes OAuth store is already in use") from exc
            yield
        finally:
            # Closing the descriptor releases the kernel lock even after failure.
            os.close(fd)

    @staticmethod
    def _validate_auth_store(path: Path) -> None:
        try:
            value = json.loads(path.read_text(encoding="utf-8"))
            providers = value.get("providers") if isinstance(value, dict) else None
            legacy = providers.get("openai-codex") if isinstance(providers, dict) else None
            tokens = legacy.get("tokens") if isinstance(legacy, dict) else None
            pool = value.get("credential_pool") if isinstance(value, dict) else None
            entries = pool.get("openai-codex") if isinstance(pool, dict) else None
            current = entries[0] if isinstance(entries, list) and entries and isinstance(entries[0], dict) else None
            legacy_valid = isinstance(legacy, dict) and legacy.get("auth_mode") == "chatgpt" \
                and isinstance(tokens, dict) and tokens.get("access_token") and tokens.get("refresh_token")
            current_valid = isinstance(current, dict) and current.get("auth_type") == "oauth" \
                and current.get("access_token") and current.get("refresh_token")
            if not (legacy_valid or current_valid):
                raise ValueError("missing openai-codex ChatGPT OAuth state")
        except Exception as exc:
            raise RuntimeError(f"Hermes OAuth store is malformed: {path}") from exc

    async def _archive_native_cbm_diagnostics(
        self, environment: BaseEnvironment, agent_environment: Mapping[str, str],
    ) -> None:
        await self.exec_as_agent(
            environment,
            command=(
                f"if [ -s {CBM_CACHE_DIR}/logs/cbm-daemon.log ]; then "
                f"cp {CBM_CACHE_DIR}/logs/cbm-daemon.log /logs/agent/cbm-daemon.log && "
                "chmod 600 /logs/agent/cbm-daemon.log; "
                "else printf '%s\\n' NOT_AVAILABLE "
                "> /logs/agent/cbm-diagnostics-status.txt; fi"
            ),
            env=dict(agent_environment),
            timeout_sec=10,
        )

    async def _stage_hermes_auth(self, environment: BaseEnvironment) -> None:
        source = self._host_auth_path()
        if not source.is_file():
            raise RuntimeError(f"Hermes openai-codex auth file is unavailable: {source}")
        self._validate_auth_store(source)
        await self.exec_as_agent(environment, command=f"mkdir -p -m 700 {HERMES_HOME}", timeout_sec=10)
        await self._upload_agent_owned_file(environment, source, f"{HERMES_HOME}/auth.json")
        await self.exec_as_agent(environment, command=f"chmod 600 {HERMES_HOME}/auth.json", timeout_sec=10)

    async def _sync_hermes_auth(self, environment: BaseEnvironment) -> None:
        source = self._host_auth_path()
        source.parent.mkdir(parents=True, exist_ok=True)
        fd, temp_name = tempfile.mkstemp(prefix=".auth.", suffix=".json", dir=source.parent)
        os.close(fd)
        temp_path = Path(temp_name)
        try:
            await environment.download_file(f"{HERMES_HOME}/auth.json", temp_path)
            self._validate_auth_store(temp_path)
            temp_path.chmod(0o600)
            os.replace(temp_path, source)
        finally:
            if temp_path.exists():
                temp_path.unlink()

    @staticmethod
    def _provider_config(
        base_yaml: str, reasoning_effort: str, ace_context_enabled: bool, gateway_endpoint: str,
    ) -> str:
        config = yaml.safe_load(base_yaml)
        if not isinstance(config, dict):
            raise RuntimeError("Hermes generated an invalid base config")
        config["provider"] = "openai-codex"
        model_config = config.get("model")
        if isinstance(model_config, str):
            model_config = {"default": model_config}
        elif isinstance(model_config, dict):
            model_config = dict(model_config)
        else:
            model_config = {}
        model_config["provider"] = "openai-codex"
        model_config["base_url"] = gateway_endpoint
        config["model"] = model_config
        # Hermes v0.22.3 creates independent child sessions but may inherit
        # the parent's endpoint even when delegation creates a new worktree.
        # The current Gateway is bound to one workspace, not a session router.
        # Keep same-workspace delegation available; never silently route a
        # separate child worktree to the parent's ACE index.
        delegation = config.get("delegation", {})
        if not isinstance(delegation, dict):
            raise ValueError("Hermes delegation configuration must be a mapping")
        if bool(delegation.get("worktree_isolation", False)):
            raise ValueError("Isolated Hermes child worktrees require an explicitly bound Gateway workspace; automatic routing is not supported")
        agent = config.get("agent")
        if not isinstance(agent, dict):
            agent = {}
        agent["reasoning_effort"] = reasoning_effort
        config["agent"] = agent
        # Do not override context_length here. The pinned Hermes release owns
        # provider/model-specific context resolution (including Codex OAuth live
        # metadata and its own fallback/opt-in aliases). Both paired arms pass
        # through the same base model config, so parity does not require a local
        # context-window guess.
        # Let the pinned native Hermes release own compaction thresholds,
        # cache-aware pruning, and model-specific Codex OAuth adjustments.
        # Only fence off alternate compaction routes not qualified through
        # Bifröst; both arms use the same native local compressor defaults.
        config["compression"] = {
            "codex_responses_native": False,
            "codex_app_server_auto": "off",
        }
        # The pinned native vision resolver has an independent discovery
        # chain. An explicit provider AND endpoint prevent its auto rescue.
        # Apply the same native configuration in both Harbor arms.
        auxiliary = config.get("auxiliary", {})
        if not isinstance(auxiliary, dict):
            raise ValueError("Hermes auxiliary configuration must be a mapping")
        vision = auxiliary.get("vision", {})
        if not isinstance(vision, dict):
            raise ValueError("Hermes vision configuration must be a mapping")
        auxiliary["vision"] = {
            **vision, "provider": "openai-codex", "base_url": gateway_endpoint,
            "api_mode": "codex_responses",
        }
        config["auxiliary"] = auxiliary
        plugins = config.get("plugins") or {}
        if not isinstance(plugins, dict):
            raise ValueError("Hermes plugins configuration must be a mapping")
        enabled = plugins.get("enabled") or []
        disabled = plugins.get("disabled") or []
        if (not isinstance(enabled, list) or not all(isinstance(item, str) for item in enabled)
                or not isinstance(disabled, list) or not all(isinstance(item, str) for item in disabled)):
            raise ValueError("Hermes plugin enablement must be a list of plugin names")
        if "ace-workspace-routing" not in enabled:
            enabled.append("ace-workspace-routing")
        config["plugins"] = {
            **plugins,
            "enabled": enabled,
            "disabled": [item for item in disabled if item != "ace-workspace-routing"],
        }
        if ace_context_enabled:
            raise ValueError("Retired direct ACE context injection is prohibited; configure the Bifrost LLM Gateway")
        return yaml.dump(config, default_flow_style=False)

    @with_prompt_template
    @override
    async def run(self, instruction: str, environment: BaseEnvironment, context: AgentContext) -> None:
        # Validate the treatment before any side effects; use the existing OAuth lifecycle.
        cbm_config = self._native_cbm_config(getattr(self.options, "cbm_native", None))
        self._last_run_was_resume = self._resume
        # The base setup permits skip_install, which only warns on a mismatch.
        # Recheck the requested pin before either arm stages credentials.
        if self._requested_version is not None and not await self._requested_runtime_is_installed(environment):
            raise RuntimeError("Hermes runtime does not match the requested version")
        if not self.model_name or not self.model_name.startswith("openai-codex/"):
            raise ValueError("Hermes feedback runs require model_name=openai-codex/<model>")
        model = self.model_name.split("/", 1)[1]
        if not model:
            raise ValueError("Hermes openai-codex model name is empty")

        if self.options.ace_context_enabled:
            raise ValueError("Native ACE ContextEngine injection is retired; route the agent through Bifrost")
        bifrost_endpoint = self._validate_bifrost_endpoint(
            self._extra_env.get("ACE_AGENT_GATEWAY_BASE_URL") or os.environ.get("ACE_AGENT_GATEWAY_BASE_URL"),
            self.options.bifrost_endpoint_sha256,
            self._extra_env.get("ACE_AGENT_GATEWAY_ALLOWED_HOSTS")
            or os.environ.get("ACE_AGENT_GATEWAY_ALLOWED_HOSTS", ""),
        )
        config_yaml = self._provider_config(
            self._build_config_yaml(model, self.options.max_turns),
            self.options.reasoning_effort,
            self.options.ace_context_enabled,
            bifrost_endpoint,
        )
        env = {
            "HERMES_HOME": HERMES_HOME,
            **self._agent_gateway_environment(bifrost_endpoint),
            "TERMINAL_ENV": "local",
            "HARBOR_INSTRUCTION": instruction,
        }
        evidence_options = {
            "ACE_EVIDENCE_SOURCE_COMMIT": self.options.ace_evidence_source_commit,
            "ACE_EVIDENCE_SOURCE_MANIFEST_SHA256": self.options.ace_evidence_source_manifest_sha256,
        }
        for name, option_value in evidence_options.items():
            value = option_value or self._extra_env.get(name) or os.environ.get(name)
            if value:
                env[name] = value
        # A resumed Harbor turn uses the existing native Hermes profile in
        # both arms. Replacing it would discard the original CBM registration
        # and any native session configuration already written by Hermes.
        if self._resume:
            await self.exec_as_agent(
                environment, command=f"test -s {HERMES_HOME}/config.yaml", env=env, timeout_sec=10,
            )
        else:
            await self.exec_as_agent(
                environment,
                command=(f"mkdir -p -m 700 {HERMES_PRIVATE_ROOT} {HERMES_HOME} {CBM_CACHE_DIR} {CBM_RUNTIME_DIR} "
                         f"&& chmod 700 {HERMES_PRIVATE_ROOT} {HERMES_HOME} {CBM_CACHE_DIR} {CBM_RUNTIME_DIR} "
                         f"&& cat > {HERMES_HOME}/config.yaml << 'EOF'\n{config_yaml}EOF"),
                env=env,
                timeout_sec=10,
            )
        env = await self._activate_native_cbm(environment, env)
        env = await self._stage_gateway_workspace_binding(environment, env)
        skills_command = self._build_register_skills_command()
        if skills_command:
            await self.exec_as_agent(environment, command=skills_command, env=env, timeout_sec=10)
        await self._verify_native_gateway_profile(environment, env)

        cli_args = ["--yolo", "chat"]
        if self._resume:
            native_session_id = getattr(self, "_native_session_id", None)
            if native_session_id is None and self._version_was_pinned:
                raise RuntimeError("Cannot resume pinned Hermes because the previous run exported no native session ID.")
            cli_args.extend(["--resume", native_session_id or "latest"])
        cli_args.extend(["-Q", "--model", model, "--provider", "openai-codex"])
        if self.options.toolsets:
            cli_args.extend(["--toolsets", str(self.options.toolsets)])
        if cbm_config is None:
            chat_command = "hermes " + shlex.join(cli_args) + ' -q "$HARBOR_INSTRUCTION"'
        else:
            # The same launcher-provided isolated interpreter runs the original
            # CLI. Install the existing freshness seam only in the native arm.
            chat_command = await self._native_runtime_program(
                environment, env,
                self._pinned_native_program(self._native_cbm_artifact_pins,
                    "helper = runpy.run_path(sys.argv[1]); "
                    "helper['launch_bound_chat'](*sys.argv[2:5], sys.argv[5:])"),
                [f"{HERMES_HOME}/ace-runtime/scripts/activate_harbor_native_cbm.py",
                 f"{HERMES_HOME}/native/codebase-memory-mcp", cbm_config["workspace_root"],
                 cbm_config["project_name"], *cli_args],
            )
        # Do not pipe Hermes directly into tee: without a guaranteed pipefail
        # shell, tee can turn a blocked/non-zero Hermes exit into apparent success.
        # Quiet Hermes emits the current session ID on stderr (including after
        # native compression). Keep stderr separate until the session export has
        # its own identity, rather than parsing model text on stdout.
        hermes_stderr = f"{HERMES_HOME}/harbor-turn.stderr"
        run_cmd = (
            f'rm -f /logs/agent/hermes-session.jsonl /logs/agent/hermes-auxiliary-usage.json {HERMES_HOME}/harbor-turn.stderr && '
            'export PATH="$HOME/.local/bin:$PATH" && '
            f"{chat_command} > /logs/agent/hermes.txt "
            f'2> {HERMES_HOME}/harbor-turn.stderr; status=$?; '
            f'cat {HERMES_HOME}/harbor-turn.stderr >> /logs/agent/hermes.txt; '
            'cat /logs/agent/hermes.txt; exit "$status"'
        )

        # Stage credentials only after all profile and command validation. A
        # failed upload/chmod can already have created auth.json; cleanup must
        # cover staging itself, and an incomplete store must never sync back.
        with self._auth_store_lease():
            staged = False
            try:
                await self._stage_hermes_auth(environment)
                staged = True
                await self.exec_as_agent(environment, command=run_cmd, env=env)
            finally:
                try:
                    if self._native_cbm_config(getattr(self.options, "cbm_native", None)) is not None:
                        await self._archive_native_cbm_diagnostics(environment, env)
                finally:
                    try:
                        if staged:
                            try:
                                await self._export_session(environment)
                            finally:
                                await self._sync_hermes_auth(environment)
                    finally:
                        await self.exec_as_agent(
                            environment,
                            command=f"rm -f {HERMES_HOME}/auth.json",
                            timeout_sec=10,
                        )

    async def _export_session(self, environment: BaseEnvironment) -> None:
        # The pinned native quiet CLI reports the live ID on stderr, not
        # necessarily the first row in a bulk export (which can include
        # compression parents and delegated sessions). Never reuse an earlier
        # run's artifact or guess a resume ID when this turn did not report one.
        self._native_session_id = None
        env = {"HERMES_HOME": HERMES_HOME}
        footer = await self.exec_as_agent(
            environment,
            command=(
                "rm -f /logs/agent/hermes-session.jsonl; "
                f"sed -n 's/^session_id: //p' {HERMES_HOME}/harbor-turn.stderr 2>/dev/null | sort -u"
            ),
            env=env, timeout_sec=10,
        )
        session_id = footer.stdout.strip()
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,255}", session_id) or session_id == "None":
            return
        export_result = await self.exec_as_agent(
            environment,
            command=(
                'export PATH="$HOME/.local/bin:$PATH" && '
                "hermes sessions export /logs/agent/hermes-session.jsonl "
                f"--session-id {shlex.quote(session_id)} >/dev/null 2>&1 && "
                "cat /logs/agent/hermes-session.jsonl || true"
            ),
            env=env, timeout_sec=30,
        )
        rows = [line for line in export_result.stdout.splitlines() if line.strip()]
        try:
            exported = json.loads(rows[0]) if len(rows) == 1 else None
        except ValueError:
            exported = None
        if not isinstance(exported, dict) or exported.get("id") != session_id:
            await self.exec_as_agent(
                environment, command="rm -f /logs/agent/hermes-session.jsonl",
                env=env, timeout_sec=10,
            )
            return
        self._native_session_id = session_id
        await self._archive_auxiliary_usage(environment, env, session_id)

    async def _archive_auxiliary_usage(
        self, environment: BaseEnvironment, env: dict[str, str], session_id: str,
    ) -> None:
        # Native oneshot uses this same lineage-aware SessionDB API. Keep the
        # quiet chat surface unchanged; this is a cumulative post-run snapshot,
        # not a per-turn delta or a complete provider/child-session ledger.
        program = """
import hashlib, json, os, re, sys
from pathlib import Path
from hermes_state import SessionDB
sid = sys.argv[1]
db = SessionDB(read_only=True)
try:
    if db.get_session(sid) is None:
        raise RuntimeError("native session unavailable")
    by_task = db.auxiliary_usage_by_task(sid)
finally:
    db.close()
fields = ("api_calls", "input_tokens", "output_tokens", "cache_read_tokens",
          "cache_write_tokens", "reasoning_tokens", "estimated_cost_usd")
rows = [{ "task": task, **{key: counters.get(key) for key in fields} }
        for task, counters in sorted(by_task.items())]
if any(not re.fullmatch(r"[a-z][a-z0-9_]{0,63}", row["task"]) for row in rows):
    raise RuntimeError("unexpected auxiliary task identity")
path = Path("/logs/agent/hermes-auxiliary-usage.json")
temp = path.with_suffix(".tmp")
os.umask(0o077)
temp.write_text(json.dumps({
    "schemaVersion": 1, "scope": "native-compression-lineage-cumulative",
    "sessionIdSha256": hashlib.sha256(sid.encode("utf-8")).hexdigest(),
    "byTask": rows,
}, allow_nan=False) + "\\n", encoding="utf-8")
temp.replace(path)
"""
        try:
            command = await self._native_runtime_program(environment, env, f"exec({program!r})", [session_id])
            await self.exec_as_agent(environment, command=command, env=env, timeout_sec=30)
        except Exception:
            # Telemetry is optional in local R&D. A native DB or launcher error
            # must not replace the completed agent's result or resume identity.
            return
