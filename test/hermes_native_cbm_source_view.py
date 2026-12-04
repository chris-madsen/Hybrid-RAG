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
from hermes_native_cbm_probe import contains_symbol, native_call, run, NATIVE_ID, HERMES_REVISION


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
    assert hashlib.sha256(binary.read_bytes()).hexdigest() == "77745491f0a9c346d6da23eed4d92b5feaa31a27a883c9faa4fa9f47c8183705"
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
    for path in denied:
        assert not path.exists(), path
    config_path = Path("/state/profile/config.yaml")
    config_path.write_text("terminal:\n  backend: local\n")
    run([binary, "install", "--skip-binary", "--clients=hermes",
         "--dir", binary.parent, "-y"], cwd=root)
    sys.path.insert(0, str(args.upstream))
    from hermes_cli.config import load_config_readonly, save_config
    from agent import shell_hooks
    from tools.mcp_tool_discovery import discover_mcp_tools
    from tools.mcp_tool_lifecycle import shutdown_mcp_servers
    from tools.registry import registry
    from tools.file_tools import read_file_tool
    from tools.terminal_tool import terminal_tool, record_session_cwd, clear_session_cwd

    config = load_config_readonly()
    entry = dict(config["mcp_servers"][NATIVE_ID])
    entry.update({
        "cwd": str(root),
        "env": {key: os.environ[key] for key in
                ("CBM_CACHE_DIR", "CBM_RUNTIME_DIR", "CBM_ALLOWED_ROOT")},
        "tools": {"include": ["search_graph", "list_projects", "get_code_snippet", "search_code"],
                  "resources": False, "prompts": False},
        "sampling": {"enabled": False}, "elicitation": {"enabled": False}, "lazy": False,
    })
    save_config({"mcp_servers": {NATIVE_ID: entry}}, merge_existing=True, strip_defaults=False)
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
        assert foreign not in json.dumps(envelope), envelope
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
        print(json.dumps({
            "isolated_frozen_view": "PASS", "side": side, "project": project,
            "foreign_actual_project": args.foreign_project,
            "native_foreign_visible": False, "foreign_cache_visible": False,
            "hook_project": "OWN", "file_terminal_code_scope": "PASS",
            "production_linked_worktree": "NOT_CERTIFIED",
            "provider_egress": "NOT_RUN",
        }, sort_keys=True), flush=True)
    finally:
        clear_session_cwd(task)
        shutdown_mcp_servers(names={NATIVE_ID})


if __name__ == "__main__":
    main()
