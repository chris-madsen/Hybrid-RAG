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
  assert.match(adapter, /"HERMES_CODEX_BASE_URL": gateway_endpoint/u);
  assert.match(adapter, /bifrost_endpoint_sha256/u);
  assert.match(adapter, /_validate_bifrost_endpoint/u);
  assert.match(preflight, /bifrostEndpoint/u);
  assert.match(preflight, /providerTokenWindow/u);
  assert.match(readiness, /agent-loop-evidence\.json/u);
  assert.match(readiness, /Full C07 and C08 live acceptance remains NOT_RUN/u);
  assert.match(readiness, /Owner-authorized local C03–C08 trials/u);
  assert.match(readiness, /C03-C05 provider\/source-policy evidence, C06 streaming, C07 live agent behavior and C08 Harbor quality\/economics remain distinct acceptance criteria/u);
});

test('Harbor adapter endpoint guard executes locally without contacting a provider', () => {
  const script = String.raw`
import hashlib
import importlib.util
import json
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
assert module.HermesCodexOAuth.capabilities.reasoning_effort is True, (
    "Harbor must recognize reasoning_effort as a supported Hermes option"
)
validate = module.HermesCodexOAuth._validate_bifrost_endpoint
configure = module.HermesCodexOAuth._provider_config
gateway_environment = module.HermesCodexOAuth._agent_gateway_environment
cbm_config = module.HermesCodexOAuth._native_cbm_config
assert cbm_config({"enabled": False}) is None
valid_cbm = {
    "enabled": True,
    "version": "0.12.1",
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
    {"enabled": False, "version": "0.12.1"},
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
assert native_bootstrap.PINNED_LINUX_AMD64_SHA256 == "77745491f0a9c346d6da23eed4d92b5feaa31a27a883c9faa4fa9f47c8183705"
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
with tempfile.TemporaryDirectory() as diagnostic_root:
    import stat
    from pathlib import Path
    diagnostic_path = Path(diagnostic_root) / "cbm-native-activation-failure.json"
    activation_module._write_failure_diagnostic(
        diagnostic_path, "repository_index", private_error)
    assert json.loads(diagnostic_path.read_text()) == failure
    assert stat.S_IMODE(diagnostic_path.stat().st_mode) == 0o600
grouped = {
    "cols": ["name", "label", "lines"],
    "groups": [{"qn_prefix": "packages.server", "rows": [["initTRPC", "Variable", "250-250"]]}],
}
assert activation_module._contains_symbol(grouped, "initTRPC")
assert not activation_module._contains_symbol(grouped, "TRPCError")
assert not activation_module._contains_symbol({"query": "initTRPC", "cols": ["name"], "rows": []}, "initTRPC")
# Probe the actual upload destinations and the same loader in the task layout,
# not just the repository layout used by the Runner-side source test.
import asyncio
from pathlib import Path
import shutil
async def exercise_native_activation_layout():
    agent = module.HermesCodexOAuth()
    agent.options = types.SimpleNamespace(cbm_native=valid_cbm)
    agent._resume = False
    local_activation = Path("scripts/activate_harbor_native_cbm.py").resolve()
    local_bootstrap = Path("integrations/hermes/ace-workspace-routing/native_bootstrap.py").resolve()
    agent._verify_native_cbm_runtime = lambda config: (Path("/fixture/binary"), local_activation, local_bootstrap)
    uploads = {}
    commands = []
    root_commands = []
    async def upload(environment, source, target):
        uploads[target] = source
    async def execute(environment, command, **kwargs):
        commands.append(command)
        if command == "id -u && id -g":
            return types.SimpleNamespace(stdout="0\n0\n")
        if "hermes --print-runtime-command" in command:
            return types.SimpleNamespace(stdout=json.dumps([
                str(Path(shutil.which("python3") or sys.executable).resolve()), "-I", "-c",
                "import os, sys, runpy; runpy.run_module('hermes_cli.main', run_name='__main__', alter_sys=True)",
            ]))
        if command.startswith("cat "):
            return types.SimpleNamespace(stdout=json.dumps({
                "schemaVersion": 1, "status": "READY", "integration": "upstream-native-hermes",
                "version": valid_cbm["version"], "binarySha256": valid_cbm["binary_sha256"],
                "projectName": valid_cbm["project_name"],
                "workspaceRootSha256": hashlib.sha256(valid_cbm["workspace_root"].encode()).hexdigest(),
                "sourceCommit": valid_cbm["source_commit"],
                "representativeSymbol": valid_cbm["representative_symbol"],
                "representativeQuery": "PASS", "diagnosticsEnabled": True, "indexStatus": "ready",
                "upstreamSkillPresent": True, "upstreamHookApproved": True,
            }))
        return types.SimpleNamespace(stdout="")
    async def execute_as_root(environment, command, **kwargs):
        root_commands.append(command)
        return types.SimpleNamespace(stdout="")
    agent._upload_agent_owned_file = upload
    agent.exec_as_agent = execute
    agent.exec_as_root = execute_as_root
    await agent._activate_native_cbm(None, {})
    private_root = Path(module.HERMES_PRIVATE_ROOT)
    hermes_home = Path(module.HERMES_HOME)
    cache_dir = Path(module.CBM_CACHE_DIR)
    runtime_dir = Path(module.CBM_RUNTIME_DIR)
    assert private_root.is_absolute() and str(private_root) != "/tmp"
    assert all(path.is_relative_to(private_root) for path in (hermes_home, cache_dir, runtime_dir))
    assert any("mkdir -p -m 700" in command and str(private_root) in command
               for command in commands), commands
    assert "/tmp/hermes" not in "\n".join(commands)
    with tempfile.TemporaryDirectory() as task:
        copied = {}
        for target, source in uploads.items():
            if source not in (local_activation, local_bootstrap):
                continue
            destination = Path(task) / target.lstrip("/")
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source, destination)
            copied[source] = destination
            assert any(str(Path(target).parent) in command for command in commands), commands
        task_spec = importlib.util.spec_from_file_location("ace_task_activation", copied[local_activation])
        task_module = importlib.util.module_from_spec(task_spec)
        task_spec.loader.exec_module(task_module)
        loaded = task_module._load_native_bootstrap()
        assert Path(loaded.__file__).resolve() == copied[local_bootstrap].resolve()
        assert any(str(target) in command for target in uploads if uploads[target] == local_activation
                   for command in commands[1:]), commands
    assert len(root_commands) == 1 and (
        "chown 0:0 -- /workspace/trpc /workspace/trpc/.git" in root_commands[0]
    ), root_commands
    assert not any("-R" in command for command in root_commands), root_commands
    # Resuming uses the staged helper and existing registration, not a new
    # installer/full-index activation with the old frozen source pin.
    uploads.clear()
    commands.clear()
    root_commands.clear()
    agent._resume = True
    resumed = await agent._activate_native_cbm(None, {})
    assert not uploads
    assert len(commands) == 4 and commands[1].endswith("hermes --print-runtime-command")
    assert "--resume" in commands[2] and commands[3].startswith("cat "), commands
    assert "Staged native CBM runtime identity changed" in commands[2]
    assert hashlib.sha256(local_activation.read_bytes()).hexdigest() in commands[2]
    assert hashlib.sha256(local_bootstrap.read_bytes()).hexdigest() in commands[2]
    assert valid_cbm["binary_sha256"] in commands[2]
    assert resumed["CBM_CACHE_DIR"] == module.CBM_CACHE_DIR
asyncio.run(exercise_native_activation_layout())

# Execute the actual resolved command with an external path and arguments.
# The fixture models the pinned native command shape, not a native installation.
import subprocess
import shlex
async def exercise_runtime_program():
    runner = module.HermesCodexOAuth()
    async def resolve_runtime(environment, command, **kwargs):
        assert "hermes --print-runtime-command" in command
        return types.SimpleNamespace(stdout=json.dumps([
            str(Path(shutil.which("python3") or sys.executable).resolve()), "-I", "-c",
            "import os, sys, runpy; runpy.run_module('hermes_cli.main', run_name='__main__', alter_sys=True)",
        ]))
    runner.exec_as_agent = resolve_runtime
    with tempfile.TemporaryDirectory() as temporary:
        helper = Path(temporary) / "external helper.py"
        helper.write_text("import json, sys; print(json.dumps(sys.argv))")
        command = await runner._native_runtime_program(None, {},
            "sys.argv = sys.argv[1:]; runpy.run_path(sys.argv[0], run_name='__main__')",
            [str(helper), "value with spaces", "literal; dollar $"])
        result = subprocess.run(shlex.split(command), capture_output=True, text=True, check=True)
        assert json.loads(result.stdout) == [str(helper), "value with spaces", "literal; dollar $"]
asyncio.run(exercise_runtime_program())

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
        expected_version="0.12.1", project_name="fixture-repo", source_commit=initial_sha,
        representative_symbol="original_symbol", workspace_root=str(checkout), profile=str(profile),
        cache=str(cache), runtime=str(runtime), receipt=str(receipt_path), resume=True)
    refresh_calls = []
    def refresh(binary_path, allowed_root, cwd, *, environment):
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
    bootstrap = types.SimpleNamespace(verify_binary=lambda path: path,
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
    assert "ace-workspace-routing" in result["plugins"]["enabled"]
    assert "ace-workspace-routing" not in result["plugins"].get("disabled", [])
    # No historical ACE threshold or pruning overrides in either arm.
    assert result["compression"] == {
        "codex_responses_native": False,
        "codex_app_server_auto": "off",
    }
assert gateway_environment(endpoint) == {"ACE_AGENT_GATEWAY_BASE_URL": endpoint,
                                         "HERMES_CODEX_BASE_URL": endpoint}
for delegation in ({"worktree_isolation": True}, {"worktree_isolation": "false"}, "invalid"):
    try:
        configure(json.dumps({"delegation": delegation, "model": {"default": "openai-codex/gpt-6-luna"}}), "high", False, endpoint)
    except ValueError:
        pass
    else:
        raise AssertionError("unsupported delegation workspace configuration was accepted")
async def exercise_gateway_workspace_binding_stage():
    runner = module.HermesCodexOAuth()
    runner._extra_env = {
        "ACE_AGENT_GATEWAY_WORKSPACE_ROUTING_KEY_FILE": key_path,
        "ACE_AGENT_GATEWAY_WORKSPACE_ID": "fixture-workspace",
    }
    uploads = {}
    commands = []
    async def upload(environment, source, target):
        uploads[target] = Path(source).read_bytes()
    async def execute(environment, command, **kwargs):
        commands.append(command)
        if command == "git rev-parse --show-toplevel":
            return types.SimpleNamespace(stdout="/workspace/trpc\n")
        return types.SimpleNamespace(stdout="")
    runner._upload_agent_owned_file = upload
    runner.exec_as_agent = execute
    staged = await runner._stage_gateway_workspace_binding(
        None, {"HERMES_HOME": module.HERMES_HOME, "ACE_AGENT_GATEWAY_BASE_URL": endpoint})
    binding_path = f"{module.HERMES_HOME}/plugins/ace-workspace-routing/binding.json"
    key_target = f"{module.HERMES_HOME}/plugins/ace-workspace-routing/routing-key"
    binding = json.loads(uploads[binding_path])
    assert binding == {
        "root": "/workspace/trpc", "workspaceId": "fixture-workspace", "endpoint": endpoint,
        "routingKeyFile": key_target,
    }
    assert uploads[key_target] == b"a" * 64
    assert uploads[f"{module.HERMES_HOME}/plugins/ace-workspace-routing/__init__.py"]
    assert uploads[f"{module.HERMES_HOME}/plugins/ace-workspace-routing/plugin.yaml"]
    assert staged["ACE_AGENT_TASK_WORKSPACE_ROOT"] == "/workspace/trpc"
    assert "ACE_AGENT_GATEWAY_WORKSPACE_ROUTING_KEY_FILE" not in staged
    assert any("chmod 600" in command and key_target in command for command in commands)
with tempfile.TemporaryDirectory() as key_directory:
    key_path = str(Path(key_directory) / "workspace-routing-key")
    Path(key_path).write_text("a" * 64)
    asyncio.run(exercise_gateway_workspace_binding_stage())

pin = hashlib.sha256(endpoint.encode()).hexdigest()
assert validate(endpoint, pin) == endpoint
with tempfile.TemporaryDirectory() as auth_dir:
    auth_path = str(__import__("pathlib").Path(auth_dir) / "auth.json")
    with open(auth_path, "w", encoding="utf-8") as auth_file:
        json.dump({"credential_pool": {"openai-codex": [{
            "auth_type": "oauth", "access_token": "fixture-access", "refresh_token": "fixture-refresh"
        }]}}, auth_file)
    env = {
        "ACE_AGENT_GATEWAY_BASE_URL": endpoint,
        "ACE_AGENT_GATEWAY_ALLOWED_HOSTS": "127.0.0.1",
        "HERMES_AUTH_JSON_PATH": auth_path,
    }
    module.HermesCodexOAuth.preflight({"bifrost_endpoint_sha256": pin}, env)
    assert module.HermesCodexOAuth._agent_gateway_environment(endpoint) == {
        "ACE_AGENT_GATEWAY_BASE_URL": endpoint,
        "HERMES_CODEX_BASE_URL": endpoint,
    }
    gateway_env = {"ACE_AGENT_GATEWAY_BASE_URL": endpoint, "HERMES_AUTH_JSON_PATH": auth_path}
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

# Probe the actual subclass's install implementation without invoking
# the network or relying on a globally installed Harbor package.
import asyncio
agent = module.HermesCodexOAuth()
asyncio.run(agent.install(None))
assert install_state["upstream_install"] == 1
assert install_state["version_probes"] == 2

# Pinned runtime identity is read through Hermes' own installation-bound
# interpreter, not inferred from a successful CLI or a semver banner.
async def exercise_pinned_install():
    runner = module.HermesCodexOAuth(version="v0.22.3")
    expected = "5b147ab036d6d19131bff8d20701b5001eab844a"
    state = {"commit": "a" * 40, "dirty": False}
    async def runtime_program(environment, env, program, args):
        assert "get_version_info" in program
        return "runtime identity probe"
    async def probe(environment, command, **kwargs):
        assert command == "runtime identity probe"
        return types.SimpleNamespace(stdout=json.dumps({
            "base_version": "0.22.3", "distance": 0, **state}))
    runner._native_runtime_program = runtime_program
    runner.exec_as_agent = probe
    assert not await runner._requested_runtime_is_installed(None)
    installs_before = install_state["upstream_install"]
    try:
        await runner.install(None)
    except base.NonZeroAgentExitCodeError:
        pass
    else:
        raise AssertionError("incorrect preinstalled revision was accepted")
    assert install_state["upstream_install"] == installs_before + 1
    state["commit"] = expected
    assert await runner._requested_runtime_is_installed(None)
    await runner.install(None)
    assert install_state["upstream_install"] == installs_before + 1
    state["dirty"] = True
    assert not await runner._requested_runtime_is_installed(None)
    state["dirty"] = False
    state["commit"] = "b" * 40
    runner._version = "different-detected-version"
    runner._resume = True
    runner.options = types.SimpleNamespace(cbm_native=None)
    try:
        await runner.run("fixture task", None, None)
    except RuntimeError as error:
        assert "runtime does not match" in str(error), error
    else:
        raise AssertionError("skip-install/resume accepted wrong runtime")
asyncio.run(exercise_pinned_install())

# Execute the actual read-only route verification program with deterministic
# native API boundary doubles. The pinned upstream functions are inspected
# separately; this is not a real provider or credential-resolution test.
async def exercise_native_gateway_guard():
    import os
    import copy
    runner = module.HermesCodexOAuth()
    expected_config = {"model": {"provider": "openai-codex", "base_url": endpoint},
                       "compression": {"codex_responses_native": False, "codex_app_server_auto": "off"},
                       "auxiliary": {"vision": {"provider": "openai-codex", "base_url": endpoint,
                                                "api_mode": "codex_responses"}}}
    effective = copy.deepcopy(expected_config)
    profile_env = {}
    native_route = endpoint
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
        "agent.auxiliary_client": stub("agent.auxiliary_client", _codex_base_url_override=lambda: native_route,
                                       _resolve_task_provider_model=lambda task: vision_route),
        "hermes_cli": hermes_package,
        "hermes_cli.auth_codex": stub("hermes_cli.auth_codex", _codex_base_url=lambda: native_route,
                                      _codex_pool_route_base_url=lambda base: native_route),
        "hermes_cli.config": stub("hermes_cli.config", load_config_readonly=lambda: effective,
                                  load_env=lambda: profile_env),
        "hermes_cli.fallback_config": stub("hermes_cli.fallback_config", get_fallback_chain=lambda cfg: cfg.get("fallback_providers", [])),
        "hermes_cli.runtime_provider": stub("hermes_cli.runtime_provider",
            _pool_entry_mode_and_url=lambda *args: ("codex_responses", native_route)),
    }
    agent_package.auxiliary_client = modules["agent.auxiliary_client"]
    hermes_package.auth_codex = modules["hermes_cli.auth_codex"]
    hermes_package.config = modules["hermes_cli.config"]
    hermes_package.fallback_config = modules["hermes_cli.fallback_config"]
    hermes_package.runtime_provider = modules["hermes_cli.runtime_provider"]
    async def resolve(environment, env, program, args):
        return program
    async def execute(environment, command, env, **kwargs):
        with patch.dict(sys.modules, modules), patch.dict(os.environ, env):
            exec(command, {})
    runner._native_runtime_program = resolve
    runner.exec_as_agent = execute
    env = gateway_environment(endpoint)
    await runner._verify_native_gateway_profile(None, env)
    for drift in ("model endpoint", "profile override", "native route", "fallback", "auxiliary",
                  "vision auto", "vision missing", "vision no endpoint", "vision native route",
                  "auxiliary key env", "auxiliary api mode"):
        effective = copy.deepcopy(expected_config)
        profile_env = {}
        native_route = endpoint
        vision_route = ("openai-codex", None, endpoint, None, "codex_responses")
        if drift == "model endpoint":
            effective["model"]["base_url"] = "https://chatgpt.com/backend-api/codex"
        elif drift == "profile override":
            profile_env["HERMES_CODEX_BASE_URL"] = "https://chatgpt.com/backend-api/codex"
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
            await runner._verify_native_gateway_profile(None, env)
        except RuntimeError:
            pass
        else:
            raise AssertionError("Gateway drift accepted: " + drift)
asyncio.run(exercise_native_gateway_guard())

# Exercise the real run lifecycle, including partial credential upload failure.
async def exercise_run(failure, arm=None, resume=False):
    runner = module.HermesCodexOAuth()
    runner._resume = resume
    runner._native_session_id = "fixture-native-session"
    runner.model_name = "openai-codex/test-model"
    runner.options = types.SimpleNamespace(
        ace_context_enabled=False, bifrost_endpoint_sha256=pin,
        max_turns=1, reasoning_effort="high", toolsets=None,
        ace_evidence_source_commit="", ace_evidence_source_manifest_sha256="",
        cbm_native=arm,
    )
    runner._extra_env = {"ACE_AGENT_GATEWAY_BASE_URL": endpoint}
    runner._build_config_yaml = lambda *args: "{}"
    runner._build_register_skills_command = lambda: ""
    events = []
    async def stage(environment):
        events.append("stage")
        if failure == "stage":
            raise RuntimeError("stage failed after upload")
    async def export(environment):
        events.append("export")
        if failure == "export":
            raise RuntimeError("export failed")
    async def sync(environment):
        events.append("sync")
        if failure == "sync":
            raise RuntimeError("sync failed")
    async def verify_route(environment, env):
        assert env["ACE_AGENT_GATEWAY_BASE_URL"] == endpoint
        assert env["HERMES_CODEX_BASE_URL"] == endpoint
        events.append("route")
    async def execute(environment, command, **kwargs):
        if "config.yaml" in command:
            assert command.startswith("test -s ") == resume, command
            events.append("config")
            if failure == "config":
                raise RuntimeError("config failed")
        elif f"{module.CBM_CACHE_DIR}/logs/cbm-daemon.log" in command:
            events.append("diagnostics")
        elif command == f"rm -f {module.HERMES_HOME}/auth.json":
            events.append("cleanup")
        elif "hermes --yolo chat" in command or "fixture-bound-chat" in command:
            assert ("fixture-bound-chat" in command) == bool(arm and arm["enabled"])
            assert ("--resume fixture-native-session" in command) == resume
            assert f"2> {module.HERMES_HOME}/harbor-turn.stderr" in command
            assert "rm -f /logs/agent/hermes-session.jsonl" in command
            assert 'exit "$status"' in command
            events.append("run")
            if failure == "run":
                raise RuntimeError("run failed")
        else:
            raise AssertionError("unexpected command")
    async def activate(environment, env):
        if arm and arm["enabled"]:
            events.append("activate")
            runner._native_cbm_artifact_pins = {"/fixture/artifact": "f" * 64}
        return env
    async def stage_workspace(environment, env):
        events.append("workspace")
        return env
    async def verify_gateway(environment, env):
        assert env["HERMES_CODEX_BASE_URL"] == endpoint
        events.append("route")
        if failure == "route":
            raise RuntimeError("profile route drift")
    from contextlib import nullcontext
    runner._auth_store_lease = nullcontext
    async def bound_runtime(environment, env, program, args):
        assert arm and arm["enabled"]
        assert "launch_bound_chat" in program
        assert "Staged native CBM runtime identity changed" in program
        assert "/fixture/artifact" in program
        assert args[:4] == [f"{module.HERMES_HOME}/ace-runtime/scripts/activate_harbor_native_cbm.py",
                            f"{module.HERMES_HOME}/native/codebase-memory-mcp",
                            arm["workspace_root"], arm["project_name"]]
        assert args[4:6] == ["--yolo", "chat"]
        return "fixture-bound-chat " + shlex.join(args[4:])
    runner._native_runtime_program = bound_runtime
    runner._activate_native_cbm = activate
    runner._stage_gateway_workspace_binding = stage_workspace
    runner._verify_native_gateway_profile = verify_gateway
    runner._stage_hermes_auth = stage
    runner._export_session = export
    runner._sync_hermes_auth = sync
    runner.exec_as_agent = execute
    try:
        await runner.run("fixture task", None, None)
    except RuntimeError:
        assert failure is not None
    else:
        assert failure is None
    expected = {
        "config": ["config"],
        "route": ["config", "workspace", "route"],
        "stage": ["config", "workspace", "route", "stage", "cleanup"],
    }.get(failure, ["config", "workspace", "route", "stage", "run", "export", "sync", "cleanup"])
    if arm and arm["enabled"] and failure != "config":
        expected.insert(1, "activate")
        if failure != "route":
            expected.insert(expected.index("cleanup") if failure == "stage" else expected.index("export"), "diagnostics")
    assert events == expected, (failure, arm, events)

for arm in (None, {"enabled": False}, valid_cbm):
    for failure in ("config", "route", "stage", "run", "export", "sync", None):
        asyncio.run(exercise_run(failure, arm))
        asyncio.run(exercise_run(failure, arm, resume=True))

# Real kernel lock, with the same lock path and flock contract as pinned Hermes.
# No OAuth token, native model or task pod is needed for this regression.
import fcntl
with tempfile.TemporaryDirectory() as auth_lock_dir:
    store = Path(auth_lock_dir) / "auth.json"
    store.write_text("{}")
    runner = module.HermesCodexOAuth()
    runner._extra_env = {"HERMES_AUTH_JSON_PATH": str(store)}
    lock = store.with_suffix(".lock")
    probe = (
        "import fcntl, sys; f = open(sys.argv[1], 'a+'); "
        "fcntl.flock(f.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)"
    )
    python = shutil.which("python3") or sys.executable
    assert python, "fixture Python interpreter unavailable"
    with runner._auth_store_lease():
        contender = subprocess.run([python, "-c", probe, str(lock)],
                                   capture_output=True, text=True)
        assert contender.returncode != 0
        assert "BlockingIOError" in contender.stderr
        try:
            with runner._auth_store_lease():
                raise AssertionError("parallel task acquired the same OAuth store")
        except RuntimeError as error:
            assert "already in use" in str(error)
    assert lock.is_file(), "shared native lock inode must not be deleted"
    subprocess.run([python, "-c", probe, str(lock)], check=True)
    try:
        with runner._auth_store_lease():
            raise ValueError("fixture task failed")
    except ValueError:
        pass
    subprocess.run([python, "-c", probe, str(lock)], check=True)
    assert store.read_text() == "{}"

# Test the actual export method against the pinned quiet CLI stderr seam.
# Bulk session ordering is intentionally not an identity oracle.
async def exercise_exact_export(footer, rows, expected):
    runner = module.HermesCodexOAuth()
    runner._native_session_id = "stale-previous-session"
    commands = []
    async def execute(environment, command, **kwargs):
        commands.append(command)
        if "sort -u" in command:
            return types.SimpleNamespace(stdout=footer)
        if "hermes sessions export" in command:
            assert "--source" not in command and "--session-id " + footer.strip() in command
            return types.SimpleNamespace(stdout=rows)
        assert command == "rm -f /logs/agent/hermes-session.jsonl", command
        return types.SimpleNamespace(stdout="")
    runner.exec_as_agent = execute
    auxiliary_sessions = []
    async def archive(environment, env, session_id):
        auxiliary_sessions.append(session_id)
    runner._archive_auxiliary_usage = archive
    await runner._export_session(None)
    assert runner._native_session_id == expected
    assert auxiliary_sessions == ([expected] if expected is not None else [])
    assert "rm -f /logs/agent/hermes-session.jsonl" in commands[0]
    if expected is not None:
        assert len(commands) == 2, commands
    elif len(commands) > 1:
        assert commands[-1] == "rm -f /logs/agent/hermes-session.jsonl"
root_session = json.dumps({"id": "root-session", "messages": []})
tip_session = json.dumps({"id": "compression-child", "messages": []})
for footer, rows, expected in (
    ("compression-child\n", tip_session, "compression-child"),
    ("compression-child\n", root_session, None),
    ("compression-child\n", root_session + "\n" + tip_session, None),
    ("compression-child\n", "", None),
    ("", tip_session, None),
    ("root-session\ncompression-child\n", tip_session, None),
    ("--unsafe\n", tip_session, None),
):
    asyncio.run(exercise_exact_export(footer, rows, expected))

# The same dedicated OAuth preflight works for both local R&D treatments.
with tempfile.TemporaryDirectory() as auth_dir:
    auth_path = str(Path(auth_dir) / "auth.json")
    Path(auth_path).write_text(json.dumps({"credential_pool": {"openai-codex": [{
        "auth_type": "oauth", "access_token": "fixture-access", "refresh_token": "fixture-refresh"
    }]}}))
    for arm in ({"enabled": False}, valid_cbm):
        module.HermesCodexOAuth.preflight({"cbm_native": arm, "bifrost_endpoint_sha256": pin}, {
            "ACE_AGENT_GATEWAY_BASE_URL": endpoint, "HERMES_AUTH_JSON_PATH": auth_path,
        })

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
      agentVersion: 'v0.22.3',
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
