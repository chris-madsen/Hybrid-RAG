#!/usr/bin/env python3
"""NCBM-00/01: exercise the original installer, native hook and source scope.

Public synthetic fixture only. No operator profile, live model calls or ACE
retrieval. CLI observations are not proof of Hermes native-client isolation.
Run in a disposable runner's private PID and network namespaces.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import sys
import tempfile

HERMES_REVISION = "5b147ab036d6d19131bff8d20701b5001eab844a"
NATIVE_VERSION = "0.12.1"
NATIVE_ID = "codebase-memory-mcp"


def run(command, *, cwd=None, input_text=None, extra_env=None, check=True, timeout=120):
    result = subprocess.run(
        [str(arg) for arg in command], cwd=cwd,
        env={**os.environ, **(extra_env or {})}, input=input_text,
        text=True, capture_output=True, timeout=timeout, check=False,
    )
    if check and result.returncode:
        # Only synthetic fixtures and pinned binaries are used here.
        print(result.stdout, file=sys.stderr)
        print(result.stderr, file=sys.stderr)
        result.check_returncode()
    return result


def native_call(binary, tool, args, *, allowed_root=None, check=True):
    params = dict(args)
    if tool != "index_repository":
        params["format"] = "json"
    extra = {"CBM_ALLOWED_ROOT": str(allowed_root)} if allowed_root else None
    result = run([binary, "cli", "--quiet", tool],
                 input_text=json.dumps(params), extra_env=extra, check=check)
    try:
        payload = json.loads(result.stdout)
    except json.JSONDecodeError:
        if check:
            raise
        return result.returncode, None
    if check:
        assert isinstance(payload, dict), tool
        assert payload.get("isError") is not True and "error" not in payload, (tool, payload)
    return result.returncode, payload


def fixture_worktrees(root):
    source = root / "source"
    source.mkdir()
    run(["git", "init", "-q", source])
    (source / "fixture.py").write_text("def initial_fixture():\n    return 0\n")
    run(["git", "add", "fixture.py"], cwd=source)
    run(["git", "-c", "user.name=ACE", "-c", "user.email=fixture@example.invalid",
         "commit", "-qm", "base"], cwd=source)
    results = []
    for side in ("left", "right"):
        checkout = root / side
        marker = "ace_fixture_" + side + "_only"
        run(["git", "worktree", "add", "-q", "--detach", checkout, "HEAD"], cwd=source)
        (checkout / "fixture.py").write_text(f"def {marker}():\n    return 1\n")
        run(["git", "add", "fixture.py"], cwd=checkout)
        run(["git", "-c", "user.name=ACE", "-c", "user.email=fixture@example.invalid",
             "commit", "-qm", side], cwd=checkout)
        assert not run(["git", "status", "--porcelain", "--untracked-files=all"],
                       cwd=checkout).stdout.strip()
        results.append((checkout, marker))
    return results


def search(binary, project, marker, allowed_root, *, check=True):
    return native_call(binary, "search_graph", {
        "project": project, "name_pattern": marker, "label": "Function",
    }, allowed_root=allowed_root, check=check)


def contains_symbol(payload, marker):
    # Both upstream search table layouts are native: flat rows and
    # prefix-grouped rows. Inspect only the declared symbol column, never
    # echoed query text, a file name or a qualified-name prefix.
    if not isinstance(payload, dict):
        return False
    cols = payload.get("cols")
    if not isinstance(cols, list) or "name" not in cols:
        return False
    name_index = cols.index("name")
    tables = []
    if isinstance(payload.get("rows"), list):
        tables.append(payload["rows"])
    if isinstance(payload.get("groups"), list):
        for group in payload["groups"]:
            if isinstance(group, dict) and isinstance(group.get("rows"), list):
                tables.append(group["rows"])
    return any(
        isinstance(row, list) and len(row) > name_index and row[name_index] == marker
        for rows in tables for row in rows
    )


def verify_search_table_oracle():
    # Reproduce the actual grouped response that failed at 5a1863b.
    marker = "ace_fixture_left_only"
    grouped = {
        "cols": ["name", "label", "lines", "in", "out"],
        "groups": [{"qn_prefix": "fixture.project", "file": "fixture.py",
                    "rows": [[marker, "Function", "1-2", 0, 0]]}],
    }
    assert contains_symbol(grouped, marker)
    assert not contains_symbol(grouped, "ace_fixture_right_only")
    assert not contains_symbol(grouped, "ace_fixture_left")
    assert contains_symbol({"cols": ["label", "name"], "rows": [["Function", marker]]}, marker)
    assert not contains_symbol({"cols": ["name", "file"], "rows": [["other", marker]]}, marker)
    assert not contains_symbol({"cols": ["name"], "groups": [
        {"qn_prefix": marker, "rows": [["other"]]},
    ]}, marker)
    assert not contains_symbol({"query": marker, "cols": ["name"], "rows": []}, marker)


def observe_foreign_query(binary, project, marker, allowed_root):
    status, payload = search(binary, project, marker, allowed_root, check=False)
    if contains_symbol(payload, marker):
        return "FOREIGN_QUERY_VISIBLE"
    if isinstance(payload, dict) and (payload.get("isError") is True or "error" in payload):
        return "EXPLICIT_ERROR_NOT_AUTHORIZATION_PROOF"
    if status != 0:
        return "NONZERO_EXIT_NOT_AUTHORIZATION_PROOF"
    return "UNKNOWN_NO_SENTINEL"


def main():
    verify_search_table_oracle()
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--upstream", type=Path, required=True)
    parser.add_argument("--native", type=Path, required=True)
    parser.add_argument("--isolated-fixture", action="store_true", required=True)
    args = parser.parse_args()
    # Do not let a normal workstation invocation run account-level installation.
    assert os.geteuid() != 0, "use a dedicated unprivileged fixture identity"
    interfaces = {
        line.split(":", 1)[0].strip()
        for line in Path("/proc/net/dev").read_text().splitlines() if ":" in line
    }
    assert interfaces == {"lo"}, "network namespace must expose loopback only"
    # The CI entrypoint launches runuser as PID 1; never start a permanent
    # fixture daemon from an ordinary host process namespace.
    assert Path("/proc/1/comm").read_text().strip() == "runuser", "private fixture PID namespace required"
    upstream = args.upstream.resolve(strict=True)
    binary = args.native.resolve(strict=True)
    python_dir = Path(sys.executable).parent
    with tempfile.TemporaryDirectory(prefix="ace-native-cbm-") as temporary:
        root = Path(temporary).resolve()
        home, profile, cache, runtime, workspaces = (
            root / name for name in ("home", "profile", "cache", "runtime", "workspaces")
        )
        for path in (home, profile, cache, runtime, workspaces):
            path.mkdir(mode=0o700)
        # Inherit no authentication, provider, plugin or configuration overrides.
        os.environ.clear()
        os.environ.update({
            "PATH": os.pathsep.join(map(str, (python_dir, binary.parent, "/usr/bin", "/bin"))),
            "HOME": str(home), "HERMES_HOME": str(profile),
            "XDG_CACHE_HOME": str(home / ".cache"),
            "XDG_CONFIG_HOME": str(home / ".config"),
            "XDG_DATA_HOME": str(home / ".local/share"),
            "XDG_STATE_HOME": str(home / ".local/state"),
            "CBM_CACHE_DIR": str(cache), "CBM_RUNTIME_DIR": str(runtime),
            "CBM_ALLOWED_ROOT": str(workspaces),
            "LANG": "C.UTF-8", "PYTHONDONTWRITEBYTECODE": "1",
            "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null",
        })
        assert run(["git", "-C", upstream, "rev-parse", "HEAD"]).stdout.strip() == HERMES_REVISION
        version = run([binary, "--version"]).stdout.strip()
        assert re.search(r"(?<![0-9.])0\.12\.1(?![0-9.])", version), version
        # The original installer owns the configuration, hook and skill.
        # Never force binary activation, reset indexes or invoke daemon stop.
        config_path = profile / "config.yaml"
        config_path.write_text(
            'terminal:\n  backend: local\nhooks:\n  pre_llm_call:\n'
            '    - id: fixture-unrelated\n      type: command\n      command: /usr/bin/true\n'
        )
        unrelated_skill = profile / "skills" / "fixture-unrelated" / "SKILL.md"
        unrelated_skill.parent.mkdir(parents=True)
        unrelated_skill.write_text("---\nname: fixture-unrelated\ndescription: Fixture only\n---\nKeep this.\n")
        saved_skill = unrelated_skill.read_bytes()
        install = [binary, "install", "--skip-binary", "--clients=hermes",
                   "--dir", binary.parent, "-y"]
        before_binary = hashlib.sha256(binary.read_bytes()).hexdigest()
        run(install, cwd=root)
        run(install, cwd=root)
        assert hashlib.sha256(binary.read_bytes()).hexdigest() == before_binary
        assert unrelated_skill.read_bytes() == saved_skill
        sys.path.insert(0, str(upstream))
        from hermes_cli.config import load_config_readonly
        from hermes_constants import get_hermes_home
        from agent import shell_hooks
        from tools.skills_tool import skill_view

        assert get_hermes_home().resolve() == profile
        raw = load_config_readonly()
        # Inspect the native installer's single owned registration; no ACE server
        # schema or config generator is introduced by this probe.
        entries = [section[NATIVE_ID] for section in raw.values()
                   if isinstance(section, dict) and NATIVE_ID in section]
        assert len(entries) == 1, "expected exactly one native server registration"
        assert Path(entries[0]["command"]).resolve(strict=True) == binary
        assert raw["terminal"]["backend"] == "local"
        ids = [hook.get("id") for hook in raw["hooks"]["pre_llm_call"]]
        assert ids.count(NATIVE_ID) == 1 and ids.count("fixture-unrelated") == 1
        installed_skill = profile / "skills" / "codebase-memory" / "SKILL.md"
        assert installed_skill.is_file()
        skill = json.loads(skill_view("codebase-memory", preprocess=False))
        assert skill.get("success") is True, skill
        assert Path(skill["skill_dir"]).resolve() == installed_skill.parent.resolve()
        assert "search_graph" in skill["content"] and "trace_path" in skill["content"]
        hooks = [spec for spec in shell_hooks.iter_configured_hooks(raw)
                 if spec.event == "pre_llm_call" and
                 Path(shlex.split(spec.command)[0]).resolve() == binary]
        assert len(hooks) == 1, "Hermes did not parse exactly one owned native hook"
        assert hooks[0].fail_closed is False, "native augmentation must remain advisory"
        # Actual native indexing of distinct linked worktrees and native CLI results.
        # An observed foreign query is evidence that root-constrained indexing is
        # not enough. This probe cannot authorize a production workspace.
        (left, left_marker), (right, right_marker) = fixture_worktrees(workspaces)
        projects = []
        for checkout, _ in ((left, left_marker), (right, right_marker)):
            _, indexed = native_call(binary, "index_repository", {
                "repo_path": str(checkout), "mode": "full",
            })
            assert isinstance(indexed.get("project"), str) and indexed["project"], indexed
            projects.append(indexed["project"])
        assert projects[0] != projects[1], "native worktree project collision"
        for project, (checkout, marker), foreign in zip(projects, ((left, left_marker), (right, right_marker)),
                                                       (right_marker, left_marker)):
            _, result = search(binary, project, marker, checkout)
            assert contains_symbol(result, marker), (project, result)
            _, other = search(binary, project, foreign, checkout)
            assert not contains_symbol(other, foreign), (project, other)
        # Unlike a persistent native client, one-shot CLI commands release the
        # last lease on exit. Upstream hook augmentation requires an already
        # running daemon and can emit nothing on admission failure. Start only
        # the disposable fixture daemon; the private PID namespace reaps it.
        # This is not a proposed production lifecycle or a security boundary.
        daemon = run([binary, "daemon", "start"], cwd=left)
        print(json.dumps({"fixture_daemon_start": daemon.stdout.strip()}, sort_keys=True), flush=True)
        status = run([binary, "daemon", "status"], cwd=left)
        print(json.dumps({"fixture_daemon_status": status.stdout.strip()}, sort_keys=True), flush=True)
        # Probe the foreign graph before any hook assertion can suppress evidence.
        foreign = observe_foreign_query(binary, projects[1], right_marker, left)
        sibling_visible = right_marker in (right / "fixture.py").read_text()
        assert sibling_visible
        print(json.dumps({
            "foreign_project_query_observation": foreign,
            "same_uid_sibling_file_visible": sibling_visible,
        }, sort_keys=True), flush=True)
        # Native Hermes shell-hook execution and parsing, not a handwritten
        # approximation of the CBM guidance.
        os.chdir(left)
        os.environ["TERMINAL_CWD"] = str(left)
        os.environ["CBM_ALLOWED_ROOT"] = str(left)
        hook = shell_hooks.run_once(hooks[0], {
            "session_id": "ace-fixture-left", "task_id": "ace-fixture-left",
            "user_message": "Find the fixture symbol.", "conversation_history": [],
            "is_first_turn": True, "platform": "cli",
        })
        assert hook.get("returncode") == 0 and not hook.get("timed_out"), hook
        context = (hook.get("parsed") or {}).get("context", "")
        assert "status=indexed" in context and projects[0] in context, hook
        assert "check_index_coverage" in context and "search_graph" in context, context
        # The pinned hook serializer uses process cwd. Deliberately separate
        # task-local cwd from it; this is a diagnostic, not authorization.
        from tools.terminal_tool import record_session_cwd, clear_session_cwd
        task = "ace-fixture-left"
        record_session_cwd(task, str(left))
        try:
            os.chdir(right)
            mismatched = shell_hooks.run_once(hooks[0], {
                "session_id": task, "task_id": task,
                "user_message": "Find the fixture symbol.", "conversation_history": [],
                "is_first_turn": True, "platform": "cli",
            })
            text = (mismatched.get("parsed") or {}).get("context", "")
            if projects[1] in text:
                hook_scope = "PROCESS_CWD_FOREIGN_PROJECT_VISIBLE"
            elif projects[0] in text:
                hook_scope = "TASK_PROJECT_OBSERVED"
            else:
                hook_scope = "UNKNOWN_NO_PROJECT"
        finally:
            os.chdir(left)
            clear_session_cwd(task)
        print(json.dumps({
            "probe": "NCBM-00/01", "hermes_revision": HERMES_REVISION,
            "native_version": NATIVE_VERSION, "native_sha256": before_binary,
            "native_installer_reinstall": "PASS", "native_skill_load": "PASS",
            "native_hook_execution": "PASS", "native_cli_own_project": "PASS",
            "foreign_project_query_observation": foreign,
            "mismatched_hook_cwd_observation": hook_scope,
            "same_uid_sibling_file_visible": sibling_visible,
            "native_hermes_tool_dispatch": "NOT_RUN",
            "source_security_acceptance": "NOT_CERTIFIED",
            "provider_egress": "NOT_RUN",
        }, sort_keys=True))
        os.chdir(root.parent)


if __name__ == "__main__":
    main()
