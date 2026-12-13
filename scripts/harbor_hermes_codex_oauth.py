"""Run pinned Hermes in the trusted Harbor Runner with OpenBao OAuth.

The Harbor task pod receives only its workspace; the Runner reads the Hermes
OAuth chain from OpenBao into a private memory-backed profile and keeps the
native Bifr?st Responses route. Terminal and native Codebase Memory operations
cross into the UID-verified task pod through the bounded Kubernetes exec proxy.
This code does not make production acceptance claims; live provider, CBM and
Harbor task behavior must be established by the corresponding exact-head E2E.
"""

from __future__ import annotations

import asyncio
import base64
import copy
import importlib.util
import json
import hashlib
import os
import re
import shlex
import subprocess
import shutil
import stat
import tempfile
import textwrap
import uuid
from collections.abc import Mapping
from pathlib import Path
from typing import Any, Literal, override
from urllib.parse import urlsplit

import yaml
from pydantic import BaseModel, ConfigDict, Field

from harbor.agents.installed.base import NonZeroAgentExitCodeError, with_prompt_template
from harbor.agents.installed.hermes import Hermes, HermesOptions
from harbor.environments.base import BaseEnvironment
from harbor.models.agent.context import AgentContext
from integrations.hermes.harbor_task_terminal.transport import HarborTaskExecBroker
from scripts.harbor_oauth_lease import KubernetesLeaseLock
from scripts.harbor_native_usage import validate_native_usage
from scripts.harbor_openbao_oauth import OpenBaoClient, OpenBaoError, OpenBaoOAuthStoreSession

# Harbor's pinned Kubernetes task backend runs the task container as UID 0.
# Keep the task-side CBM cache private; use upstream's standard Linux rendezvous parent.
HARBOR_TASK_PRIVATE_ROOT = "/root/.cache/ace-harbor"
HARBOR_TASK_CBM_CACHE_DIR = f"{HARBOR_TASK_PRIVATE_ROOT}/cbm-cache"


def _native_cbm_activation_error_message(stderr: str) -> str:
    match = re.search(
        r"^native CBM activation failed: phase=([a-z][a-z0-9_]{0,63}) "
        r"type=([A-Za-z][A-Za-z0-9_]{0,63})$",
        stderr,
        re.MULTILINE,
    )
    if match is None:
        return "Pinned native CBM activation failed in trusted Hermes"
    return (
        "Pinned native CBM activation failed in trusted Hermes: "
        f"phase={match.group(1)} type={match.group(2)}"
    )


