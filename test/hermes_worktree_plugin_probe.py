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
    env = {**os.environ, "HOME": str(home), "HERMES_HOME": str(home / ".hermes")}
    # Real Hermes config writer; no operator profile or credentials.
    subprocess.run([sys.executable, "-B", str(ROOT / "scripts/install-hermes-worktree-routing.py"),
                    "--source", str(UPSTREAM), "--runtime"], env=env, check=True)
    script = r"""
import os
from pathlib import Path
import sys
import types
from unittest.mock import patch

sys.path.insert(0, sys.argv[1])
from agent import conversation_loop, turn_api_call, auxiliary_client
from hermes_cli.plugins import discover_plugins
from hermes_cli.config import load_config_readonly
from tools.terminal_tool import record_session_cwd, clear_session_cwd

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
print("Pinned native Hermes plugin discovery and fail-closed request seams: PASS")
"""
    subprocess.run([sys.executable, "-B", "-c", script, str(UPSTREAM), str(ROOT)],
                   env=env, cwd=ROOT, check=True)
