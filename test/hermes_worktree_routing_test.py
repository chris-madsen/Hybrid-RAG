import concurrent.futures
import importlib.util
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("routing", ROOT / "integrations/hermes/ace-workspace-routing/__init__.py")
routing = importlib.util.module_from_spec(spec)
spec.loader.exec_module(routing)


class WorktreeRouting(unittest.TestCase):
    def test_native_git_worktrees_and_signed_requests(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            def git(*args):
                subprocess.run(["git", "-C", str(root), *args], check=True,
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            git("init", "-q")
            (root / "fixture.ts").write_text("export const value = true;\n")
            git("add", ".")
            git("-c", "user.name=ACE", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "fixture")
            children = [root / ".worktrees" / ("subagent-" + name) for name in ("one", "two")]
            for child in children:
                git("worktree", "add", "-q", "--detach", str(child), "HEAD")
            with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
                results = list(pool.map(lambda p: routing.selector_for(
                    root, p, p != root, p.name.removeprefix("subagent-") if p != root else None),
                    [root, *children]))
            self.assertEqual(results, ["root", "hermes-worktree:.worktrees/subagent-one",
                                       "hermes-worktree:.worktrees/subagent-two"])
            with self.assertRaisesRegex(RuntimeError, "CHILD_WORKTREE_REQUIRED"):
                routing.selector_for(root, root, True)
            nested = children[0] / ".worktrees" / "subagent-nested"
            git("worktree", "add", "-q", "--detach", str(nested), "HEAD")
            self.assertEqual(routing.selector_for(root, nested, True, "nested"),
                             "hermes-worktree:.worktrees/subagent-one/.worktrees/subagent-nested")
            with self.assertRaisesRegex(RuntimeError, "CHILD_WORKTREE_MISMATCH"):
                routing.selector_for(root, children[0], True, "nested")
            with self.assertRaisesRegex(RuntimeError, "CHILD_WORKTREE_MISMATCH"):
                routing.selector_for(root, children[1], True, "one")
            with self.assertRaisesRegex(RuntimeError, "CHILD_ID_REQUIRED"):
                routing.selector_for(root, children[0], True)
            with patch.dict(os.environ, {"GIT_CONFIG_COUNT": "1", "GIT_CONFIG_KEY_0": "core.worktree",
                                         "GIT_CONFIG_VALUE_0": str(children[0])}):
                self.assertEqual(routing.selector_for(root, root, False), "root")
            master = bytes(range(32))
            key = routing.workspace_routing_key(master, "fixture-workspace", root)
            self.assertNotEqual(key, routing.workspace_routing_key(master, "other-workspace", root))
            self.assertNotEqual(key, routing.workspace_routing_key(master, "fixture-workspace", children[0]))
            headers = routing.signed_headers(key, results[1], "session-one", now=1800000000)
            self.assertEqual(headers["x-bf-ace-workspace"], results[1])
            self.assertNotEqual(headers["x-bf-ace-workspace-proof"],
                                routing.signed_headers(key, results[2], "session-one", now=1800000000)["x-bf-ace-workspace-proof"])
            bound = routing.bind_headers({"input": "fixture", "extra_headers": {
                "X-Bf-Ace-Workspace": "root", "X-Workspace-Id": "other", "x-keep": "yes"}},
                key, results[1], "session-one")
            self.assertEqual(bound["extra_headers"]["x-bf-ace-workspace"], results[1])
            self.assertNotIn("X-Workspace-Id", bound["extra_headers"])
            self.assertEqual(bound["extra_headers"]["x-keep"], "yes")
            keyfile = root / "routing-key"
            keyfile.write_text(key.hex())
            os.chmod(keyfile, 0o600)
            self.assertEqual(routing.read_key(keyfile), key)
            os.chmod(keyfile, 0o644)
            with self.assertRaisesRegex(RuntimeError, "PERMISSIONS"):
                routing.read_key(keyfile)


if __name__ == "__main__":
    unittest.main()
