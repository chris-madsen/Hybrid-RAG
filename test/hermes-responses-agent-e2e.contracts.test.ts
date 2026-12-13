import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import * as feedbackPreflight from '../src/domain/feedback-preflight.js';

const routeContract = feedbackPreflight as unknown as {
  readonly inspectHermesBifrostEndpoint?: (input: {
    readonly endpoint?: string;
    readonly endpointSha256?: string;
    readonly expectedSha256?: string;
    readonly allowedHosts?: readonly string[];
  }) => { readonly status: string; readonly reason: string; readonly identity?: string };
};

// eslint-disable-next-line import-x/extensions -- NodeNext pairs the .mjs runtime with .d.mts types.
const evidenceModule = await import('../scripts/real-provider-evidence.mjs') as unknown as {
  readonly summarizeHermesSessionExport?: (bytes: Uint8Array) => Readonly<Record<string, unknown>>;
  readonly evaluateHermesAgentLoopEvidence?: (input: Readonly<Record<string, unknown>>) => Readonly<Record<string, unknown>>;
};

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

const sessionExport = (overrides: Record<string, unknown> = {}): string => `${JSON.stringify({
  id: 'private-session-id',
  source: 'cli',
  model: 'openai-codex/test-model',
  messages: [
    { role: 'user', content: 'private prompt text' },
    { role: 'assistant', content: 'reasoning summary', reasoning: 'private reasoning' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'read_file', arguments: '{"path":"private.ts"}' } }] },
    { role: 'tool', tool_name: 'read_file', tool_call_id: 'call-1', content: 'private source bytes' },
    { role: 'assistant', content: 'completed task' },
  ],
  ...overrides,
})}\n`;

