from contextlib import closing
import concurrent.futures
import importlib.util
import json
import os
from pathlib import Path
import sqlite3
import shutil
import subprocess
import sys
import tempfile
import unittest
from types import ModuleType, SimpleNamespace
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("routing", ROOT / "integrations/hermes/ace-workspace-routing/__init__.py")
routing = importlib.util.module_from_spec(spec)
spec.loader.exec_module(routing)


class WorktreeRouting(unittest.TestCase):
    def test_fork_and_guard_execution_seams_are_exact(self):
        import hashlib

        def blob(data):
            return hashlib.sha1(f"blob {len(data)}\0".encode() + data,
                                usedforsecurity=False).hexdigest()

        names = ("model_tools.py", "agent/tool_executor.py", "toolsets.py")
        self.assertEqual(set(routing.HARBOR_BRIDGE_RECOVERY_BLOBS), set(names))
        self.assertEqual(routing.HARBOR_BRIDGE_RECOVERY_BLOBS, {
            names[0]: "ab8360d1dafae8f27aca6ba014649c2975eff2f0",
            names[1]: "a102d00f617a30caffadc11df4a7e23c7de88703",
            names[2]: "9586bc5ff5f6892031bb13ccd187dd609a8029ee",
        })
        self.assertEqual(routing.HARBOR_STRUCTURED_READ_BLOBS, {
            "agent/turn_context.py": "d84a2cf1eec0294b2b89ed65840131029696566f",
            "agent/file_result_replay.py": "f4368a57979452ade2ebe21e047e295d09c9f6da",
            "tools/file_operations.py": "77dcaa7e1fa9fb070fd33c0bc9bdb9a401f4e721",
            "tools/file_tools.py": "05798c3894fe0a76d9570dd23de6e3d6ecca4aee",
            "tools/file_structured_read.py": "6a6d122d118f2f8938d3717e0350c4f8e26acbb7",
            "tools/terminal_tool.py": "bd96161206e523021b7e5d45fba08800caed425d"
        })
        self.assertEqual(routing.HARBOR_SHARED_OAUTH_BLOBS, {
            "hermes_cli/auth_codex.py": "546cd56b1c142ae9a2f961d114930d2ffc2df3ab",
            "hermes_cli/harbor_oauth_refresh.py": "cdf861add9989a78498b073a229351f1a94be977",
        })
        bridge_names = names
        names = names + tuple(routing.HARBOR_STRUCTURED_READ_BLOBS) + tuple(routing.FORK_RUNTIME_BLOBS) + tuple(routing.HARBOR_SHARED_OAUTH_BLOBS)
        stock = {name: ("stock " + name).encode() for name in names}
        patched = {name: ("approved " + name).encode() for name in names}
        guard_name = "hermes_cli/ace_sdlc_guard.py"
        guard_files = {guard_name: b"approved guard", "gateway/session_kanban.py": b"approved gateway guard"}
        connect = "hermes_cli/kanban_db_connect.py"
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            for name in (*names, connect, *guard_files):
                (root / name).parent.mkdir(parents=True, exist_ok=True)
            (root / connect).write_bytes(b"fixture connect")
            # Substitute synthetic content pins for this unit test only. The
            # production exact blobs are also exercised in the native Runner probe.
            stock_pins = {name: blob(data) for name, data in stock.items()}
            patched_pins = {name: blob(data) for name, data in patched.items()}
            stamp = root / "install-stamp.json"

            def write_pair(files, commit):
                for name, data in files.items():
                    (root / name).write_bytes(data)
                stamp.write_text(json.dumps({"commit": commit, "dirty": False}))

            real_sha1 = hashlib.sha1
            def fixture_sha1(data, **kwargs):
                if data == b"blob 15\0fixture connect":
                    return SimpleNamespace(hexdigest=lambda: "27fcf568db9c4a67a349dd53f17748b55897cf6c")
                return real_sha1(data, **kwargs)

            with patch.object(routing, "PINNED_BLOBS", stock_pins), \
                 patch.object(routing, "HARBOR_BRIDGE_RECOVERY_BLOBS", {k: patched_pins[k] for k in bridge_names}), \
                 patch.object(routing, "HARBOR_STRUCTURED_READ_BLOBS", {k: patched_pins[k] for k in routing.HARBOR_STRUCTURED_READ_BLOBS}), \
                 patch.object(routing, "FORK_RUNTIME_BLOBS", {k: patched_pins[k] for k in routing.FORK_RUNTIME_BLOBS}), \
                 patch.object(routing, "HARBOR_SHARED_OAUTH_BLOBS", {k: patched_pins[k] for k in routing.HARBOR_SHARED_OAUTH_BLOBS}), \
                 patch.object(routing, "GUARDED_BLOBS", {k: blob(v) for k, v in guard_files.items()}), \
                 patch.object(routing.hashlib, "sha1", side_effect=fixture_sha1):
                write_pair(patched, routing.HARBOR_PINNED_COMMIT)
                self.assertEqual(routing.verify_source(root, harbor=True), root)
                self.assertEqual(routing.verify_source(root), root)
                with self.assertRaisesRegex(RuntimeError, "KANBAN_GUARD_REQUIRED"):
                    routing.verify_source(root, require_guard=True)
                (root / names[0]).write_bytes(stock[names[0]])
                with self.assertRaisesRegex(RuntimeError, "UNSUPPORTED_EXECUTION_SEAM"):
                    routing.verify_source(root, harbor=True)
                write_pair(patched, routing.PINNED_COMMIT)
                with self.assertRaisesRegex(RuntimeError, "UNSUPPORTED_INSTALL_STAMP"):
                    routing.verify_source(root, harbor=True)
                with self.assertRaisesRegex(RuntimeError, "UNSUPPORTED_EXECUTION_SEAM"):
                    routing.verify_source(root)
                write_pair(stock, routing.PINNED_COMMIT)
                self.assertEqual(routing.verify_source(root), root)
                with self.assertRaisesRegex(RuntimeError, "UNSUPPORTED_INSTALL_STAMP"):
                    routing.verify_source(root, harbor=True)
                write_pair(patched, routing.LEGACY_FORK_COMMIT)
                for name in routing.HARBOR_SHARED_OAUTH_BLOBS:
                    (root / name).write_bytes(stock[name])
                self.assertEqual(routing.verify_source(root), root)
                with self.assertRaisesRegex(RuntimeError, "UNSUPPORTED_INSTALL_STAMP"):
                    routing.verify_source(root, harbor=True)
                write_pair(patched, routing.HARBOR_PINNED_COMMIT)
                for name, data in guard_files.items():
                    (root / name).write_bytes(data)
                self.assertEqual(routing.verify_source(root, require_guard=True), root)
                with self.assertRaisesRegex(RuntimeError, "UNSUPPORTED_INSTALL_STAMP"):
                    routing.verify_source(root, harbor=True)
                for name in (names[-1], guard_name):
                    original = (root / name).read_bytes()
                    (root / name).write_bytes(b"tampered")
                    with self.assertRaisesRegex(RuntimeError, "UNSUPPORTED_EXECUTION_SEAM"):
                        routing.verify_source(root, require_guard=True)
                    (root / name).write_bytes(original)
                # Guard cannot legitimize an unknown commit or dirty package stamp.
                stamp.write_text(json.dumps({"commit": "a" * 40, "dirty": False}))
                with self.assertRaisesRegex(RuntimeError, "UNSUPPORTED_INSTALL_STAMP"):
                    routing.verify_source(root, require_guard=True)
                stamp.write_text(json.dumps({"commit": routing.HARBOR_PINNED_COMMIT, "dirty": True}))
                with self.assertRaisesRegex(RuntimeError, "UNSUPPORTED_INSTALL_STAMP"):
                    routing.verify_source(root, require_guard=True)
                write_pair(stock, routing.PINNED_COMMIT)
                self.assertEqual(routing.verify_source(root, require_guard=True), root)

    def test_pnpm_shared_defaults_and_profile_guidance(self):
        spec = importlib.util.spec_from_file_location(
            "ace_pnpm_runtime", ROOT / "integrations/hermes/ace-workspace-routing/pnpm_runtime.py")
        pm = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(pm)
        with tempfile.TemporaryDirectory() as temporary:
            base = Path(temporary)
            root = base / "repository"
            root.mkdir()
            store, cache = pm.state_dirs(base / "pnpm", root)
            cfg = routing.docker_worktree_settings(root, {"docker_env": {"OTHER": "keep"}})
            cfg["docker_env"] = {"OTHER": "keep"}
            cfg = pm.docker_settings(cfg, store, cache, base / "dist", base / "launcher")
            self.assertIn(f"{store}:{store}", cfg["docker_volumes"])
            self.assertIn(f"{cache}:{cache}", cfg["docker_volumes"])
            self.assertIn(f"{root}:/workspace", cfg["docker_volumes"])
            self.assertEqual(cfg["docker_env"], {"OTHER": "keep", **pm.environment(store, cache)})
            self.assertEqual(pm.docker_settings(cfg, store, cache, base / "dist", base / "launcher"), cfg)
            self.assertFalse(cfg["container_persistent"])
            with self.assertRaises(RuntimeError):
                pm.state_dirs(root / "disposable", root)
        previous = "User-authored identity.\n"
        guidance = pm.profile_guidance(previous)
        self.assertTrue(guidance.startswith(previous))
        self.assertIn("use pnpm, not npm or npx", guidance)
        self.assertEqual(pm.profile_guidance(guidance), guidance)

    def test_native_background_cwd_is_quoted_and_failure_never_runs_command(self):
        with tempfile.TemporaryDirectory() as directory:
            child = Path(directory) / "child's worktree"
            child.mkdir()
            command = routing.native_background_command('printf "%s" "$PWD"', str(child))
            result = subprocess.run(["bash", "-lc", command], capture_output=True, text=True)
            self.assertEqual(result.returncode, 0)
            self.assertEqual(result.stdout, str(child))
            result = subprocess.run(["bash", "-lc", routing.native_background_command(
                "printf forbidden", str(child / "missing"))], capture_output=True, text=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(result.stdout, "")
        with self.assertRaises(RuntimeError):
            routing.native_background_command("true", "relative/path")

    def test_native_docker_worktree_config(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            cfg = routing.docker_worktree_settings(root, {"docker_volumes": ["cache:/cache"]})
            self.assertEqual(cfg["backend"], "docker")
            self.assertEqual(cfg["docker_volumes"], [
                f"{root}:/workspace", f"{root}:{root}", "cache:/cache"])
            self.assertTrue(cfg["docker_run_as_host_user"])
            self.assertIs(cfg["container_persistent"], False)
            self.assertIs(cfg["docker_persist_across_processes"], False)
            routing.check_docker_worktrees(root, cfg)
            self.assertEqual(routing.docker_host_cwd(root, "/workspace/.worktrees/subagent-left"),
                             root / ".worktrees/subagent-left")
            self.assertEqual(routing.docker_host_cwd(root, root), root)
            with self.assertRaisesRegex(RuntimeError, "MOUNT_CONFLICT"):
                routing.docker_worktree_settings(root, {"docker_volumes": ["elsewhere:/workspace"]})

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


    def test_harbor_service_endpoint_is_scoped_to_prederived_binding(self):
        endpoint = "http://bifrost.ace-local.svc.cluster.local:8080/chatgpt_passthrough/backend-api/codex"
        self.assertEqual(routing.validate_endpoint(endpoint, harbor=True), endpoint)
        with self.assertRaisesRegex(RuntimeError, "GATEWAY_ENDPOINT_INVALID"):
            routing.validate_endpoint(endpoint)
        for invalid in (
            endpoint.replace(":8080", ":8081"),
            endpoint.replace("bifrost.ace-local.svc.cluster.local", "other.ace-local.svc.cluster.local"),
            "https://chatgpt.com/backend-api/codex",
        ):
            with self.subTest(endpoint=invalid), self.assertRaisesRegex(RuntimeError, "GATEWAY_ENDPOINT_INVALID"):
                routing.validate_endpoint(invalid, harbor=True)

    def test_prederived_gateway_workspace_key_is_loaded_without_rebinding_to_task_root(self):
        derived = bytes.fromhex("a1" * 32)
        with tempfile.TemporaryDirectory() as temporary:
            keyfile = Path(temporary) / "workspace-routing-key"
            keyfile.write_text(derived.hex())
            os.chmod(keyfile, 0o600)
            self.assertEqual(
                routing.workspace_routing_key_for_binding({"routingKeyFile": str(keyfile)}),
                derived,
            )

    def test_remote_workspace_routing_key_matches_the_canonical_host_identity(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = str(Path(temporary).resolve())
            key = bytes.fromhex("5a" * 32)
            host_key = routing.workspace_routing_key(key, "ace-local-workspace-v2", root)
            remote_key = routing.workspace_routing_key_for_identity(
                key, "ace-local-workspace-v2", root)
            self.assertEqual(remote_key, host_key)
            for invalid in ("relative", "/workspace/../repo", "/workspace//repo", "/workspace/repo/"):
                with self.subTest(root=invalid), self.assertRaisesRegex(
                        RuntimeError, "ACE_HERMES_WORKSPACE_ROOT_INVALID"):
                    routing.workspace_routing_key_for_identity(key, "ace-local-workspace-v2", invalid)

    def test_harbor_workspace_signing_requires_the_bound_remote_task_root_and_source(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = str(Path(temporary).resolve())
            provider = SimpleNamespace(
                name="ace_harbor_task",
                workspace_binding={"hostRoot": root, "remoteRoot": "/workspace/trpc",
                                   "sourceCommit": "a" * 40, "sourceTree": "b" * 40,
                                   "taskPodUid": "01234567-89ab-cdef-0123-456789abcdef"},
                verify_workspace_binding=lambda: True,
            )
            agent = ModuleType("agent")
            registry = ModuleType("agent.terminal_env_registry")
            registry.get_provider = lambda name: provider
            agent.terminal_env_registry = registry
            modules = {"agent": agent, "agent.terminal_env_registry": registry}
            with patch.dict("sys.modules", modules), patch.object(
                    routing, "session_workspace_cwd", return_value="/workspace/trpc"):
                self.assertEqual(
                    routing.selector_for_backend(root, "task", False, None, "ace_harbor_task"),
                    "root",
                )
                with patch.object(routing, "session_workspace_cwd", return_value="/workspace/other"):
                    with self.assertRaisesRegex(RuntimeError, "ACE_HERMES_HARBOR_WORKSPACE_PATH_MISMATCH"):
                        routing.selector_for_backend(root, "task", False, None, "ace_harbor_task")
                provider.verify_workspace_binding = lambda: False
                with self.assertRaisesRegex(RuntimeError, "ACE_HERMES_HARBOR_WORKSPACE_SOURCE_MISMATCH"):
                    routing.selector_for_backend(root, "task", False, None, "ace_harbor_task")

    def test_managed_card_binding_rejects_reuse_and_stale_claim(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve() / "repo"
            root.mkdir()
            def git(*args):
                subprocess.run(["git", "-C", str(root), *args], check=True,
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            git("init", "-q")
            (root / "fixture.txt").write_text("fixture\n")
            git("add", ".")
            git("-c", "user.name=ACE", "-c", "user.email=fixture@example.invalid",
                "commit", "-qm", "fixture")
            left = root / ".worktrees" / "subagent-card-left"
            right = root / ".worktrees" / "subagent-card-right"
            git("worktree", "add", "-qb", "ace/left", str(left), "HEAD")
            git("worktree", "add", "-qb", "ace/right", str(right), "HEAD")
            db = Path(temporary) / "board.sqlite"
            with sqlite3.connect(db) as conn:
                conn.execute("CREATE TABLE fixture (id TEXT)")
            context = {"db": str(db), "board": "fixture", "task_id": "t_fixture",
                       "run_id": 1, "claim_lock": "fixture-claim", "profile": "fixture",
                       "workspace": str(left), "branch": "ace/left"}
            card = SimpleNamespace(status="running", current_run_id=1,
                                   claim_lock="fixture-claim", assignee="fixture",
                                   workspace_kind="worktree", workspace_path=str(left),
                                   branch_name="ace/left")
            def verify(claim_is_live=lambda _: True):
                return routing.live_managed_selector(root, context,
                    claim_is_live=claim_is_live, get_task=lambda conn, task_id: card)
            self.assertEqual(verify(), "hermes-worktree:.worktrees/subagent-card-left")
            # A different valid worktree is not a valid substitute for this branch.
            with self.assertRaisesRegex(RuntimeError, "BRANCH_MISMATCH"):
                routing.managed_checkout_selector(root, str(right), "ace/left")
            with self.assertRaisesRegex(RuntimeError, "WORKTREE_REQUIRED"):
                routing.managed_checkout_selector(root, str(root), "ace/left")
            alias = root / "alias"
            alias.symlink_to(left, target_is_directory=True)
            with self.assertRaisesRegex(RuntimeError, "WORKSPACE_ALIAS"):
                routing.managed_checkout_selector(root, str(alias), "ace/left")
            with self.assertRaisesRegex(RuntimeError, "CLAIM_STALE"):
                verify(lambda _: False)
            freshness = iter([True, False])
            with self.assertRaisesRegex(RuntimeError, "CLAIM_STALE"):
                verify(lambda _: next(freshness))
            for field, invalid in [("workspace_path", str(right)), ("branch_name", "ace/right"),
                                   ("current_run_id", 2), ("claim_lock", "new-claim"),
                                   ("status", "done"), ("assignee", "other"),
                                   ("workspace_kind", "dir")]:
                with self.subTest(field=field):
                    with patch.object(card, field, invalid):
                        with self.assertRaisesRegex(RuntimeError, "CARD_BINDING_CHANGED"):
                            verify()
            # A real branch switch invalidates even an otherwise unchanged card.
            subprocess.run(["git", "-C", str(left), "switch", "-qc", "ace/replacement"],
                           check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            with self.assertRaisesRegex(RuntimeError, "BRANCH_MISMATCH"):
                verify()

    def test_harbor_terminal_workspace_binding_is_private_and_verified_through_uds(self):
        source = ROOT / "integrations/hermes/harbor_task_terminal"
        with tempfile.TemporaryDirectory() as temporary:
            plugin = Path(temporary) / "plugins" / "ace_harbor_task"
            plugin.mkdir(parents=True)
            for name in ("__init__.py", "transport.py", "plugin.yaml"):
                (plugin / name).write_bytes((source / name).read_bytes())
            shutil.copytree(source / "upstream_dispatch", plugin / "upstream_dispatch")
            binding = {
                "hostRoot": "/workspace",
                "remoteRoot": "/workspace/trpc",
                "sourceCommit": "a" * 40,
                "sourceTree": "b" * 40,
                "taskPodUid": "01234567-89ab-cdef-0123-456789abcdef",
            }
            binding_path = plugin / "task-binding.json"
            binding_path.write_text(json.dumps(binding), encoding="utf-8")
            os.chmod(binding_path, 0o600)
            socket_path = Path(temporary) / "task.sock"
            previous = {name: os.environ.get(name) for name in (
                "ACE_HARBOR_TASK_SOCKET", "ACE_HARBOR_TASK_WORKSPACE_ROOT",
                "ACE_HARBOR_TASK_POD_UID")}
            os.environ["ACE_HARBOR_TASK_SOCKET"] = str(socket_path)
            os.environ["ACE_HARBOR_TASK_WORKSPACE_ROOT"] = binding["remoteRoot"]
            os.environ["ACE_HARBOR_TASK_POD_UID"] = binding["taskPodUid"]
            try:
                base = ModuleType("agent.terminal_env_provider")
                base.TerminalEnvironmentProvider = type("TerminalEnvironmentProvider", (), {})
                agent = ModuleType("agent")
                agent.__path__ = []
                modules = {"agent": agent, "agent.terminal_env_provider": base}
                spec = importlib.util.spec_from_file_location("harbor_task_terminal_fixture", plugin / "__init__.py")
                provider_module = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(provider_module)
                context = SimpleNamespace(
                    register_terminal_environment_provider=lambda value: setattr(context, "provider", value),
                    register_hook=lambda *args: None)
                modules[spec.name] = provider_module
                with patch.dict("sys.modules", modules):
                    provider_module.register(context)
                provider = context.provider
                self.assertEqual(provider.workspace_binding, binding)
                calls = []
                def request(path, value, **options):
                    calls.append((path, value, options))
                    return {"returnCode": 0, "stdout": "ACE_TASK_SOURCE_BOUND"}
                provider_module.request_once = request
                self.assertTrue(provider.verify_workspace_binding())
                self.assertEqual(calls[0][0], socket_path)
                self.assertEqual(calls[0][1]["cwd"], binding["remoteRoot"])
                self.assertIn(binding["sourceCommit"], calls[0][1]["command"])
                self.assertIn(binding["sourceTree"], calls[0][1]["command"])
                self.assertEqual(calls[0][2]["workspace_root"], binding["remoteRoot"])
                def mismatch(*args, **kwargs):
                    calls.append(None)
                    return {"returnCode": 42, "stdout": "ACE_TASK_SOURCE_MISMATCH"}
                provider_module.request_once = mismatch
                self.assertFalse(provider.verify_workspace_binding())
                self.assertEqual(len(calls), 2)
                with patch.object(provider_module, "request_once", side_effect=[
                    {"returnCode": 124, "stdout": ""},
                    {"returnCode": 0, "stdout": "ACE_TASK_SOURCE_BOUND"},
                ]) as probe:
                    self.assertTrue(provider.verify_workspace_binding())
                    self.assertEqual(probe.call_count, 2)
                with patch.object(provider_module, "request_once", return_value={
                    "returnCode": 75, "stdout": "ACE_TASK_SOURCE_PROBE_FAILED",
                }) as probe:
                    with self.assertRaisesRegex(RuntimeError, "WORKSPACE_PROBE_UNAVAILABLE"):
                        provider.verify_workspace_binding()
                    self.assertEqual(probe.call_count, 2)
                with patch.object(provider_module, "request_once", return_value={
                    "returnCode": 0, "stdout": "",
                }):
                    with self.assertRaisesRegex(RuntimeError, "WORKSPACE_PROBE_INVALID"):
                        provider.verify_workspace_binding()

                # Run the actual shell guard in a disposable Git checkout.
                checkout = Path(temporary) / "probe-repo"
                checkout.mkdir()
                def git(*args):
                    return subprocess.check_output(["git", "-C", str(checkout), *args],
                                                   text=True).strip()
                git("init", "-q")
                (checkout / "source").write_text("fixture")
                git("add", "source")
                git("-c", "user.name=ACE", "-c", "user.email=fixture@example.invalid",
                    "commit", "-qm", "fixture")
                real_binding = {"remoteRoot": str(checkout.resolve()),
                                "sourceCommit": git("rev-parse", "HEAD"),
                                "sourceTree": git("rev-parse", "HEAD^{tree}")}
                command = provider_module._workspace_probe_command(real_binding)
                def run(env=None):
                    r = subprocess.run(["/bin/sh", "-c", command], capture_output=True,
                                       text=True, env=env)
                    return r.returncode, r.stdout
                self.assertEqual(run(), (0, "ACE_TASK_SOURCE_BOUND"))
                (checkout / "untracked").touch()
                self.assertEqual(run(), (42, "ACE_TASK_SOURCE_MISMATCH"))
                (checkout / "untracked").unlink()
                (checkout / "source").write_text("changed")
                self.assertEqual(run(), (42, "ACE_TASK_SOURCE_MISMATCH"))
                git("restore", "source")
                # Simulate Git status failure after successful identity checks.
                fake = Path(temporary) / "fake-bin"
                fake.mkdir()
                shim = fake / "git"
                real_git = shutil.which("git")
                shim.write_text('#!/bin/sh\nfor a in "$@"; do [ "$a" = status ] && exit 1; done\n'
                                + 'exec "' + real_git + '" "$@"\n')
                shim.chmod(0o700)
                self.assertEqual(run({**os.environ, "PATH": str(fake) + ":" + os.environ["PATH"]}),
                                 (75, "ACE_TASK_SOURCE_PROBE_FAILED"))
                os.chmod(binding_path, 0o644)
                with self.assertRaisesRegex(RuntimeError, "ACE_HARBOR_TASK_BINDING_INVALID"):
                    provider.workspace_binding
            finally:
                for name, value in previous.items():
                    if value is None:
                        os.environ.pop(name, None)
                    else:
                        os.environ[name] = value

    def test_auxiliary_route_uses_native_config_and_rejects_foreign_endpoint(self):
        endpoint = "http://127.0.0.1:8080/chatgpt_passthrough/backend-api/codex"
        canonical = "https://chatgpt.com/backend-api/codex"
        config = {"provider": "openai-codex", "base_url": endpoint}
        calls = []
        def resolve(base):
            calls.append(base)
            return endpoint
        self.assertEqual(routing.configured_auxiliary_endpoint(
            canonical, endpoint, config, resolve), endpoint)
        self.assertEqual(calls, [canonical])
        self.assertEqual(routing.configured_auxiliary_endpoint(
            endpoint + "/", endpoint, config, resolve), endpoint)
        self.assertEqual(calls, [canonical])
        for foreign in ("https://api.openai.com/v1", "http://127.0.0.1:9999/v1", ""):
            with self.subTest(foreign=foreign):
                with self.assertRaisesRegex(RuntimeError, "AUX_ROUTE_DENIED"):
                    routing.configured_auxiliary_endpoint(foreign, endpoint, config, resolve)
        with self.assertRaisesRegex(RuntimeError, "AUX_ROUTE_DENIED"):
            routing.configured_auxiliary_endpoint(canonical, endpoint, config, lambda _: canonical)
        for wrong in ({}, {"provider": "openai", "base_url": endpoint},
                      {"provider": "openai-codex", "base_url": canonical}):
            with self.subTest(config=wrong):
                with self.assertRaisesRegex(RuntimeError, "AUX_PROFILE_ROUTE_MISMATCH"):
                    routing.configured_auxiliary_endpoint(endpoint, endpoint, wrong, resolve)


    def test_shared_native_skill_autoload_keeps_user_skills_and_tool_policy(self):
        native = routing.load_native_bootstrap()
        original = {"skills": {"auto_load": ["existing-skill"], "inline_shell": False},
                    "tools": {"tool_search": {"enabled": "on", "listing_max_tokens": 800,
                                "eager": ["terminal"], "defer": ["skill_view", "skills_list", "patch"]}}}
        patch = native.shared_skill_autoload_patch(original)
        self.assertEqual(patch, {"skills": {"auto_load": ["existing-skill", "codebase-memory"]},
                                 "tools": {"tool_search": {"eager": ["terminal", "skills_list"],
                                                          "defer": ["skill_view", "patch"]}}})
        self.assertEqual(original["skills"]["auto_load"], ["existing-skill"])
        self.assertEqual(native.shared_skill_autoload_patch({"skills": patch["skills"],
            "tools": {"tool_search": {"enabled": "on", **patch["tools"]["tool_search"]}}}), patch)
        self.assertEqual(native.shared_skill_autoload_patch({"tools": {"tool_search": {"enabled": "off"}}}),
                         {"skills": {"auto_load": ["codebase-memory"]}})
        with self.assertRaises(RuntimeError):
            native.shared_skill_autoload_patch({"skills": {"auto_load": "invalid"}})

    def test_native_graph_refresh_only_after_completed_effect(self):
        native = routing.load_native_bootstrap()
        project = "fixture"
        graph = native.NATIVE_TOOL_PREFIX + "search_graph"
        calls = []
        refresh_result = [project]

        def refresh():
            calls.append("refresh")
            if isinstance(refresh_result[0], Exception):
                raise refresh_result[0]
            return refresh_result[0]

        state = native.NativeTurnFreshness(project, refresh)
        def invoke(name, args=None, action=None):
            def dispatch():
                calls.append(name)
                return action() if action else "native result"
            return state.invoke(name, args or {}, dispatch,
                                lambda name: name != "read_file",
                                lambda message: {"error": message})

        bound = {"project": project}
        self.assertEqual(invoke(graph, bound), "native result")
        self.assertEqual(invoke("read_file"), "native result")
        self.assertEqual(invoke(graph, bound), "native result")
        self.assertNotIn("refresh", calls)
        self.assertEqual(invoke("patch"), "native result")
        self.assertEqual(invoke(graph, {"project": "other"}), "native result")
        self.assertEqual(invoke(native.NATIVE_TOOL_PREFIX + "check_index_coverage", bound), "native result")
        self.assertEqual(invoke(graph, bound), "native result")
        self.assertEqual(calls[-2:], ["refresh", graph])
        self.assertEqual(invoke(graph, bound), "native result")
        self.assertEqual(calls.count("refresh"), 1)

        # A partial mutation can throw after writing. Failure/identity drift
        # must retain dirty and never dispatch a stale bound graph.
        def failed():
            raise ValueError("partial effect")
        with self.assertRaises(ValueError):
            invoke("terminal", action=failed)
        refresh_result[0] = RuntimeError("private diagnostic")
        self.assertIn("refresh unavailable", invoke(graph, bound)["error"])
        self.assertEqual(calls[-1], "refresh")
        refresh_result[0] = "different"
        self.assertIn("refresh unavailable", invoke(graph, bound)["error"])
        self.assertEqual(calls[-1], "refresh")
        refresh_result[0] = project
        self.assertEqual(invoke(graph, bound), "native result")
        self.assertEqual(calls[-2:], ["refresh", graph])

        # An in-flight tool is not a completed edit. Avoid a stale query
        # without holding a lock across the tool callback.
        self.assertIn("another tool", invoke("execute_code",
            action=lambda: invoke(graph, bound))["error"])
        self.assertEqual(invoke(graph, bound), "native result")
        state.closed.set()
        self.assertIn("turn has ended", invoke(graph, bound)["error"])

    def test_native_clean_graph_read_refreshes_for_external_writers(self):
        native = routing.load_native_bootstrap()
        project = "fixture"
        graph = native.NATIVE_TOOL_PREFIX + "search_graph"
        calls = []
        failure = [False]
        def refresh():
            calls.append("refresh")
            if failure[0]:
                raise RuntimeError("unavailable")
            return project
        state = native.NativeTurnFreshness(project, refresh, refresh_clean_reads=True)
        def invoke(name, args):
            return state.invoke(name, args, lambda: calls.append("dispatch") or "native",
                                lambda _: True, lambda message: {"error": message})
        bound = {"project": project}
        self.assertEqual(invoke(graph, bound), "native")
        self.assertFalse(state.dirty)
        self.assertEqual(invoke(graph, bound), "native")
        self.assertEqual(calls, ["refresh", "dispatch", "refresh", "dispatch"])
        failure[0] = True
        self.assertIn("refresh unavailable", invoke(graph, bound)["error"])
        self.assertTrue(state.dirty)
        self.assertEqual(calls[-1], "refresh")
        failure[0] = False
        self.assertEqual(invoke(graph, bound), "native")
        self.assertFalse(state.dirty)
        count = calls.count("refresh")
        for name, args in (("read_file", {}), (graph, {"project": "other"}),
                           (native.NATIVE_TOOL_PREFIX + "index_status", bound)):
            invoke(name, args)
        self.assertEqual(calls.count("refresh"), count)

    def test_native_completed_index_reuse_and_graph_read_race(self):
        native = routing.load_native_bootstrap()
        project, checkout = "fixture", "/authorized/source"
        graph = native.NATIVE_TOOL_PREFIX + "search_graph"
        index = native.NATIVE_TOOL_PREFIX + native.INDEX_TOOL
        refreshes = []
        def refresh():
            refreshes.append(project)
            return project
        state = native.NativeTurnFreshness(project, refresh, checkout=checkout)
        def invoke(name, args, action=lambda: "unchanged native bytes"):
            return state.invoke(name, args, action, lambda _: True,
                                lambda message: {"error": message})
        bound = {"project": project}
        args = {"repo_path": checkout}
        result = json.dumps({"result": json.dumps({"status": "indexed", "project": project})})
        invoke("patch", {})
        self.assertEqual(invoke(index, args, lambda: result), result)
        self.assertEqual(invoke(graph, bound), "unchanged native bytes")
        self.assertEqual(refreshes, [])
        # Only the exact native synchronous full index can satisfy the refresh.
        for wrong in ({"mode": "fast"}, {"async": True}, {"status": True},
                      {"doc_candidates": False}, {"repo_path": "/another/source"}):
            self.assertEqual(invoke(index, {**args, **wrong}, lambda: result), result)
            self.assertEqual(invoke(graph, bound), "unchanged native bytes")
        self.assertEqual(len(refreshes), 5)
        for payload in ({"status": "queued", "project": project},
                        {"status": "degraded", "project": project},
                        {"status": "indexed", "project": "other"},
                        {"status": "indexed", "project": project, "isError": True}):
            invoke(index, args, lambda: json.dumps({"result": payload}))
            invoke(graph, bound)
        self.assertEqual(len(refreshes), 9)
        # A concurrent effect that starts and finishes during a graph read
        # must not escape detection merely because active_effects is zero
        # when the graph response returns.
        self.assertIn("raced", invoke(graph, bound,
            lambda: (invoke("patch", {}), "old native bytes")[1])["error"])
        self.assertEqual(invoke(graph, bound), "unchanged native bytes")
        self.assertEqual(len(refreshes), 10)
        # Likewise, do not credit an index operation that overlaps another effect.
        invoke(index, args, lambda: (invoke("terminal", {}), result)[1])
        invoke(graph, bound)
        self.assertEqual(len(refreshes), 11)

    def test_native_task_background_work_keeps_graph_dirty(self):
        native = routing.load_native_bootstrap()
        project, checkout = "fixture", "/authorized/source"
        graph = native.NATIVE_TOOL_PREFIX + "search_graph"
        index = native.NATIVE_TOOL_PREFIX + native.INDEX_TOOL
        refreshes = []
        active = [True]

        def pending():
            if isinstance(active[0], Exception):
                raise active[0]
            return active[0]

        def refresh():
            refreshes.append(project)
            return project

        state = native.NativeTurnFreshness(project, refresh, checkout=checkout,
            background_active=pending, initially_dirty=True)
        def invoke(name, args, action=lambda: "native bytes"):
            return state.invoke(name, args, action, lambda _: True,
                                lambda message: {"error": message})
        bound = {"project": project}
        args = {"repo_path": checkout}
        result = json.dumps({"result": {"status": "indexed", "project": project}})
        self.assertIn("background", invoke(graph, bound)["error"])
        self.assertEqual(refreshes, [])
        self.assertEqual(invoke(index, args, lambda: result), result)
        self.assertTrue(state.dirty)
        active[0] = False
        self.assertEqual(invoke(graph, bound), "native bytes")
        self.assertEqual(len(refreshes), 1)
        self.assertEqual(invoke(graph, bound), "native bytes")
        self.assertEqual(len(refreshes), 1)
        active[0] = RuntimeError("native registry unavailable")
        self.assertIn("background", invoke(graph, bound)["error"])
        self.assertTrue(state.dirty)
        active[0] = False
        self.assertEqual(invoke(graph, bound), "native bytes")
        self.assertEqual(len(refreshes), 2)
        def raced_read():
            active[0] = True
            return "old bytes"
        self.assertIn("raced", invoke(graph, bound, raced_read)["error"])
        active[0] = False
        self.assertEqual(invoke(graph, bound), "native bytes")
        self.assertEqual(len(refreshes), 3)
        # Completion during the initial turn refresh must also force one
        # later refresh even if no graph call observed the running process.
        next_turn = native.NativeTurnFreshness(project, refresh,
            background_active=pending, initially_dirty=True)
        self.assertEqual(next_turn.invoke(graph, bound, lambda: "fresh", lambda _: True,
            lambda message: {"error": message}), "fresh")
        self.assertEqual(len(refreshes), 4)

    def test_connected_native_refresh_binding_requires_exact_local_storage(self):
        native = routing.load_native_bootstrap()
        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory).resolve()
            root, cache, runtime = (base / name for name in ("source", "cache", "runtime"))
            for path in (root, cache, runtime):
                path.mkdir(mode=0o700)
            binary = base / "binary"
            binary.touch()
            environment = {"CBM_CACHE_DIR": str(cache), "CBM_RUNTIME_DIR": str(runtime)}
            config = {"enabled": True, "args": [], "command": str(binary), "cwd": str(root),
                      "lazy": False, "sampling": {"enabled": False}, "elicitation": {"enabled": False},
                      "tools": {"include": [native.INDEX_TOOL]},
                      "env": {**environment, "CBM_ALLOWED_ROOT": str(root)}}
            self.assertTrue(native._connected_index_config_matches(config, binary, root, environment))
            read_only = {**config, "tools": {"include": sorted(native.READ_TOOLS)}}
            self.assertTrue(native._connected_index_config_matches(
                read_only, binary, root, environment, host_only=True))
            self.assertFalse(native._connected_index_config_matches(
                read_only, binary, root, environment))
            self.assertFalse(native._connected_index_config_matches(
                config, binary, root, environment, host_only=True))
            for drift in ({"url": "https://example.invalid"}, {"cwd": str(base)}, {"lazy": True},
                          {"tools": {"include": []}}, {"command": str(base / "missing")},
                          {"env": {**config["env"], "CBM_WORKERS": "1"}},
                          {"env": {**config["env"], "CBM_CACHE_DIR": str(runtime)}},
                          {"env": {"CBM_ALLOWED_ROOT": str(root)}}):
                self.assertFalse(native._connected_index_config_matches(
                    {**config, **drift}, binary, root, environment))
            self.assertFalse(native._connected_index_config_matches(config, binary, root, {}))
            cache.chmod(0o755)
            self.assertFalse(native._connected_index_config_matches(config, binary, root, environment))

    def test_native_project_aliases_cannot_skip_bound_refresh(self):
        native = routing.load_native_bootstrap()
        project = "tmp-fixture-runtime-left"
        graph = native.NATIVE_TOOL_PREFIX + "search_graph"
        refreshes = []
        def refresh():
            refreshes.append(project)
            return project
        state = native.NativeTurnFreshness(project, refresh)
        def invoke(name, args):
            return state.invoke(name, args, lambda: "native bytes",
                                lambda _: True, lambda message: {"error": message})
        for args in ({"project": "runtime-left"}, {"project": "left"},
                     {"project_name": project}, {"project_id": project},
                     {"projectName": project}, {"project": "/tmp/fixture/runtime-left"},
                     {"project": "répertoire"}, {"project": project + "\0suffix"},
                     {"project_name": "left\0suffix"}):
            invoke("patch", {})
            count = len(refreshes)
            self.assertEqual(invoke(graph, args), "native bytes")
            self.assertEqual(len(refreshes), count + 1, args)
            self.assertEqual(invoke(graph, args), "native bytes")
            self.assertEqual(len(refreshes), count + 1)
        # Native precedence: a canonical string wins over the alias.
        invoke("patch", {})
        count = len(refreshes)
        for args in ({"project": "other", "project_name": project}, {},
                     {"project": "left-over"}, {"project": "notleft"}):
            self.assertEqual(invoke(graph, args), "native bytes")
            self.assertEqual(len(refreshes), count)
        self.assertEqual(invoke(graph, {"project": project}), "native bytes")
        self.assertEqual(len(refreshes), count + 1)

    def test_managed_cbm_storage_is_profile_private_and_nonshared(self):
        spec = importlib.util.spec_from_file_location(
            "ace_native_bootstrap_fixture", ROOT / "integrations/hermes/ace-workspace-routing/native_bootstrap.py")
        native = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(native)
        with tempfile.TemporaryDirectory() as temporary:
            base = Path(temporary).resolve()
            default = base / ".hermes"
            default.mkdir(mode=0o700)
            profiles = default / "profiles"
            profiles.mkdir(mode=0o700)
            left, right = profiles / "left", profiles / "right"
            left.mkdir(mode=0o700)
            right.mkdir(mode=0o700)
            source = base / "source"
            source.mkdir()
            checkouts = [source / "left", source / "right"]
            for checkout in checkouts:
                checkout.mkdir()
            active = [left]
            constants = SimpleNamespace(
                get_hermes_home=lambda: active[0],
                get_default_hermes_root=lambda **kwargs: default)
            with patch.dict(sys.modules, {"hermes_constants": constants}):
                left_storage = native.managed_storage(left, checkouts[0], create=True)
                active[0] = right
                right_storage = native.managed_storage(right, checkouts[1], create=True)
                self.assertEqual(left_storage["CBM_ALLOWED_ROOT"], str(checkouts[0]))
                self.assertEqual(right_storage["CBM_ALLOWED_ROOT"], str(checkouts[1]))
                for key in ("CBM_CACHE_DIR", "CBM_RUNTIME_DIR"):
                    self.assertNotEqual(left_storage[key], right_storage[key])
                    self.assertTrue(Path(left_storage[key]).is_relative_to(left))
                    self.assertTrue(Path(right_storage[key]).is_relative_to(right))
                with self.assertRaisesRegex(RuntimeError, "Selected Hermes profile"):
                    native.managed_storage(left, checkouts[0])
                cache = Path(right_storage["CBM_CACHE_DIR"])
                cache.chmod(0o755)
                with self.assertRaisesRegex(RuntimeError, "owner-private"):
                    native.managed_storage(right, checkouts[1])
                cache.chmod(0o700)
                cache.rmdir()
                cache.symlink_to(left_storage["CBM_CACHE_DIR"], target_is_directory=True)
                with self.assertRaisesRegex(RuntimeError, "canonical private"):
                    native.managed_storage(right, checkouts[1])
                active[0] = default
                with self.assertRaisesRegex(RuntimeError, "dedicated non-default"):
                    native.managed_storage(default, checkouts[0], create=True)


    def test_long_managed_cbm_runtime_is_short_bound_and_fail_closed(self):
        native = routing.load_native_bootstrap()
        with tempfile.TemporaryDirectory(prefix="r", dir="/tmp") as temporary:
            base = Path(temporary).resolve()
            default = base / ".hermes"
            profiles = default / "profiles"
            profiles.mkdir(parents=True, mode=0o700)
            left = profiles / ("left-" + "x" * 95)
            right = profiles / ("right-" + "y" * 95)
            left.mkdir(mode=0o700)
            right.mkdir(mode=0o700)
            checkout = base / "repo"
            checkout.mkdir()
            active = [left]
            constants = SimpleNamespace(get_hermes_home=lambda: active[0],
                                        get_default_hermes_root=lambda **kwargs: default)
            with patch.dict(sys.modules, {"hermes_constants": constants}), \
                    patch.object(native, "_short_runtime_base", return_value=base):
                self.assertFalse(native._native_runtime_path_fits(left / "ace-managed-cbm/runtime"))
                first = native.managed_storage(left, checkout, create=True)
                runtime = Path(first["CBM_RUNTIME_DIR"])
                self.assertTrue(native._native_runtime_path_fits(runtime))
                self.assertEqual(runtime.parent, base)
                self.assertTrue(Path(first["CBM_CACHE_DIR"]).is_relative_to(left))
                self.assertEqual(native.managed_storage(left, checkout), first)
                active[0] = right
                second = native.managed_storage(right, checkout, create=True)
                self.assertNotEqual(first["CBM_RUNTIME_DIR"], second["CBM_RUNTIME_DIR"])
                active[0] = left
                runtime.chmod(0o755)
                with self.assertRaisesRegex(RuntimeError, "owner-private"):
                    native.managed_storage(left, checkout)
                runtime.chmod(0o700)
                runtime.rmdir()
                runtime.symlink_to(second["CBM_RUNTIME_DIR"], target_is_directory=True)
                with self.assertRaisesRegex(RuntimeError, "canonical private"):
                    native.managed_storage(left, checkout, create=True)


    def test_managed_board_rejects_wrong_source_board_and_profile(self):
        with tempfile.TemporaryDirectory() as temporary:
            base = Path(temporary).resolve()
            checkout = base / "checkout"
            checkout.mkdir()
            def git(*args):
                return subprocess.check_output(
                    ["git", "-C", str(checkout), *args], text=True,
                    stderr=subprocess.DEVNULL).strip()
            git("init", "-q")
            git("-c", "user.name=ACE", "-c", "user.email=fixture@example.invalid",
                "commit", "--allow-empty", "-qm", "source")
            source = git("rev-parse", "HEAD")
            git("-c", "user.name=ACE", "-c", "user.email=fixture@example.invalid",
                "commit", "--allow-empty", "-qm", "phase edit")
            later = git("rev-parse", "HEAD")
            db = base / "board.sqlite"
            with closing(sqlite3.connect(db)) as conn:
                conn.execute("CREATE TABLE fixture (id TEXT)")
            manifest = {"board": "fixture",
                        "cards": {"t_fixture": {"implementer": "impl", "reviewer": "review",
                                                "source_sha": source}}}
            guard = SimpleNamespace(attach=lambda conn, db: None,
                is_sealed=lambda conn: True, manifest_path=lambda db: db,
                protected_json=lambda path: manifest, validate_manifest=lambda value: value)
            context = {"db": str(db), "board": "fixture", "task_id": "t_fixture",
                       "profile": "impl", "workspace": str(checkout)}
            with patch.dict(sys.modules, {"hermes_cli": SimpleNamespace(ace_sdlc_guard=guard)}):
                routing.require_managed_board(context)
                routing.require_managed_board({**context, "profile": "review"})
                for updates in ({"board": "wrong"}, {"profile": "wrong"}, {"task_id": "missing"}):
                    with self.subTest(updates=updates):
                        with self.assertRaisesRegex(RuntimeError, "GUARD_SCOPE_MISMATCH"):
                            routing.require_managed_board({**context, **updates})
                with patch.object(guard, "is_sealed", return_value=False):
                    with self.assertRaisesRegex(RuntimeError, "SEAL_REQUIRED"):
                        routing.require_managed_board(context)
                alias = base / "alias.sqlite"
                alias.symlink_to(db)
                with self.assertRaisesRegex(RuntimeError, "BOARD_ALIAS"):
                    routing.require_managed_board({**context, "db": str(alias)})
                git("reset", "--hard", source)
                manifest["cards"]["t_fixture"]["source_sha"] = later
                with self.assertRaisesRegex(RuntimeError, "SOURCE_MISMATCH"):
                    routing.require_managed_board(context)
                manifest["cards"]["t_fixture"]["source_sha"] = "not-a-git-object"
                with self.assertRaisesRegex(RuntimeError, "SOURCE_INVALID"):
                    routing.require_managed_board(context)

    def test_managed_setup_requires_guard_before_source_checks(self):
        with tempfile.TemporaryDirectory() as temporary:
            with self.assertRaisesRegex(RuntimeError, "GUARD_REQUIRED"):
                routing.verify_source(Path(temporary), require_guard=True)


if __name__ == "__main__":
    unittest.main()