class NativeCbmOptions(BaseModel):
    model_config = ConfigDict(extra="forbid")

    enabled: bool = False
    version: Literal["0.13.0"] | None = None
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
    context_length: int | None = Field(default=None, gt=0)
    compression_threshold_tokens: int | None = Field(default=None, gt=0)
    tool_search_mode: Literal["off", "eager-core-manifest", "selective-cbm", "cbm-primary", "graph-primary", "bounded-primary"] = Field(
        default="off", description="Expose native CBM tools directly; progressive disclosure is an explicit experiment.",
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
        """Pass the sole agent-neutral Gateway endpoint to native Hermes."""
        return {"ACE_AGENT_GATEWAY_BASE_URL": gateway_endpoint}

    def _runtime_environment(self, extra: Mapping[str, str] | None = None) -> dict[str, str]:
        env = os.environ.copy()
        for name in ("BAO_TOKEN", "VAULT_TOKEN", "ACE_HARBOR_OPENBAO_TOKEN",
                     "HERMES_AUTH_JSON_PATH", "OPENAI_API_KEY", "HERMES_CODEX_BASE_URL",
                     "ACE_HARBOR_SHARED_OAUTH_ID",
                     "ACE_HARBOR_ROUND_PROFILE_PATH", "HERMES_OBSERVE_REQUEST_COMPONENTS"):
            env.pop(name, None)
        env.update({
            "HERMES_HOME": "/run/ace/hermes",
            "PYTHONPATH": "/opt/ace",
            "PATH": "/opt/hermes/bin:/opt/harbor/bin:/usr/local/bin:/usr/bin:/bin",
        })
        if extra:
            env.update(extra)
        env.pop("HERMES_CODEX_BASE_URL", None)
        # The trusted task profile owns agent.environment_hint. The native env
        # override takes precedence, so never inherit an unrelated host hint.
        env.pop("HERMES_ENVIRONMENT_HINT", None)
        return env

    @classmethod
    def verify_runner_image(cls) -> None:
        ace_root = Path(__file__).resolve().parents[1]
        manifest_path = ace_root / "runtime-manifest.json"
        files = {
            "agentAdapterSha256": ace_root / "scripts" / "harbor_hermes_codex_oauth.py",
            "openBaoClientSha256": ace_root / "scripts" / "harbor_openbao_oauth.py",
            "oauthLeaseSha256": ace_root / "scripts" / "harbor_oauth_lease.py",
            "terminalTransportSha256": ace_root / "integrations/hermes/harbor_task_terminal/transport.py",
            "terminalPluginSha256": ace_root / "integrations/hermes/harbor_task_terminal/__init__.py",
            "terminalPluginManifestSha256": ace_root / "integrations/hermes/harbor_task_terminal/plugin.yaml",
            "kubernetesExecProxySha256": ace_root / "scripts" / "harbor_kubernetes_exec_proxy.py",
            "activationHelperSha256": ace_root / "scripts" / "activate_harbor_native_cbm.py",
            "nativeBootstrapSha256": ace_root / "integrations/hermes/ace-workspace-routing/native_bootstrap.py",
            "workspaceRoutingPluginSha256": ace_root / "integrations/hermes/ace-workspace-routing/__init__.py",
            "workspaceRoutingPluginManifestSha256": ace_root / "integrations/hermes/ace-workspace-routing/plugin.yaml",
            "nativeBinarySha256": ace_root / "runtime/native/codebase-memory-mcp",
        }
        try:
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            valid = (manifest.get("schemaVersion") == 2
                     and manifest.get("hermesRevision") == "9527545eb284651cfa73297a1893a90a905c0d7c"
                     and manifest.get("hermesRepository") == "https://github.com/chris-madsen/hermes-agent.git"
                     and manifest.get("hermesTree") == "7ed95bd203e9610e4d58ae1654364fb09ff0196e"
                     and manifest.get("codebaseMemoryVersion") == "0.13.0"
                     and manifest.get("hermesSearchFixCommit") == "1541858a746a8f4f35f4514be93f531639437796"
                     and manifest.get("hermesFileSearchSha256") == "beb0d54a0fe98a63f14659ad15f3e36fa894c0f49905b4c852e4973c3e4e136d"
                     and hashlib.sha256(Path("/src/hermes/tools/file_operations_search.py").read_bytes()).hexdigest()
                         == manifest.get("hermesFileSearchSha256")
                     and manifest.get("hermesToolSearchSha256") == "de5f701c513190443c6ca176918acd6b233e89970d62324562b89f01a219a9ba"
                     and hashlib.sha256(Path("/src/hermes/tools/tool_search.py").read_bytes()).hexdigest()
                         == manifest.get("hermesToolSearchSha256")
                     and manifest.get("hermesEagerBridgeRecoveryPatchSha256") == "80493d488a487c7b970c665e3042abe479b222ad2d1ee3a32905c713634babca"
                     and manifest.get("hermesModelToolsSha256") == "79430be12a8ed8c651058a4e94a4031904de7671c14d7e5a66aee46d08db543f"
                     and hashlib.sha256(Path("/src/hermes/model_tools.py").read_bytes()).hexdigest()
                         == manifest.get("hermesModelToolsSha256")
                     and manifest.get("hermesToolsetsSha256") == "00b9f105d11aa66c05cc808e80f2a753d7a4b615cca6c2edab287d39de70a859"
                     and hashlib.sha256(Path("/src/hermes/toolsets.py").read_bytes()).hexdigest()
                         == manifest.get("hermesToolsetsSha256")
                     and manifest.get("hermesToolExecutorSha256") == "b7536dfcab3f705839c1965e286308a9a8d09ab605f7334323a2a38fbb4ad8b0"
                     and hashlib.sha256(Path("/src/hermes/agent/tool_executor.py").read_bytes()).hexdigest()
                         == manifest.get("hermesToolExecutorSha256")
                     and manifest.get("hermesCompressorSha256") == "28cd8e8088a3717411cd324b59efa1eba2adc4c5b29576fd4d73f02320c79acc"
                     and hashlib.sha256(Path("/src/hermes/agent/context_compressor.py").read_bytes()).hexdigest()
                         == manifest.get("hermesCompressorSha256")
                     and manifest.get("hermesPruneMixinSha256") == "97b2a4509a74f7749fb142500a09465e8a5c2f45ceea8cb9c60fe374134e2bd0"
                     and hashlib.sha256(Path("/src/hermes/agent/context_compressor_prune.py").read_bytes()).hexdigest()
                         == manifest.get("hermesPruneMixinSha256")
                     and manifest.get("hermesStateUsageSha256") == "a6dc5b11347a8796c375bb8c0eb96cd511e59d11498f4a22060950c5c8189a1f"
                     and hashlib.sha256(Path("/src/hermes/hermes_state_usage.py").read_bytes()).hexdigest()
                         == manifest.get("hermesStateUsageSha256")
                     and manifest.get("hermesRequestProfileSha256") == "e499872e56ce0cd148be96b9df321fe35023fa5485541f6fb375e4027f9d866f"
                     and hashlib.sha256(Path("/src/hermes/agent/turn_api_request.py").read_bytes()).hexdigest()
                         == manifest.get("hermesRequestProfileSha256"))
            # Bind the structured-read and replay implementation to the reviewed fork.
            structured_read_pins = {
                "hermes_cli/auth_codex.py": "09b939694a8eec8a986e09cc2747eb0342d5eb2ca66d3fe02bc740c7570f8cd9",
                "hermes_cli/harbor_oauth_refresh.py": "c38d6d66cd177f4056e3b68cd8789f1617cbcc7950322473c3795306d4638525",
                "agent/turn_context.py": "e3a252be2f3e4203b47a3720ce60cb321dc5272230bdab37fa12617bd4171924",
                "agent/file_result_replay.py": "880d3211f3493dd4019aea0d69876d6132cd2234fb9ebfa18ef23e2868e39898",
                "tools/file_operations.py": "0d9bd458b558b7e88c5905217e1ddbe53d0674f5ed56cba574a20b26f52830b4",
                "tools/file_tools.py": "3627d3e80ea9daf555cfef633b9bf0673dd62e2e375ab7c088a94396baa85333",
                "tools/file_structured_read.py": "7d817f767a35fe86bbc64ad4ad7853f7903bebc94f16194a2db499c67046e96d",
                "tools/terminal_tool.py": "f71ca8d77a3b0c73a77d777c27ccecaaba57dc9a00ce7345ff4ee5eb333a5931",
            }
            valid = valid and all(
                (Path("/src/hermes") / name).is_file()
                and not (Path("/src/hermes") / name).is_symlink()
                and hashlib.sha256((Path("/src/hermes") / name).read_bytes()).hexdigest() == digest
                for name, digest in structured_read_pins.items()
            )
            dispatch = ace_root / "integrations/hermes/harbor_task_terminal/upstream_dispatch"
            dispatch_pins = {'__init__.py': 'c5a228b32ddc20da33d8822267cc923d69a8e0e5e8f8a0e406b1ac7e3dad6b75', 'provider.py': 'f69ff8ae83fcca72983c9d4120021c0853dac1b0adf0da9cbbe7bc83aecf4e86', 'dispatch_env.py': 'b8c108a2f4102fb3450e6fe4ac44f4b43431cb8f09600c47290333fd9a8130c8', 'plugin.yaml': '248e56d2b1c3e551893e74b14c039791baeacd377bb0c7cd4355211f9ef58bcb', 'LICENSE': '5f79d321c17de8ef6e5f34967dc5b484afebeeefd87180890d9741941f6b815f'}
            valid = valid and all(
                (dispatch / name).is_file()
                and hashlib.sha256((dispatch / name).read_bytes()).hexdigest() == digest
                for name, digest in dispatch_pins.items()
            )
            valid = valid and all(
                Path(path).is_file()
                and hashlib.sha256(Path(path).read_bytes()).hexdigest() == manifest.get(key)
                for key, path in files.items()
            )
        except (OSError, ValueError, TypeError):
            valid = False
        if not valid:
            raise RuntimeError("Harbor Runner runtime manifest does not match its pinned payload")

    async def _requested_runtime_is_installed(self, environment: BaseEnvironment) -> bool:
        if self._requested_version is None:
            return False
        env = self._runtime_environment()
        program = (
            "from hermes_cli.version_info import get_version_info; "
            "import json; info = get_version_info(); "
            "print(json.dumps({'base_version': info.base_version, 'commit': info.commit, "
            "'distance': info.distance, 'dirty': info.dirty}))"
        )
        try:
            result = await asyncio.to_thread(
                subprocess.run,
                ["/opt/hermes/bin/python", "-I", "-c", program],
                capture_output=True, text=True, timeout=30, check=True, env=env,
            )
            info = json.loads(result.stdout)
        except (OSError, subprocess.SubprocessError, ValueError):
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
            return commit == "5b147ab036d6d19131bff8d20701b5001eab844a"
        if requested == "0.22.4":
            return commit == "9527545eb284651cfa73297a1893a90a905c0d7c"
        return info.get("base_version") == requested and info.get("distance") == 0

    async def install(self, environment: BaseEnvironment) -> None:
        self.verify_runner_image()
        if not await self._requested_runtime_is_installed(environment):
            raise RuntimeError("Pinned Hermes runtime is missing from the trusted Runner image")

    @classmethod
    @override
    def preflight(cls, kwargs: dict[str, Any] | None = None, env: Mapping[str, str] | None = None) -> None:
        cls._native_cbm_config((kwargs or {}).get("cbm_native"))
        super().preflight(kwargs, env)
        options = kwargs or {}
        configured_env = env or {}
        bifrost_endpoint = configured_env.get("ACE_AGENT_GATEWAY_BASE_URL") or os.environ.get("ACE_AGENT_GATEWAY_BASE_URL")
        endpoint_sha256 = options.get("bifrost_endpoint_sha256")
        cls._validate_bifrost_endpoint(
            bifrost_endpoint, endpoint_sha256,
            configured_env.get("ACE_AGENT_GATEWAY_ALLOWED_HOSTS")
            or os.environ.get("ACE_AGENT_GATEWAY_ALLOWED_HOSTS", ""),
        )
        for name in ("ACE_HARBOR_OPENBAO_ADDR", "ACE_HARBOR_OPENBAO_ROLE",
                     "ACE_HARBOR_TRUSTED_NAMESPACE"):
            if not (configured_env.get(name) or os.environ.get(name)):
                raise ValueError(f"Trusted Harbor Runner requires {name}")
        workspace_id = (
            configured_env.get("ACE_AGENT_GATEWAY_WORKSPACE_ID")
            or os.environ.get("ACE_AGENT_GATEWAY_WORKSPACE_ID", "")
        )
        workspace_root = (
            configured_env.get("ACE_AGENT_GATEWAY_WORKSPACE_ROOT")
            or os.environ.get("ACE_AGENT_GATEWAY_WORKSPACE_ROOT", "")
        )
        if not re.fullmatch(r"[A-Za-z0-9._-]{1,128}", workspace_id):
            raise ValueError("Trusted Harbor Runner requires ACE_AGENT_GATEWAY_WORKSPACE_ID")
        if (not workspace_root.startswith("/") or str(Path(workspace_root)) != workspace_root
                or ".." in Path(workspace_root).parts):
            raise ValueError("Trusted Harbor Runner requires ACE_AGENT_GATEWAY_WORKSPACE_ROOT")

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
        if config["version"] != "0.13.0":
            raise ValueError("Native CBM version must be pinned to 0.13.0")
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
    def _verify_native_cbm_runtime(config: Mapping[str, Any]) -> tuple[Path, Path, Path, Path]:
        ace_root = Path(__file__).resolve().parents[1]
        binary = ace_root / "runtime" / "native" / "codebase-memory-mcp"
        activation = ace_root / "scripts" / "activate_harbor_native_cbm.py"
        bootstrap = ace_root / "integrations" / "hermes" / "ace-workspace-routing" / "native_bootstrap.py"
        proxy = ace_root / "scripts" / "harbor_kubernetes_exec_proxy.py"
        manifest_path = ace_root / "runtime-manifest.json"
        try:
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            actual = {
                "nativeBinarySha256": hashlib.sha256(binary.read_bytes()).hexdigest(),
                "agentAdapterSha256": hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
                "activationHelperSha256": hashlib.sha256(activation.read_bytes()).hexdigest(),
                "nativeBootstrapSha256": hashlib.sha256(bootstrap.read_bytes()).hexdigest(),
                "kubernetesExecProxySha256": hashlib.sha256(proxy.read_bytes()).hexdigest(),
            }
            version = subprocess.run(
                [str(binary), "--version"], capture_output=True, text=True, timeout=15, check=True,
            ).stdout.strip()
        except (OSError, ValueError, subprocess.SubprocessError) as error:
            raise RuntimeError("Pinned native CBM Runner runtime is unavailable") from error
        expected = {
            "codebaseMemoryVersion": config["version"],
            "nativeBinarySha256": config["binary_sha256"],
            "agentAdapterSha256": actual["agentAdapterSha256"],
            "activationHelperSha256": actual["activationHelperSha256"],
            "nativeBootstrapSha256": actual["nativeBootstrapSha256"],
            "kubernetesExecProxySha256": actual["kubernetesExecProxySha256"],
        }
        if any(manifest.get(name) != value or actual.get(name, value) != value
               for name, value in expected.items()):
            raise RuntimeError("Native CBM job identity does not match the Harbor Runner image")
        if version != "codebase-memory-mcp 0.13.0" or actual["nativeBinarySha256"] != config["binary_sha256"]:
            raise RuntimeError("Native CBM binary version or digest does not match the Harbor job")
        return binary, activation, bootstrap, proxy

    @staticmethod
    def _native_runtime_program(program: str, args: list[str] | None = None) -> list[str]:
        return ["/opt/hermes/bin/python", "-I", "-c", program, *(args or [])]

    @staticmethod
    def _stage_gateway_credentials(
        auth_path: Path, oauth: OpenBaoOAuthStoreSession, endpoint: str,
    ) -> None:
        """Stage subscription OAuth as a pinned Hermes pool route without provider env overrides."""
        from scripts.harbor_openbao_oauth import validate_auth_store

        raw = auth_path.read_bytes()
        validate_auth_store(raw)
        auth_store = json.loads(raw)
        providers = auth_store.get("providers")
        provider_state = providers.get("openai-codex") if isinstance(providers, dict) else None
        tokens = provider_state.get("tokens") if isinstance(provider_state, dict) else None
        pool = auth_store.setdefault("credential_pool", {})
        if not isinstance(pool, dict):
            raise RuntimeError("Hermes credential pool is malformed")
        entries = pool.get("openai-codex")
        entries = entries if isinstance(entries, list) else []
        valid_singleton = (
            isinstance(tokens, dict)
            and all(isinstance(tokens.get(key), str) and tokens[key].strip()
                    for key in ("access_token", "refresh_token"))
        )
        if valid_singleton:
            access_token, refresh_token = tokens["access_token"], tokens["refresh_token"]
            match = next(
                (entry for entry in entries
                 if isinstance(entry, dict) and entry.get("access_token") == access_token),
                None,
            )
            if match is None:
                match = {
                    "id": uuid.uuid4().hex[:12],
                    "label": "ACE Bifrost",
                    "auth_type": "oauth",
                    "priority": 0,
                    "source": "manual:device_code",
                    "access_token": access_token,
                    "refresh_token": refresh_token,
                }
                entries.insert(0, match)
            else:
                match["refresh_token"] = refresh_token
                match["auth_type"] = "oauth"
        if not entries:
            raise RuntimeError("Hermes subscription OAuth credential pool is unavailable")
        for entry in entries:
            if (not isinstance(entry, dict)
                    or not isinstance(entry.get("access_token"), str) or not entry["access_token"].strip()
                    or not isinstance(entry.get("refresh_token"), str) or not entry["refresh_token"].strip()):
                raise RuntimeError("Hermes subscription OAuth pool entry is malformed")
            entry["base_url"] = endpoint
            entry["auth_type"] = "oauth"
        pool["openai-codex"] = entries
        if isinstance(providers, dict):
            providers.pop("openai-codex", None)
            if not providers:
                auth_store.pop("providers", None)

        encoded = (json.dumps(auth_store, separators=(",", ":"), sort_keys=True) + "\n").encode("utf-8")
        validate_auth_store(encoded)
        try:
            info = auth_path.lstat()
        except OSError:
            raise RuntimeError("Hermes OAuth profile file is unavailable") from None
        if (auth_path.is_symlink() or not stat.S_ISREG(info.st_mode)
                or info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o600):
            raise RuntimeError("Hermes OAuth profile file is not private")
        temporary = auth_path.parent / (".auth-route-" + uuid.uuid4().hex + ".tmp")
        flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
        descriptor = os.open(temporary, flags, 0o600)
        try:
            with os.fdopen(descriptor, "wb") as stream:
                stream.write(encoded)
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(temporary, auth_path)
            os.chmod(auth_path, 0o600)
        except BaseException:
            try:
                temporary.unlink()
            except FileNotFoundError:
                pass
            raise
        # Treat route-only staging as baseline so OpenBao receives only token
        # refreshes, never a formatting/configuration-only rewrite.
        oauth.initial_auth = encoded

    async def _verify_native_gateway_profile(self, env: dict[str, str], *, recover_quota: bool = False) -> None:
        """Verify native routing; optionally let Hermes recover a cooldown inside the OAuth Lease."""
        program = """
phase = "native-import"
import json, os, re, stat, sys
from pathlib import Path
from agent.auxiliary_client import _codex_base_url_override, _resolve_task_provider_model
from hermes_cli.auth_codex import _codex_pool_route_base_url, _codex_usage_probe_url, resolve_codex_runtime_credentials
from hermes_cli.auth_constants import AuthError, CODEX_RATE_LIMITED_CODE
from hermes_cli.config import load_config_readonly, load_env
from hermes_cli.fallback_config import get_fallback_chain
from hermes_cli.runtime_provider import _pool_entry_mode_and_url
phase = "profile-read"
expected = os.environ["ACE_AGENT_GATEWAY_BASE_URL"]
config = load_config_readonly()
plugins = config.get("plugins") or {}
enabled_plugins = plugins.get("enabled", []) if isinstance(plugins, dict) else []
if not {"ace_harbor_task", "ace-workspace-routing"} <= set(enabled_plugins):
    raise RuntimeError("Hermes Bifrost workspace routing plugins are not enabled")
phase = "workspace-binding"
home = Path(os.environ["HERMES_HOME"])
routing_binding_path = home / "plugins/ace-workspace-routing/binding.json"
task_binding_path = home / "plugins/ace_harbor_task/task-binding.json"
try:
    routing_binding = json.loads(routing_binding_path.read_text(encoding="utf-8"))
    task_binding = json.loads(task_binding_path.read_text(encoding="utf-8"))
    key_path = Path(routing_binding["routingKeyFile"])
    key_stat = key_path.stat(follow_symlinks=False)
    key_value = key_path.read_text(encoding="ascii")
except (OSError, ValueError, KeyError, TypeError, UnicodeError):
    raise RuntimeError("Hermes Bifrost workspace binding is unavailable") from None
if (routing_binding.get("root") != "/workspace" or routing_binding.get("endpoint") != expected
        or key_path.resolve(strict=True) != key_path or not stat.S_ISREG(key_stat.st_mode)
        or key_stat.st_uid != os.getuid() or stat.S_IMODE(key_stat.st_mode) != 0o600
        or not re.fullmatch(r"[a-f0-9]{64}", key_value)):
    raise RuntimeError("Hermes Bifrost workspace key binding changed")
if (not isinstance(task_binding, dict)
        or set(task_binding) != {"hostRoot", "remoteRoot", "sourceCommit", "sourceTree", "taskPodUid"}
        or task_binding.get("hostRoot") != "/workspace"
        or task_binding.get("remoteRoot") != os.environ.get("ACE_HARBOR_TASK_WORKSPACE_ROOT")
        or not re.fullmatch(r"[a-f0-9]{40,64}", str(task_binding.get("sourceCommit", "")))
        or not re.fullmatch(r"[a-f0-9]{40}", str(task_binding.get("sourceTree", "")))
        or task_binding.get("taskPodUid") != os.environ.get("ACE_HARBOR_TASK_POD_UID")):
    raise RuntimeError("Hermes task workspace source binding changed")
# The plugin loader may report a failed registration without stopping Hermes.
# Verify the staged plugin's exact native source seam pins before OAuth recovery
# or any model call. Never synthesize routing headers or relax the signer.
phase = "workspace-source"
try:
    import importlib.util
    from agent import conversation_loop
    routing_spec = importlib.util.spec_from_file_location(
        "ace_workspace_routing_preflight", routing_binding_path.with_name("__init__.py"))
    if routing_spec is None or routing_spec.loader is None:
        raise RuntimeError("Hermes Bifrost workspace source verification failed")
    routing = importlib.util.module_from_spec(routing_spec)
    routing_spec.loader.exec_module(routing)
    routing.verify_source(Path(conversation_loop.__file__).resolve().parents[1], harbor=True)
except Exception:
    raise RuntimeError("Hermes Bifrost workspace source verification failed") from None
phase = "model-profile"
model = config.get("model")
compression = config.get("compression", {})
delegation = config.get("delegation", {})
if (not isinstance(model, dict) or model.get("provider") != "openai-codex"
        or model.get("base_url") != expected
        or model.get("openai_runtime") == "codex_app_server"
        or compression.get("codex_responses_native") is not False
        or compression.get("codex_app_server_auto") != "off"
        or delegation.get("worktree_isolation") or get_fallback_chain(config)
        or (config.get("auth") or {}).get("adopt_external_logins") is not False):
    raise RuntimeError("Hermes Gateway profile binding changed")
phase = "profile-env"
profile_env = load_env()
if "HERMES_CODEX_BASE_URL" in profile_env:
    raise RuntimeError("Legacy Hermes provider-specific endpoint override is prohibited")
phase = "auth-store"
auth_store = json.loads((home / "auth.json").read_text(encoding="utf-8"))
provider_state = (auth_store.get("providers") or {}).get("openai-codex", {})
if isinstance(provider_state, dict) and provider_state.get("tokens"):
    raise RuntimeError("Hermes singleton OAuth route bypasses the pinned profile endpoint")
pool = auth_store.get("credential_pool") or {}
entries = pool.get("openai-codex") if isinstance(pool, dict) else None
if (not isinstance(entries, list) or not entries
        or any(not isinstance(entry, dict) or entry.get("base_url") != expected for entry in entries)):
    raise RuntimeError("Hermes pooled OAuth routes do not match the pinned Gateway endpoint")
# The native override accessor returns only the legacy profile-scoped
# HERMES_CODEX_BASE_URL, not the effective model/pool endpoint. Absence is
# required; compare the effective route separately.
phase = "native-route"
row_base = "https://chatgpt.com/backend-api/codex"
mode, pool_base = _pool_entry_mode_and_url("openai-codex", None, model, "", row_base)
if (mode != "codex_responses" or pool_base != expected
        or _codex_pool_route_base_url(row_base) != expected or bool(_codex_base_url_override())):
    raise RuntimeError("Hermes native Gateway routing does not match the pin")
phase = "auxiliary-route"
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
phase = "vision-route"
vision = auxiliary.get("vision")
if (not isinstance(vision, dict) or vision.get("provider") != "openai-codex"
        or vision.get("base_url") != expected):
    raise RuntimeError("Hermes vision route binding changed")
vision_provider, _, vision_base, vision_key, vision_mode = _resolve_task_provider_model("vision")
if (vision_provider != "openai-codex" or vision_base != expected
        or vision_key or vision_mode != "codex_responses"):
    raise RuntimeError("Hermes native vision route does not match the pin")
phase = "native-oauth"
try:
    runtime = resolve_codex_runtime_credentials(read_only=True)
except AuthError as error:
    # Only the actual Lease-owned run may invoke Hermes' original quota recovery.
    # Never clear cooldown metadata ourselves or rotate to another credential.
    if (sys.argv[1:] != ["recover-quota"] or error.code != CODEX_RATE_LIMITED_CODE
            or len(entries) != 1
            or _codex_usage_probe_url(expected) != expected.removesuffix("/codex") + "/wham/usage"):
        raise
    runtime = resolve_codex_runtime_credentials(read_only=False, refresh_if_expiring=False)
if (runtime.get("provider") != "openai-codex" or runtime.get("base_url") != expected
        or not runtime.get("api_key")):
    raise RuntimeError("Hermes effective native OAuth route does not match the pinned Gateway endpoint")
"""
        reasons = {
            "Hermes Bifrost workspace routing plugins are not enabled": "plugins",
            "Hermes Bifrost workspace binding is unavailable": "workspace-binding",
            "Hermes Bifrost workspace key binding changed": "workspace-key",
            "Hermes task workspace source binding changed": "task-binding",
            "Hermes Bifrost workspace source verification failed": "workspace-source",
            "Hermes Gateway profile binding changed": "model-profile",
            "Legacy Hermes provider-specific endpoint override is prohibited": "legacy-override",
            "Hermes singleton OAuth route bypasses the pinned profile endpoint": "singleton-route",
            "Hermes pooled OAuth routes do not match the pinned Gateway endpoint": "pool-binding",
            "Hermes effective native OAuth route does not match the pinned Gateway endpoint": "native-oauth",
            "Hermes native Gateway routing does not match the pin": "native-route",
            "Hermes auxiliary route configuration is invalid": "auxiliary-config",
            "Hermes auxiliary route binding changed": "auxiliary-route",
            "Hermes vision route binding changed": "vision-config",
            "Hermes native vision route does not match the pin": "vision-route",
        }
        phases = {"native-import", "profile-read", "workspace-binding", "workspace-source", "model-profile",
                  "profile-env", "auth-store", "native-oauth", "native-route",
                  "auxiliary-route", "vision-route"}
        allowed = set(reasons.values()) | {f"unexpected-{phase}" for phase in phases} | {
            "oauth-native-cooldown-unverified", "oauth-unavailable",
        }
        # Emit a fixed code in the child, never parse or forward a native traceback.
        # In particular, AuthError may contain private provider information and an
        # persisted native cooldown is not evidence of a current upstream 429.
        program = (
            "import sys\nphase = 'native-import'\ntry:\n"
            + textwrap.indent(program, "    ")
            + f"\nexcept Exception as error:\n    reasons = {reasons!r}\n"
            + "    reason = reasons.get(str(error)) if type(error) is RuntimeError else None\n"
              "    if phase == 'native-oauth' and isinstance(error, AuthError):\n"
              "        reason = 'oauth-native-cooldown-unverified' if error.code == CODEX_RATE_LIMITED_CODE else 'oauth-unavailable'\n"
              "    print('ACE_NATIVE_PROFILE_RESULT=' + (reason or 'unexpected-' + phase))\n"
              "    raise SystemExit(1) from None\n"
              "print('ACE_NATIVE_PROFILE_RESULT=ok')\n"
        )
        try:
            result = await asyncio.to_thread(
                subprocess.run, self._native_runtime_program(program, ["recover-quota"] if recover_quota else []), capture_output=True,
                text=True, timeout=60 if recover_quota else 30, check=False, env=self._runtime_environment(env),
            )
        except subprocess.TimeoutExpired:
            raise RuntimeError("Hermes native Bifrost route verification failed: timeout") from None
        except OSError:
            raise RuntimeError("Hermes native Bifrost route verification failed: subprocess") from None
        prefix = "ACE_NATIVE_PROFILE_RESULT="
        reports = [line.removeprefix(prefix) for line in result.stdout.splitlines() if line.startswith(prefix)]
        if result.returncode == 0 and reports == ["ok"]:
            return
        reason = "diagnostic-unavailable"
        if result.returncode != 0 and len(reports) == 1:
            report = reports[0]
            if report in allowed:
                reason = report
        raise RuntimeError(f"Hermes native Bifrost route verification failed: {reason}")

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


    @staticmethod
    def _assert_memory_runtime() -> None:
        for line in Path("/proc/self/mountinfo").read_text().splitlines():
            before, sep, after = line.partition(" - ")
            fields, tail = before.split(), after.split()
            if sep and len(fields) > 4 and tail and fields[4] == "/run/ace" and tail[0] == "tmpfs":
                return
        raise RuntimeError("Hermes OAuth profile must reside on the Runner tmpfs")

    def _prepare_trusted_profile(self, config_yaml: str, *, resume: bool) -> Path:
        self._assert_memory_runtime()
        home = Path("/run/ace/hermes")
        home.mkdir(mode=0o700, parents=True, exist_ok=True)
        if home.is_symlink() or not home.is_dir():
            raise RuntimeError("Trusted Hermes profile is not a private directory")
        os.chmod(home, 0o700)
        ace_root = Path(__file__).resolve().parents[1]
        plugin_source = ace_root / "integrations/hermes/harbor_task_terminal"
        plugin_target = home / "plugins/ace_harbor_task"
        plugin_target.mkdir(mode=0o700, parents=True, exist_ok=True)
        for name in ("__init__.py", "plugin.yaml", "transport.py"):
            shutil.copyfile(plugin_source / name, plugin_target / name)
            os.chmod(plugin_target / name, 0o600)
        shutil.copytree(plugin_source / "upstream_dispatch", plugin_target / "upstream_dispatch",
                        dirs_exist_ok=True, symlinks=False)
        routing_source = ace_root / "integrations/hermes/ace-workspace-routing"
        routing_target = home / "plugins/ace-workspace-routing"
        routing_target.mkdir(mode=0o700, parents=True, exist_ok=True)
        for name in ("__init__.py", "plugin.yaml", "native_bootstrap.py"):
            shutil.copyfile(routing_source / name, routing_target / name)
            os.chmod(routing_target / name, 0o600)
        config_path = home / "config.yaml"
        if resume:
            if config_path.is_symlink() or not config_path.is_file():
                raise RuntimeError("Trusted Hermes resume profile is unavailable")
        else:
            temporary = home / (".config-" + uuid.uuid4().hex + ".tmp")
            temporary.write_text(config_yaml, encoding="utf-8")
            temporary.chmod(0o600)
            os.replace(temporary, config_path)
        # Prevent unrelated bundled skills from inflating the native catalog.
        # This is Hermes's standard opt-out marker; the installed native CBM
        # skill and essential Hermes skill remain available.
        compact_skill = self.options.tool_search_mode in ("cbm-primary", "graph-primary", "bounded-primary") and self._native_cbm_config(
            getattr(self.options, "cbm_native", None)) is not None
        if compact_skill:
            self._prepare_compact_skill_profile(home, resume=resume,
                                                bounded=self.options.tool_search_mode == "bounded-primary")
        source = getattr(self, "skills_dir", None)
        if source and Path(source).is_dir() and not Path(source).is_symlink():
            target = home / "skills"
            target.mkdir(mode=0o700, exist_ok=True)
            for child in Path(source).iterdir():
                if child.is_symlink():
                    continue
                dest = target / child.name
                if child.is_dir():
                    shutil.copytree(child, dest, dirs_exist_ok=True, symlinks=False)
                elif child.is_file():
                    shutil.copyfile(child, dest)
        if compact_skill and self.options.tool_search_mode == "bounded-primary":
            self._prepare_routing_skill(home, resume=resume)
        return home

    # A small native skill for routine work; the complete upstream CBM skill
    # remains installed and accessible through the native skill tools.
    _ROUTING_SKILL = """---
name: ace-cbm-routing
description: Bounded repository evidence routing with native CBM.
---
For code definitions and locations, search_graph with one anchored exact-name
pattern for all requested symbols. verified_start_lines prove declarations;
no second search or full body unless missing, ambiguous or body requested.
Directory/package inventory is filesystem metadata: use a bounded terminal
listing with revision, not graph symbol search for directory/package names.
Batch independent lookups in the first assistant turn: listing/revision,
named code definitions, and known manifest projections. Do not wait for
revision before looking up already named paths or symbols.
For package dependency direction, project only the two packages' names and
their dependency keys across all relevant classes (runtime, peer, optional,
development) with read_file(reads=[{path,fields}]); use JSON Pointer escaping
for dependency keys. Do not read unrelated manifests or infer absence from
unrequested keys. Directory existence needs no individual manifest read.
Do not dump whole files or repeat verified unchanged evidence. Answer when
all requested facts are verified. For bodies use get_code_snippet; for calls
trace_path; for structure get_architecture/get_file_outline; for graph gaps
coverage/source checks. Load the full codebase-memory skill when needed.
Use visible tools directly, and deferred tools by exact name/known arguments.
"""

    @classmethod
    def _prepare_routing_skill(cls, home: Path, *, resume: bool) -> None:
        skills = home / "skills"
        target = skills / "ace-cbm-routing"
        path = target / "SKILL.md"
        for directory in (skills, target):
            if directory.is_symlink() or (directory.exists() and not directory.is_dir()):
                raise RuntimeError("Invalid trusted routing skill directory")
            if resume and not directory.is_dir():
                raise RuntimeError("Missing trusted routing skill directory")
            directory.mkdir(mode=0o700, exist_ok=True)
        expected = cls._ROUTING_SKILL.encode("utf-8")
        if path.is_symlink() or (path.exists() and not path.is_file()):
            raise RuntimeError("Invalid trusted routing skill file")
        if path.exists():
            if path.read_bytes() != expected:
                raise RuntimeError("Trusted routing skill changed")
        elif resume:
            raise RuntimeError("Missing trusted routing skill")
        else:
            with path.open("xb") as file:
                file.write(expected)
            path.chmod(0o600)

    @staticmethod
    def _prepare_compact_skill_profile(home: Path, *, resume: bool, bounded: bool = False) -> None:
        """Keep only the trusted installed skill; resume must retain its policy."""
        marker = home / ".no-bundled-skills"
        if marker.is_symlink() or (marker.exists() and not marker.is_file()):
            raise RuntimeError("Invalid trusted skills opt-out marker")
        if resume:
            if not marker.is_file():
                raise RuntimeError("Cannot resume compact skill mode with a legacy profile")
            actual = yaml.safe_load((home / "config.yaml").read_text(encoding="utf-8"))
            skills = actual.get("skills") if isinstance(actual, dict) else None
            if (not isinstance(skills, dict) or skills.get("project_discovery") is not False
                    or skills.get("inline_shell", False) is not False
                    or skills.get("auto_load") != (["ace-cbm-routing"] if bounded else ["codebase-memory"])
                    or skills.get("external_dirs", []) != []
                    or skills.get("trusted_project_dirs", []) != [] or skills.get("create_dir", "") != ""):
                raise RuntimeError("Trusted compact skill configuration changed")
        else:
            marker.touch(mode=0o600, exist_ok=True)

    def _stage_workspace_routing(
        self, endpoint: str, oauth: OpenBaoOAuthStoreSession, task: Mapping[str, Any],
        workspace_root: str, *, profile_home: Path = Path("/run/ace/hermes"),
        run_manifest_path: Path = Path("/input/run-manifest.json"),
    ) -> None:
        workspace_id = (
            self._extra_env.get("ACE_AGENT_GATEWAY_WORKSPACE_ID")
            or os.environ.get("ACE_AGENT_GATEWAY_WORKSPACE_ID", "")
        )
        identity_root = (
            self._extra_env.get("ACE_AGENT_GATEWAY_WORKSPACE_ROOT")
            or os.environ.get("ACE_AGENT_GATEWAY_WORKSPACE_ROOT", "")
        )
        if (not re.fullmatch(r"[A-Za-z0-9._-]{1,128}", workspace_id)
                or not identity_root.startswith("/")
                or str(Path(identity_root)) != identity_root
                or ".." in Path(identity_root).parts):
            raise RuntimeError("Pinned Bifrost workspace identity is unavailable")
        try:
            manifest_root = run_manifest_path.parent.resolve(strict=True)
            manifest_path = run_manifest_path.resolve(strict=True)
            manifest_path.relative_to(manifest_root)
            manifest_stat = manifest_path.stat(follow_symlinks=False)
            if not stat.S_ISREG(manifest_stat.st_mode):
                raise ValueError("manifest is not a regular file")
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        except (OSError, ValueError, UnicodeError):
            raise RuntimeError("Pinned Harbor task source identity is unavailable") from None
        if not isinstance(manifest, dict):
            raise RuntimeError("Pinned Harbor task source identity is malformed")
        source_commit = manifest.get("taskSourceRevision")
        source_tree = manifest.get("taskSourceTree")
        if (not isinstance(source_commit, str) or not re.fullmatch(r"[a-f0-9]{40,64}", source_commit)
                or not isinstance(source_tree, str) or not re.fullmatch(r"[a-f0-9]{40}", source_tree)):
            raise RuntimeError("Pinned Harbor task source identity is malformed")
        ace_root = Path(__file__).resolve().parents[1]
        routing_source = ace_root / "integrations/hermes/ace-workspace-routing/__init__.py"
        spec = importlib.util.spec_from_file_location("ace_workspace_routing_for_harbor", routing_source)
        if spec is None or spec.loader is None:
            raise RuntimeError("Pinned Bifrost workspace signer is unavailable")
        routing = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(routing)
        source_key = oauth.client.read_workspace_routing_key(oauth.token)
        derived_key = routing.workspace_routing_key_for_identity(source_key, workspace_id, identity_root)
        route_key_path = profile_home / "gateway-workspace-key"
        self._write_private_artifact(route_key_path, derived_key.hex().encode("ascii"))
        route_binding = profile_home / "plugins/ace-workspace-routing/binding.json"
        self._write_private_artifact(route_binding, json.dumps({
            "root": "/workspace",
            "endpoint": endpoint,
            "routingKeyFile": str(route_key_path),
        }, sort_keys=True, separators=(",", ":")).encode("utf-8"))
        task_binding_path = profile_home / "plugins/ace_harbor_task/task-binding.json"
        self._write_private_artifact(task_binding_path, json.dumps({
            "hostRoot": "/workspace",
            "remoteRoot": workspace_root,
            "sourceCommit": source_commit,
            "sourceTree": source_tree,
            "taskPodUid": task["uid"],
        }, sort_keys=True, separators=(",", ":")).encode("utf-8"))

    def _cleanup_workspace_routing(self, profile_home: Path = Path("/run/ace/hermes")) -> None:
        key_path = profile_home / "gateway-workspace-key"
        try:
            info = key_path.lstat()
        except FileNotFoundError:
            return
        if stat.S_ISREG(info.st_mode) and not key_path.is_symlink():
            key_path.unlink()

    async def _task_identity(self, environment: BaseEnvironment) -> dict[str, Any]:
        namespace, pod_name = getattr(environment, "namespace", None), getattr(environment, "pod_name", None)
        if not isinstance(namespace, str) or not isinstance(pod_name, str):
            raise RuntimeError("Trusted Hermes requires Harbor's Kubernetes task environment")
        await environment._ensure_client()
        api = environment._api
        pod = await asyncio.to_thread(api.read_namespaced_pod, name=pod_name, namespace=namespace)
        uid = getattr(getattr(pod, "metadata", None), "uid", None)
        if not isinstance(uid, str) or not uid:
            raise RuntimeError("Harbor task pod UID is unavailable")
        from scripts.harbor_kubernetes_exec_proxy import _validate_pod
        _validate_pod(api, namespace, pod_name, uid)
        return {"api": api, "namespace": namespace, "pod": pod_name, "uid": uid}

    def _openbao_session(self, task_uid: str, task_api: Any) -> OpenBaoOAuthStoreSession:
        from kubernetes import client as kube_client
        env = os.environ
        client = OpenBaoClient(
            env.get("ACE_HARBOR_OPENBAO_ADDR", ""),
            env.get("ACE_HARBOR_OPENBAO_ROLE", ""),
            env.get("ACE_HARBOR_SERVICE_ACCOUNT_JWT",
                    "/var/run/secrets/kubernetes.io/serviceaccount/token"),
            kv_path=env.get("ACE_HARBOR_OPENBAO_KV_PATH", "ace/local/harbor-hermes-oauth"),
        )
        task_api_client = getattr(task_api, "api_client", None)
        configuration = getattr(task_api_client, "configuration", None)
        if configuration is None:
            raise RuntimeError("Harbor task Kubernetes credentials are unavailable for the OAuth Lease")
        # Harbor owns an isolated, authenticated ApiClient for its Kubernetes
        # environment. Copy its Configuration into a second client so Lease
        # heartbeats do not share the websocket exec transport that mutates
        # Harbor's original ApiClient while a terminal command is running.
        lease_api_client = kube_client.ApiClient(configuration=configuration)
        lease_api = kube_client.CoordinationV1Api(api_client=lease_api_client)
        namespace = env.get("ACE_HARBOR_TRUSTED_NAMESPACE", "")
        runner_uid = env.get("POD_UID", "")
        lock = KubernetesLeaseLock(
            lease_api, namespace,
            identity=(runner_uid + ":" + task_uid) if runner_uid else None,
        )
        return OpenBaoOAuthStoreSession(client, lock, Path("/run/ace/hermes/auth.json"))

    async def _execute_task_command(
        self, environment: BaseEnvironment, identity: Mapping[str, Any],
        command: str, cwd: str, timeout: float, stdin_data: bytes | None,
    ) -> dict[str, Any]:
        # Kubernetes stream() temporarily replaces ApiClient.request. Harbor
        # isolates clients per environment, not per concurrent exec. Use a
        # command-local view of the same single-container task, without taking
        # ownership of its pod lifecycle or sharing its mutable API client.
        if environment._compose_mode:
            raise RuntimeError("Trusted Hermes requires a single-container Harbor task")
        command_environment = copy.copy(environment)
        command_environment._core_api = await environment._acquire_client()
        try:
            return await self._execute_bound_task_command(
                command_environment, identity, command, cwd, timeout, stdin_data,
            )
        finally:
            await command_environment._release_client()

    async def _execute_bound_task_command(
        self, environment: BaseEnvironment, identity: Mapping[str, Any],
        command: str, cwd: str, timeout: float, stdin_data: bytes | None,
    ) -> dict[str, Any]:
        from scripts.harbor_kubernetes_exec_proxy import _validate_pod
        api = environment._api
        namespace, pod_name, expected_uid = (
            identity["namespace"], identity["pod"], identity["uid"])
        pod = await asyncio.to_thread(api.read_namespaced_pod, name=pod_name, namespace=namespace)
        if getattr(getattr(pod, "metadata", None), "uid", None) != expected_uid:
            raise RuntimeError("Harbor task pod was replaced during trusted execution")
        _validate_pod(api, namespace, pod_name, expected_uid)
        timeout_sec = max(1, int(timeout + 0.999))
        if stdin_data is not None and len(stdin_data) > 32768:
            # Harbor exec has no stdin parameter. Its native tar upload avoids
            # Linux's single-argument limit for large Hermes spillover payloads.
            remote_dir = "/tmp/ace-hermes-stdin-" + uuid.uuid4().hex
            remote_file = remote_dir + "/input"
            created = await environment.exec(command="mkdir -m 700 -- " + remote_dir, cwd=cwd, timeout_sec=timeout_sec)
            if created.return_code != 0:
                raise RuntimeError("Harbor stdin staging failed")
            try:
                with tempfile.TemporaryDirectory() as directory:
                    local = Path(directory) / "input"
                    local.write_bytes(stdin_data)
                    local.chmod(0o600)
                    await environment.upload_file(local, remote_file)
                result = await environment.exec(
                    command="/bin/sh -c " + shlex.quote(command) + " < " + remote_file,
                    cwd=cwd, timeout_sec=timeout_sec,
                )
            finally:
                await environment.exec(
                    command="rm -f -- " + remote_file + " && rmdir -- " + remote_dir,
                    cwd=cwd, timeout_sec=timeout_sec,
                )
        else:
            if stdin_data is not None:
                encoded = base64.b64encode(stdin_data).decode("ascii")
                command = "printf %s " + shlex.quote(encoded) + " | base64 -d | /bin/sh -c " + shlex.quote(command)
            result = await environment.exec(command=command, cwd=cwd, timeout_sec=timeout_sec)
        return {"stdout": result.stdout or "", "stderr": result.stderr or "", "return_code": result.return_code}

    @staticmethod
    async def _drain_bounded(stream: asyncio.StreamReader, limit: int = 8 * 1024 * 1024) -> bytes:
        output = bytearray()
        truncated = False
        while chunk := await stream.read(65536):
            room = limit - len(output)
            if room > 0:
                output.extend(chunk[:room])
            truncated |= len(chunk) > room
        if truncated:
            output.extend(b"\n[Harbor Hermes output truncated at the configured log bound]\n")
        return bytes(output)

    async def _run_hermes(
        self, args: list[str], env: dict[str, str], oauth: OpenBaoOAuthStoreSession,
    ) -> tuple[int, str, str]:
        process = await asyncio.create_subprocess_exec(
            "/opt/hermes/bin/hermes", *args, cwd="/work", env=env,
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
        )
        assert process.stdout is not None and process.stderr is not None
        stdout_task = asyncio.create_task(self._drain_bounded(process.stdout))
        stderr_task = asyncio.create_task(self._drain_bounded(process.stderr))
        wait_task = asyncio.create_task(process.wait())
        lease_task = asyncio.create_task(oauth.lease.lost.wait())
        try:
            done, _ = await asyncio.wait({wait_task, lease_task}, return_when=asyncio.FIRST_COMPLETED)
            if lease_task in done and oauth.lease.lost.is_set():
                process.terminate()
                # A timeout must not cancel process.wait(): after SIGKILL we
                # still need to reap the child and report the lease failure.
                try:
                    await asyncio.wait_for(asyncio.shield(wait_task), timeout=5)
                except TimeoutError:
                    process.kill()
                    await wait_task
                await asyncio.gather(stdout_task, stderr_task, return_exceptions=True)
                oauth.assert_healthy()
            rc = await wait_task
            stdout, stderr = await asyncio.gather(stdout_task, stderr_task)
            return rc, stdout.decode(errors="replace"), stderr.decode(errors="replace")
        except asyncio.CancelledError:
            process.terminate()
            try:
                await asyncio.wait_for(asyncio.shield(wait_task), timeout=5)
            except TimeoutError:
                process.kill()
                await wait_task
            raise
        finally:
            lease_task.cancel()
            try:
                await lease_task
            except asyncio.CancelledError:
                pass

    @staticmethod
    def _gateway_failed_before_send(return_code: int, stdout: str) -> bool:
        message = " ".join(stdout.split())  # Hermes wraps this exact startup diagnostic.
        return (return_code == 1
                and "Gateway could not start: the gateway exited with status 75 before it could serve" in message
                and "Your message was not sent" in message)

    async def _run_hermes_with_gateway_startup_retry(
        self, args: list[str], env: dict[str, str], oauth: OpenBaoOAuthStoreSession,
    ) -> tuple[int, str, str]:
        result = await self._run_hermes(args, env, oauth)
        if self._gateway_failed_before_send(result[0], result[1]):
            # The native gateway never served or sent the prompt: one delayed
            # startup retry is safe. Quota, OAuth, and provider failures are not.
            oauth.assert_healthy()
            self._write_private_artifact(Path(self.logs_dir) / "gateway-startup-retry.json",
                                         b'{"reason":"gateway-exit-75-before-send","retryCount":1}\n')
            await asyncio.sleep(2)
            return await self._run_hermes(args, env, oauth)
        return result

    @staticmethod
    def _write_private_artifact(path: Path, content: bytes) -> None:
        path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        temp = path.with_name("." + path.name + "." + uuid.uuid4().hex + ".tmp")
        descriptor = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        try:
            with os.fdopen(descriptor, "wb") as stream:
                stream.write(content)
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(temp, path)
            os.chmod(path, 0o600)
        finally:
            try:
                temp.unlink()
            except FileNotFoundError:
                pass

    async def _activate_native_cbm(self, task: Mapping[str, Any], env: dict[str, str]) -> None:
        config = self._native_cbm_config(getattr(self.options, "cbm_native", None))
        self._native_cbm_artifact_pins = {}
        if config is None:
            return
        binary, activation, _bootstrap, proxy = self._verify_native_cbm_runtime(config)
        home = Path("/run/ace/hermes")
        cache, runtime = Path("/run/ace/cbm-cache"), Path("/run/ace/cbm-run")
        cache.mkdir(mode=0o700, exist_ok=True)
        runtime.mkdir(mode=0o700, exist_ok=True)
        receipt_path = Path(self.logs_dir) / "cbm-native-activation.json"
        # The original hook runs in the subsequent Hermes process too.
        env.update({
            "CBM_ALLOWED_ROOT": config["workspace_root"],
            "CBM_CACHE_DIR": str(cache), "CBM_RUNTIME_DIR": str(runtime), "CBM_DIAGNOSTICS": "1",
            "ACE_HARBOR_CBM_CLI_PROXY": str(proxy),
            "ACE_HARBOR_CBM_PROXY_PYTHON": "/opt/harbor/bin/python",
            "ACE_HARBOR_TASK_NAMESPACE": task["namespace"],
            "ACE_HARBOR_TASK_POD": task["pod"],
            "ACE_HARBOR_TASK_POD_UID": task["uid"],
            "ACE_HARBOR_REMOTE_CBM_CACHE_DIR": HARBOR_TASK_CBM_CACHE_DIR,
        })
        failure_diagnostic = Path(self.logs_dir) / "cbm-native-activation-failure.json"
        args = [
            str(activation), "--binary", str(binary), "--profile", str(home),
            "--cache", str(cache), "--runtime", str(runtime),
            "--failure-diagnostic", str(failure_diagnostic),
            "--workspace-root", config["workspace_root"], "--project-name", config["project_name"],
            "--source-commit", config["source_commit"], "--representative-symbol", config["representative_symbol"],
            "--expected-version", config["version"], "--expected-binary-sha256", config["binary_sha256"],
            "--receipt", str(receipt_path),
        ]
        if self._resume:
            args.append("--resume")
        program = "import runpy,sys; sys.argv=sys.argv[1:]; runpy.run_path(sys.argv[0], run_name='__main__')"
        result = await asyncio.to_thread(
            subprocess.run, self._native_runtime_program(program, args), capture_output=True,
            text=True, timeout=600, check=False, env=env,
        )
        if result.returncode:
            raise RuntimeError(_native_cbm_activation_error_message(result.stderr))
        try:
            receipt = json.loads(receipt_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            raise RuntimeError("Native CBM activation receipt is unavailable") from None
        expected = {
            "schemaVersion": 1, "status": "READY", "integration": "upstream-native-hermes",
            "version": config["version"], "binarySha256": config["binary_sha256"],
            "projectName": config["project_name"], "sourceCommit": config["source_commit"],
            "representativeSymbol": config["representative_symbol"], "representativeQuery": "PASS",
            "diagnosticsEnabled": True, "indexStatus": "ready", "upstreamSkillPresent": True,
            "upstreamHookApproved": True,
            "workspaceRootSha256": hashlib.sha256(config["workspace_root"].encode()).hexdigest(),
        }
        if any(receipt.get(key) != value for key, value in expected.items()):
            raise RuntimeError("Native CBM activation receipt did not match the pinned Harbor treatment")

    async def _activate_native_cbm_with_diagnostics(
        self, task: Mapping[str, Any], env: dict[str, str], environment: BaseEnvironment,
    ) -> None:
        try:
            await self._activate_native_cbm(task, env)
        except Exception:
            try:
                await self._archive_native_cbm_diagnostics(environment)
            except Exception:
                pass
            raise

    async def _archive_native_cbm_diagnostics(self, environment: BaseEnvironment) -> None:
        result = await environment.exec(
            f"cat {HARBOR_TASK_CBM_CACHE_DIR}/logs/cbm-daemon.log",
            cwd=self.options.ace_workspace_root, timeout_sec=10,
        )
        if result.return_code == 0 and result.stdout:
            self._write_private_artifact(Path(self.logs_dir) / "cbm-daemon.log", result.stdout.encode())
    @staticmethod
    def _retrieval_tool_args(tool_search_mode: str, native_cbm_enabled: bool) -> list[str]:
        if not native_cbm_enabled:
            return ["--toolsets", "terminal,file"]
        if tool_search_mode in ("cbm-primary", "graph-primary", "bounded-primary"):
            # Native auto_load is gated on a visible skills tool. The primary
            # profile pins skills_list and loads the original CBM skill once.
            return ["--toolsets", "terminal,file,skills,codebase-memory-mcp"]
        return ["--toolsets", "terminal,file,codebase-memory-mcp", "--skills", "codebase-memory"]

    @staticmethod
    def _provider_config(
        base_yaml: str, reasoning_effort: str, ace_context_enabled: bool, gateway_endpoint: str,
        workspace_root: str = "/workspace", *,
        context_length: int | None = None,
        compression_threshold_tokens: int | None = None,
        tool_search_mode: str = "off",
        native_cbm_enabled: bool = False,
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
        if context_length is not None:
            model_config["context_length"] = context_length
        config["model"] = model_config
        # Harbor owns one dedicated OAuth transaction; never adopt a host CLI login.
        auth = config.get("auth", {})
        if not isinstance(auth, dict):
            raise ValueError("Hermes auth configuration must be a mapping")
        config["auth"] = {**auth, "adopt_external_logins": False}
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
        # Native Hermes deliberately suppresses remote cwd in its default environment
        # prompt. Give both arms the same trusted task root via its supported hint.
        # Do not let the agent guess '/' and recursively scan the task filesystem.
        agent["environment_hint"] = (
            f"Bound task workspace: {json.dumps(workspace_root)}. "
            "Use this directory or its descendants for repository searches and terminal workdir; "
            "do not start repository searches at filesystem root (/)."
        )
        config["agent"] = agent
        # Keep CBM tools directly available by default; discovery is an opt-in comparison.
        tools = config.setdefault("tools", {})
        if not isinstance(tools, dict):
            raise ValueError("Hermes tools configuration must be a mapping")
        search = tools.setdefault("tool_search", {})
        if not isinstance(search, dict):
            raise ValueError("Hermes tool search configuration must be a mapping")
        search.pop("eager", None)
        # CBM-primary is a matched experiment policy: only the CBM arm defers
        # the redundant native fallback schemas. Baseline remains fully direct.
        if tool_search_mode == "off" or (tool_search_mode in ("cbm-primary", "graph-primary", "bounded-primary") and not native_cbm_enabled):
            search["enabled"] = "off"
        elif tool_search_mode in ("eager-core-manifest", "selective-cbm", "cbm-primary", "graph-primary", "bounded-primary"):
            search.update(enabled="on", defer=[], listing="auto")
            if tool_search_mode == "selective-cbm":
                search["eager"] = ["mcp__codebase_memory_mcp__" + name for name in (
                    "trace_path", "get_code_snippet", "search_code", "check_index_coverage",
                )]
            if tool_search_mode in ("cbm-primary", "graph-primary", "bounded-primary"):
                # Named source retrieval stays direct. Larger graph schemas and
                # optional skills are available through the scoped native bridge.
                # The CBM hook supplies concise call signatures for common graph
                # operations; no discovery round for known arguments.
                search["eager"] = ["mcp__codebase_memory_mcp__get_code_snippet",
                                   "terminal", "read_file", "search_files", "skills_list"]
                # Use the native tier-1 manifest, not just names. At 200 the
                # descriptions of all 11 deferred CBM tools disappeared;
                # 400 fits the complete compact catalog of this scoped profile.
                search.update(defer=["patch", "process_manage", "write_file", "skill_view"],
                              listing_max_tokens=400)
                if tool_search_mode == "graph-primary":
                    # Generic graph/source discovery is direct; structured metadata
                    # projections remain direct. Native text search and shell are
                    # scoped fallbacks through Hermes's existing Tool Search bridge.
                    search["eager"] = ["mcp__codebase_memory_mcp__get_code_snippet",
                                       "mcp__codebase_memory_mcp__search_graph", "read_file", "skills_list"]
                    search["defer"] += ["terminal", "search_files"]
                if tool_search_mode == "bounded-primary":
                    search["eager"] = ["mcp__codebase_memory_mcp__search_graph", "read_file",
                                       "terminal", "skills_list"]
                    search["defer"] += ["search_files"]
                # The isolated Runner profile uses only its installed trusted
                # skills. Do not discover project-local or external skills and
                # do not execute inline shell templates. Load the installed CBM
                # skill via native skills.auto_load; keep a skills tool visible.
                skills = config.get("skills", {})
                if not isinstance(skills, dict):
                    raise ValueError("Hermes skills configuration must be a mapping")
                config["skills"] = {
                    **skills, "auto_load": (["ace-cbm-routing"] if tool_search_mode == "bounded-primary"
                                               else ["codebase-memory"]), "project_discovery": False,
                    "trusted_project_dirs": [], "external_dirs": [], "create_dir": "",
                    "inline_shell": False,
                }
        else:
            raise ValueError("Unsupported matched benchmark tool search mode")
        # Only explicit benchmark overrides; keep native Hermes compression and its recovery.
        config["compression"] = {
            "codex_responses_native": False,
            "codex_app_server_auto": "off",
        }
        if compression_threshold_tokens is not None:
            config["compression"].update(
                # Native Hermes takes the lower of the ratio and the absolute cap.
                # Preserve output reservation and the provider/auxiliary safety ceilings.
                threshold=0.95,
                threshold_tokens=compression_threshold_tokens,
                abort_on_summary_failure=True,
            )
        # Use the native large-window result budget, not the tighter MCP default.
        config.setdefault("tool_budget", {})["mcp_result_size_chars"] = 100_000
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
        # Keep instant titles but exclude an unrelated model call from both arms.
        title = auxiliary.get("title_generation", {})
        if not isinstance(title, dict):
            raise ValueError("Hermes title generation configuration must be a mapping")
        auxiliary["title_generation"] = {**title, "model_upgrade_enabled": False}
        config["auxiliary"] = auxiliary
        terminal = config.get("terminal", {})
        if not isinstance(terminal, dict):
            raise ValueError("Hermes terminal configuration must be a mapping")
        terminal.update({"backend": "ace_harbor_task", "cwd": workspace_root})
        config["terminal"] = terminal
        plugins = config.get("plugins", {})
        if not isinstance(plugins, dict):
            raise ValueError("Hermes plugin configuration must be a mapping")
        enabled = plugins.get("enabled", [])
        disabled = plugins.get("disabled", [])
        if not isinstance(enabled, list) or not all(isinstance(item, str) for item in enabled):
            raise ValueError("Hermes enabled plugin list is invalid")
        if not isinstance(disabled, list) or not all(isinstance(item, str) for item in disabled):
            raise ValueError("Hermes disabled plugin list is invalid")
        plugins["enabled"] = sorted(set(enabled) | {"ace_harbor_task", "ace-workspace-routing"})
        plugins["disabled"] = [
            item for item in disabled if item not in {"ace_harbor_task", "ace-workspace-routing"}
        ]
        config["plugins"] = plugins
        if ace_context_enabled:
            raise ValueError("Retired direct ACE context injection is prohibited; configure the Bifrost LLM Gateway")
        return yaml.dump(config, default_flow_style=False)


    def _resolve_remote_workspace_root(
        self, _environment: BaseEnvironment, cbm_config: dict[str, Any] | None,
    ) -> str:
        # Harbor's task workdir is runner-side; terminal commands execute in a task Pod.
        workspace_root = self.options.ace_workspace_root
        if cbm_config is not None and cbm_config["workspace_root"] != workspace_root:
            raise ValueError("Native CBM workspace must match Hermes task workspace root")
        return workspace_root

    @with_prompt_template
    @override
    async def run(self, instruction: str, environment: BaseEnvironment, context: AgentContext) -> None:
        # Keep the previous native resume ID, but never let a failed new attempt
        # publish the previous attempt's stderr or session/usage artifacts.
        self._last_hermes_stderr = ""
        self._clear_native_session_artifacts()
        self.verify_runner_image()
        cbm_config = self._native_cbm_config(getattr(self.options, "cbm_native", None))
        self._last_run_was_resume = self._resume
        if self._requested_version is not None and not await self._requested_runtime_is_installed(environment):
            raise RuntimeError("Pinned Hermes runtime is not installed in the trusted Runner image")
        session_id = getattr(self, "_native_session_id", None)
        if self._resume and session_id is None and self._version_was_pinned:
            raise RuntimeError("Cannot resume pinned Hermes because the previous run exported no native session ID.")
        if not self.model_name or not self.model_name.startswith("openai-codex/"):
            raise ValueError("Hermes feedback runs require model_name=openai-codex/<model>")
        model = self.model_name.split("/", 1)[1]
        if not model:
            raise ValueError("Hermes openai-codex model name is empty")
        if self.options.ace_context_enabled:
            raise ValueError("Native ACE ContextEngine injection is retired; route the agent through Bifrost")
        endpoint = self._validate_bifrost_endpoint(
            self._extra_env.get("ACE_AGENT_GATEWAY_BASE_URL") or os.environ.get("ACE_AGENT_GATEWAY_BASE_URL"),
            self.options.bifrost_endpoint_sha256,
            self._extra_env.get("ACE_AGENT_GATEWAY_ALLOWED_HOSTS")
            or os.environ.get("ACE_AGENT_GATEWAY_ALLOWED_HOSTS", ""),
        )
        workspace_root = self._resolve_remote_workspace_root(environment, cbm_config)
        task = await self._task_identity(environment)
        config_yaml = self._provider_config(
            self._build_config_yaml(model, self.options.max_turns),
            self.options.reasoning_effort, self.options.ace_context_enabled, endpoint, workspace_root,
            context_length=self.options.context_length,
            compression_threshold_tokens=self.options.compression_threshold_tokens,
            tool_search_mode=self.options.tool_search_mode,
            native_cbm_enabled=cbm_config is not None,
        )
        env = self._runtime_environment({
            **self._agent_gateway_environment(endpoint),
            "TERMINAL_ENV": "ace_harbor_task",
            "ACE_HARBOR_TASK_SOCKET": "/run/ace/task.sock",
            "ACE_HARBOR_TASK_WORKSPACE_ROOT": workspace_root,
            "ACE_HARBOR_TASK_NAMESPACE": task["namespace"],
            "ACE_HARBOR_TASK_POD": task["pod"],
            "ACE_HARBOR_TASK_POD_UID": task["uid"],
            "HARBOR_INSTRUCTION": instruction,
        })
        for name, option in (
            ("ACE_EVIDENCE_SOURCE_COMMIT", self.options.ace_evidence_source_commit),
            ("ACE_EVIDENCE_SOURCE_MANIFEST_SHA256", self.options.ace_evidence_source_manifest_sha256),
        ):
            value = option or self._extra_env.get(name) or os.environ.get(name)
            if value:
                env[name] = value
        self._prepare_trusted_profile(config_yaml, resume=self._resume)
        await self._activate_native_cbm_with_diagnostics(task, env, environment)

        async def execute(command: str, cwd: str, timeout: float, stdin_data: bytes | None):
            return await self._execute_task_command(environment, task, command, cwd, timeout, stdin_data)

        broker = HarborTaskExecBroker(
            "/run/ace/task.sock", execute, workspace_root=workspace_root,
        )
        await broker.start()
        cli_args = ["--yolo", "chat"]
        if self._resume:
            cli_args.extend(["--resume", session_id or "latest"])
        cli_args.extend(self._retrieval_tool_args(self.options.tool_search_mode, cbm_config is not None))
        cli_args.extend(["-Q", "--model", model, "--provider", "openai-codex", "-q", instruction])
        try:
            async with self._openbao_session(task["uid"], task["api"]) as oauth:
                self._stage_workspace_routing(
                    endpoint, oauth, task, workspace_root, profile_home=Path("/run/ace/hermes"),
                    run_manifest_path=Path("/input/run-manifest.json"),
                )
                self._stage_gateway_credentials(Path("/run/ace/hermes/auth.json"), oauth, endpoint)
                oauth.assert_healthy()
                await self._verify_native_gateway_profile(env, recover_quota=True)
                oauth.assert_healthy()
                # Release the cluster-wide lock before native model execution.
                # Only a qualified single-row store uses the shared native
                # refresh transaction; unqualified stores keep the serial path.
                shared_identity = await oauth.enable_parallel()
                try:
                    profile_env = dict(env)
                    if shared_identity is not None:
                        profile_env["ACE_HARBOR_SHARED_OAUTH_ID"] = shared_identity
                    profile_path = Path(self.logs_dir).resolve() / "hermes-round-profile.jsonl"
                    try:
                        # A new invocation owns a new sidecar; never follow an existing file.
                        flags = os.O_WRONLY | os.O_CREAT | os.O_APPEND | os.O_NOFOLLOW | os.O_NONBLOCK
                        fd = os.open(profile_path, flags | (0 if self._resume else os.O_EXCL), 0o600)
                        try:
                            info = os.fstat(fd)
                            if (stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid()
                                    and stat.S_IMODE(info.st_mode) == 0o600 and info.st_nlink == 1):
                                profile_env.update({
                                    "ACE_HARBOR_ROUND_PROFILE_PATH": str(profile_path),
                                    "HERMES_OBSERVE_REQUEST_COMPONENTS": "1",
                                })
                        finally:
                            os.close(fd)
                    except OSError:
                        pass  # Optional observation is not a startup gate.
                    return_code, stdout, stderr = await self._run_hermes_with_gateway_startup_retry(
                        cli_args, profile_env, oauth)
                    self._last_hermes_stderr = stderr
                    self._write_private_artifact(Path(self.logs_dir) / "hermes.txt",
                                                 (stdout + stderr).encode("utf-8"))
                    if return_code != 0:
                        result = type("ExecResult", (), {
                            "return_code": return_code, "stdout": stdout, "stderr": stderr,
                        })()
                        raise self._classify_exec_error("hermes --yolo chat", result)
                    oauth.assert_healthy()
                finally:
                    await self._export_session()
                    if cbm_config is not None:
                        await self._archive_native_cbm_diagnostics(environment)
        finally:
            try:
                await broker.close()
            finally:
                self._cleanup_workspace_routing()

    @override
    def _convert_hermes_session_to_atif(self, jsonl_text: str, session_id: str):
        trajectory = super()._convert_hermes_session_to_atif(jsonl_text, session_id)
        if trajectory is None or trajectory.final_metrics is None:
            return trajectory
        try:
            session = json.loads(jsonl_text)
        except ValueError:
            return trajectory
        if not isinstance(session, dict):
            return trajectory
        fields = ("input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens")
        if hasattr(self, "_native_usage_scope"):
            try:
                totals = validate_native_usage(jsonl_text.encode("utf-8"), self._native_usage_scope)
            except (ValueError, TypeError, KeyError):
                # The current Runner must not silently report only the tip.
                # Preserve the transcript; leave usage unknown if the tree is incomplete.
                trajectory.final_metrics.total_prompt_tokens = None
                trajectory.final_metrics.total_completion_tokens = None
                trajectory.final_metrics.total_cached_tokens = None
                return trajectory
            counters = [totals[field] for field in fields]
        else:
            counters = [session.get(field) for field in fields]
        if all(type(value) is int and value >= 0 for value in counters):
            # Hermes v0.22.3 exports cumulative uncached input and separate cache
            # buckets, not per-message usage. Harbor prompt totals include cache.
            uncached, output, cached, written = counters
            trajectory.final_metrics.total_prompt_tokens = uncached + cached + written
            trajectory.final_metrics.total_completion_tokens = output
            trajectory.final_metrics.total_cached_tokens = cached
        return trajectory

    @override
    def _extract_native_session_id(self, export_output: str) -> str | None:
        # Harbor uses this identity to difference cumulative metrics on resume.
        # The actual --resume target remains the unmodified native tip ID below.
        report = getattr(self, "_native_usage_scope", None)
        if report is not None:
            try:
                validate_native_usage(export_output.encode("utf-8"), report)
                return report["rootSessionIdSha256"]
            except (ValueError, TypeError, KeyError):
                pass
        return super()._extract_native_session_id(export_output)

    def _clear_native_session_artifacts(self) -> None:
        self._native_usage_scope = None
        for name in ("hermes-session.jsonl", "hermes-main-usage.json",
                     "hermes-auxiliary-usage.json", "trajectory.json"):
            (Path(self.logs_dir) / name).unlink(missing_ok=True)

    async def _export_session(self) -> None:
        self._native_session_id = None
        self._clear_native_session_artifacts()
        stderr = getattr(self, "_last_hermes_stderr", "")
        session_ids = sorted(set(re.findall(r"^session_id: ([A-Za-z0-9][A-Za-z0-9_-]{0,255})$",
                                            stderr, re.MULTILINE)))
        if len(session_ids) != 1:
            return
        session_id = session_ids[0]
        path = Path(self.logs_dir) / "hermes-session.jsonl"
        # Export into a private staging directory on the same filesystem.
        # A failed or cancelled CLI call must never publish a partial session
        # under the name Harbor reads in populate_context_post_run().
        try:
            with tempfile.TemporaryDirectory(prefix=".hermes-export-", dir=path.parent) as directory:
                staged = Path(directory) / path.name
                result = await asyncio.to_thread(
                    subprocess.run,
                    ["/opt/hermes/bin/hermes", "sessions", "export", str(staged),
                     "--session-id", session_id],
                    capture_output=True, text=True, timeout=30, check=False,
                    env=self._runtime_environment(),
                )
                if result.returncode:
                    return
                rows = [line for line in staged.read_text(encoding="utf-8").splitlines() if line.strip()]
                exported = json.loads(rows[0]) if len(rows) == 1 else None
                if not isinstance(exported, dict) or exported.get("id") != session_id:
                    return
                staged.chmod(0o600)
                staged.replace(path)
        except (OSError, ValueError, RecursionError, subprocess.SubprocessError):
            # This diagnostic runs in a finally block; preserve the original
            # agent error and leave usage unavailable on export failure.
            return
        self._native_session_id = session_id
        await self._archive_native_usage(path)
        await self._archive_auxiliary_usage(session_id)

    async def _archive_native_usage(self, session_path: Path) -> None:
        target = Path(self.logs_dir) / "hermes-main-usage.json"
        try:
            result = await asyncio.to_thread(
                subprocess.run,
                ["/opt/hermes/bin/python", "-I",
                 str(Path(__file__).with_name("harbor_native_usage.py")),
                 str(session_path), str(target)],
                capture_output=True, text=True, timeout=30, check=False,
                env=self._runtime_environment(),
            )
            if result.returncode:
                raise ValueError("Native usage tree export failed")
            report = json.loads(target.read_bytes())
            validate_native_usage(session_path.read_bytes(), report)
            self._native_usage_scope = report
        except (OSError, ValueError, TypeError, KeyError, subprocess.SubprocessError):
            target.unlink(missing_ok=True)

    async def _archive_auxiliary_usage(self, session_id: str) -> None:
        program = """
import hashlib, json, os, re, sys
from pathlib import Path
from hermes_state import SessionDB
sid, target = sys.argv[1], Path(sys.argv[2])
db = SessionDB(read_only=True)
try:
    if db.get_session(sid) is None:
        raise RuntimeError("native session unavailable")
    by_task = db.auxiliary_usage_by_task(sid)
finally:
    db.close()
fields = ("api_calls", "input_tokens", "output_tokens", "cache_read_tokens",
          "cache_write_tokens", "reasoning_tokens", "estimated_cost_usd")
rows = [{"task": task, **{key: counters.get(key) for key in fields}}
        for task, counters in sorted(by_task.items())]
if any(not re.fullmatch(r"[a-z][a-z0-9_]{0,63}", row["task"]) for row in rows):
    raise RuntimeError("unexpected auxiliary task identity")
target.write_text(json.dumps({
    "schemaVersion": 1, "scope": "native-compression-lineage-cumulative",
    "sessionIdSha256": hashlib.sha256(sid.encode()).hexdigest(), "byTask": rows,
}, allow_nan=False) + "\\n", encoding="utf-8")
target.chmod(0o600)
"""
        path = Path(self.logs_dir) / "hermes-auxiliary-usage.json"
        try:
            result = await asyncio.to_thread(
                subprocess.run,
                self._native_runtime_program(program, [session_id, str(path)]),
                capture_output=True, text=True, timeout=30, check=False,
                env=self._runtime_environment(),
            )
            if result.returncode:
                path.unlink(missing_ok=True)
        except Exception:
            path.unlink(missing_ok=True)