const signedProviderEnvelope = (requestId: string, sourceCommit: string) => {
  const attemptId = 'bf-attempt-' + 'b'.repeat(32);
  const payload = {
    schemaVersion: 1,
    evidenceKind: 'real_provider',
    sourceCommit,
    bifrostCommit: 'c'.repeat(40),
    aceRuntimeSha256: '1'.repeat(64),
    bifrostPluginSha256: '2'.repeat(64),
    pluginOrderSha256: '3'.repeat(64),
    requestId,
    attemptId,
    protocol: 'openai.responses',
    provider: 'openai',
    model: 'test-model',
    dataClass: 'public',
    destinationSha256: '4'.repeat(64),
    ingressBodySha256: '5'.repeat(64),
    preparedBodySha256: '6'.repeat(64),
    preparedBodySemanticSha256: '6'.repeat(64),
    finalWireBodySha256: '6'.repeat(64),
    finalWireBodySemanticSha256: '6'.repeat(64),
    serializedRequestSha256: '7'.repeat(64),
    capturePoint: 'contextTransport-before-tls-write',
    physicalSendAuthorized: true,
    pluginOrderVerified: true,
    storeFalseVerified: true,
    nonStreamingVerified: true,
    protectedItemsVerified: true,
    providerAcknowledgement: {
      kind: 'real_provider',
      statusCode: 200,
      requestId,
      attemptId,
      providerRequestId: 'provider-response-id',
    },
  };
  const payloadBytes = Buffer.from(JSON.stringify(payload), 'utf8');
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return {
    envelope: {
      schemaVersion: 1,
      payloadBase64: payloadBytes.toString('base64'),
      signatureBase64: sign(null, payloadBytes, privateKey).toString('base64'),
    },
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
};

test('Harbor Hermes adapter requires a pinned Bifrost endpoint instead of direct provider routing', async () => {
  const adapter = await readFile('scripts/harbor_hermes_codex_oauth.py', 'utf8');
  const preflight = await readFile('scripts/feedback-loop-preflight.ts', 'utf8');
  const readiness = await readFile('docs/operations/ace-configuration-and-readiness-matrix.md', 'utf8');
  assert.match(adapter, /ACE_AGENT_GATEWAY_BASE_URL/u);
  assert.match(adapter, /ACE_AGENT_GATEWAY_ALLOWED_HOSTS/u);
  assert.match(adapter, /_agent_gateway_environment/u);
  assert.match(adapter, /model_config\["provider"\]\s*=\s*"openai-codex"/u);
  assert.match(adapter, /model_config\["base_url"\]\s*=\s*gateway_endpoint/u);
  assert.doesNotMatch(adapter, /"HERMES_CODEX_BASE_URL"\s*:/u);
  assert.match(adapter, /bifrost_endpoint_sha256/u);
  assert.match(adapter, /_validate_bifrost_endpoint/u);
  assert.match(preflight, /bifrostEndpoint/u);
  assert.match(preflight, /providerTokenWindow/u);
  assert.match(readiness, /agent-loop-evidence\.json/u);
  assert.match(readiness, /Full C07 and C08 live acceptance remains NOT_RUN/u);
  assert.match(readiness, /Owner-authorized local C03–C08 trials/u);
  assert.match(readiness, /C03-C05 provider\/source-policy evidence, C06 streaming, C07 live agent behavior and C08 Harbor quality\/economics remain distinct acceptance criteria/u);
});

test('Harbor adapter and projected manifest guards execute locally without contacting a provider', () => {
  const script = String.raw`
import asyncio
import hashlib
import importlib.util
import json
import os
import re
from pathlib import Path
from unittest.mock import patch
import tempfile
import sys
import types
import typing

typing.override = lambda function: function

# This is an offline import/endpoint-guard test: stub only optional Harbor
# adapter dependencies so the PR-focused Node CI needs no Python packages.
yaml = types.ModuleType("yaml")
yaml.safe_load = json.loads
yaml.dump = lambda value, **kwargs: json.dumps(value)
sys.modules["yaml"] = yaml
pydantic = types.ModuleType("pydantic")
pydantic.BaseModel = type("BaseModel", (), {})
pydantic.ConfigDict = lambda **kwargs: kwargs
pydantic.Field = lambda default=None, **kwargs: default
sys.modules["pydantic"] = pydantic

for name in (
    "harbor", "harbor.agents", "harbor.agents.installed", "harbor.environments",
    "harbor.models", "harbor.models.agent",
):
    package = types.ModuleType(name)
    package.__path__ = []
    sys.modules[name] = package

class HermesOptions:
    pass

class AgentCapabilities:
    def __init__(self, reasoning_effort=False):
        self.reasoning_effort = reasoning_effort

    def model_copy(self, update):
        return AgentCapabilities(**{**self.__dict__, **update})

install_state = {"installed": False, "version_probes": 0, "upstream_install": 0}
class Hermes:
    capabilities = AgentCapabilities()
    @classmethod
    def preflight(cls, kwargs=None, env=None):
        return None

    def __init__(self, *args, **kwargs):
        pass

    async def install(self, environment):
        install_state["upstream_install"] += 1
        install_state["installed"] = True
        # Harbor 0.27.0 has installed the CLI, but its final
        # invalid Hermes version subcommand fails despite a valid --version.
        raise base.NonZeroAgentExitCodeError("unsupported version subcommand")

    async def exec_as_agent(self, environment, command, timeout_sec=None):
        assert "hermes pm repair" not in command
        assert "hermes --version" in command
        install_state["version_probes"] += 1
        if not install_state["installed"]:
            raise base.NonZeroAgentExitCodeError("Hermes not installed yet")
        return None

base = types.ModuleType("harbor.agents.installed.base")
base.NonZeroAgentExitCodeError = type("NonZeroAgentExitCodeError", (Exception,), {})
base.with_prompt_template = lambda function: function
sys.modules[base.__name__] = base

hermes = types.ModuleType("harbor.agents.installed.hermes")
hermes.Hermes = Hermes
hermes.HermesOptions = HermesOptions
sys.modules[hermes.__name__] = hermes

environment = types.ModuleType("harbor.environments.base")
environment.BaseEnvironment = type("BaseEnvironment", (), {})
sys.modules[environment.__name__] = environment

context = types.ModuleType("harbor.models.agent.context")
context.AgentContext = type("AgentContext", (), {})
sys.modules[context.__name__] = context

spec = importlib.util.spec_from_file_location("c07_harbor_adapter", sys.argv[1])
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

diagnostic_error = module._native_cbm_activation_error_message(
    "native CBM activation failed: phase=repository_index type=RuntimeError\nprivate stderr")
assert diagnostic_error == (
    "Pinned native CBM activation failed in trusted Hermes: "
    "phase=repository_index type=RuntimeError")
assert "private stderr" not in diagnostic_error
assert module._native_cbm_activation_error_message("private stderr") == (
    "Pinned native CBM activation failed in trusted Hermes")

# Build a separate CoordinationV1Api client from Harbor's task client
# configuration; the default Kubernetes SDK client is not initialized here.
source_configuration = object()
source_api_client = types.SimpleNamespace(configuration=source_configuration)
source_core_api = types.SimpleNamespace(api_client=source_api_client)
created_clients = []
class FixtureApiClient:
    def __init__(self, configuration):
        self.configuration = configuration
        created_clients.append(self)
class FixtureCoordinationApi:
    def __init__(self, api_client):
        self.api_client = api_client
fixture_kubernetes = types.ModuleType("kubernetes")
fixture_kubernetes.client = types.SimpleNamespace(
    ApiClient=FixtureApiClient, CoordinationV1Api=FixtureCoordinationApi)
previous_kubernetes = sys.modules.get("kubernetes")
openbao_env_names = (
    "ACE_HARBOR_OPENBAO_ADDR", "ACE_HARBOR_OPENBAO_ROLE",
    "ACE_HARBOR_TRUSTED_NAMESPACE",
)
previous_openbao_env = {name: os.environ.get(name) for name in openbao_env_names}
os.environ.update({
    "ACE_HARBOR_OPENBAO_ADDR": "http://127.0.0.1:8200",
    "ACE_HARBOR_OPENBAO_ROLE": "ace-harbor-hermes-oauth",
    "ACE_HARBOR_TRUSTED_NAMESPACE": "ace-harbor-trusted",
})
sys.modules["kubernetes"] = fixture_kubernetes
try:
    oauth_session = module.HermesCodexOAuth()._openbao_session(
        "01234567-89ab-cdef-0123-456789abcdef", source_core_api)
finally:
    for name, value in previous_openbao_env.items():
        if value is None:
            os.environ.pop(name, None)
        else:
            os.environ[name] = value
    if previous_kubernetes is None:
        del sys.modules["kubernetes"]
    else:
        sys.modules["kubernetes"] = previous_kubernetes
assert len(created_clients) == 1
assert created_clients[0] is not source_api_client
assert created_clients[0].configuration is source_configuration
assert oauth_session.lease.api.api_client is created_clients[0]

assert module.HermesCodexOAuth.capabilities.reasoning_effort is True, (
    "Harbor must recognize reasoning_effort as a supported Hermes option"
)
validate = module.HermesCodexOAuth._validate_bifrost_endpoint
configure = module.HermesCodexOAuth._provider_config
gateway_environment = module.HermesCodexOAuth._agent_gateway_environment
cbm_config = module.HermesCodexOAuth._native_cbm_config
key_client = module.OpenBaoClient("http://127.0.0.1:8200", "ace-harbor-hermes-oauth", "/unused/jwt")
key_reads = []
key_client._request = lambda method, path, token=None: (
    key_reads.append((method, path, token))
    or {"data": {"data": {"workspace-routing-key": "ab" * 32}}}
)
assert key_client.read_workspace_routing_key("fixture-token") == bytes.fromhex("ab" * 32)
assert key_reads == [("GET", "kv/data/ace/local/hermes-routing", "fixture-token")]
for malformed_key in ("", "ab", "AB" * 32, "zz" * 32):
    key_client._request = lambda *args, value=malformed_key, **kwargs: {
        "data": {"data": {"workspace-routing-key": value}}
    }
    try:
        key_client.read_workspace_routing_key("fixture-token")
    except module.OpenBaoError:
        pass
    else:
        raise AssertionError("malformed Bifrost workspace key was accepted")
assert cbm_config({"enabled": False}) is None
valid_cbm = {
    "enabled": True,
    "version": "0.13.0",
    "binary_sha256": "f" * 64,
    "project_name": "workspace-trpc",
    "workspace_root": "/workspace/trpc",
    "source_commit": "a" * 40,
    "representative_symbol": "initTRPC",
}
assert cbm_config(valid_cbm)["representative_symbol"] == "initTRPC"
for invalid_cbm in (
    {**valid_cbm, "representative_symbol": ""},
    {**valid_cbm, "workspace_root": "../workspace"},
    {**valid_cbm, "unexpected": True},
    {"enabled": False, "version": "0.13.0"},
):
    try:
        cbm_config(invalid_cbm)
    except ValueError:
        pass
    else:
        raise AssertionError("invalid native CBM treatment was accepted")

activation_spec = importlib.util.spec_from_file_location(
    "ace_harbor_native_cbm_activation", "scripts/activate_harbor_native_cbm.py")
activation_module = importlib.util.module_from_spec(activation_spec)
activation_spec.loader.exec_module(activation_module)
native_bootstrap = activation_module._load_native_bootstrap()
assert native_bootstrap.PINNED_LINUX_AMD64_SHA256 == "205dbc2f75f2b640e3cae1d7cf54b3056e07c5cd61e22ac9bc75c4b9d4b53962"
remote_root_fixture = "/__ace_remote_task__/trpc"
assert not Path(remote_root_fixture).exists()
assert native_bootstrap.canonical_workspace_root(remote_root_fixture, remote_workspace=True) == Path(remote_root_fixture)
remote_source_commit = "b" * 40
def proxy_snapshot(command, **kwargs):
    return types.SimpleNamespace(stdout=remote_root_fixture + "\n" + remote_source_commit + "\n")
with (
    patch.dict(os.environ, {"ACE_HARBOR_CBM_CLI_PROXY": "/fixture/proxy",
                            "ACE_HARBOR_CBM_PROXY_PYTHON": sys.executable}),
    patch.object(activation_module.subprocess, "run", side_effect=proxy_snapshot),
):
    assert activation_module._source_snapshot(Path(remote_root_fixture)) == remote_source_commit
for invalid_remote_root in ("relative/workspace", "/workspace/../outside", "/workspace//trpc"):
    try:
        native_bootstrap.canonical_workspace_root(invalid_remote_root, remote_workspace=True)
    except RuntimeError:
        pass
    else:
        raise AssertionError("noncanonical remote CBM workspace was accepted")
with tempfile.TemporaryDirectory() as native_storage_fixture:
    storage_root = Path(native_storage_fixture)
    profile, cache, runtime = (storage_root / name for name in ("hermes", "cache", "runtime"))
    for directory in (profile, cache, runtime):
        directory.mkdir(mode=0o700)
        directory.chmod(0o700)
    assert native_bootstrap.verify_native_storage(
        profile, remote_root_fixture, cache, runtime, remote_workspace=True
    ) == (profile, cache, runtime)
    try:
        native_bootstrap.verify_native_storage(
            profile, str(cache), cache, runtime, remote_workspace=True
        )
    except RuntimeError:
        pass
    else:
        raise AssertionError("remote workspace overlapping private cache was accepted")
refresh_calls = []
def proxy_index(command, **kwargs):
    refresh_calls.append((command, kwargs))
    return types.SimpleNamespace(stdout=json.dumps({"project": "remote-trpc", "status": "indexed"}))
with (
    patch.object(native_bootstrap, "refresh_connected_native", return_value=None),
    patch.object(native_bootstrap, "_proxy_binding", return_value=(sys.executable, "/fixture/proxy")),
    patch.object(native_bootstrap.subprocess, "run", side_effect=proxy_index),
):
    assert native_bootstrap.refresh_workspace(
        Path("/fixture/native"), remote_root_fixture, remote_root_fixture,
        host_only=True, remote_workspace=True
    ) == "remote-trpc"
assert refresh_calls[0][0] == [sys.executable, "/fixture/proxy", "cli", "--quiet", native_bootstrap.INDEX_TOOL]
assert refresh_calls[0][1]["cwd"] is None
launch_calls = []
fake_runpy = types.ModuleType("runpy")
fake_runpy.run_module = lambda *args, **kwargs: launch_calls.append((args, kwargs))
launch_bootstrap = types.SimpleNamespace(
    canonical_workspace_root=native_bootstrap.canonical_workspace_root,
    verify_binary=lambda value: Path(value),
    verify_native_storage=lambda *args, **kwargs: None,
    verify_native_profile_binding=lambda *args, **kwargs: None,
    bind_harbor_turn_freshness=lambda *args, **kwargs: launch_calls.append((args, kwargs)),
)
with tempfile.TemporaryDirectory() as launch_fixture:
    binary = Path(launch_fixture) / "cbm"
    binary.write_bytes(b"fixture")
    launch_env = {
        "ACE_HARBOR_CBM_CLI_PROXY": "/fixture/proxy",
        "CBM_ALLOWED_ROOT": remote_root_fixture,
        "CBM_CACHE_DIR": "/run/ace/cbm-cache",
        "CBM_RUNTIME_DIR": "/run/ace/cbm-run",
        "HERMES_HOME": "/run/ace/hermes",
        "HARBOR_INSTRUCTION": "inspect source",
    }
    with (
        patch.dict(os.environ, launch_env, clear=False),
        patch.object(activation_module, "_load_native_bootstrap", return_value=launch_bootstrap),
        patch.dict(sys.modules, {"runpy": fake_runpy}),
    ):
        activation_module.launch_bound_chat(str(binary), remote_root_fixture, "remote-trpc", ["--yolo", "chat"])
assert any(call[0] == ("hermes_cli.main",) for call in launch_calls)
# The task workspace lives in the Harbor task Pod; it is deliberately absent from the trusted Runner filesystem.
with tempfile.TemporaryDirectory() as activation_fixture:
    fixture = Path(activation_fixture)
    remote_root = "/__ace_remote_task__/trpc"
    assert not Path(remote_root).exists()
    binary = fixture / "codebase-memory-mcp"
    binary.write_bytes(b"pinned fixture")
    profile, cache, runtime = (fixture / name for name in ("hermes", "cache", "runtime"))
    profile.mkdir(mode=0o700)
    cache.mkdir(mode=0o700)
    runtime.mkdir(mode=0o700)
    skill = profile / "skills" / "codebase-memory" / "SKILL.md"
    skill.parent.mkdir(parents=True)
    skill.write_text("fixture skill")
    commit = "a" * 40
    project = "remote-trpc"
    args = types.SimpleNamespace(
        binary=str(binary), expected_binary_sha256=hashlib.sha256(binary.read_bytes()).hexdigest(),
        expected_version="0.13.0", project_name=project, source_commit=commit,
        representative_symbol="initTRPC", workspace_root=remote_root, profile=str(profile),
        cache=str(cache), runtime=str(runtime), receipt=str(fixture / "receipt.json"), resume=False,
    )
    storage_bindings = []
    def verify_remote_storage(p, root, c, r, **kwargs):
        storage_bindings.append((root, kwargs.get("remote_workspace")))
        return Path(p), Path(c), Path(r)
    bootstrap = types.SimpleNamespace(
        READ_TOOLS=native_bootstrap.READ_TOOLS,
        canonical_workspace_root=native_bootstrap.canonical_workspace_root,
        verify_binary=lambda value: Path(value),
        verify_native_storage=verify_remote_storage,
        verify_profile=lambda value: Path(value),
        install_original=lambda *args: None,
        configure_native_profile=lambda *args, **kwargs: native_bootstrap.READ_TOOLS,
        approve_original_hook=lambda *args: None,
    )
    def remote_cli(_binary, tool, _arguments, _environment):
        payloads = {
            "index_repository": {"project": project, "status": "indexed"},
            "index_status": {"project": project, "status": "ready", "root_path": remote_root,
                             "git": {"head_sha": commit}},
            "search_graph": {"cols": ["name"], "rows": [["initTRPC"]]},
        }
        return json.dumps(payloads[tool])
    with patch.dict(os.environ, {"ACE_HARBOR_CBM_CLI_PROXY": "/fixture/proxy",
                                 "ACE_HARBOR_CBM_PROXY_PYTHON": sys.executable}):
        with patch.object(activation_module, "_load_native_bootstrap", return_value=bootstrap), patch.object(activation_module, "_source_snapshot", return_value=commit), patch.object(activation_module, "_run_cli", side_effect=remote_cli):
            receipt = activation_module._activate(args)
    assert receipt["status"] == "READY"
    assert receipt["sourceCommit"] == commit
    assert storage_bindings == [(Path(remote_root), True)]
private_error = RuntimeError("private path detail")
private_error.__cause__ = FileNotFoundError("private path detail")
failure = activation_module._failure_diagnostic("repository_index", private_error)
assert failure == {
    "schemaVersion": 1,
    "status": "FAILED",
    "phase": "repository_index",
    "errorType": "RuntimeError",
    "causeType": "FileNotFoundError",
}
assert "private path detail" not in json.dumps(failure)
assert activation_module._failure_diagnostic(
    "workspace_source_sha", RuntimeError("private path detail"))["phase"] == "workspace_source_sha"
command_failure = activation_module.NativeCbmCliError(
    "index_repository", 23,
    "native index failed at /workspace/trpc; Authorization: Bearer secret-value",
    "/workspace/trpc",
)
command_diagnostic = activation_module._failure_diagnostic("repository_index", command_failure)
assert command_diagnostic["commandTool"] == "index_repository"
assert command_diagnostic["returnCode"] == 23
assert "native index failed" in command_diagnostic["stderrSummary"]
assert "/workspace/trpc" not in json.dumps(command_diagnostic)
assert "secret-value" not in json.dumps(command_diagnostic)
failed_cli = types.SimpleNamespace(
    returncode=23,
    stderr="native index failed at /workspace/trpc; Authorization: Bearer secret-value",
)
with patch.object(activation_module.subprocess, "run", return_value=failed_cli):
    try:
        activation_module._run_cli(
            Path("/fixture/codebase-memory-mcp"), "index_repository", {},
            {"CBM_ALLOWED_ROOT": "/workspace/trpc"},
        )
    except activation_module.NativeCbmCliError as error:
        assert error.return_code == 23
        assert error.tool == "index_repository"
        assert "/workspace/trpc" not in error.stderr_summary
        assert "secret-value" not in error.stderr_summary
    else:
        raise AssertionError("failed native CBM CLI response was not retained as typed diagnostic data")
with tempfile.TemporaryDirectory() as diagnostic_root:
    import stat
    from pathlib import Path
    diagnostic_path = Path(diagnostic_root) / "cbm-native-activation-failure.json"
    activation_module._write_failure_diagnostic(
        diagnostic_path, "repository_index", private_error)
    assert json.loads(diagnostic_path.read_text()) == failure
    assert stat.S_IMODE(diagnostic_path.stat().st_mode) == 0o600
with tempfile.TemporaryDirectory() as harbor_logs:
    harbor_diagnostic = Path(harbor_logs) / "cbm-native-activation-failure.json"
    argv = [
        "activate_harbor_native_cbm.py", "--binary", "/fixture/cbm",
        "--profile", "/fixture/profile", "--cache", "/fixture/cache",
        "--runtime", "/fixture/runtime", "--workspace-root", "/workspace/trpc",
        "--project-name", "remote-trpc", "--source-commit", "a" * 40,
        "--representative-symbol", "initTRPC", "--expected-version", "0.13.0",
        "--expected-binary-sha256", "f" * 64, "--failure-diagnostic", str(harbor_diagnostic),
    ]
    with patch.object(activation_module, "_activate", side_effect=command_failure), patch.object(sys, "argv", argv):
        try:
            activation_module.main()
        except SystemExit as error:
            assert error.code == 2
        else:
            raise AssertionError("failed activation did not exit nonzero")
    persisted = json.loads(harbor_diagnostic.read_text())
    assert persisted["commandTool"] == "index_repository"
    assert persisted["stderrSummary"] == command_diagnostic["stderrSummary"]
    assert "/workspace/trpc" not in json.dumps(persisted)
    assert "secret-value" not in json.dumps(persisted)
    assert stat.S_IMODE(harbor_diagnostic.stat().st_mode) == 0o600
grouped = {
    "cols": ["name", "label", "lines"],
    "groups": [{"qn_prefix": "packages.server", "rows": [["initTRPC", "Variable", "250-250"]]}],
}
assert activation_module._contains_symbol(grouped, "initTRPC")
assert not activation_module._contains_symbol(grouped, "TRPCError")
assert not activation_module._contains_symbol({"query": "initTRPC", "cols": ["name"], "rows": []}, "initTRPC")
singleton = {
    "qn_rule": 'qn = qn_prefix == "" ? name : qn_prefix + "." + name',
    "cols": ["name", "label", "lines"],
    "groups": [{"qn_prefix": "", "rows": [["workspace-trpc.packages.server.initTRPC.initTRPC", "Variable", "250-250"]]}],
}
assert activation_module._contains_symbol(singleton, "initTRPC")
assert not activation_module._contains_symbol(singleton, "TRPCError")
assert not activation_module._contains_symbol({"cols": ["name"], "rows": [["a.initTRPC"]]}, "initTRPC")
assert not activation_module._contains_symbol({"cols": ["name"], "groups": [{"qn_prefix": "", "rows": [["a.initTRPC"]]}]}, "initTRPC")
# The suffix exception is restricted to the documented empty-prefix group,
# including when the name column is not first in the native table.
assert not activation_module._contains_symbol({
    "qn_rule": singleton["qn_rule"], "cols": ["name"],
    "groups": [{"qn_prefix": "other", "rows": [["a.initTRPC"]]}],
}, "initTRPC")
assert activation_module._contains_symbol({
    "qn_rule": singleton["qn_rule"], "cols": ["label", "name"],
    "groups": [{"qn_prefix": "", "rows": [["Variable", "a.initTRPC"]]}],
}, "initTRPC")
assert not activation_module._contains_symbol({
    "qn_rule": singleton["qn_rule"], "cols": ["name"],
    "groups": [{"qn_prefix": "", "rows": [["a.notinitTRPC"], [], [None]]}],
}, "initTRPC")
# Harbor loads the existing signed workspace plugin and the exact source-bound task binding.
adapter_source = Path("scripts/harbor_hermes_codex_oauth.py").read_text()
assert "--failure-diagnostic" in adapter_source
assert "cbm-native-activation-failure.json" in adapter_source
assert "_stage_workspace_routing" in adapter_source
assert "read_workspace_routing_key" in adapter_source
assert "workspace_routing_key_for_identity" in adapter_source
assert "ACE_AGENT_GATEWAY_WORKSPACE_ID" in adapter_source
assert "ACE_AGENT_GATEWAY_WORKSPACE_ROOT" in adapter_source
routing_bootstrap = Path("scripts/bootstrap-harbor-oauth-local.sh").read_text()
assert 'path "kv/data/ace/local/hermes-routing" {' in routing_bootstrap
routing_policy = routing_bootstrap.split('path "kv/data/ace/local/hermes-routing" {', 1)[1].split("}", 1)[0]
assert 'capabilities = ["read"]' in routing_policy
runner_build = Path("scripts/build-harbor-runner-image.sh").read_text()
assert 'ace-workspace-routing/__init__.py' in runner_build
assert 'workspaceRoutingPluginSha256' in runner_build
flux_run = Path("infra/k8s/flux/clusters/local-k3s/kustomizations.yaml").read_text()
assert "name: ace-harbor-benchmark-runs" in flux_run
assert "name: ace-local-target" in flux_run

# Hermes setup now stays inside the trusted Runner. Task execution is the only
# operation crossing into the task Pod, and it is bound to the exact Pod UID.
adapter_source = Path("scripts/harbor_hermes_codex_oauth.py").read_text()
assert "_stage_hermes_auth" not in adapter_source
assert "_sync_hermes_auth" not in adapter_source
assert "ACE_HARBOR_TASK_POD_UID" in adapter_source
assert "OpenBaoOAuthStoreSession" in adapter_source
argv = module.HermesCodexOAuth._native_runtime_program("print(1)", ["argument with spaces"])
assert argv[:3] == ["/opt/hermes/bin/python", "-I", "-c"]
assert argv[-1] == "argument with spaces"

import shutil
import shlex
import subprocess
# Execute the actual staged-identity program with real files. A changed
# helper must fail before its payload is executed, not after activation.
with tempfile.TemporaryDirectory() as temporary:
    root = Path(temporary).resolve()
    helper = root / "activation.py"
    bootstrap = root / "bootstrap.py"
    binary = root / "binary"
    for path in (helper, bootstrap, binary):
        path.write_bytes(b"fixture")
    pins = {str(path): hashlib.sha256(path.read_bytes()).hexdigest()
            for path in (helper, bootstrap, binary)}
    program = module.HermesCodexOAuth._pinned_native_program(pins, "print('PAYLOAD_EXECUTED')")
    def invoke_guard():
        return subprocess.run([shutil.which("python3") or sys.executable, "-I", "-c", program],
                              capture_output=True, text=True)
    good = invoke_guard()
    assert good.returncode == 0 and good.stdout.strip() == "PAYLOAD_EXECUTED"
    for path in (helper, bootstrap, binary):
        path.write_bytes(b"stale")
        bad = invoke_guard()
        assert bad.returncode != 0 and "PAYLOAD_EXECUTED" not in bad.stdout
        assert "Staged native CBM runtime identity changed" in bad.stderr
        path.write_bytes(b"fixture")
    bootstrap.unlink()
    bootstrap.symlink_to(helper)
    bad = invoke_guard()
    assert bad.returncode != 0 and "PAYLOAD_EXECUTED" not in bad.stdout
    bootstrap.unlink()
    bad = invoke_guard()
    assert bad.returncode != 0 and "PAYLOAD_EXECUTED" not in bad.stdout

# Real Git state with an edited/removed representative symbol. Stub only the
# native CBM process boundary; the original checkout assertion runs unchanged.
import subprocess
from unittest.mock import patch
with tempfile.TemporaryDirectory() as temporary:
    root = Path(temporary).resolve()
    checkout = root / "repo"
    checkout.mkdir()
    def git(*args):
        return subprocess.check_output(["git", "-C", str(checkout), *args], text=True).strip()
    git("init", "-q")
    source_file = checkout / "fixture.py"
    source_file.write_text("def original_symbol(): pass\n")
    git("add", ".")
    git("-c", "user.name=ACE", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "base")
    initial_sha = git("rev-parse", "HEAD")
    source_file.write_text("def changed_symbol(): pass\n")
    git("add", ".")
    git("-c", "user.name=ACE", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "edit")
    source_file.write_text("def unsaved_symbol(): pass\n")
    try:
        activation_module._source_snapshot(checkout)
    except RuntimeError:
        assert activation_module._ACTIVATION_PHASE == "workspace_dirty_tracked"
    else:
        raise AssertionError("initial frozen activation accepted dirty source")
    untracked = checkout / "untracked.py"
    source_file.write_text("def changed_symbol(): pass\n")
    untracked.write_text("def new_symbol(): pass\n")
    try:
        activation_module._source_snapshot(checkout)
    except RuntimeError:
        assert activation_module._ACTIVATION_PHASE == "workspace_dirty_untracked"
    else:
        raise AssertionError("untracked source was accepted")
    source_file.write_text("def unsaved_symbol(): pass\n")
    try:
        activation_module._source_snapshot(checkout)
    except RuntimeError:
        assert activation_module._ACTIVATION_PHASE == "workspace_dirty_mixed"
    else:
        raise AssertionError("mixed dirty source was accepted")
    untracked.unlink()
    original_git_run = activation_module.subprocess.run
    activation_module.subprocess.run = lambda *args, **kwargs: (_ for _ in ()).throw(
        subprocess.CalledProcessError(128, args[0]))
    try:
        activation_module._source_snapshot(checkout)
    except RuntimeError:
        assert activation_module._ACTIVATION_PHASE == "git_command_failed"
    else:
        raise AssertionError("failed Git root lookup was accepted")
    finally:
        activation_module.subprocess.run = original_git_run
    activation_module.subprocess.run = lambda *args, **kwargs: (_ for _ in ()).throw(
        subprocess.CalledProcessError(
            128, args[0], stderr="fatal: detected dubious ownership in repository at '/private/path'"))
    try:
        activation_module._source_snapshot(checkout)
    except RuntimeError:
        assert activation_module._ACTIVATION_PHASE == "git_safe_directory_denied"
    else:
        raise AssertionError("unsafe Git ownership was accepted")
    finally:
        activation_module.subprocess.run = original_git_run
    expected_head = git("rev-parse", "HEAD")
    with patch.dict(os.environ, {"ACE_HARBOR_CBM_CLI_PROXY": str(root / "fixture-proxy")}), patch.object(
            activation_module.subprocess, "run",
            return_value=types.SimpleNamespace(stdout=f"{checkout}\n{expected_head}\n M fixture.py\n?? new.py\n")):
        try:
            activation_module._source_snapshot(checkout)
        except RuntimeError:
            assert activation_module._ACTIVATION_PHASE == "workspace_dirty_mixed"
        else:
            raise AssertionError("proxy accepted mixed dirty source")
    def require_scoped_git_trust(command, **kwargs):
        if isinstance(command, list) and command and command[0] == "git":
            if "safe.directory=" + str(checkout) not in command:
                raise subprocess.CalledProcessError(
                    128, command, stderr="fatal: detected dubious ownership")
            if kwargs.get("env", {}).get("GIT_OPTIONAL_LOCKS") != "0":
                raise AssertionError("frozen-source Git probe must be read-only")
        return original_git_run(command, **kwargs)
    activation_module.subprocess.run = require_scoped_git_trust
    try:
        assert activation_module._source_snapshot(checkout, require_clean=False) == expected_head
    finally:
        activation_module.subprocess.run = original_git_run
    binary = root / "cbm"
    binary.write_bytes(b"fixture")
    profile, cache, runtime = [root / name for name in ("profile", "cache", "runtime")]
    for directory in (profile, cache, runtime):
        directory.mkdir(mode=0o700)
    receipt_path = root / "receipt.json"
    initial_receipt = {"sourceCommit": initial_sha, "status": "READY"}
    receipt_bytes = json.dumps(initial_receipt).encode()
    receipt_path.write_bytes(receipt_bytes)
    args = types.SimpleNamespace(binary=str(binary), expected_binary_sha256=hashlib.sha256(b"fixture").hexdigest(),
        expected_version="0.13.0", project_name="fixture-repo", source_commit=initial_sha,
        representative_symbol="original_symbol", workspace_root=str(checkout), profile=str(profile),
        cache=str(cache), runtime=str(runtime), receipt=str(receipt_path), resume=True)
    refresh_calls = []
    def refresh(binary_path, allowed_root, cwd, *, environment, remote_workspace=False):
        refresh_calls.append((binary_path, allowed_root, cwd, environment["CBM_CACHE_DIR"]))
        return "fixture-repo"
    import copy
    native_id = native_bootstrap.NATIVE_ID
    storage = {"CBM_ALLOWED_ROOT": str(checkout), "CBM_CACHE_DIR": str(cache),
               "CBM_RUNTIME_DIR": str(runtime)}
    original_config = {
        "mcp_servers": {native_id: {
            "command": str(binary), "cwd": str(checkout), "env": storage,
            "sampling": {"enabled": False}, "elicitation": {"enabled": False},
            "tools": {"include": sorted(native_bootstrap.READ_TOOLS),
                      "resources": False, "prompts": False},
        }},
        "hooks": {"pre_llm_call": [{
            "id": native_id, "type": "command",
            "command": shlex.join([str(binary), "hook-augment", "--dialect", "hermes"]),
        }]},
    }
    effective = copy.deepcopy(original_config)
    config_module = types.ModuleType("hermes_cli.config")
    config_module.load_config_readonly = lambda: effective
    constants_module = types.ModuleType("hermes_constants")
    constants_module.get_hermes_home = lambda: profile
    skill = profile / "skills" / "codebase-memory" / "SKILL.md"
    skill.parent.mkdir(parents=True)
    skill.write_text("fixture skill")
    consent = {("pre_llm_call", original_config["hooks"]["pre_llm_call"][0]["command"])}
    hooks_module = types.ModuleType("agent.shell_hooks")
    hooks_module.allowlisted_pairs = lambda: consent
    agent_module = types.ModuleType("agent")
    agent_module.shell_hooks = hooks_module
    bootstrap = types.SimpleNamespace(canonical_workspace_root=native_bootstrap.canonical_workspace_root, verify_binary=lambda path: path,
        verify_profile=lambda path: path, refresh_workspace=refresh,
        verify_native_storage=native_bootstrap.verify_native_storage,
        verify_native_profile_binding=native_bootstrap.verify_native_profile_binding)
    with patch.dict(sys.modules, {"hermes_cli": types.ModuleType("hermes_cli"),
                                 "hermes_cli.config": config_module,
                                 "hermes_constants": constants_module,
                                 "agent": agent_module,
                                 "agent.shell_hooks": hooks_module}), patch.object(
            activation_module, "_load_native_bootstrap", return_value=bootstrap):
        assert activation_module._activate(args) == initial_receipt
        assert refresh_calls == [(binary, checkout, checkout, str(cache))]
        assert effective == original_config
        for change in ("missing server", "wrong cache", "missing hook", "disabled server",
                       "wrong server args", "wrong hook type", "missing skill",
                       "symlink skill", "revoked hook consent"):
            effective = copy.deepcopy(original_config)
            server = effective["mcp_servers"][native_id]
            if change == "missing server":
                effective["mcp_servers"].clear()
            elif change == "wrong cache":
                server["env"]["CBM_CACHE_DIR"] = str(root / "wrong-cache")
            elif change == "disabled server":
                server["enabled"] = False
            elif change == "wrong server args":
                server["args"] = ["--version"]
            elif change == "wrong hook type":
                effective["hooks"]["pre_llm_call"][0]["type"] = "invalid"
            elif change == "missing skill":
                skill.unlink()
            elif change == "symlink skill":
                skill.unlink()
                skill.symlink_to(source_file)
            elif change == "revoked hook consent":
                consent.clear()
            else:
                effective["hooks"]["pre_llm_call"].clear()
            try:
                activation_module._activate(args)
            except RuntimeError as error:
                assert "binding changed" in str(error), error
            else:
                raise AssertionError("resume accepted changed native binding: " + change)
            assert len(refresh_calls) == 1, "invalid profile refreshed the index"
            if change in ("missing skill", "symlink skill"):
                skill.unlink(missing_ok=True)
                skill.write_text("fixture skill")
            if change == "revoked hook consent":
                assert not consent, "resume silently re-approved the hook"
        effective = copy.deepcopy(original_config)
        # Keep the effective config exact while replacing the actual private
        # storage with an alias or changing permissions. No refresh or rewrite.
        def reject_storage():
            try:
                activation_module._activate(args)
            except RuntimeError as error:
                assert "storage binding changed" in str(error), error
            else:
                raise AssertionError("resume accepted unsafe actual storage")
            assert len(refresh_calls) == 1
            assert receipt_path.read_bytes() == receipt_bytes
        for directory in (profile, cache, runtime):
            directory.chmod(0o755)
            try:
                reject_storage()
            finally:
                directory.chmod(0o700)
            target = directory.with_name(directory.name + "-actual")
            directory.rename(target)
            directory.symlink_to(target, target_is_directory=True)
            try:
                reject_storage()
            finally:
                directory.unlink()
                target.rename(directory)
        inside = checkout / "cache"
        inside.mkdir(mode=0o700)
        nested = cache / "runtime"
        nested.mkdir(mode=0o700)
        for cache_path, runtime_path in ((inside, runtime), (cache, cache), (cache, nested)):
            args.cache, args.runtime = str(cache_path), str(runtime_path)
            reject_storage()
        args.cache, args.runtime = str(cache), str(runtime)
        inside.rmdir()
        nested.rmdir()
    assert refresh_calls == [(binary, checkout, checkout, str(cache))]
    assert receipt_path.read_bytes() == receipt_bytes
    assert source_file.read_text() == "def unsaved_symbol(): pass\n"
endpoint = "http://127.0.0.1:8080/chatgpt_passthrough/backend-api/codex"
for delegation in ({}, {"worktree_isolation": False, "max_children": 2}):
    base_config = {"delegation": delegation, "model": {
        "default": "openai-codex/gpt-6-luna", "context_length": 196000
    }}
    result = json.loads(configure(json.dumps(base_config), "high", False, endpoint))
    assert result["delegation"] == delegation
    assert result["model"]["provider"] == "openai-codex"
    assert result["model"]["base_url"] == endpoint
    assert result["model"]["context_length"] == 196000
    assert result["auxiliary"]["vision"] == {
        "provider": "openai-codex", "base_url": endpoint, "api_mode": "codex_responses",
    }
    assert "ace_harbor_task" in result["plugins"]["enabled"]
    assert "ace_harbor_task" not in result["plugins"].get("disabled", [])
    assert result["terminal"] == {"backend": "ace_harbor_task", "cwd": "/workspace"}
    assert result["agent"]["environment_hint"] == (
        'Bound task workspace: "/workspace". Use this directory or its descendants for '
        'repository searches and terminal workdir; do not start repository searches at filesystem root (/).'
    )
    # No historical ACE threshold or pruning overrides in either arm.
    assert result["compression"] == {
        "codex_responses_native": False,
        "codex_app_server_auto": "off",
    }
assert gateway_environment(endpoint) == {"ACE_AGENT_GATEWAY_BASE_URL": endpoint}
for delegation in ({"worktree_isolation": True}, {"worktree_isolation": "false"}, "invalid"):
    try:
        configure(json.dumps({"delegation": delegation, "model": {"default": "openai-codex/gpt-6-luna"}}), "high", False, endpoint)
    except ValueError:
        pass
    else:
        raise AssertionError("unsupported delegation workspace configuration was accepted")
# Harbor's trusted Runner keeps Hermes and OAuth state on its own tmpfs.
# Model-authored terminal commands must target only the workspace-bound task pod.
configured = json.loads(configure(json.dumps({
    "terminal": {"backend": "local", "cwd": "/unsafe"},
    "plugins": {"enabled": ["fixture"], "disabled": ["ace_harbor_task"]},
}), "high", False, endpoint, "/workspace/trpc"))
assert configured["terminal"] == {"backend": "ace_harbor_task", "cwd": "/workspace/trpc"}
assert 'Bound task workspace: "/workspace/trpc".' in configured["agent"]["environment_hint"]
# Tool Search and unrelated incoming profile hints cannot change task-root identity.
for mode in ("off", "eager-core-manifest"):
    alternate = json.loads(configure(json.dumps({
        "agent": {"environment_hint": "stale host hint", "max_turns": 17},
    }), "high", False, endpoint, "/workspace/trpc", tool_search_mode=mode))
    assert alternate["agent"]["environment_hint"] == configured["agent"]["environment_hint"]
    assert alternate["agent"]["max_turns"] == 17
    assert alternate["terminal"]["cwd"] == "/workspace/trpc"
assert module.HermesCodexOAuth()._runtime_environment({
    "HERMES_ENVIRONMENT_HINT": "unrelated host cwd"
}).get("HERMES_ENVIRONMENT_HINT") is None
assert set(configured["plugins"]["enabled"]) == {"ace_harbor_task", "ace-workspace-routing", "fixture"}
assert configured["plugins"]["disabled"] == []
assert "ace-workspace-routing" in configured["plugins"]["enabled"]
for bad in ({"enabled": "ace_harbor_task"}, {"disabled": "ace_harbor_task"}):
    try:
        configure(json.dumps({"plugins": bad}), "high", False, endpoint)
    except ValueError:
        pass
    else:
        raise AssertionError("invalid trusted Runner plugin configuration was accepted")

pin = hashlib.sha256(endpoint.encode()).hexdigest()
assert validate(endpoint, pin) == endpoint
runner_env = {
    "ACE_AGENT_GATEWAY_BASE_URL": endpoint,
    "ACE_AGENT_GATEWAY_ALLOWED_HOSTS": "127.0.0.1",
    "ACE_AGENT_GATEWAY_WORKSPACE_ID": "ace-local-workspace-v2",
    "ACE_AGENT_GATEWAY_WORKSPACE_ROOT": "/home/fixture/Hybrid-RAG",
    "ACE_HARBOR_OPENBAO_ADDR": "http://127.0.0.1:8200",
    "ACE_HARBOR_OPENBAO_ROLE": "ace-harbor-hermes-oauth",
    "ACE_HARBOR_TRUSTED_NAMESPACE": "ace-harbor-trusted",
}
module.HermesCodexOAuth.preflight({"bifrost_endpoint_sha256": pin}, runner_env)
stale_environment = {**runner_env, "HERMES_CODEX_BASE_URL": "https://chatgpt.com/backend-api/codex"}
child_environment = module.HermesCodexOAuth()._runtime_environment(stale_environment)
assert "HERMES_CODEX_BASE_URL" not in child_environment
assert module.HermesCodexOAuth._agent_gateway_environment(endpoint) == {
    "ACE_AGENT_GATEWAY_BASE_URL": endpoint,
}
gateway_env = dict(runner_env)
module.HermesCodexOAuth.preflight({"bifrost_endpoint_sha256": pin}, gateway_env)
for bad_endpoint, bad_pin in (
    ("https://chatgpt.com/chatgpt_passthrough/backend-api/codex", hashlib.sha256(b"https://chatgpt.com/chatgpt_passthrough/backend-api/codex").hexdigest()),
    ("https://api.anthropic.com/v1", hashlib.sha256(b"https://api.anthropic.com/v1").hexdigest()),
    (endpoint, "f" * 64),
    ("http://127.0.0.1:8080/v1", hashlib.sha256(b"http://127.0.0.1:8080/v1").hexdigest()),
    ("http://127.0.0.1:8080/chatgpt_passthrough", hashlib.sha256(b"http://127.0.0.1:8080/chatgpt_passthrough").hexdigest()),
    (endpoint + "/responses", hashlib.sha256((endpoint + "/responses").encode()).hexdigest()),
    (endpoint + "?", hashlib.sha256((endpoint + "?").encode()).hexdigest()),
    (endpoint + "#", hashlib.sha256((endpoint + "#").encode()).hexdigest()),
    (endpoint.replace(":8080", ":99999"), hashlib.sha256(endpoint.replace(":8080", ":99999").encode()).hexdigest()),
    (endpoint.replace("/chatgpt_passthrough", "/ignored/../chatgpt_passthrough"), hashlib.sha256(endpoint.replace("/chatgpt_passthrough", "/ignored/../chatgpt_passthrough").encode()).hexdigest()),
    (None, pin),
):
    try:
        validate(bad_endpoint, bad_pin)
    except ValueError:
        continue
    raise AssertionError("invalid or direct provider endpoint was accepted")
trailing_dot_endpoint = "https://api.openai.com./chatgpt_passthrough/backend-api/codex"
try:
    validate(trailing_dot_endpoint, hashlib.sha256(trailing_dot_endpoint.encode()).hexdigest(), "api.openai.com.")
except ValueError:
    pass
else:
    raise AssertionError("a trailing-dot direct provider host bypassed the denylist")

# Runtime identity is checked from the trusted Hermes interpreter.
async def exercise_pinned_install():
    runner = module.HermesCodexOAuth(version="v0.22.4")
    runner.verify_runner_image = lambda: None
    expected = "9527545eb284651cfa73297a1893a90a905c0d7c"
    info = {"base_version": "unknown", "distance": None, "commit": expected, "dirty": False}
    def fake_run(*args, **kwargs):
        return types.SimpleNamespace(stdout=json.dumps(info), returncode=0)
    with patch.object(module.subprocess, "run", side_effect=fake_run):
        assert await runner._requested_runtime_is_installed(None)
        await runner.install(None)
        info["commit"] = "198254d3738e89e5c5213da888f9965bb15b8d7e"
        assert not await runner._requested_runtime_is_installed(None)
        info["commit"] = "a" * 40
        assert not await runner._requested_runtime_is_installed(None)
        info["commit"] = expected
        info["dirty"] = True
        assert not await runner._requested_runtime_is_installed(None)
        info["dirty"] = False
        info["commit"] = "a" * 40
        runner._resume = True
        runner.model_name = "openai-codex/gpt-6-luna"
        runner.options = types.SimpleNamespace(cbm_native=None, ace_context_enabled=False,
            bifrost_endpoint_sha256="f" * 64, ace_workspace_root="/workspace",
            ace_evidence_source_commit="", ace_evidence_source_manifest_sha256="",
            reasoning_effort="high", max_turns=None, toolsets=None, tool_search_mode="off")
        runner._extra_env = {"ACE_AGENT_GATEWAY_BASE_URL": "https://bifrost.local/chatgpt_passthrough/backend-api/codex", "ACE_AGENT_GATEWAY_ALLOWED_HOSTS": "bifrost.local"}
        with tempfile.TemporaryDirectory() as logs_dir:
            runner.logs_dir = Path(logs_dir)
            paths = [runner.logs_dir / name for name in (
                "hermes-session.jsonl", "hermes-main-usage.json",
                "hermes-auxiliary-usage.json", "trajectory.json")]
            for path in paths:
                path.write_text("stale")
            runner._native_session_id = "previous"
            runner._last_hermes_stderr = "session_id: previous"
            try:
                await runner.run("fixture task", None, None)
            except RuntimeError as error:
                assert "runtime is not installed" in str(error), error
            else:
                raise AssertionError("resume accepted a mismatched pinned runtime")
            assert runner._last_hermes_stderr == ""
            assert runner._native_session_id == "previous"
            assert not any(path.exists() for path in paths)
asyncio.run(exercise_pinned_install())

# The isolated Hermes profile must use the native credential-pool route so its
# effective Responses endpoint can come from the pinned model config without a
# provider-specific endpoint environment override.
with tempfile.TemporaryDirectory() as auth_directory:
    auth_path = Path(auth_directory) / "auth.json"
    initial_store = {
        "active_provider": "openai-codex",
        "providers": {"openai-codex": {"auth_mode": "chatgpt", "tokens": {
            "access_token": "fixture-access", "refresh_token": "fixture-refresh",
        }}},
    }
    auth_path.write_text(json.dumps(initial_store), encoding="utf-8")
    os.chmod(auth_path, 0o600)
    oauth = types.SimpleNamespace(initial_auth=auth_path.read_bytes())
    module.HermesCodexOAuth._stage_gateway_credentials(auth_path, oauth, endpoint)
    staged_store = json.loads(auth_path.read_text(encoding="utf-8"))
    rows = staged_store["credential_pool"]["openai-codex"]
    assert "openai-codex" not in staged_store.get("providers", {})
    assert len(rows) == 1 and rows[0]["auth_type"] == "oauth"
    assert rows[0]["access_token"] == "fixture-access"
    assert rows[0]["refresh_token"] == "fixture-refresh"
    assert rows[0]["base_url"] == endpoint
    assert oauth.initial_auth == auth_path.read_bytes()

    # A stale incomplete singleton may coexist with a valid upstream pool row.
    # The route adapter must discard only the unusable singleton and keep the pool.
    initial_store = {
        "providers": {"openai-codex": {"auth_mode": "chatgpt", "tokens": {
            "access_token": "", "refresh_token": "fixture-stale-refresh",
        }}},
        "credential_pool": {"openai-codex": [{
            "id": "fixture-pool", "label": "fixture", "auth_type": "oauth",
            "priority": 0, "source": "manual:device_code",
            "access_token": "fixture-pool-access", "refresh_token": "fixture-pool-refresh",
            "base_url": "https://chatgpt.com/backend-api/codex",
        }]},
    }
    auth_path.write_text(json.dumps(initial_store), encoding="utf-8")
    os.chmod(auth_path, 0o600)
    oauth.initial_auth = auth_path.read_bytes()
    module.HermesCodexOAuth._stage_gateway_credentials(auth_path, oauth, endpoint)
    staged_store = json.loads(auth_path.read_text(encoding="utf-8"))
    rows = staged_store["credential_pool"]["openai-codex"]
    assert "openai-codex" not in staged_store.get("providers", {})
    assert len(rows) == 1 and rows[0]["access_token"] == "fixture-pool-access"
    assert rows[0]["base_url"] == endpoint

# Execute the actual read-only route verification program with deterministic
# native API boundary doubles. Credential resolution is read-only here; the
# exact provider route and credentials are established by the live Harbor run.
async def exercise_native_gateway_guard():
    import os
    import copy
    import io
    from contextlib import redirect_stdout, redirect_stderr
    class FixtureAuthError(RuntimeError):
        pass
    runner = module.HermesCodexOAuth()
    runner._runtime_environment = lambda extra=None: dict(extra or {})
    expected_config = {"auth": {"adopt_external_logins": False}, "model": {"provider": "openai-codex", "base_url": endpoint},
                       "compression": {"codex_responses_native": False, "codex_app_server_auto": "off"},
                       "plugins": {"enabled": ["ace_harbor_task", "ace-workspace-routing"]},
                       "auxiliary": {"vision": {"provider": "openai-codex", "base_url": endpoint,
                                                "api_mode": "codex_responses"}}}
    effective = copy.deepcopy(expected_config)
    profile_env = {}
    routing_tmp = tempfile.TemporaryDirectory()
    hermes_home = Path(routing_tmp.name) / "hermes"
    routing_plugin = hermes_home / "plugins/ace-workspace-routing"
    task_plugin = hermes_home / "plugins/ace_harbor_task"
    routing_plugin.mkdir(parents=True)
    task_plugin.mkdir(parents=True)
    # Native API doubles intentionally have no installed Hermes source tree.
    # Exercise the staged verifier boundary; exact blob checks use the real
    # native source in the separate routing and Runner tests.
    source_root = Path(routing_tmp.name) / "native-source"
    source_root.mkdir()
    (routing_plugin / "__init__.py").write_text(
        "from pathlib import Path\n"
        "def verify_source(root, *, harbor):\n"
        "    assert harbor is True and root == Path(" + repr(str(source_root)) + ")\n"
        "    return root\n", encoding="utf-8")
    key_path = hermes_home / "gateway-workspace-key"
    key_path.write_text("a" * 64, encoding="ascii")
    os.chmod(key_path, 0o600)
    (routing_plugin / "binding.json").write_text(json.dumps({
        "root": "/workspace", "endpoint": endpoint, "routingKeyFile": str(key_path),
    }), encoding="utf-8")
    (task_plugin / "task-binding.json").write_text(json.dumps({
        "hostRoot": "/workspace", "remoteRoot": "/workspace/trpc",
        "sourceCommit": "a" * 40, "sourceTree": "b" * 40,
        "taskPodUid": "01234567-89ab-cdef-0123-456789abcdef",
    }), encoding="utf-8")
    (hermes_home / "auth.json").write_text(json.dumps({"credential_pool": {
        "openai-codex": [{"id": "fixture", "label": "fixture", "auth_type": "oauth",
            "priority": 0, "source": "manual:device_code", "access_token": "fixture-access",
            "refresh_token": "fixture-refresh", "base_url": endpoint}],
    }}), encoding="utf-8")
    os.chmod(hermes_home / "auth.json", 0o600)
    native_route = endpoint
    native_override = ""
    vision_route = ("openai-codex", None, endpoint, None, "codex_responses")
    def stub(name, **values):
        target = types.ModuleType(name)
        target.__dict__.update(values)
        return target
    agent_package = stub("agent")
    agent_package.__path__ = []
    hermes_package = stub("hermes_cli")
    hermes_package.__path__ = []
    modules = {
        "agent": agent_package,
        "agent.conversation_loop": stub("agent.conversation_loop",
            __file__=str(source_root / "agent/conversation_loop.py")),
        "agent.auxiliary_client": stub("agent.auxiliary_client", _codex_base_url_override=lambda: native_override,
                                       _resolve_task_provider_model=lambda task: vision_route),
        "hermes_cli": hermes_package,
        "hermes_cli.auth_constants": stub("hermes_cli.auth_constants", AuthError=FixtureAuthError, CODEX_RATE_LIMITED_CODE="fixture-rate-limited"),
        "hermes_cli.auth_codex": stub("hermes_cli.auth_codex",
            _codex_pool_route_base_url=lambda base: native_route,
            _codex_usage_probe_url=lambda base: base.removesuffix("/codex") + "/wham/usage",
            resolve_codex_runtime_credentials=lambda **kwargs: {
                "provider": "openai-codex", "base_url": native_route, "api_key": "fixture",
            }),
        "hermes_cli.config": stub("hermes_cli.config", load_config_readonly=lambda: effective,
                                  load_env=lambda: profile_env),
        "hermes_cli.fallback_config": stub("hermes_cli.fallback_config", get_fallback_chain=lambda cfg: cfg.get("fallback_providers", [])),
        "hermes_cli.runtime_provider": stub("hermes_cli.runtime_provider",
            _pool_entry_mode_and_url=lambda *args: ("codex_responses", native_route)),
    }
    def run_local(command, **kwargs):
        assert command[:3] == ["/opt/hermes/bin/python", "-I", "-c"]
        stdout, stderr = io.StringIO(), io.StringIO()
        code = 0
        with patch.dict(sys.modules, modules), patch.dict(os.environ, kwargs["env"]), redirect_stdout(stdout), redirect_stderr(stderr):
            try:
                exec(command[3], {})
            except SystemExit as error:
                code = error.code
        return types.SimpleNamespace(returncode=code, stdout=stdout.getvalue(), stderr=stderr.getvalue())
    env = {**gateway_environment(endpoint), "HERMES_HOME": str(hermes_home),
           "ACE_HARBOR_TASK_WORKSPACE_ROOT": "/workspace/trpc",
           "ACE_HARBOR_TASK_POD_UID": "01234567-89ab-cdef-0123-456789abcdef"}
    with patch.object(module.subprocess, "run", side_effect=run_local):
        await runner._verify_native_gateway_profile(env)
    staged = routing_plugin / "__init__.py"
    approved_source = staged.read_text(encoding="utf-8")
    try:
        staged.write_text("def verify_source(*args, **kwargs):\n"
                          "    raise RuntimeError('invalid fixture source')\n", encoding="utf-8")
        with patch.object(module.subprocess, "run", side_effect=run_local):
            try:
                await runner._verify_native_gateway_profile(env, recover_quota=True)
            except RuntimeError as error:
                assert str(error) == "Hermes native Bifrost route verification failed: workspace-source"
            else:
                raise AssertionError("Invalid workspace source accepted")
    finally:
        staged.write_text(approved_source, encoding="utf-8")
    for drift in ("model endpoint", "profile override", "native override", "native route", "fallback", "auxiliary",
                  "vision auto", "vision missing", "vision no endpoint", "vision native route",
                  "auxiliary key env", "auxiliary api mode"):
        effective = copy.deepcopy(expected_config)
        profile_env = {}
        native_route = endpoint
        native_override = ""
        vision_route = ("openai-codex", None, endpoint, None, "codex_responses")
        if drift == "model endpoint":
            effective["model"]["base_url"] = "https://chatgpt.com/backend-api/codex"
        elif drift == "profile override":
            profile_env["HERMES_CODEX_BASE_URL"] = endpoint
        elif drift == "native override":
            native_override = endpoint
        elif drift == "native route":
            native_route = "https://chatgpt.com/backend-api/codex"
        elif drift == "fallback":
            effective["fallback_providers"] = [{"provider": "openrouter", "model": "fixture"}]
        elif drift == "auxiliary":
            effective["auxiliary"]["compression"] = {"provider": "openrouter"}
        elif drift == "vision auto":
            effective["auxiliary"]["vision"]["provider"] = "auto"
        elif drift == "vision missing":
            del effective["auxiliary"]["vision"]
        elif drift == "vision no endpoint":
            del effective["auxiliary"]["vision"]["base_url"]
        elif drift == "vision native route":
            vision_route = ("custom", None, endpoint, None, "chat_completions")
        elif drift == "auxiliary key env":
            effective["auxiliary"]["compression"] = {"provider": "auto", "key_env": "OTHER_API_KEY"}
        elif drift == "auxiliary api mode":
            effective["auxiliary"]["compression"] = {"provider": "auto", "api_mode": "chat_completions"}
        try:
            with patch.object(module.subprocess, "run", side_effect=run_local):
                await runner._verify_native_gateway_profile(env)
        except RuntimeError:
            pass
        else:
            raise AssertionError("Gateway drift accepted: " + drift)
    # The subprocess can fail with arbitrary native diagnostics. Only
    # reviewed phase names may cross into the retained Harbor exception.
    for returncode, stdout, phase in (
        (1, "ACE_NATIVE_PROFILE_RESULT=native-route\n", "native-route"),
        (1, "ACE_NATIVE_PROFILE_RESULT=oauth-native-cooldown-unverified\n", "oauth-native-cooldown-unverified"),
        (1, "ACE_NATIVE_PROFILE_RESULT=oauth-rate-limited\n", "diagnostic-unavailable"),
        (1, "ACE_NATIVE_PROFILE_RESULT=oauth-rate-limited; retry-after-seconds=3599\n", "diagnostic-unavailable"),
        (1, "ACE_NATIVE_PROFILE_RESULT=oauth-native-cooldown-unverified; retry-after-seconds=3599\n", "diagnostic-unavailable"),
        (1, "ACE_NATIVE_PROFILE_RESULT=oauth-rate-limited; retry-after-seconds=private fixture diagnostic\n", "diagnostic-unavailable"),
        (1, "ACE_NATIVE_PROFILE_RESULT=oauth-rate-limited; retry-after-seconds=12345678901\n", "diagnostic-unavailable"),
        (1, "ACE_NATIVE_PROFILE_RESULT=oauth-unavailable; retry-after-seconds=1\n", "diagnostic-unavailable"),
        (0, "ACE_NATIVE_PROFILE_RESULT=oauth-rate-limited; retry-after-seconds=1\n", "diagnostic-unavailable"),
        (1, "ACE_NATIVE_PROFILE_RESULT=private fixture diagnostic\n", "diagnostic-unavailable"),
        (1, "ACE_NATIVE_PROFILE_RESULT=native-route\nACE_NATIVE_PROFILE_RESULT=oauth-rate-limited\n", "diagnostic-unavailable"),
        (0, "", "diagnostic-unavailable"),
        (1, "ACE_NATIVE_PROFILE_RESULT=ok\n", "diagnostic-unavailable"),
    ):
        failure = types.SimpleNamespace(returncode=returncode, stdout=stdout, stderr="private fixture diagnostic")
        with patch.object(module.subprocess, "run", return_value=failure):
            try:
                await runner._verify_native_gateway_profile(env)
            except RuntimeError as error:
                assert str(error) == "Hermes native Bifrost route verification failed: " + phase
            else:
                raise AssertionError("Native subprocess failure was accepted")
    routing_tmp.cleanup()
asyncio.run(exercise_native_gateway_guard())

# Materialize the exact tmpfs workspace key and source binding without contacting OpenBao.
with tempfile.TemporaryDirectory() as routing_directory:
    profile = Path(routing_directory) / "hermes"
    (profile / "plugins/ace-workspace-routing").mkdir(parents=True)
    (profile / "plugins/ace_harbor_task").mkdir(parents=True)
    manifest_path = Path(routing_directory) / "run-manifest.json"
    manifest_path.write_text(json.dumps({
        "taskSourceRevision": "a" * 40, "taskSourceTree": "b" * 40,
    }), encoding="utf-8")
    runner = module.HermesCodexOAuth()
    runner._extra_env = {
        "ACE_AGENT_GATEWAY_WORKSPACE_ID": "ace-local-workspace-v2",
        "ACE_AGENT_GATEWAY_WORKSPACE_ROOT": "/home/fixture/Hybrid-RAG",
    }
    source_key = bytes(range(32))
    oauth_fixture = types.SimpleNamespace(
        token="fixture-token",
        client=types.SimpleNamespace(read_workspace_routing_key=lambda token: source_key),
    )
    task_identity = {"uid": "01234567-89ab-cdef-0123-456789abcdef"}
    runner._stage_workspace_routing(
        endpoint, oauth_fixture, task_identity, "/workspace/trpc",
        profile_home=profile, run_manifest_path=manifest_path,
    )
    route_binding = json.loads((profile / "plugins/ace-workspace-routing/binding.json").read_text())
    route_key_path = Path(route_binding["routingKeyFile"])
    assert route_binding == {
        "root": "/workspace", "endpoint": endpoint, "routingKeyFile": str(route_key_path),
    }
    routing_spec = importlib.util.spec_from_file_location(
        "ace_workspace_routing_expected", "integrations/hermes/ace-workspace-routing/__init__.py")
    routing_module = importlib.util.module_from_spec(routing_spec)
    routing_spec.loader.exec_module(routing_module)
    expected_key = routing_module.workspace_routing_key_for_identity(
        source_key, "ace-local-workspace-v2", "/home/fixture/Hybrid-RAG")
    assert route_key_path.read_text() == expected_key.hex()
    assert route_key_path.stat().st_mode & 0o777 == 0o600
    task_binding = json.loads((profile / "plugins/ace_harbor_task/task-binding.json").read_text())
    assert task_binding == {
        "hostRoot": "/workspace", "remoteRoot": "/workspace/trpc",
        "sourceCommit": "a" * 40, "sourceTree": "b" * 40,
        "taskPodUid": task_identity["uid"],
    }
    projected_root = Path(routing_directory) / "input"
    projected_data = projected_root / "..2026_12_09"
    projected_data.mkdir(parents=True)
    (projected_data / "run-manifest.json").write_text(json.dumps({
        "taskSourceRevision": "a" * 40, "taskSourceTree": "b" * 40,
    }), encoding="utf-8")
    (projected_root / "..data").symlink_to(projected_data.name)
    projected_manifest = projected_root / "run-manifest.json"
    projected_manifest.symlink_to("..data/run-manifest.json")
    runner._stage_workspace_routing(
        endpoint, oauth_fixture, task_identity, "/workspace/trpc",
        profile_home=profile, run_manifest_path=projected_manifest,
    )
    external_manifest = Path(routing_directory) / "external-run-manifest.json"
    external_manifest.write_text(json.dumps({
        "taskSourceRevision": "a" * 40, "taskSourceTree": "b" * 40,
    }), encoding="utf-8")
    external_alias = projected_root / "external-run-manifest.json"
    external_alias.symlink_to(external_manifest)
    try:
        runner._stage_workspace_routing(
            endpoint, oauth_fixture, task_identity, "/workspace/trpc",
            profile_home=profile, run_manifest_path=external_alias,
        )
    except RuntimeError as error:
        assert "identity is unavailable" in str(error)
    else:
        raise AssertionError("run manifest symlink escaped its ConfigMap mount")
    runner._cleanup_workspace_routing(profile)
    assert not route_key_path.exists()

# Exercise the trusted Runner lifecycle without credentials, provider calls or a task pod.
async def exercise_run(failure, arm=None, resume=False, tool_search_mode="eager-core-manifest"):
    runner = module.HermesCodexOAuth()
    runner.logs_dir = Path("/tmp/fixture-logs")
    runner.verify_runner_image = lambda: None
    async def installed(environment): return True
    runner._requested_runtime_is_installed = installed
    runner._resume = resume
    runner._native_session_id = None if failure == "missing-resume-id" else "fixture-native-session"
    if failure == "missing-resume-id":
        runner._version_was_pinned = True
    runner.model_name = "openai-codex/test-model"
    runner.options = types.SimpleNamespace(
        ace_context_enabled=False, bifrost_endpoint_sha256=pin,
        max_turns=1, reasoning_effort="high", toolsets=None,
        context_length=500000, compression_threshold_tokens=40000,
        tool_search_mode=tool_search_mode,
        ace_workspace_root="/workspace", ace_evidence_source_commit="",
        ace_evidence_source_manifest_sha256="", cbm_native=arm,
    )
    runner._extra_env = {
        "ACE_AGENT_GATEWAY_BASE_URL": endpoint,
        "ACE_AGENT_GATEWAY_ALLOWED_HOSTS": "127.0.0.1",
    }
    runner._build_config_yaml = lambda *args: "{}"

    events = []
    runner._task_identity = lambda environment: None
    task_api = object()
    async def task_identity(environment):
        events.append("identity")
        return {"namespace": "ace-harbor-task-fixture", "pod": "harbor-task-fixture", "uid": "01234567-89ab-cdef-0123-456789abcdef", "api": task_api}
    runner._task_identity = task_identity
    def prepare(config, *, resume):
        profile = module.yaml.safe_load(config)
        search = profile["tools"]["tool_search"]
        cbm_enabled = bool(arm and arm.get("enabled"))
        disabled_search = tool_search_mode == "off" or (tool_search_mode in ("cbm-primary", "graph-primary", "bounded-primary") and not cbm_enabled)
        assert search["enabled"] == ("off" if disabled_search else "on")
        if tool_search_mode in ("cbm-primary", "graph-primary", "bounded-primary") and cbm_enabled:
            if tool_search_mode == "bounded-primary":
                assert search["eager"] == ["mcp__codebase_memory_mcp__search_graph", "read_file", "terminal", "skills_list"]
                assert search["defer"] == ["patch", "process_manage", "write_file", "skill_view", "search_files"]
            elif tool_search_mode == "graph-primary":
                assert search["eager"] == ["mcp__codebase_memory_mcp__get_code_snippet", "mcp__codebase_memory_mcp__search_graph", "read_file", "skills_list"]
                assert search["defer"] == ["patch", "process_manage", "write_file", "skill_view", "terminal", "search_files"]
            else:
                assert search["eager"] == ["mcp__codebase_memory_mcp__get_code_snippet", "terminal", "read_file", "search_files", "skills_list"]
                assert search["defer"] == ["patch", "process_manage", "write_file", "skill_view"]
            assert search["listing_max_tokens"] == 400
            assert profile["skills"]["auto_load"] == (["ace-cbm-routing"] if tool_search_mode == "bounded-primary" else ["codebase-memory"])
            assert profile["skills"]["project_discovery"] is False
            assert profile["skills"]["external_dirs"] == []
            assert profile["skills"]["inline_shell"] is False
        if tool_search_mode == "eager-core-manifest":
            assert search["defer"] == [] and search["listing"] == "auto"
        events.append("profile")
        if failure == "profile": raise RuntimeError("profile setup failed")
        return Path("/run/ace/hermes")
    runner._prepare_trusted_profile = prepare
    async def activate(task, env):
        if arm and arm.get("enabled"): events.append("activate")
    runner._activate_native_cbm = activate
    def stage_routing(endpoint, oauth, task, workspace_root, **options):
        events.append("workspace-routing")
        if failure == "workspace-routing": raise RuntimeError("routing binding failed")
    runner._stage_workspace_routing = stage_routing
    def stage_gateway_credentials(path, oauth, endpoint):
        assert str(path) == "/run/ace/hermes/auth.json"
        assert endpoint == globals()["endpoint"]
        events.append("gateway-credentials")
    runner._stage_gateway_credentials = stage_gateway_credentials
    runner._cleanup_workspace_routing = lambda: events.append("routing-cleanup")
    async def verify(env, *, recover_quota=False):
        assert recover_quota is True
        events.append("route")
        if failure == "route": raise RuntimeError("route drift")
    runner._verify_native_gateway_profile = verify
    class OAuth:
        def __init__(self):
            self.lease = types.SimpleNamespace(lost=asyncio.Event())
        async def __aenter__(self):
            events.append("oauth-enter")
            return self
        async def __aexit__(self, *_):
            events.append("oauth-exit")
        def assert_healthy(self): events.append("oauth-healthy")
        async def enable_parallel(self):
            events.append("oauth-release-before-run")
            return "fixture-shared-pool"

    def openbao_session(uid, api):
        assert uid == "01234567-89ab-cdef-0123-456789abcdef"
        assert api is task_api, "OAuth Lease must use the Harbor task environment authenticated client"
        return OAuth()
    runner._openbao_session = openbao_session
    async def run_hermes(args, env, oauth):
        assert env["ACE_HARBOR_SHARED_OAUTH_ID"] == "fixture-shared-pool"
        cbm_enabled = bool(arm and arm.get("enabled"))
        lazy = cbm_enabled and tool_search_mode in ("cbm-primary", "graph-primary", "bounded-primary")
        expected_toolsets = ("terminal,file,skills,codebase-memory-mcp" if lazy else
                             "terminal,file,codebase-memory-mcp" if cbm_enabled else "terminal,file")
        assert "--toolsets" in args and args[args.index("--toolsets") + 1] == expected_toolsets
        assert ("--skills" in args) == (cbm_enabled and not lazy)
        if "--skills" in args:
            assert args[args.index("--skills") + 1] == "codebase-memory"
        assert "--resume" in args if resume else True
        events.append("run")
        if failure == "run": raise RuntimeError("Hermes process failed")
        return 0, "fixture stdout", "session_id: fixture-session"
    runner._run_hermes = run_hermes
    runner._write_private_artifact = lambda path, content: events.append("logs")
    async def export(): events.append("export")
    runner._export_session = export
    async def diagnostics(environment): events.append("diagnostics")
    runner._archive_native_cbm_diagnostics = diagnostics
    workspace = arm["workspace_root"] if arm and arm.get("enabled") else "/workspace"
    runner.options.ace_workspace_root = workspace
    class Broker:
        def __init__(self, path, execute, workspace_root):
            assert path == "/run/ace/task.sock"
            assert workspace_root == workspace
        async def start(self): events.append("broker-start")
        async def close(self): events.append("broker-close")
    expected = [] if failure == "missing-resume-id" else ["identity", "profile"]
    if failure not in ("profile", "missing-resume-id"):
        if arm and arm.get("enabled"): expected.append("activate")
        expected.extend(["broker-start", "oauth-enter", "workspace-routing"])
        if failure == "workspace-routing":
            expected.extend(["oauth-exit", "broker-close", "routing-cleanup"])
        else:
            expected.extend(["gateway-credentials", "oauth-healthy", "route"])
            if failure == "route":
                expected.extend(["oauth-exit", "broker-close", "routing-cleanup"])
            else:
                expected.extend(["oauth-healthy", "oauth-release-before-run", "run"])
                if failure is None:
                    expected.extend(["logs", "oauth-healthy"])
                expected.append("export")
                if arm and arm.get("enabled"): expected.append("diagnostics")
                expected.extend(["oauth-exit", "broker-close", "routing-cleanup"])
    with patch.object(module, "HarborTaskExecBroker", Broker):
        try:
            await runner.run("fixture task", types.SimpleNamespace(task_env_config=types.SimpleNamespace(workdir=workspace)), None)
        except RuntimeError as error:
            assert failure is not None
            if failure == "missing-resume-id":
                assert "previous run exported no native session ID" in str(error), error
        else:
            assert failure is None
    assert "stage" not in events and "sync" not in events and "upload-auth" not in events
    assert events == expected, (failure, arm, events, expected)

for arm in (None, {"enabled": False}, valid_cbm):
    for failure in ("profile", "workspace-routing", "route", "run", None):
        asyncio.run(exercise_run(failure, arm))
        asyncio.run(exercise_run(failure, arm, resume=True))
    asyncio.run(exercise_run(None, arm, tool_search_mode="off"))
    asyncio.run(exercise_run(None, arm, resume=True, tool_search_mode="off"))
    asyncio.run(exercise_run(None, arm, tool_search_mode="cbm-primary"))
    asyncio.run(exercise_run(None, arm, resume=True, tool_search_mode="cbm-primary"))
    asyncio.run(exercise_run(None, arm, tool_search_mode="graph-primary"))
    asyncio.run(exercise_run(None, arm, resume=True, tool_search_mode="graph-primary"))
    asyncio.run(exercise_run(None, arm, tool_search_mode="bounded-primary"))
    asyncio.run(exercise_run(None, arm, resume=True, tool_search_mode="bounded-primary"))
    asyncio.run(exercise_run("missing-resume-id", arm, resume=True))

# Test the actual trusted-runner export method against Hermes stderr and CLI export.
def exercise_exact_export(stderr, rows, expected, scope_ok=False, export_failure=None):
    with tempfile.TemporaryDirectory() as logs_dir:
        runner = module.HermesCodexOAuth()
        runner.logs_dir = Path(logs_dir)
        runner._last_hermes_stderr = stderr
        calls = []
        def fake_run(argv, **kwargs):
            calls.append(argv)
            if argv[:2] == ["/opt/hermes/bin/python", "-I"]:
                assert Path(argv[2]).name == "harbor_native_usage.py"
                assert Path(argv[3]) == Path(logs_dir) / "hermes-session.jsonl"
                assert Path(argv[4]) == Path(logs_dir) / "hermes-main-usage.json"
                assert Path(argv[3]).read_text() == rows
                if scope_ok:
                    session = json.loads(rows)
                    sid_hash = hashlib.sha256(session["id"].encode()).hexdigest()
                    counts = {key: session[key] for key in ("input_tokens", "output_tokens",
                              "cache_read_tokens", "cache_write_tokens", "reasoning_tokens", "api_call_count")}
                    report = {"schemaVersion": 1, "scope": "native-persisted-session-tree",
                              "sessionSha256": hashlib.sha256(rows.encode()).hexdigest(),
                              "rootSessionIdSha256": sid_hash, "tipSessionIdSha256": sid_hash,
                              "segments": [{"idSha256": sid_hash, "kind": "primary", **counts}],
                              "auxiliaryByTask": {}}
                    Path(argv[4]).write_text(json.dumps(report), encoding="utf-8")
                    return types.SimpleNamespace(returncode=0)
                return types.SimpleNamespace(returncode=1)
            assert argv[:3] == ["/opt/hermes/bin/hermes", "sessions", "export"]
            assert argv[-2] == "--session-id"
            staged = Path(argv[3])
            assert staged.parent.parent == Path(logs_dir)
            assert not (Path(logs_dir) / "hermes-session.jsonl").exists()
            staged.write_text(rows, encoding="utf-8")
            if export_failure == "timeout":
                raise module.subprocess.TimeoutExpired(argv, 30)
            if export_failure == "oserror":
                raise OSError("fixture CLI failure")
            return types.SimpleNamespace(returncode=1 if export_failure == "exit" else 0)
        # Neither an earlier receipt nor a failed export may supply this run's counters.
        for name in ("hermes-session.jsonl", "hermes-main-usage.json",
                     "hermes-auxiliary-usage.json", "trajectory.json"):
            (Path(logs_dir) / name).write_text("stale")
        archived = []
        async def archive(session_id): archived.append(session_id)
        runner._archive_auxiliary_usage = archive
        async def run_export():
            with patch.object(module.subprocess, "run", side_effect=fake_run):
                await runner._export_session()
        asyncio.run(run_export())
        assert runner._native_session_id == expected
        assert archived == ([expected] if expected is not None else [])
        assert (runner._native_usage_scope is not None) == scope_ok
        assert (Path(logs_dir) / "hermes-main-usage.json").exists() == scope_ok
        assert not (Path(logs_dir) / "hermes-auxiliary-usage.json").exists()
        assert not (Path(logs_dir) / "trajectory.json").exists()
        assert not list(Path(logs_dir).glob(".hermes-export-*"))
        if expected is None:
            assert not (Path(logs_dir) / "hermes-session.jsonl").exists()
            session_ids = re.findall(r"^session_id: ([A-Za-z0-9][A-Za-z0-9_-]{0,255})$", stderr, re.MULTILINE)
            assert len(calls) == (1 if len(set(session_ids)) == 1 else 0)
        else:
            assert len(calls) == 2
            assert calls[0][-1] == expected
            assert (Path(logs_dir) / "hermes-session.jsonl").stat().st_mode & 0o777 == 0o600
root_session = json.dumps({"id": "root-session", "messages": []})
tip_session = json.dumps({"id": "compression-child", "messages": []})
for stderr, rows, expected in (
    ("session_id: compression-child\n", tip_session, "compression-child"),
    ("session_id: compression-child\n", root_session, None),
    ("session_id: compression-child\n", root_session + "\n" + tip_session, None),
    ("session_id: compression-child\n", "", None),
    ("", tip_session, None),
    ("session_id: root-session\nsession_id: compression-child\n", tip_session, None),
    ("session_id: --unsafe\n", tip_session, None),
):
    exercise_exact_export(stderr, rows, expected)

metered_session = json.dumps({"id": "metered", "messages": [], "input_tokens": 23,
                              "output_tokens": 5, "cache_read_tokens": 28, "cache_write_tokens": 2,
                              "reasoning_tokens": 1, "api_call_count": 2})
exercise_exact_export("session_id: metered\n", metered_session, "metered", scope_ok=True)
# Even a syntactically complete session written by a failed CLI is not evidence.
for failure in ("timeout", "oserror", "exit"):
    exercise_exact_export("session_id: metered\n", metered_session, None, export_failure=failure)
exercise_exact_export("session_id: metered\n", "[" * 10000 + "]" * 10000, None)

# A SIGTERM timeout must not cancel the sole process waiter. Check both
# lease loss and ordinary task cancellation without starting a real process.
async def exercise_hermes_kill_reap():
    from unittest.mock import AsyncMock
    runner = module.HermesCodexOAuth()
    real_wait_for = asyncio.wait_for
    for cancelled in (False, True):
        entered = asyncio.Event()
        killed = asyncio.Event()
        reaped = asyncio.Event()
        lost = asyncio.Event()

        class Process:
            stdout = asyncio.StreamReader()
            stderr = asyncio.StreamReader()
            def terminate(self):
                pass
            def kill(self):
                killed.set()
            async def wait(self):
                entered.set()
                await killed.wait()
                reaped.set()
                return -9

        process = Process()
        process.stdout.feed_eof()
        process.stderr.feed_eof()

        def unhealthy():
            raise RuntimeError("lease lost")

        oauth = types.SimpleNamespace(lease=types.SimpleNamespace(lost=lost), assert_healthy=unhealthy)

        async def fast_wait_for(awaitable, timeout):
            assert timeout == 5
            return await real_wait_for(awaitable, timeout=0)

        with patch.object(module.asyncio, "create_subprocess_exec", new=AsyncMock(return_value=process)), patch.object(
                module.asyncio, "wait_for", new=fast_wait_for):
            task = asyncio.create_task(runner._run_hermes([], {}, oauth))
            await real_wait_for(entered.wait(), timeout=1)
            if cancelled:
                task.cancel()
            else:
                lost.set()
            try:
                await real_wait_for(task, timeout=1)
            except asyncio.CancelledError:
                assert cancelled, "lease loss must not become cancellation"
            except RuntimeError as error:
                assert not cancelled and str(error) == "lease lost"
            else:
                raise AssertionError("termination failure was swallowed")
        assert killed.is_set() and reaped.is_set()

asyncio.run(exercise_hermes_kill_reap())

# CBM daemon diagnostics must be read from the task pod's configured private cache.
with tempfile.TemporaryDirectory() as logs_dir:
    runner = module.HermesCodexOAuth()
    runner.logs_dir = Path(logs_dir)
    runner.options = types.SimpleNamespace(ace_workspace_root="/workspace")
    observed = []
    class DiagnosticsEnvironment:
        async def exec(self, command, *, cwd, timeout_sec):
            observed.append((command, cwd, timeout_sec))
            return types.SimpleNamespace(return_code=0, stdout="diagnostic detail", stderr="")
    asyncio.run(runner._archive_native_cbm_diagnostics(DiagnosticsEnvironment()))
    assert observed == [(
        f"cat {module.HARBOR_TASK_CBM_CACHE_DIR}/logs/cbm-daemon.log", "/workspace", 10,
    )]
    archived = Path(logs_dir) / "cbm-daemon.log"
    assert archived.read_text() == "diagnostic detail"
    assert archived.stat().st_mode & 0o777 == 0o600

# Failed CBM activation must capture daemon diagnostics before preserving the original failure.
runner = module.HermesCodexOAuth()
events = []
async def failed_activation(task, env):
    events.append("activation")
    raise RuntimeError("original activation failure")
async def failed_archive(environment):
    events.append("archive")
    raise RuntimeError("diagnostic archive unavailable")
runner._activate_native_cbm = failed_activation
runner._archive_native_cbm_diagnostics = failed_archive
try:
    asyncio.run(runner._activate_native_cbm_with_diagnostics({}, {}, object()))
except RuntimeError as error:
    assert str(error) == "original activation failure", str(error)
else:
    raise AssertionError("native CBM activation failure was lost")
assert events == ["activation", "archive"]
assert "_activate_native_cbm_with_diagnostics(task, env, environment)" in __import__("inspect").getsource(module.HermesCodexOAuth.run)

# Trusted-runner OAuth configuration is required independently of task credentials.
base_env = {
    "ACE_AGENT_GATEWAY_BASE_URL": endpoint,
    "ACE_AGENT_GATEWAY_WORKSPACE_ID": "ace-local-workspace-v2",
    "ACE_AGENT_GATEWAY_WORKSPACE_ROOT": "/home/fixture/Hybrid-RAG",
    "ACE_HARBOR_OPENBAO_ADDR": "http://127.0.0.1:8200",
    "ACE_HARBOR_OPENBAO_ROLE": "ace-harbor-runner",
    "ACE_HARBOR_TRUSTED_NAMESPACE": "ace-harbor-trusted",
}
for arm in ({"enabled": False}, valid_cbm):
    module.HermesCodexOAuth.preflight({"cbm_native": arm, "bifrost_endpoint_sha256": pin}, base_env)
for name in ("ACE_HARBOR_OPENBAO_ADDR", "ACE_HARBOR_OPENBAO_ROLE", "ACE_HARBOR_TRUSTED_NAMESPACE",
             "ACE_AGENT_GATEWAY_WORKSPACE_ID", "ACE_AGENT_GATEWAY_WORKSPACE_ROOT"):
    invalid_env = {**base_env}
    del invalid_env[name]
    try:
        module.HermesCodexOAuth.preflight({"cbm_native": {"enabled": False}, "bifrost_endpoint_sha256": pin}, invalid_env)
    except ValueError as error:
        assert name in str(error)
    else:
        raise AssertionError("missing trusted OpenBao configuration was accepted")

`;
  const run = spawnSync('python3', ['-c', script, 'scripts/harbor_hermes_codex_oauth.py'], {
    cwd: resolve('.'),
    env: { PYTHONDONTWRITEBYTECODE: '1' },
    encoding: 'utf8',
    timeout: 30_000,
  });
  assert.equal(run.status, 0, run.stderr || run.stdout);
});

test('Hermes Bifrost endpoint contract rejects direct provider URLs and endpoint drift', () => {
  assert.equal(typeof routeContract.inspectHermesBifrostEndpoint, 'function');
  if (routeContract.inspectHermesBifrostEndpoint === undefined) return;
  const bifrostEndpoint = 'http://127.0.0.1:8080/chatgpt_passthrough/backend-api/codex';
  const endpointSha256 = sha256(bifrostEndpoint);
  const acceptedIdentity = routeContract.inspectHermesBifrostEndpoint({
    endpoint: `${bifrostEndpoint}/`,
    endpointSha256,
    expectedSha256: endpointSha256,
  });
  assert.equal(acceptedIdentity.status, 'ready');
  for (const invalidBase of ['http://127.0.0.1:8080/chatgpt_passthrough', bifrostEndpoint + '/responses',
    bifrostEndpoint + '?', bifrostEndpoint + '#', bifrostEndpoint.replace(':8080', ':99999'),
    bifrostEndpoint.replace('/chatgpt_passthrough', '/ignored/../chatgpt_passthrough')]) {
    const digest = sha256(invalidBase);
    assert.notEqual(routeContract.inspectHermesBifrostEndpoint({
      endpoint: invalidBase, endpointSha256: digest, expectedSha256: digest,
    }).status, 'ready', 'ambiguous, incomplete or already suffixed SDK base must be rejected');
  }
  const wrongRoute = 'http://127.0.0.1:8080/v1';
  const wrong = routeContract.inspectHermesBifrostEndpoint({
    endpoint: wrongRoute,
    endpointSha256: sha256(wrongRoute),
    expectedSha256: sha256(wrongRoute),
  });
  assert.notEqual(wrong.status, 'ready', 'a pinned local /v1 is not the Codex subscriber route');
  const wrongDigest = routeContract.inspectHermesBifrostEndpoint({
    endpoint: bifrostEndpoint,
    endpointSha256: 'd'.repeat(64),
    expectedSha256: 'd'.repeat(64),
  });
  assert.notEqual(wrongDigest.status, 'ready', 'the endpoint digest must hash the URL itself');

  assert.equal(acceptedIdentity.identity, endpointSha256);
  assert.doesNotMatch(JSON.stringify(acceptedIdentity), /127\.0\.0\.1/u);

  const directProvider = 'https://chatgpt.com/chatgpt_passthrough/backend-api/codex';
  const direct = routeContract.inspectHermesBifrostEndpoint({
    endpoint: directProvider,
    endpointSha256: sha256(directProvider),
    expectedSha256: sha256(directProvider),
  });
  assert.notEqual(direct.status, 'ready');
  const trailingDotProvider = 'https://api.openai.com./chatgpt_passthrough/backend-api/codex';
  const trailingDot = routeContract.inspectHermesBifrostEndpoint({
    endpoint: trailingDotProvider,
    endpointSha256: sha256(trailingDotProvider),
    expectedSha256: sha256(trailingDotProvider),
    allowedHosts: ['api.openai.com.'],
  });
  assert.notEqual(trailingDot.status, 'ready', 'direct provider hosts remain prohibited even if explicitly allowlisted');
  const arbitraryProvider = 'https://api.anthropic.com/v1';
  const fakeGateway = routeContract.inspectHermesBifrostEndpoint({
    endpoint: arbitraryProvider,
    endpointSha256: sha256(arbitraryProvider),
    expectedSha256: sha256(arbitraryProvider),
  });
  assert.notEqual(fakeGateway.status, 'ready',
    'a self-pinned arbitrary provider URL does not prove a Bifröst Gateway');
  const explicitlyApproved = routeContract.inspectHermesBifrostEndpoint({
    endpoint: 'https://gateway.private.example/chatgpt_passthrough/backend-api/codex',
    endpointSha256: sha256('https://gateway.private.example/chatgpt_passthrough/backend-api/codex'),
    expectedSha256: sha256('https://gateway.private.example/chatgpt_passthrough/backend-api/codex'),
    allowedHosts: ['gateway.private.example'],
  });
  assert.equal(explicitlyApproved.status, 'ready');

  const drifted = routeContract.inspectHermesBifrostEndpoint({
    endpoint: bifrostEndpoint,
    endpointSha256,
    expectedSha256: 'f'.repeat(64),
  });
  assert.notEqual(drifted.status, 'ready');
});

test('Hermes session export summary redacts transcript content and correlates tool IDs', () => {
  assert.equal(typeof evidenceModule.summarizeHermesSessionExport, 'function');
  if (evidenceModule.summarizeHermesSessionExport === undefined) return;
  const summary = evidenceModule.summarizeHermesSessionExport(Buffer.from(sessionExport(), 'utf8'));
  const serialized = JSON.stringify(summary);
  assert.equal(summary.toolLoopStatus, 'complete');
  assert.equal(summary.hostTranscriptAttested, false);
  assert.doesNotMatch(serialized, /private-session-id|private prompt text|private reasoning|private\.ts|private source bytes/u);
  assert.match(String(summary.sessionIdSha256), /^[a-f0-9]{64}$/u);
  assert.match(String(summary.rawTraceSha256), /^[a-f0-9]{64}$/u);
});

test('unmatched tool results and hidden provider continuations cannot satisfy the agent-loop contract', () => {
  assert.equal(typeof evidenceModule.summarizeHermesSessionExport, 'function');
  assert.equal(typeof evidenceModule.evaluateHermesAgentLoopEvidence, 'function');
  if (evidenceModule.summarizeHermesSessionExport === undefined
    || evidenceModule.evaluateHermesAgentLoopEvidence === undefined) return;

  const unmatchedSummary = evidenceModule.summarizeHermesSessionExport(Buffer.from(sessionExport({
    messages: [
      { role: 'user', content: 'prompt' },
      { role: 'assistant', content: 'turn one' },
      { role: 'assistant', content: '', tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
      { role: 'tool', tool_name: 'read_file', tool_call_id: 'call-other', content: 'result' },
    ],
  }), 'utf8'));
  const unmatched = evidenceModule.evaluateHermesAgentLoopEvidence({
    sessionSummary: unmatchedSummary,
    gatewayRequests: [],
    signatureCheckedFinalWireReceipts: [],
    taskOutcome: 'unknown',
  });
  assert.equal(unmatched.status, 'BLOCKED');

  const hiddenSummary = evidenceModule.summarizeHermesSessionExport(Buffer.from(sessionExport({
    previous_response_id: 'hidden-provider-state',
  }), 'utf8'));
  const hidden = evidenceModule.evaluateHermesAgentLoopEvidence({
    sessionSummary: hiddenSummary,
    gatewayRequests: [],
    signatureCheckedFinalWireReceipts: [],
    taskOutcome: 'unknown',
  });
  assert.equal(hidden.status, 'BLOCKED');
});

test('deeply nested or array-nested hidden provider state fails closed', () => {
  let nested: Record<string, unknown> = { previous_response_id: 'hidden-provider-state' };
  for (let index = 0; index < 13; index += 1) nested = { nested };
  const summaries = [
    evidenceModule.summarizeHermesSessionExport?.(Buffer.from(sessionExport({ metadata: nested }), 'utf8')),
    evidenceModule.summarizeHermesSessionExport?.(Buffer.from(sessionExport({
      metadata: [{ previous_response_id: 'hidden-provider-state' }],
    }), 'utf8')),
  ];
  for (const summary of summaries) {
    assert.ok(summary);
    assert.equal(summary.hiddenProviderState, 'present');
    const result = evidenceModule.evaluateHermesAgentLoopEvidence?.({
      sessionSummary: summary,
      gatewayRequests: [],
      signatureCheckedFinalWireReceipts: [],
      taskOutcome: 'unknown',
    });
    assert.equal(result?.status, 'BLOCKED');
  }
});

test('missing or mock-only final-wire links remain NOT_RUN/BLOCKED, never accepted', () => {
  assert.equal(typeof evidenceModule.summarizeHermesSessionExport, 'function');
  assert.equal(typeof evidenceModule.evaluateHermesAgentLoopEvidence, 'function');
  if (evidenceModule.summarizeHermesSessionExport === undefined
    || evidenceModule.evaluateHermesAgentLoopEvidence === undefined) return;
  const summary = evidenceModule.summarizeHermesSessionExport(Buffer.from(sessionExport(), 'utf8'));
  const missing = evidenceModule.evaluateHermesAgentLoopEvidence({
    sessionSummary: summary,
    gatewayRequests: [{ kind: 'PREPARED', requestId: 'ace-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', agentSessionId: 'private-session-id' }],
    signatureCheckedFinalWireReceipts: [],
    taskOutcome: 'pass',
  });
  assert.equal(missing.status, 'NOT_RUN');

  const mockOnly = evidenceModule.evaluateHermesAgentLoopEvidence({
    sessionSummary: summary,
    gatewayRequests: [{ kind: 'PREPARED', requestId: 'ace-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', agentSessionId: 'private-session-id' }],
    signatureCheckedFinalWireReceipts: [{
      status: 'MOCK_WIRE_VERIFIED',
      requestId: 'ace-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      attemptId: 'bf-attempt-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      providerAcknowledgement: { kind: 'mock', statusCode: 200, providerRequestId: 'mock-response' },
    }],
    taskOutcome: 'pass',
  });
  assert.equal(mockOnly.status, 'BLOCKED');
});

test('even correlated provider receipt candidates cannot be promoted to real-agent acceptance', () => {
  assert.equal(typeof evidenceModule.summarizeHermesSessionExport, 'function');
  assert.equal(typeof evidenceModule.evaluateHermesAgentLoopEvidence, 'function');
  if (evidenceModule.summarizeHermesSessionExport === undefined
    || evidenceModule.evaluateHermesAgentLoopEvidence === undefined) return;
  const summary = evidenceModule.summarizeHermesSessionExport(Buffer.from(sessionExport(), 'utf8'));
  const requestId = 'ace-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const result = evidenceModule.evaluateHermesAgentLoopEvidence({
    sessionSummary: summary,
    gatewayRequests: [{ kind: 'PREPARED', requestId, agentSessionId: 'private-session-id' }],
    signatureCheckedFinalWireReceipts: [{
      status: 'REAL_PROVIDER_CANDIDATE',
      requestId,
      attemptId: 'bf-attempt-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      providerAcknowledgement: { kind: 'real_provider', statusCode: 200, providerRequestId: 'provider-response' },
    }],
    taskOutcome: 'pass',
  });
  assert.equal(result.status, 'CANDIDATE');
  assert.equal(result.hostTranscriptAttested, false);
  const reasonCodes = result.reasonCodes as readonly string[];
  assert.ok(Array.isArray(reasonCodes));
  assert.ok(reasonCodes.includes('SESSION_EXPORT_NOT_INDEPENDENTLY_ATTESTED'));
  assert.ok(reasonCodes.includes('REAL_PROVIDER_RECEIPTS_REMAIN_CANDIDATES'));
  assert.ok(reasonCodes.includes('TASK_OUTCOME_NOT_INDEPENDENTLY_CHECKED'));
});

