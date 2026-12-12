"""Offline native Hermes install, discovery and request-seam contract.

The provider boundary is a synthetic callback: no account, token or model calls.
"""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
UPSTREAM = Path(sys.argv[1]).resolve()

with tempfile.TemporaryDirectory() as temporary:
    home = Path(temporary)
    config = home / ".config" / "ace"
    config.mkdir(parents=True)
    key = config / "local-bifrost-workspace-key"
    key.write_text(bytes(range(32)).hex())
    key.chmod(0o600)
    hermes_home = home / ".hermes"
    hermes_home.mkdir()
    (hermes_home / "config.yaml").write_text(
        "model: openai-codex/gpt-6-luna\nagent:\n  reasoning_effort: xhigh\n",
        encoding="utf-8",
    )
    env = {**os.environ, "HOME": str(home), "HERMES_HOME": str(hermes_home), "TERMINAL_CWD": str(UPSTREAM)}
    # Real Hermes config writer; no operator profile or credentials.
    subprocess.run([sys.executable, "-B", str(ROOT / "scripts/install-hermes-worktree-routing.py"),
                    "--source", str(UPSTREAM), "--runtime"], env=env, check=True)
    script = r"""
import os
from pathlib import Path
import sys
import types

sys.path.insert(0, sys.argv[1])
from agent import conversation_loop, turn_api_call, auxiliary_client
from hermes_cli.plugins import discover_plugins
from hermes_cli.config import load_config_readonly
from hermes_cli.runtime_provider import _pool_entry_mode_and_url
from tools.terminal_tool import get_session_cwd, record_session_cwd, clear_session_cwd

relay_calls = {}
def fake_relay(client, request, *args, **kwargs):
    relay_calls["request"] = request
    return request
def fake_turn(agent, user_message, conversation_history=None, stream_callback=None, task_id=None, **kwargs):
    client = auxiliary_client.CodexAuxiliaryClient(types.SimpleNamespace(base_url="http://127.0.0.1:8080/chatgpt_passthrough/backend-api/codex", api_key="fixture"), "fixture-model")
    if getattr(agent, "raw_aux_fixture", False):
        client = client._real_client
    return auxiliary_client._relay_sync_completion(client, {"extra_headers": {}})
conversation_loop.run_conversation = fake_turn
auxiliary_client._relay_sync_completion = fake_relay

cfg = load_config_readonly()
assert cfg["delegation"]["worktree_isolation"] is True
assert "ace-workspace-routing" in cfg["plugins"]["enabled"]
assert cfg["model"]["default"] == "openai-codex/gpt-6-luna", "routing install must preserve the selected model"
assert cfg["model"]["base_url"] == "http://127.0.0.1:8080/chatgpt_passthrough/backend-api/codex"
api_mode, effective_url = _pool_entry_mode_and_url(
    "openai-codex", None, cfg["model"], "gpt-6-luna",
    "https://chatgpt.com/backend-api/codex",
)
assert api_mode == "codex_responses"
assert effective_url == cfg["model"]["base_url"], (
    "Codex subscription resolver must route only to the configured Bifrost endpoint; "
    f"resolved={effective_url}"
)
assert cfg["agent"]["reasoning_effort"] == "xhigh", "routing install must preserve reasoning effort"
discover_plugins()
assert getattr(conversation_loop.run_conversation, "_ace_workspace_binding", None), "native plugin registration failed"
assert conversation_loop.perform_api_call is turn_api_call.perform_api_call
assert hasattr(auxiliary_client._relay_sync_completion, "__wrapped__")
assert hasattr(auxiliary_client._relay_async_completion, "__wrapped__")
assert hasattr(auxiliary_client._relay_sync_stream, "__wrapped__")
assert hasattr(auxiliary_client._resolve_codex_credential_and_base, "__wrapped__")
# A fixture token exercises the actual native singleton resolution and config
# helper; no auth.json, refresh, provider call or external network is involved.
from unittest.mock import patch
with patch.object(auxiliary_client, "_select_pool_entry", return_value=(False, None)), \
        patch.object(auxiliary_client, "_read_codex_singleton_token", return_value="fixture"):
    credential, aux_base = auxiliary_client._resolve_codex_credential_and_base()
    assert credential == "fixture"
    assert aux_base == cfg["model"]["base_url"]

# A request outside an admitted turn must not accidentally use the root.
client = auxiliary_client.CodexAuxiliaryClient(types.SimpleNamespace(base_url="http://127.0.0.1:8080/chatgpt_passthrough/backend-api/codex", api_key="fixture"), "fixture-model")
try:
    auxiliary_client._relay_sync_completion(client, {})
except RuntimeError as exc:
    assert str(exc) == "ACE_HERMES_WORKSPACE_SCOPE_REQUIRED"
else:
    raise AssertionError("unscoped auxiliary attempt was admitted")
# A child without a native worktree must fail before entering the upstream loop.
agent = types.SimpleNamespace(session_id="test-child", is_subagent=True)
task = "ace-child-without-worktree"
record_session_cwd(task, sys.argv[2])
try:
    try:
        conversation_loop.run_conversation(agent, "fixture", task_id=task)
    except RuntimeError as exc:
        assert str(exc) == "ACE_HERMES_CHILD_WORKTREE_REQUIRED"
    else:
        raise AssertionError("unbound child was admitted")
finally:
    clear_session_cwd(task)
# A nested child inheriting a registered parent checkout must also fail.
# Use the disposable Hermes profile, not the operator checkout's Git registry.
import subprocess
import tempfile
with tempfile.TemporaryDirectory() as repo:
    # The plugin binding is already installed for ROOT, so exercise its pure
    # selector using the exact installed plugin copy and an isolated fixture.
    import importlib.util
    from hermes_constants import get_hermes_home
    plugin_path = get_hermes_home() / "plugins/ace-workspace-routing/__init__.py"
    spec = importlib.util.spec_from_file_location("ace_routing_probe", plugin_path)
    routing = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(routing)
    assert get_session_cwd("root-first-turn") is None
    assert routing.session_workspace_cwd("root-first-turn", False) == str(Path(sys.argv[1]))
    os.environ["TERMINAL_CWD"] = str(Path(sys.argv[2]))
    root_agent = types.SimpleNamespace(session_id="root-session", is_subagent=False)
    routed = conversation_loop.run_conversation(root_agent, "root query", task_id="root-signed-turn")
    headers = routed["extra_headers"]
    assert headers["x-bf-ace-workspace"] == "root"
    assert headers["x-bf-session-id"] == "root-session"
    assert headers["x-bf-ace-workspace-proof"].startswith("v1:")
    assert "request" in relay_calls
    root_agent.raw_aux_fixture = True
    try:
        conversation_loop.run_conversation(root_agent, "raw auxiliary fixture", task_id="root-signed-turn")
    except RuntimeError as exc:
        assert str(exc) == "ACE_HERMES_AUX_NATIVE_RESPONSES_REQUIRED"
    else:
        raise AssertionError("raw Chat-shaped auxiliary client was admitted")
    finally:
        root_agent.raw_aux_fixture = False

    record_session_cwd("root-recorded-turn", str(Path(sys.argv[2])))
    assert routing.session_workspace_cwd("root-recorded-turn", False) == str(Path(sys.argv[2]))
    clear_session_cwd("root-recorded-turn")
    def git(*args):
        subprocess.run(["git", "-C", repo, *args], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    git("init", "-q")
    git("-c", "user.name=ACE", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-qm", "base")
    parent = Path(repo) / ".worktrees/subagent-parent"
    git("worktree", "add", "-q", "--detach", str(parent), "HEAD")
    assert routing.selector_for(repo, parent, True, "parent").endswith("subagent-parent")
    try:
        routing.selector_for(repo, parent, True, "nested")
    except RuntimeError as exc:
        assert str(exc) == "ACE_HERMES_CHILD_WORKTREE_MISMATCH"
    else:
        raise AssertionError("nested child admitted to parent worktree")
print("Pinned native Hermes plugin discovery and fail-closed request seams: PASS")
"""
    subprocess.run([sys.executable, "-B", "-c", script, str(UPSTREAM), str(ROOT)],
                   env=env, cwd=ROOT, check=True)

