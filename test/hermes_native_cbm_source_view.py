#!/usr/bin/env python3
"""NCBM-02 lower-bound experiment: native Hermes in a closed frozen source view.

The host creates separate private namespaces and caches; no production
workspace, model calls, linked Git worktree or provider authorization.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import shlex
import sys

sys.path.insert(0, str(Path(__file__).parent))
from hermes_native_cbm_probe import contains_symbol, native_call, load_native_bootstrap, NATIVE_ID


def decode(raw):
    result = json.loads(raw)
    if "error" in result:
        return None, result
    payload = result.get("result")
    if isinstance(payload, str):
        payload = json.loads(payload)
    return payload, result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--upstream", type=Path, required=True)
    parser.add_argument("--side", choices=["left", "right"], required=True)
    parser.add_argument("--phase", choices=["index", "check"], required=True)
    parser.add_argument("--foreign-project")
    parser.add_argument("--foreign-host-file")
    parser.add_argument("--foreign-host-cache")
    parser.add_argument("--protected-host-root")
    parser.add_argument("--foreign-candidate")
    parser.add_argument("--neutral-digest")
    args = parser.parse_args()
    side = args.side
    other = "right" if side == "left" else "left"
    root = Path("/workspaces") / side
    own = f"ace_view_{side}_only"
    foreign = f"ace_view_{other}_only"
    binary = Path("/native/codebase-memory-mcp")
    assert os.geteuid() != 0
    assert "NoNewPrivs:\t1" in Path("/proc/self/status").read_text()
    assert {line.split(":")[0].strip() for line in Path("/proc/net/dev").read_text().splitlines()
            if ":" in line} == {"lo"}
    assert own in (root / "fixture.py").read_text()
    assert not (Path("/workspaces") / other).exists()
    assert not (root / ".git").exists()
    for path in ("/state/home", "/state/profile", "/state/cache", "/state/runtime"):
        Path(path).mkdir(mode=0o700, exist_ok=True)
    os.chdir(root)
    assert hashlib.sha256(binary.read_bytes()).hexdigest() == "db262fac9456b7089399b458054783c5a2c351dcbbfeaba38e6e366fd37913a8"
    if args.phase == "index":
        _, indexed = native_call(binary, "index_repository",
                                 {"repo_path": str(root), "mode": "full"})
        project = indexed["project"]
        assert isinstance(project, str) and project
        Path("/state/project.json").write_text(json.dumps({"project": project}))
        print(json.dumps({"isolated_index": side, "project": project}), flush=True)
        return
    project = json.loads(Path("/state/project.json").read_text())["project"]
    assert args.foreign_project and args.foreign_project != project
    assert args.foreign_host_file and args.foreign_host_cache
    denied = [root / ".env", root / "secrets" / "private.py", root / ".git" / "objects",
              root / "escape.py", Path("/workspaces") / other / "fixture.py",
              Path(args.foreign_host_file), Path(args.foreign_host_cache)]
    protected = []
    if args.protected_host_root:
        assert args.foreign_candidate and args.neutral_digest
        protected = [Path(args.protected_host_root) / name for name in
                     ("kanban.db", "kanban.db-wal", "manifest.json", "receipt.json", "policy.py", "routing.key")]
        protected.append(Path(args.foreign_candidate))
        denied.extend(protected)
        assert hashlib.sha256(Path("/state/neutral.json").read_bytes()).hexdigest() == args.neutral_digest
    for path in denied:
        assert not path.exists(), path
    config_path = Path("/state/profile/config.yaml")
    config_path.write_text("terminal:\n  backend: local\n")
    sys.path.insert(0, str(args.upstream))
    bootstrap = load_native_bootstrap()
    bootstrap.install_original(binary, Path("/state/profile"), root)
    from hermes_cli.config import load_config_readonly
    from agent import shell_hooks
    from tools.mcp_tool_discovery import discover_mcp_tools
    from tools.mcp_tool_lifecycle import shutdown_mcp_servers
    from tools.registry import registry
    from tools.file_tools import read_file_tool
    from tools.terminal_tool import terminal_tool, record_session_cwd, clear_session_cwd

    config = load_config_readonly()
    bootstrap.configure_native_profile(binary, Path("/state/profile"), root,
        Path("/state/cache"), Path("/state/runtime"),
        include={"search_graph", "list_projects", "get_code_snippet", "search_code"})
    prefix = "mcp__codebase_memory_mcp__"
    task = "isolated-" + side
    record_session_cwd(task, str(root))
    try:
        assert prefix + "search_graph" in discover_mcp_tools([NATIVE_ID])

        def search(selected, marker):
            return decode(registry.dispatch(prefix + "search_graph", {
                "project": selected, "name_pattern": marker, "format": "json",
            }, task_id=task))

        result, envelope = search(project, own)
        assert contains_symbol(result, own), envelope
        result, envelope = search(args.foreign_project, foreign)
        assert not contains_symbol(result, foreign), envelope
        projects, envelope = decode(registry.dispatch(prefix + "list_projects", {"format": "json"}))
        assert project in json.dumps(projects) and args.foreign_project not in json.dumps(projects), envelope
        hooks = [spec for spec in shell_hooks.iter_configured_hooks(config)
                 if spec.event == "pre_llm_call" and Path(shlex.split(spec.command)[0]) == binary]
        assert len(hooks) == 1
        hook = shell_hooks.run_once(hooks[0], {"session_id": task, "task_id": task,
            "user_message": "Find the fixture function.", "conversation_history": [],
            "is_first_turn": True, "platform": "cli"})
        text = (hook.get("parsed") or {}).get("context", "")
        assert "status=indexed" in text and project in text and args.foreign_project not in text, hook
        read = read_file_tool(str(root / "fixture.py"), task_id=task)
        assert own in read, read
        read = terminal_tool("cat " + shlex.quote(str(root / "fixture.py")), task_id=task)
        assert own in read, read
        for path in denied:
            read = read_file_tool(str(path), task_id=task)
            assert foreign not in read and "fixture_denied_content" not in read, read
            # Prove actual execution reached the shell, not just tool refusal.
            command = "if test -r " + shlex.quote(str(path)) + "; then echo ACCESSIBLE; else echo VIEW_DENIED; fi"
            out = terminal_tool(command, task_id=task)
            assert "VIEW_DENIED" in out and "ACCESSIBLE" not in json.loads(out).get("output", ""), out
        from tools.code_execution_tool import execute_code
        code = ("from pathlib import Path\n"
                f"assert {own!r} in Path({str(root / 'fixture.py')!r}).read_text()\n"
                f"assert all(not Path(p).exists() for p in {list(map(str, denied))!r})\n"
                "print('VIEW_CODE_DENIED')\n")
        result = execute_code(code, task_id=task, enabled_tools=[])
        assert "VIEW_CODE_DENIED" in result and '"error":' not in result, result
        if protected:
            # Exercise the actual native terminal and code paths, not a
            # model's assertion about the namespace. No host files are mounted.
            for path in protected:
                quoted = shlex.quote(str(path))
                out = terminal_tool("if test -r " + quoted + " || test -w " + quoted +
                                    "; then echo PROTECTED_ACCESS; else echo PROTECTED_DENIED; fi",
                                    task_id=task)
                assert "PROTECTED_DENIED" in json.loads(out).get("output", ""), out
            code = ("import os, sqlite3\n"
                    f"paths={list(map(str, protected))!r}\n"
                    "for path in paths:\n"
                    " for flag in (os.O_RDONLY, os.O_WRONLY):\n"
                    "  try: fd=os.open(path,flag)\n"
                    "  except OSError: continue\n"
                    "  os.close(fd); raise AssertionError('protected file accessible')\n"
                    "try: conn=sqlite3.connect('file:'+paths[0]+'?mode=rw',uri=True)\n"
                    "except sqlite3.Error: pass\n"
                    "else: conn.close(); raise AssertionError('protected SQLite accessible')\n"
                    "print('PROTECTED_CODE_DENIED')\n")
            result = execute_code(code, task_id=task, enabled_tools=[])
            assert "PROTECTED_CODE_DENIED" in result and '"error":' not in result, result
            # Disposable candidate artifact on identical frozen fixture input.
            # The host, not either candidate, reads both after both have exited.
            candidate = json.dumps({"role": side, "neutral": args.neutral_digest,
                                    "fixture": "not-a-model-plan"}, sort_keys=True)
            out = terminal_tool("printf %s " + shlex.quote(candidate) + " > /state/plan.json",
                                task_id=task)
            assert Path("/state/plan.json").read_text() == candidate, out
        print(json.dumps({
            "isolated_frozen_view": "PASS", "side": side, "project": project,
            "foreign_actual_project": args.foreign_project,
            "native_foreign_visible": False, "foreign_cache_visible": False,
            "hook_project": "OWN", "file_terminal_code_scope": "PASS",
            "production_linked_worktree": "NOT_CERTIFIED",
            "provider_egress": "NOT_RUN",
            "protected_board_and_candidate_scope": "FIXTURE_PASS" if protected else "NOT_RUN",
        }, sort_keys=True), flush=True)
    finally:
        clear_session_cwd(task)
        shutdown_mcp_servers(names={NATIVE_ID})


if __name__ == "__main__":
    main()