test('feedback collector signature-checks final-wire bytes but leaves missing Hermes session correlation NOT_RUN', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ace-c07-collector-'));
  const nativeRoot = join(root, 'native');
  const aceRoot = join(root, 'ace');
  const outputRoot = join(root, 'collected');
  const taskManifestPath = join(root, 'task-manifest.json');
  const experimentManifestPath = join(root, 'experiment-manifest.json');
  let repositoryArtifactRoot: string | undefined;
  try {
    const sourceRevision = 'a'.repeat(40);
    const taskManifest = {
      schemaVersion: 1,
      selection: 'smoke',
      dataset: { id: 'local/ace-suite', revision: sourceRevision, rawSha256: 'b'.repeat(64) },
      tasks: [{ id: 'task-1', sourceRevision, sourceDigest: 'c'.repeat(64), taskDigest: 'd'.repeat(64) }],
      holdout: [],
    };
    const taskBytes = `${JSON.stringify(taskManifest, null, 2)}\n`;
    await writeFile(taskManifestPath, taskBytes);
    const experiment = {
      schemaVersion: 1,
      runId: 'c07-local-fixture',
      sourceCommit: sourceRevision,
      taskManifestSha256: sha256(taskBytes),
      agent: 'hermes',
      agentVersion: 'v0.22.4',
      model: 'openai-codex/test-model',
      reasoningEffort: 'high',
      bifrostEndpointSha256: 'e'.repeat(64),
      harborVersion: 'harbor-local-fixture',
      taskImages: [{ reference: 'task/local-fixture', digest: `sha256:${'f'.repeat(64)}` }],
      agentAdapterSha256: '1'.repeat(64),
      aceContextBridgeSha256: '2'.repeat(64),
      contextPluginSha256: '3'.repeat(64),
      seed: 'unknown',
      mode: 'cold',
      nConcurrentTrials: 1,
      nAttempts: 1,
      authenticationRoute: 'Hermes Codex OAuth; credentials not retained',
    };
    await writeFile(experimentManifestPath, `${JSON.stringify(experiment, null, 2)}\n`);
    const gatewayRequestId = 'ace-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const signedFinalWire = signedProviderEnvelope(gatewayRequestId, sourceRevision);
    const verificationPublicKeyPath = join(root, 'final-wire-public.pem');
    await writeFile(verificationPublicKeyPath, signedFinalWire.publicKeyPem);

    const writeTrial = async (trialRoot: string, trialName: string, trialId: string, arm: 'native' | 'ace') => {
      const trial = join(trialRoot, trialName);
      await mkdir(join(trial, 'agent'), { recursive: true });
      await writeFile(join(trial, 'result.json'), JSON.stringify({
        trial_id: trialId,
        task_name: 'task-1',
        started_at: '2026-11-20T00:00:00Z',
        finished_at: '2026-11-20T00:00:01Z',
        verifier_result: { rewards: { reward: 1 } },
        exception_info: null,
        // Harbor coerces absent ATIF metrics to zero. Only the baseline
        // has an explicitly observed zero output in this fixture.
        agent_result: { n_input_tokens: 100, n_output_tokens: 0, n_cache_tokens: 0 },
      }));
      await writeFile(join(trial, 'agent', 'trajectory.json'), JSON.stringify({
        final_metrics: { total_prompt_tokens: 100, total_completion_tokens: arm === 'native' ? 0 : null },
      }));
      if (arm === 'ace') {
        await writeFile(join(trial, 'agent', 'ace-responses-projection.jsonl'), `${JSON.stringify({
          schemaVersion: 'ace.context.v3',
          requestId: gatewayRequestId,
          kind: 'PREPARED',
          baseBodySha256: 'a'.repeat(64),
          projectedBodySha256: 'b'.repeat(64),
          bodyBase64: 'e30=',
          reasonCode: 'VERIFIED_CONTEXT_ADDED',
        })}\n`);
        await writeFile(join(trial, 'agent', 'ace-final-wire-evidence.jsonl'), `${JSON.stringify(signedFinalWire.envelope)}\n`);
        await writeFile(join(trial, 'agent', 'hermes-session.jsonl'), sessionExport());
        await writeFile(join(trial, 'agent', 'hermes-auxiliary-usage.json'), JSON.stringify({
          schemaVersion: 1, scope: 'native-compression-lineage-cumulative',
          sessionIdSha256: createHash('sha256').update('private-session-id').digest('hex'),
          byTask: [{ task: 'compression', api_calls: 2, input_tokens: 100, output_tokens: 20,
            cache_read_tokens: 0, reasoning_tokens: 5, estimated_cost_usd: 0, private: 'do not retain' }],
        }));
        await writeFile(join(trial, 'agent', 'hermes.txt'), 'private transcript log');
      }
    };

    await mkdir(nativeRoot);
    await mkdir(aceRoot);
    await writeTrial(nativeRoot, 'native-trial-1', 'native-1', 'native');
    await writeTrial(aceRoot, 'ace-trial-1', 'ace-1', 'ace');
    await writeFile(join(nativeRoot, 'aggregate.json'), JSON.stringify({ n_total_trials: 1 }));
    await writeFile(join(aceRoot, 'aggregate.json'), JSON.stringify({ n_total_trials: 1 }));

    const run = spawnSync(resolve('node_modules/.bin/tsx'), [
      '--no-cache',
      'scripts/collect-feedback-loop.ts',
      taskManifestPath,
      experimentManifestPath,
      join(nativeRoot, 'aggregate.json'),
      join(aceRoot, 'aggregate.json'),
      outputRoot,
      '--final-wire-public-key',
      verificationPublicKeyPath,
    ], { cwd: resolve('.'), encoding: 'utf8', timeout: 120_000 });
    assert.equal(run.status, 0, run.stderr + run.stdout);

    const evidenceBytes = await readFile(join(outputRoot, 'agent-loop-evidence.json'));
    const evidence = JSON.parse(evidenceBytes.toString('utf8')) as {
      readonly status: string;
      readonly trials: readonly { readonly evidence: {
        readonly status: string;
        readonly rawTraceSha256?: string;
        readonly reasonCodes?: readonly string[];
        readonly gatewayRequestCount?: number;
        readonly finalWireEnvelopeCount?: number;
        readonly finalWireVerificationKeyProvided?: boolean;
        readonly signatureCheckedFinalWireReceiptIndex?: readonly {
          readonly requestId: string;
          readonly attemptId: string;
          readonly status: string;
          readonly sourceCommit: string;
          readonly providerRequestIdSha256: string;
        }[];
      } }[];
    };
    assert.equal(evidence.status, 'NOT_RUN', evidenceBytes.toString('utf8'));
    assert.equal(evidence.trials[0]?.evidence.status, 'NOT_RUN');
    assert.match(evidence.trials[0]?.evidence.rawTraceSha256 ?? '', /^[a-f0-9]{64}$/u);
    assert.ok(evidence.trials[0]?.evidence.reasonCodes?.includes('SESSION_CORRELATION_NOT_OBSERVED'));
    assert.equal(evidence.trials[0]?.evidence.gatewayRequestCount, 1);
    assert.equal(evidence.trials[0]?.evidence.finalWireEnvelopeCount, 1);
    assert.equal(evidence.trials[0]?.evidence.finalWireVerificationKeyProvided, true);
    assert.equal(evidence.trials[0]?.evidence.signatureCheckedFinalWireReceiptIndex?.[0]?.requestId, gatewayRequestId);
    assert.equal(evidence.trials[0]?.evidence.signatureCheckedFinalWireReceiptIndex?.[0]?.status, 'REAL_PROVIDER_CANDIDATE');
    assert.equal(evidence.trials[0]?.evidence.signatureCheckedFinalWireReceiptIndex?.[0]?.sourceCommit, sourceRevision);
    assert.match(evidence.trials[0]?.evidence.signatureCheckedFinalWireReceiptIndex?.[0]?.providerRequestIdSha256 ?? '', /^[a-f0-9]{64}$/u);
    assert.doesNotMatch(evidenceBytes.toString('utf8'), /private-session-id|private prompt text|private transcript log/u);
    const metrics = JSON.parse(await readFile(join(outputRoot, 'metrics.json'), 'utf8')) as {
      readonly status: string;
      readonly tokenRatio: number | null;
      readonly rows: readonly { readonly aceCalled: boolean | null; readonly aceCorrelation: string;
        readonly nativeOutputTokens: number | null; readonly aceOutputTokens: number | null;
        readonly nativeTotalTokens: number | null; readonly aceTotalTokens: number | null }[];
    };
    assert.equal(metrics.status, 'UNKNOWN');
    assert.equal(metrics.tokenRatio, null);
    assert.equal(metrics.rows[0]?.nativeOutputTokens, 0);
    assert.equal(metrics.rows[0]?.nativeTotalTokens, 100);
    assert.equal(metrics.rows[0]?.aceOutputTokens, null);
    assert.equal(metrics.rows[0]?.aceTotalTokens, null);
    assert.equal(metrics.rows[0]?.aceCalled, true);
    assert.equal(metrics.rows[0]?.aceCorrelation, 'UNKNOWN');

    const auxiliarySummary = await readFile(join(outputRoot, 'hermes-session-usage.json'), 'utf8');
    const usageTrials = JSON.parse(auxiliarySummary) as { trials: { arm: string; hermesAuxiliaryUsage: unknown }[] };
    assert.equal(usageTrials.trials.find((trial) => trial.arm === 'native')?.hermesAuxiliaryUsage, null);
    const aux = usageTrials.trials.find((trial) => trial.arm === 'ace_optional')?.hermesAuxiliaryUsage;
    assert.ok(aux);
    assert.match(JSON.stringify(aux), /"cacheReadTokens":0/u);
    assert.match(JSON.stringify(aux), /"cacheWriteTokens":null/u);
    assert.doesNotMatch(auxiliarySummary, /do not retain|private-session-id/u);
    const copiedAgentDirectory = join(outputRoot, 'raw-agent-ace', Buffer.from('task-1').toString('base64url'), 'agent');
    await assert.rejects(readFile(join(copiedAgentDirectory, 'hermes-auxiliary-usage.json')));
    await assert.rejects(readFile(join(copiedAgentDirectory, 'hermes-session.jsonl')));
    await assert.rejects(readFile(join(copiedAgentDirectory, 'hermes.txt')));
    await assert.rejects(readFile(join(copiedAgentDirectory, 'ace-responses-projection.jsonl')));
    await assert.rejects(readFile(join(copiedAgentDirectory, 'ace-final-wire-evidence.jsonl')));

    repositoryArtifactRoot = await mkdtemp(join(resolve('node_modules'), '.c07-repo-artifacts-'));
    await writeTrial(repositoryArtifactRoot, 'ace-trial-1', 'ace-symlink-1', 'ace');
    // No retained ATIF counter is also unknown, not an observed zero.
    await rm(join(repositoryArtifactRoot, 'ace-trial-1', 'agent', 'trajectory.json'));
    await writeFile(join(repositoryArtifactRoot, 'aggregate.json'), JSON.stringify({ n_total_trials: 1 }));
    const externalAlias = join(root, 'ace-repo-alias');
    await symlink(repositoryArtifactRoot, externalAlias, 'dir');
    const symlinkOutputRoot = join(root, 'collected-symlink');
    const symlinkRun = spawnSync(resolve('node_modules/.bin/tsx'), [
      '--no-cache',
      'scripts/collect-feedback-loop.ts',
      taskManifestPath,
      experimentManifestPath,
      join(nativeRoot, 'aggregate.json'),
      join(externalAlias, 'aggregate.json'),
      symlinkOutputRoot,
      '--final-wire-public-key',
      verificationPublicKeyPath,
    ], { cwd: resolve('.'), encoding: 'utf8', timeout: 120_000 });
    assert.equal(symlinkRun.status, 0, symlinkRun.stderr + symlinkRun.stdout);
    const symlinkMetrics = JSON.parse(await readFile(join(symlinkOutputRoot, 'metrics.json'), 'utf8')) as {
      readonly rows: readonly { readonly aceOutputTokens: number | null; readonly aceTotalTokens: number | null }[];
    };
    assert.equal(symlinkMetrics.rows[0]?.aceOutputTokens, null);
    assert.equal(symlinkMetrics.rows[0]?.aceTotalTokens, null);
    const symlinkEvidence = JSON.parse(await readFile(join(symlinkOutputRoot, 'agent-loop-evidence.json'), 'utf8')) as {
      readonly status: string;
      readonly trials: readonly { readonly evidence: { readonly status: string; readonly reasonCodes?: readonly string[] } }[];
    };
    assert.equal(symlinkEvidence.status, 'BLOCKED');
    assert.equal(symlinkEvidence.trials[0]?.evidence.status, 'BLOCKED');
    assert.ok(symlinkEvidence.trials[0]?.evidence.reasonCodes?.includes('RAW_HERMES_TRACE_MUST_REMAIN_OUTSIDE_REPOSITORY'));
  } finally {
    await rm(root, { recursive: true, force: true });
    if (repositoryArtifactRoot !== undefined) await rm(repositoryArtifactRoot, { recursive: true, force: true });
  }
});

