"""Offline native Hermes install, discovery and request-seam contract.

The provider boundary is a synthetic callback: no account, token or model calls.
"""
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
    env = {**os.environ, "HOME": str(home), "HERMES_HOME": str(home / ".hermes"), "TERMINAL_CWD": str(UPSTREAM)}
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
from tools.terminal_tool import get_session_cwd, record_session_cwd, clear_session_cwd

relay_calls = {}
def fake_relay(client, request, *args, **kwargs):
    relay_calls["request"] = request
    return request
def fake_turn(agent, user_message, conversation_history=None, stream_callback=None, task_id=None, **kwargs):
    client = types.SimpleNamespace(base_url="http://127.0.0.1:8080/chatgpt_passthrough/backend-api/codex")
    return auxiliary_client._relay_sync_completion(client, {"extra_headers": {}})
conversation_loop.run_conversation = fake_turn
auxiliary_client._relay_sync_completion = fake_relay

cfg = load_config_readonly()
assert cfg["delegation"]["worktree_isolation"] is True
assert "ace-workspace-routing" in cfg["plugins"]["enabled"]
discover_plugins()
assert getattr(conversation_loop.run_conversation, "_ace_workspace_binding", None), "native plugin registration failed"
assert conversation_loop.perform_api_call is turn_api_call.perform_api_call
assert hasattr(auxiliary_client._relay_sync_completion, "__wrapped__")
assert hasattr(auxiliary_client._relay_async_completion, "__wrapped__")
assert hasattr(auxiliary_client._relay_sync_stream, "__wrapped__")
# A request outside an admitted turn must not accidentally use the root.
client = types.SimpleNamespace(base_url="http://127.0.0.1:8080/chatgpt_passthrough/backend-api/codex")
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
