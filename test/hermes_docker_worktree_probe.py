"""Actual pinned Hermes Docker terminal + original delegated worktree lifecycle.

Synthetic public Git fixture only. No provider, OAuth, or model calls.
The caller supplies a locally pulled immutable fixture image reference.
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import os
import shlex
import shutil
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import subprocess
import sys
import tempfile
from types import SimpleNamespace


ROOT = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--upstream", type=Path, required=True)
    parser.add_argument("--image", required=True)
    parser.add_argument("--node", type=Path, required=True)
    parser.add_argument("--pnpm-archive", type=Path, required=True)
    args = parser.parse_args()
    assert "@sha256:" in args.image, "fixture image must be immutable"
    upstream = args.upstream.resolve(strict=True)
    # A home-prefixed host checkout exercises the upstream host-cwd remapping
    # rather than relying on an absolute /tmp path that looks container-local.
    with tempfile.TemporaryDirectory(prefix="ace-docker-worktree-", dir=Path.home()) as temporary:
        base = Path(temporary).resolve()
        home, profile, source = (base / name for name in ("home", "profile", "source"))
        state = base / "pnpm-state"
        for directory in (home, profile, source):
            directory.mkdir(mode=0o700)
        spec = importlib.util.spec_from_file_location(
            "ace_pnpm_runtime", ROOT / "integrations/hermes/ace-workspace-routing/pnpm_runtime.py")
        package_manager = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(package_manager)
        store, cache = package_manager.state_dirs(state, source)
        distribution, launcher = package_manager.prepare_distribution(state, args.pnpm_archive)
        # The stock devcontainer fixture does not necessarily ship Node.
        # Only the test supplies the runner's pinned Node as an image-local executable.
        node_fixture = base / "node"
        shutil.copy2(args.node.resolve(strict=True), node_fixture)
        pnpm = [str(launcher)]
        path = os.environ["PATH"]
        os.environ.clear()
        os.environ.update({
            "PATH": path, "HOME": str(home), "HERMES_HOME": str(profile),
            "LANG": "C.UTF-8", "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_CONFIG_GLOBAL": "/dev/null", "PYTHONDONTWRITEBYTECODE": "1",
        })
        sys.path.insert(0, str(upstream))
        spec = importlib.util.spec_from_file_location(
            "ace_docker_routing", ROOT / "integrations/hermes/ace-workspace-routing/__init__.py")
        routing = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(routing)
        routing.verify_source(upstream)
        from hermes_cli.config import load_config_readonly, save_config
        from tools import terminal_tool, delegate_tool_child_run, subagent_worktree
        from tools.file_tools import read_file_tool, write_file_tool

        def git(*args, cwd=source):
            return subprocess.check_output(
                ["git", "-C", str(cwd), *args], text=True, stderr=subprocess.PIPE).strip()

        git("init", "-q")
        (source / "fixture.py").write_text("def base_fixture():\n    return 0\n")
        (source / ".gitignore").write_text(".worktrees/\nnode_modules/\n")
        (source / "package.json").write_text(json.dumps({
            "name": "ace-pnpm-lifecycle-fixture", "version": "1.0.0", "private": True,
            "dependencies": {"is-number": "7.0.0"},
        }) + "\n")
        (source / "pnpm-workspace.yaml").write_text(
            "virtualStoreType: global\nnodeLinker: isolated\n")
        # Populate only this disposable store from the public registry. The
        # execution containers remain network-disabled and use frozen offline installs.
        pnpm_env = {**os.environ, **package_manager.environment(store, cache),
                    "CI": "true", "NPM_CONFIG_USERCONFIG": "/dev/null",
                    "XDG_CONFIG_HOME": str(home / "config"), "XDG_DATA_HOME": str(home / "data")}
        assert subprocess.check_output([*pnpm, "--version"], env=pnpm_env, text=True).strip() == "11.29.0"
        subprocess.run([*pnpm, "install", "--no-frozen-lockfile", "--ignore-scripts"],
                       cwd=source, env=pnpm_env, check=True, timeout=120)
        assert (source / "pnpm-lock.yaml").is_file()
        # A non-frozen resolution may fetch only abbreviated registry data.
        # Run the actual frozen validation with the same cache before taking
        # the container offline; never disable pnpm's lockfile policies.
        subprocess.run([*pnpm, "install", "--frozen-lockfile", "--ignore-scripts"],
                       cwd=source, env=pnpm_env, check=True, timeout=120)
        git("add", ".")
        git("-c", "user.name=ACE", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "base")
        terminal = package_manager.docker_settings(
            routing.docker_worktree_settings(source, {"docker_volumes": [
                f"{node_fixture}:/usr/local/bin/node:ro",
            ]}), store, cache, distribution, launcher)
        terminal.update({"docker_image": args.image, "docker_network": False})
        assert terminal["container_persistent"] is False
        assert terminal["docker_persist_across_processes"] is False
        save_config({"terminal": terminal, "delegation": {"worktree_isolation": True}},
                    merge_existing=True, strip_defaults=False)
        routing.check_docker_worktrees(source, load_config_readonly()["terminal"])
        original = routing.install_docker_worktree_binding(source)

        def command(task, text):
            result = json.loads(terminal_tool.terminal_tool(text, task_id=task, force=True, timeout=60))
            assert result.get("exit_code") == 0, (task, result)
            return result.get("output", "")

        def seed(parent, child):
            record = SimpleNamespace(
                subagent_id=child, task_index=0,
                parent_agent=SimpleNamespace(_current_task_id=parent), goal="Public fixture.",
            )
            delegate_tool_child_run._ChildRun.seed_workspace(record)
            assert record.worktree_info is not None, "native worktree not allocated"
            assert record.child_task_id == child
            return record.worktree_info

        try:
            parent = "ace-docker-parent"
            terminal_tool.record_session_cwd(parent, str(source))
            routing.bind_docker_session_workspace(source, parent)
            output = command(parent, "test -f /.dockerenv && pwd && git rev-parse --show-toplevel")
            assert "/workspace" in output, output
            assert routing.active_terminal_backend(False, source) == "docker"
            assert routing.selector_for_backend(source, parent, False, None, "docker") == "root"

            left, right = seed(parent, "left"), seed(parent, "right")
            for child, info in (("left", left), ("right", right)):
                checkout = Path(info["path"])
                assert checkout == source / ".worktrees" / ("subagent-" + child)
                assert routing.selector_for_backend(source, child, True, child, "docker").endswith("subagent-" + child)
                out = command(child, "pwd && git branch --show-current")
                assert "/workspace/.worktrees/subagent-" + child in out, out
                assert info["branch"] in out, out
                # Actual native file tools use the same task-local cwd.
                contents = f"def {child}_fixture():\n    return 1\n"
                written = json.loads(write_file_tool("fixture.py", contents, task_id=child))
                assert not written.get("error"), written
                read = json.loads(read_file_tool("fixture.py", task_id=child))
                assert child + "_fixture" in json.dumps(read), read
                assert checkout.joinpath("fixture.py").read_text() == contents
                command(child, "git add fixture.py && git -c user.name=ACE "
                        "-c user.email=fixture@example.invalid commit -qm fixture")
                assert git("branch", "--show-current", cwd=checkout) == info["branch"]
                assert routing.selector_for_backend(source, child, True, child, "docker").endswith("subagent-" + child)

            # Three genuinely concurrent children in the same Docker container.
            finished = seed(parent, "finish-first")
            from agent.chat_completion_helpers import cleanup_task_resources
            from agent.client_lifecycle import ClientLifecycleMixin
            from tools.process_registry import process_registry

            assert command(parent, "pnpm --version").strip() == "11.29.0"
            assert command(parent, "pnpm config get storeDir").strip() == str(store)
            assert command(parent, "pnpm config get cacheDir").strip() == str(cache)
            node = "node"
            install = ("env CI=true HOME=/tmp/ace-pnpm-home XDG_CONFIG_HOME=/tmp/ace-pnpm-config "
                       "XDG_DATA_HOME=/tmp/ace-pnpm-data "
                       "pnpm install --offline --frozen-lockfile --ignore-scripts")
            resolve = node + " -p " + shlex.quote("require.resolve('is-number')")
            use = node + " -e " + shlex.quote(
                "if (!require('is-number')(42) || require('is-number')('abc')) process.exit(1)")

            def install_child(task):
                command(task, install)
                command(task, use)
                return command(task, resolve).strip()

            tasks = ("finish-first", "left", "right")
            with ThreadPoolExecutor(max_workers=3) as pool:
                resolved = list(pool.map(install_child, tasks))
            assert len(set(resolved)) == 1, resolved
            shared_package = Path(resolved[0])
            assert shared_package.resolve().is_relative_to(store.resolve()), resolved
            assert shared_package.is_file()
            package_bytes = shared_package.read_bytes()
            for info in (finished, left, right):
                assert Path(info["path"], "node_modules/is-number").is_symlink()
            assert not git("status", "--porcelain", cwd=Path(finished["path"]))

            owner_key = terminal_tool._resolve_container_task_id(parent)
            old_container = terminal_tool._active_environments[owner_key]._container_id
            jobs = {}
            for task in tasks:
                assert terminal_tool._resolve_container_task_id(task) == owner_key
                # A bounded, real background process per child, waiting on a
                # fixture-only barrier. The first is stopped by native close.
                result = json.loads(terminal_tool.terminal_tool(
                    "for i in $(seq 1 1200); do "
                    "if test -f /tmp/ace-release-siblings; then " +
                    "test \"$(git branch --show-current)\" = " + shlex.quote(
                        dict((name, info["branch"]) for name, info in (("finish-first", finished), ("left", left), ("right", right)))[task]) +
                    " && " + use +
                    "; exit $?; fi; sleep 0.1; done; exit 97",
                    task_id=task, force=True, background=True, timeout=60))
                assert result.get("session_id"), result
                jobs[task] = result["session_id"]

            def running(task):
                return any(item["session_id"] == jobs[task] and item["status"] == "running"
                           and item["owner_task_id"] == task
                           for item in process_registry.list_sessions())

            assert all(running(task) for task in tasks)
            # Original per-turn cleanup and close resource phase, not a mock
            # cleanup implementation. The model/agent object itself is a stub.
            closing = SimpleNamespace(verbose_logging=True, _process_owner_task_ids={"finish-first"})
            cleanup_task_resources(closing, "finish-first")
            ClientLifecycleMixin._close_task_resources(closing, "finish-first-session")
            assert not running("finish-first"), "finished child process leaked"
            result = subagent_worktree.finalize_subagent_worktree(finished)
            assert result.get("pruned") is True, result
            assert not Path(finished["path"]).exists()
            assert shared_package.read_bytes() == package_bytes
            for task in ("left", "right"):
                assert running(task), "sibling process stopped during child cleanup"
                assert terminal_tool._active_environments[owner_key]._container_id == old_container
                command(task, use)
                assert command(task, resolve).strip() == str(shared_package)
            command(parent, "touch /tmp/ace-release-siblings")
            for task in ("left", "right"):
                result = process_registry.wait(jobs[task], timeout=20)
                assert result.get("status") == "exited" and result.get("exit_code") == 0, result
            print(json.dumps({"parallel_child_cleanup": "PASS",
                              "sibling_processes_survived": True,
                              "native_clean_worktree_pruned": True,
                              "pnpm_global_store_shared": "PASS",
                              "pnpm_package_survived_child_prune": True}), flush=True)

            nested = seed("left", "left/nested")
            nested_path = Path(nested["path"])
            assert nested_path.parent.parent == Path(left["path"])
            out = command("left/nested", "pwd && git branch --show-current")
            assert "/workspace/.worktrees/subagent-left/.worktrees/subagent-left-nested" in out, out
            assert nested["branch"] in out
            assert routing.selector_for_backend(source, "left/nested", True, "left/nested", "docker").endswith("subagent-left-nested")

            assert "base_fixture" in (source / "fixture.py").read_text()
            assert "left_fixture" in Path(left["path"], "fixture.py").read_text()
            assert "right_fixture" in Path(right["path"], "fixture.py").read_text()
            assert git("rev-parse", left["branch"]) != git("rev-parse", right["branch"])
            # Original finalize remains the only worktree lifecycle owner.
            result = subagent_worktree.finalize_subagent_worktree(nested, prune=False)
            assert not result.get("inspection_failed"), result
            # Prove container deletion does not delete dirty source or committed
            # branch history. Reopen through a fresh native session, not a clone.
            from tools.environments.docker import DockerEnvironment
            old = terminal_tool._active_environments[
                terminal_tool._resolve_container_task_id(parent)]._container_id
            dirty = Path(left["path"], "uncommitted.py")
            assert "persist_fixture" in command("left", "printf 'persist_fixture\\n' > uncommitted.py && cat uncommitted.py")
            assert dirty.read_text().strip() == "persist_fixture"
            left_head = git("rev-parse", left["branch"])
            right_head = git("rev-parse", right["branch"])
            terminal_tool.cleanup_all_environments()
            assert DockerEnvironment.wait_for_all_teardowns(timeout=60), "container teardown timed out"
            gone = subprocess.run(["docker", "container", "inspect", old], capture_output=True)
            assert gone.returncode != 0, "original execution container still exists"
            assert dirty.read_text().strip() == "persist_fixture"
            assert git("rev-parse", left["branch"]) == left_head
            assert git("rev-parse", right["branch"]) == right_head
            assert shared_package.read_bytes() == package_bytes
            new_task = "ace-docker-fresh"
            terminal_tool.record_session_cwd(new_task, str(Path(left["path"])))
            routing.bind_docker_session_workspace(source, new_task)
            # Native cwd must translate to the preserved worktree on the first
            # command in a newly created execution container.
            output = command(new_task, "pwd && git rev-parse HEAD && cat uncommitted.py")
            assert left_head in output and "persist_fixture" in output, output
            new = terminal_tool._active_environments[
                terminal_tool._resolve_container_task_id(new_task)]._container_id
            assert old != new
            command(new_task, use)
            assert command(new_task, resolve).strip() == str(shared_package)
            command(new_task, install)
            command(new_task, use)
            assert shared_package.read_bytes() == package_bytes
            # A brand-new worktree has no links yet. Verify that a new agent
            # can populate them from the old store without any network.
            fresh = seed(new_task, "fresh-pnpm-child")
            assert not Path(fresh["path"], "node_modules").exists()
            command("fresh-pnpm-child", install)
            command("fresh-pnpm-child", use)
            assert command("fresh-pnpm-child", resolve).strip() == str(shared_package)
            assert shared_package.read_bytes() == package_bytes
            print(json.dumps({"pnpm_fresh_worktree_offline_install": "PASS",
                              "pnpm_store_survived_container_removal": "PASS",
                              "pnpm_reused_by_new_agent": "PASS",
                              "ephemeral_container_worktree_persistence": "PASS",
                              "old_container_removed": True, "new_container": True,
                              "stock_docker_terminal": "PASS", "native_child_worktree_seed": "PASS",
                              "native_file_tools": "PASS", "nested_delegation": "PASS",
                              "shared_git_metadata": "PASS", "provider_egress": "NOT_RUN",
                              "image": args.image}), flush=True)
        finally:
            delegate_tool_child_run._create_isolated_worktree = original
            terminal_tool.cleanup_all_environments()
            from tools.environments.docker import DockerEnvironment
            assert DockerEnvironment.wait_for_all_teardowns(timeout=60)


if __name__ == "__main__":
    main()