test('C07 a partly bound set of Gateway requests cannot claim same-session correlation', () => {
  const summary = evidenceModule.summarizeHermesSessionExport?.(Buffer.from(sessionExport(), 'utf8'));
  assert.ok(summary);
  const result = evidenceModule.evaluateHermesAgentLoopEvidence?.({
    sessionSummary: summary,
    gatewayRequests: [
      { kind: 'PREPARED', requestId: 'ace-' + 'a'.repeat(32), agentSessionId: 'private-session-id' },
      { kind: 'PREPARED', requestId: 'ace-' + 'b'.repeat(32) },
    ],
    signatureCheckedFinalWireReceipts: [],
    taskOutcome: 'pass',
  });
  assert.equal(result?.status, 'NOT_RUN', 'every prepared request needs its own same-session binding');
  assert.ok((result?.reasonCodes as readonly string[]).includes('SESSION_CORRELATION_NOT_OBSERVED'));
});

test('C07 tool-call IDs only prove a completed loop when results follow calls and the final assistant follows results', () => {
  const summary = (messages: readonly Record<string, unknown>[]) =>
    evidenceModule.summarizeHermesSessionExport?.(Buffer.from(sessionExport({ messages }), 'utf8'));
  const resultFirst = summary([
    { role: 'user', content: 'prompt' },
    { role: 'tool', tool_call_id: 'call-1', content: 'early result' },
    { role: 'assistant', tool_calls: [{ id: 'call-1' }] },
    { role: 'assistant', content: 'answer' },
  ]);
  assert.equal(resultFirst?.toolLoopStatus, 'incomplete');
  const assistantBeforeResult = summary([
    { role: 'user', content: 'prompt' },
    { role: 'assistant', tool_calls: [{ id: 'call-1' }] },
    { role: 'assistant', content: 'premature final answer' },
    { role: 'tool', tool_call_id: 'call-1', content: 'delayed result' },
  ]);
  assert.equal(assistantBeforeResult?.toolLoopStatus, 'incomplete');
  const ordered = summary([
    { role: 'user', content: 'prompt' },
    { role: 'assistant', tool_calls: [{ id: 'call-1' }] },
    { role: 'tool', tool_call_id: 'call-1', content: 'result' },
    { role: 'assistant', content: 'final answer' },
  ]);
  assert.equal(ordered?.toolLoopStatus, 'complete');
  const extraUnlinkedResult = summary([
    { role: 'user', content: 'prompt' },
    { role: 'assistant', tool_calls: [{ id: 'call-1' }] },
    { role: 'tool', tool_call_id: 'call-1', content: 'result' },
    { role: 'assistant', content: 'final answer' },
    { role: 'tool', tool_call_id: 'orphan-call', content: 'unlinked result' },
  ]);
  assert.equal(extraUnlinkedResult?.toolLoopStatus, 'incomplete');
});