with tempfile.TemporaryDirectory() as temporary:
    home = Path(temporary)
    config = home / ".config" / "ace"
    config.mkdir(parents=True)
    key = config / "local-bifrost-workspace-key"
    key.write_text(bytes(range(32)).hex())
    key.chmod(0o600)
    hermes_home = home / ".hermes"
    hermes_home.mkdir()
    stale_environment = hermes_home / ".env"
    stale_environment.write_text("HERMES_CODEX_BASE_URL=https://legacy.invalid/codex\n", encoding="utf-8")
    stale_environment.chmod(0o600)
    (hermes_home / "config.yaml").write_text(
        "terminal:\n  backend: local\n",
        encoding="utf-8",
    )
    endpoint = "http://127.0.0.1:8080/chatgpt_passthrough/backend-api/codex"
    env = {
        key: value for key, value in os.environ.items()
        if key != "HERMES_CODEX_BASE_URL"
    }
    ssh_key = home / "task-shell-key"
    ssh_key.write_text("test-only key path; no connection is opened", encoding="utf-8")
    ssh_key.chmod(0o600)
    task_source = home / "frozen-task"
    task_source.mkdir()
    subprocess.run(["git", "-C", str(task_source), "init", "-q"], check=True)
    (task_source / "fixture.txt").write_text("frozen fixture\n")
    subprocess.run(["git", "-C", str(task_source), "add", "fixture.txt"], check=True)
    subprocess.run(["git", "-C", str(task_source), "-c", "user.name=ACE", "-c",
                    "user.email=fixture@example.invalid", "commit", "-qm", "base"], check=True)
    env.update({
        "ACE_LOCAL_WORKSPACE_ROOT": str(task_source),
        "ACE_LOCAL_WORKSPACE_ID": "ace-probe-external-workspace",
        "HOME": str(home),
        "HERMES_HOME": str(hermes_home),
        "TERMINAL_CWD": str(UPSTREAM),
        "ACE_AGENT_TASK_SHELL_HOST": "127.0.0.1",
        "ACE_AGENT_TASK_SHELL_USER": "task",
        "ACE_AGENT_TASK_SHELL_PORT": "22222",
        "ACE_AGENT_TASK_SHELL_KEY": str(ssh_key),
        "ACE_AGENT_TASK_SHELL_CWD": "/workspace/trpc",
    })
    install = subprocess.run(
        [
            sys.executable,
            "-B",
            str(ROOT / "scripts/install-hermes-worktree-routing.py"),
            "--source",
            str(UPSTREAM),
            "--runtime",
            "--terminal-backend",
            "k3s-task-shell",
            "--endpoint",
            endpoint,
        ],
        env=env,
        cwd=ROOT,
        text=True,
        capture_output=True,
        check=False,
    )
    assert install.returncode == 0, (
        "The routing installer must accept the read-only K3s task-shell backend: "
        + install.stderr
    )
    native_install = subprocess.run(
        [
            sys.executable,
            "-B",
            str(ROOT / "scripts/install-hermes-worktree-routing.py"),
            "--source",
            str(UPSTREAM),
            "--runtime",
            "--native-cbm",
            str(UPSTREAM / ".venv/bin/python"),
            "--terminal-backend",
            "k3s-task-shell",
            "--endpoint",
            endpoint,
        ],
        env=env,
        cwd=ROOT,
        text=True,
        capture_output=True,
        check=False,
    )
    assert native_install.returncode != 0
    assert "Native CBM executable digest mismatch" in native_install.stderr, native_install.stderr
    config_read = subprocess.run(
        [
            sys.executable,
            "-B",
            "-c",
            "from hermes_cli.config import load_config_readonly; import json; c=load_config_readonly(); print(json.dumps({k: c.get(k) for k in ('terminal', 'model', 'plugins')}))",
        ],
        env=env,
        cwd=UPSTREAM,
        text=True,
        capture_output=True,
        check=True,
    )
    installed = json.loads(config_read.stdout)
    binding = json.loads((hermes_home / "plugins/ace-workspace-routing/binding.json").read_text())
    assert binding["root"] == str(task_source)
    task_binding = json.loads((hermes_home / "plugins/k3s-task-shell/task-binding.json").read_text())
    assert task_binding["hostRoot"] == str(task_source)
    assert task_binding["remoteRoot"] == "/workspace/trpc"
    assert binding["workspaceId"] == "ace-probe-external-workspace"
    assert installed["terminal"]["backend"] == "k3s-task-shell"
    assert installed["model"]["base_url"] == endpoint
    assert installed["model"]["provider"] == "openai-codex"
    assert "ace-workspace-routing" in installed["plugins"]["enabled"]
    environment = (hermes_home / ".env").read_text(encoding="utf-8")
    assert "ACE_AGENT_GATEWAY_BASE_URL" in environment
    assert endpoint in environment

    assert "HERMES_CODEX_BASE_URL" not in environment
    print("Pinned native Hermes K3s task-shell setup and agent-neutral route config: PASS")

    k3s_script = r"""
import sys
import types
import shlex
import subprocess
from pathlib import Path

sys.path.insert(0, sys.argv[1])
from agent import auxiliary_client, conversation_loop
from agent.terminal_env_registry import get_provider
from hermes_cli.plugins import discover_plugins
from tools.terminal_tool import clear_session_cwd, record_session_cwd

relay_calls = []
def fake_relay(client, request, *args, **kwargs):
    relay_calls.append(request)
    return request
def fake_turn(agent, user_message, conversation_history=None, stream_callback=None, task_id=None, **kwargs):
    client = auxiliary_client.CodexAuxiliaryClient(types.SimpleNamespace(base_url="http://127.0.0.1:8080/chatgpt_passthrough/backend-api/codex", api_key="fixture"), "fixture-model")
    return auxiliary_client._relay_sync_completion(client, {"extra_headers": {}})
conversation_loop.run_conversation = fake_turn
auxiliary_client._relay_sync_completion = fake_relay

discover_plugins()
provider = get_provider("k3s-task-shell")
assert provider is not None, "the selected K3s task-shell provider must be registered"
assert provider.is_available(), "the selected K3s task-shell provider must be configured"
assert provider.default_cwd == "/workspace/trpc"
assert provider.skip_container_guards is False
assert provider.session_isolated_when_nonpersistent is False
assert {"HERMES_HOME", "ACE_AGENT_TASK_SHELL_KEY", "ACE_AGENT_GATEWAY_BASE_URL",
        "TMPDIR", "TMP", "TEMP"}.issubset(provider.strip_env_keys)
provider_module = sys.modules[provider.__class__.__module__]
real_k3s_environment = provider_module.K3sSSHEnvironment
# No network: exercise the exact native SSH command seam without a connection.
ssh_base = provider_module.SSHEnvironment
native_build = ssh_base._build_ssh_command
native_popen = provider_module._popen_bash
native_calls = []
def fake_build(self, extra_args=None, send_env=()):
    native_calls.append(tuple(send_env))
    return ["ssh", "task@127.0.0.1"]
def fake_popen(argv, stdin_data):
    return argv, stdin_data
ssh_base._build_ssh_command = fake_build
provider_module._popen_bash = fake_popen
try:
    ssh_environment = object.__new__(real_k3s_environment)
    ssh_environment._workspace_root = sys.argv[3]
    ssh_environment._source_commit = provider.source_binding["sourceCommit"]
    command = ssh_environment._build_ssh_command(send_env=("FIXTURE_HOST_SECRET",))
    assert "FIXTURE_HOST_SECRET" not in command
    assert "ForwardAgent=no" in command and "ControlPath=none" in command
    assert "IdentityAgent=none" in command and "/dev/null" in command
    assert "StrictHostKeyChecking=yes" in command
    argv, stdin = ssh_environment._run_bash("printf test", stdin_data="fixture")
    assert stdin == "fixture" and "FIXTURE_HOST_SECRET" not in argv
    # The quoted SSH command tail can be run on a disposable local fixture.
    # This proves the guard and command are in one invocation, not live pod isolation.
    script = shlex.split(argv[-1])[0]
    result = subprocess.run(["bash", "-c", script], capture_output=True, text=True)
    assert result.returncode == 0 and result.stdout == "test", result
    fixture = Path(sys.argv[3]) / "fixture.txt"
    fixture.write_text("changed fixture\n")
    try:
        result = subprocess.run(["bash", "-c", script], capture_output=True, text=True)
        assert result.returncode == 126 and "ACE_TASK_SOURCE_BINDING_MISMATCH" in result.stderr
        assert result.stdout == ""
    finally:
        fixture.write_text("frozen fixture\n")
    ssh_environment._source_commit = "0" * 40
    wrong_argv, _ = ssh_environment._run_bash("printf forbidden")
    result = subprocess.run(["bash", "-c", shlex.split(wrong_argv[-1])[0]], capture_output=True, text=True)
    assert result.returncode == 126 and result.stdout == ""
    assert native_calls == [(), (), ()]
finally:
    ssh_base._build_ssh_command = native_build
    provider_module._popen_bash = native_popen
created_environments = []
class SSHEnvironmentProbe:
    def __init__(self, **kwargs):
        self.kwargs = kwargs
        created_environments.append(self)
provider_module.K3sSSHEnvironment = SSHEnvironmentProbe
try:
    host_cwd = "/home/rdpadminuser/evidence/cbm-savings-e2e-2026-12-03/trpc-05ad118"
    host_path_env = provider.create_environment(cwd=host_cwd, timeout=30)
    nested_env = provider.create_environment(cwd="/workspace/trpc/packages/server", timeout=30)
    traversal_env = provider.create_environment(cwd="/workspace/trpc/../../etc", timeout=30)
finally:
    provider_module.K3sSSHEnvironment = real_k3s_environment
assert host_path_env.kwargs["cwd"] == "/workspace/trpc"
assert host_path_env.kwargs["workspace_root"] == "/workspace/trpc"
assert nested_env.kwargs["cwd"] == "/workspace/trpc/packages/server"
assert traversal_env.kwargs["cwd"] == "/workspace/trpc"
assert all(env.kwargs["sync_files"] is False and env.kwargs["persistent"] is False
           for env in created_environments)
assert all(env.kwargs["source_commit"] == provider.source_binding["sourceCommit"] for env in created_environments)
assert all(env.kwargs["host"] == "127.0.0.1" and env.kwargs["user"] == "task"
           for env in created_environments)

task = "k3s-root-session"
record_session_cwd(task, "/workspace/trpc")
root_agent = types.SimpleNamespace(session_id="k3s-root-session", is_subagent=False)
try:
    routed = conversation_loop.run_conversation(root_agent, "root query", task_id=task)
finally:
    clear_session_cwd(task)
assert routed["extra_headers"]["x-bf-ace-workspace"] == "root"
assert routed["extra_headers"]["x-bf-session-id"] == "k3s-root-session"
assert len(relay_calls) == 1

# A session in the ACE checkout is not the selected external host workspace.
record_session_cwd(task, sys.argv[2])
try:
    try:
        conversation_loop.run_conversation(root_agent, "wrong host root", task_id=task)
    except RuntimeError as exc:
        assert str(exc) == "ACE_HERMES_WORKSPACE_OUTSIDE_ROOT"
    else:
        raise AssertionError("an unrelated host checkout acquired the remote root selector")
finally:
    clear_session_cwd(task)
assert len(relay_calls) == 1

# Scope-aware backend selection, not the static terminal config, controls routing.
from tools import terminal_tool
native_scope = terminal_tool._session_scope
terminal_tool._session_scope = lambda: types.SimpleNamespace(env_type="ssh")
try:
    try:
        conversation_loop.run_conversation(root_agent, "wrong backend", task_id=task)
    except RuntimeError as exc:
        assert str(exc) == "ACE_HERMES_HARBOR_TASK_SHELL_UNAVAILABLE"
    else:
        raise AssertionError("an unsupported effective terminal backend was admitted")
finally:
    terminal_tool._session_scope = native_scope
assert len(relay_calls) == 1

child_task = "k3s-child-session"
record_session_cwd(child_task, "/workspace/trpc")
child_agent = types.SimpleNamespace(session_id=child_task, is_subagent=True, _subagent_id="child")
try:
    try:
        conversation_loop.run_conversation(child_agent, "child query", task_id=child_task)
    except RuntimeError as exc:
        assert str(exc) == "ACE_HERMES_K3S_TASK_SHELL_CHILD_UNSUPPORTED"
    else:
        raise AssertionError("a K3s shell without registered child workspaces admitted a child")
finally:
    clear_session_cwd(child_task)
assert len(relay_calls) == 1, "the rejected child must not reach the Gateway"
print("K3s task-shell workspace routing and child isolation: PASS")
"""
    subprocess.run(
        [sys.executable, "-B", "-c", k3s_script, str(UPSTREAM), str(ROOT), str(task_source)],
        env=env,
        cwd=ROOT,
        check=True,
    )
