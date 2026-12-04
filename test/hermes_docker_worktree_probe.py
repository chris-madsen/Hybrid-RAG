"""Actual pinned Hermes Docker terminal + original delegated worktree lifecycle.

Synthetic public Git fixture only. No provider, OAuth, or model calls.
The caller supplies a locally pulled immutable fixture image reference.
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import os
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
    args = parser.parse_args()
    assert "@sha256:" in args.image, "fixture image must be immutable"
    upstream = args.upstream.resolve(strict=True)
    # A home-prefixed host checkout exercises the upstream host-cwd remapping
    # rather than relying on an absolute /tmp path that looks container-local.
    with tempfile.TemporaryDirectory(prefix="ace-docker-worktree-", dir=Path.home()) as temporary:
        base = Path(temporary).resolve()
        home, profile, source = (base / name for name in ("home", "profile", "source"))
        for directory in (home, profile, source):
            directory.mkdir(mode=0o700)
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
        (source / ".gitignore").write_text(".worktrees/\n")
        git("add", ".")
        git("-c", "user.name=ACE", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "base")
        terminal = routing.docker_worktree_settings(source, {})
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
            print(json.dumps({"ephemeral_container_worktree_persistence": "PASS",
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
