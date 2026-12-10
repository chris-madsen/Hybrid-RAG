#!/usr/bin/env python3
"""NCBM-00/01: exercise the original installer, native hook and source scope.

Public synthetic fixture only. No operator profile, live model calls or ACE
retrieval. CLI observations are not proof of Hermes native-client isolation.
Run in a disposable runner's private PID and network namespaces.
"""
from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
import time
from unittest.mock import patch

HERMES_REVISION = "5b147ab036d6d19131bff8d20701b5001eab844a"
NATIVE_VERSION = "0.13.0"
NATIVE_ID = "codebase-memory-mcp"


def load_native_bootstrap():
    local = Path(__file__).resolve().parents[1] / "integrations" / "hermes" / "ace-workspace-routing" / "native_bootstrap.py"
    if not local.is_file():
        local = Path(__file__).with_name("native_bootstrap.py")
    spec = importlib.util.spec_from_file_location("ace_native_bootstrap", local)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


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
        # Each linked checkout has a distinct known graph and a long source
        # body with exact line oracles. No generated retrieval result.
        (checkout / "fixture.py").write_text(
            f"def {marker}():\n    return 1\n\n"
            f"def ace_fixture_caller():\n    return {marker}()\n\n"
            "def ace_fixture_long():\n"
            + "".join(f'    value_{i:03d} = "' + ("x" * 224) + '"\n' for i in range(260))
            + "    return value_259\n"
        )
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


def complete_graph_symbol_present(payload, marker):
    """Only a complete structural result can establish symbol absence."""
    assert isinstance(payload, dict), payload
    assert "error" not in payload and payload.get("isError") is not True, payload
    returned, total = payload.get("returned"), payload.get("total")
    assert type(returned) is int and type(total) is int and returned == total >= 0, payload
    assert payload.get("has_more") is False and payload.get("truncated") is False, payload
    if returned == 0:
        assert not payload.get("rows") and not payload.get("groups"), payload
        return False
    cols = payload.get("cols")
    assert isinstance(cols, list) and "name" in cols, payload
    if "rows" in payload:
        assert isinstance(payload["rows"], list) and not payload.get("groups"), payload
        rows = payload["rows"]
    else:
        groups = payload.get("groups")
        assert isinstance(groups, list), payload
        rows = []
        for group in groups:
            assert isinstance(group, dict) and isinstance(group.get("rows"), list), payload
            rows.extend(group["rows"])
    assert len(rows) == returned, payload
    ni = cols.index("name")
    assert all(isinstance(row, list) and len(row) == len(cols)
               and isinstance(row[ni], str) for row in rows), payload
    return contains_symbol(payload, marker)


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
    complete = {**grouped, "total": 1, "returned": 1, "has_more": False, "truncated": False}
    assert complete_graph_symbol_present(complete, marker)
    assert not complete_graph_symbol_present(complete, "other")
    empty = {"total": 0, "returned": 0, "has_more": False, "truncated": False}
    assert not complete_graph_symbol_present(empty, marker)
    for invalid in ({}, {**complete, "has_more": True}, {**complete, "truncated": True},
                    {**complete, "total": 2}, {**complete, "groups": []},
                    {**empty, "error": "failed"}, {**complete, "isError": True}):
        try:
            complete_graph_symbol_present(invalid, marker)
        except AssertionError:
            pass
        else:
            raise AssertionError("Incomplete native graph cannot establish freshness")


def direct_callee_names(payload):
    """Exact names from a complete pinned native JSON trace at depth one."""
    assert isinstance(payload, dict), payload
    assert payload.get("direction") == "outbound", payload
    assert payload.get("truncated", False) is False, payload
    assert payload.get("has_more", False) is False, payload
    assert payload.get("callees_total_relation") == "eq", payload
    total = payload.get("callees_total")
    assert type(total) is int and total >= 0, payload
    leg = payload.get("callees")
    assert isinstance(leg, dict), payload
    cols, groups = leg.get("cols"), leg.get("groups")
    assert isinstance(cols, list) and "name" in cols and "hop" in cols, payload
    assert isinstance(groups, list), payload
    ni, hi = cols.index("name"), cols.index("hop")
    names = []
    for group in groups:
        assert isinstance(group, dict) and isinstance(group.get("rows"), list), payload
        for row in group["rows"]:
            assert isinstance(row, list) and len(row) == len(cols), payload
            assert isinstance(row[ni], str) and row[ni], payload
            assert type(row[hi]) is int and row[hi] == 1, payload
            names.append(row[ni])
    assert len(names) == total, payload
    return set(names)


def verify_direct_callee_oracle():
    marker = "ace_fixture_left_only"
    renamed = marker + "_renamed"
    response = {
        "direction": "outbound", "callees_total": 1, "callees_total_relation": "eq",
        "callees": {"cols": ["name", "hop"],
                    "groups": [{"qn_prefix": marker, "rows": [[renamed, 1]]}]},
    }
    # The previous substring check returned True for the removed symbol.
    assert marker in json.dumps(response["callees"])
    assert direct_callee_names(response) == {renamed}
    assert direct_callee_names({**response, "callees_total": 0,
                               "callees": {"cols": ["name", "hop"], "groups": []}}) == set()
    for incomplete in (
        {**response, "truncated": True},
        {**response, "has_more": True},
        {**response, "callees_total_relation": "gte"},
        {**response, "callees_total": 2},
        {**response, "callees": {}},
        {**response, "callees": {"cols": ["name", "hop"],
                                "groups": [{"rows": [[marker, 2]]}]}},
    ):
        try:
            direct_callee_names(incomplete)
        except AssertionError:
            pass
        else:
            raise AssertionError("Incomplete trace cannot prove edge absence")


def verify_refresh_status_contract():
    """Only a completed native index may satisfy the turn-boundary refresh."""
    bootstrap = load_native_bootstrap()
    completed = subprocess.CompletedProcess([], 0, stdout="", stderr="")
    accepted = {"status": "indexed", "project": "fixture-project"}
    pending_or_failed = (
        {"status": "queued", "project": "fixture-project"},
        {"status": "running", "project": "fixture-project"},
        {"status": "succeeded", "project": "fixture-project"},
        {"status": "failed", "project": "fixture-project"},
        {"status": "cancelled", "project": "fixture-project"},
        {"status": "degraded", "project": "fixture-project"},
        {"status": "error", "project": "fixture-project"},
        {"status": "success", "project": "fixture-project"},
        {"project": "fixture-project"},
    )
    with tempfile.TemporaryDirectory(prefix="ace-native-refresh-contract-") as temporary:
        root = Path(temporary).resolve()
        checkout = root / "checkout"
        checkout.mkdir()

        def invoke(payload):
            completed.stdout = json.dumps(payload)
            with patch.object(bootstrap.subprocess, "run", return_value=completed) as native_run:
                try:
                    result = bootstrap.refresh_workspace("cbm-fixture", root, checkout,
                                                         environment={})
                except RuntimeError as error:
                    assert str(error) == "ACE_NATIVE_CBM_WORKSPACE_INDEX_UNAVAILABLE", error
                    return False, native_run.call_args
                return result == "fixture-project", native_run.call_args

        ok, call = invoke(accepted)
        assert ok, accepted
        assert json.loads(call.kwargs["input"]) == {"repo_path": str(checkout)}
        assert call.kwargs["env"]["CBM_ALLOWED_ROOT"] == str(root)
        for payload in pending_or_failed:
            ok, _ = invoke(payload)
            assert not ok, payload

        completed.stdout = "{malformed native response"
        with patch.object(bootstrap.subprocess, "run", return_value=completed):
            try:
                bootstrap.refresh_workspace("cbm-fixture", root, checkout, environment={})
            except RuntimeError as error:
                assert str(error) == "ACE_NATIVE_CBM_WORKSPACE_INDEX_UNAVAILABLE", error
            else:
                raise AssertionError("malformed native response was treated as a fresh index")

        with patch.object(bootstrap.subprocess, "run",
                          side_effect=subprocess.TimeoutExpired("cbm index", 300)):
            try:
                bootstrap.refresh_workspace("cbm-fixture", root, checkout, environment={})
            except RuntimeError as error:
                assert str(error) == "ACE_NATIVE_CBM_WORKSPACE_INDEX_UNAVAILABLE", error
            else:
                raise AssertionError("timed-out native index was treated as a fresh index")

        with patch.object(bootstrap.subprocess, "run", side_effect=KeyboardInterrupt):
            try:
                bootstrap.refresh_workspace("cbm-fixture", root, checkout, environment={})
            except KeyboardInterrupt:
                pass
            else:
                raise AssertionError("cancellation was swallowed as a successful refresh")


def verify_workspace_freshness(bootstrap, binary, checkout, project, marker, dispatch):
    """Refresh and query one native project across uncommitted source changes."""
    from model_tools import handle_function_call
    import psutil
    import resource
    import threading
    import time
    from tools.terminal_tool import clear_session_cwd, record_session_cwd, terminal_tool

    fixture = checkout / "fixture.py"
    binary = Path(binary).resolve(strict=True)
    original = fixture.read_bytes()
    original_head = run(["git", "rev-parse", "HEAD"], cwd=checkout).stdout.strip()
    renamed = marker + "_renamed"
    task, session, turn = "ace-fixture-left", "ace-freshness-session", "ace-freshness-turn"
    edit_number = 0

    def graph(name):
        return dispatch("search_graph", {
            "project": project, "name_pattern": "^" + name + "$",
            "label": "Function", "format": "json",
        })

    def native_process_usage():
        rss_bytes, cpu_seconds = 0, 0.0
        for process in psutil.process_iter(("exe", "memory_info", "cpu_times")):
            try:
                if Path(process.info["exe"]).resolve() != binary:
                    continue
                rss_bytes += process.info["memory_info"].rss
                cpu = process.info["cpu_times"]
                cpu_seconds += cpu.user + cpu.system
            except (OSError, psutil.Error, TypeError):
                continue
        return rss_bytes, cpu_seconds

    def refresh(stage="native_refresh"):
        stop_sampling = threading.Event()
        sampled_rss = []

        def sample_native_processes():
            while not stop_sampling.is_set():
                rss_bytes, _ = native_process_usage()
                if rss_bytes:
                    sampled_rss.append(rss_bytes)
                stop_sampling.wait(0.02)

        rss_before, native_cpu_before = native_process_usage()
        child_cpu_before = resource.getrusage(resource.RUSAGE_CHILDREN)
        sampler = threading.Thread(target=sample_native_processes, daemon=True)
        started = time.perf_counter()
        sampler.start()
        try:
            selected = bootstrap.refresh_workspace(binary, checkout, checkout)
            assert selected == project, (selected, project)
        finally:
            elapsed_ms = (time.perf_counter() - started) * 1000
            stop_sampling.set()
            sampler.join(timeout=1)
        child_cpu_after = resource.getrusage(resource.RUSAGE_CHILDREN)
        rss_after, native_cpu_after = native_process_usage()
        rss_peak = max(sampled_rss + [rss_before, rss_after])
        child_cpu = ((child_cpu_after.ru_utime + child_cpu_after.ru_stime)
                     - (child_cpu_before.ru_utime + child_cpu_before.ru_stime))
        observations.append({
            "stage": stage,
            "refresh_elapsed_ms": round(elapsed_ms, 2),
            "refresh_child_cpu_ms": round(child_cpu * 1000, 2),
            "native_process_cpu_ms": round(max(0.0, native_cpu_after - native_cpu_before) * 1000, 2),
            "native_process_peak_rss_bytes": rss_peak or None,
        })
        return selected

    def exact_source(symbol, expected):
        snippet = dispatch("get_code_snippet", {
            "project": project, "qualified_name": symbol,
            "source_mode": "full", "format": "json",
        })
        assert snippet["source"] == expected, snippet
        return snippet

    def patch_source(old, new):
        nonlocal edit_number
        edit_number += 1
        result = json.loads(handle_function_call("patch", {
            "mode": "replace", "path": str(fixture),
            "old_string": old, "new_string": new,
        }, task_id=task, session_id=session, turn_id=turn,
           tool_call_id=f"fixture-freshness-patch-{edit_number}"))
        assert "error" not in result, result
        return result

    def callees():
        result = dispatch("trace_path", {
            "project": project, "function_name": "ace_fixture_caller",
            "direction": "outbound", "mode": "calls", "depth": 1,
            "format": "json",
        })
        return direct_callee_names(result)

    def graph_current(old, new):
        try:
            new_found = complete_graph_symbol_present(graph(new), new)
            old_found = complete_graph_symbol_present(graph(old), old)
            edges = callees()
            return new_found and not old_found and new in edges and old not in edges
        except AssertionError:
            # Unknown or incomplete results are never evidence of absence.
            return None

    def observe_read_diagnostics(stage, old, new):
        # Observe rather than promote these read operations into a sync gate.
        # The graph may change independently via the native watcher between
        # calls. No explicit index request occurs within this observation.
        before = graph_current(old, new)
        started = time.monotonic()
        coverage = None
        changed = None
        try:
            result = dispatch("check_index_coverage", {
                "project": project, "paths": ["fixture.py"], "format": "json",
            })
            rows = result.get("paths")
            assert isinstance(rows, list) and len(rows) == 1, result
            row = rows[0]
            assert isinstance(row, dict) and row.get("path") == "fixture.py", result
            assert isinstance(row.get("freshness"), str) and isinstance(row.get("status"), str), result
            coverage = {key: row.get(key) for key in ("freshness", "status", "recommended_action")}
        except AssertionError:
            pass
        try:
            result = dispatch("detect_changes", {
                "project": project, "scope": "files", "base_branch": "HEAD", "format": "json",
            })
            paths = result.get("changed_files")
            assert isinstance(paths, list) and all(isinstance(path, str) for path in paths), result
            assert result.get("changed_has_more") is False, result
            assert result.get("changed_total") == result.get("changed_returned") == len(paths), result
            changed = "fixture.py" in paths
        except AssertionError:
            pass
        observations.append({
            "stage": stage,
            "graph_current_before_read_diagnostics": before,
            "coverage": coverage,
            "detect_changes_fixture_changed": changed,
            "graph_current_after_read_diagnostics": graph_current(old, new),
            "read_diagnostics_elapsed_ms": round((time.monotonic() - started) * 1000, 2),
            "explicit_refresh_in_window": False,
            "graph_barrier_certified": False,
        })

    def observe(stage):
        status = dispatch("index_status", {"project": project, "format": "json"})
        watch = status.get("watch")
        assert isinstance(watch, dict) and isinstance(watch.get("watched"), bool), status
        fields = ("watched", "strategy", "poll_interval_ms", "last_scan_at", "reason")
        index_fields = ("status", "nodes", "edges", "indexed_at")
        return {
            "stage": stage,
            "watch": {key: watch[key] for key in fields if key in watch},
            "index_summary": {key: status[key] for key in index_fields if key in status},
        }

    observations = [observe("initial")]
    assert complete_graph_symbol_present(graph(marker), marker)
    assert not complete_graph_symbol_present(graph(renamed), renamed)
    record_session_cwd(task, str(checkout))
    try:
        refresh("no_op_before_edit")
        source = original.decode("utf-8")
        old_function = f"def {marker}():\n    return 1\n"
        new_function = f"def {renamed}():\n    return 2\n"
        old_call = f"def ace_fixture_caller():\n    return {marker}()\n"
        new_call = f"def ace_fixture_caller():\n    return {renamed}()\n"
        assert old_function in source and old_call in source
        patch_source(old_function, new_function)
        patch_source(old_call, new_call)
        observe_read_diagnostics("rename_before_explicit_refresh", marker, renamed)
        refresh("patch_rename")
        assert not complete_graph_symbol_present(graph(marker), marker)
        assert complete_graph_symbol_present(graph(renamed), renamed)
        current = callees()
        assert renamed in current and marker not in current, current
        exact_source(renamed, new_function)
        observations.append(observe("rename_and_edit_without_head_change"))
        observe_read_diagnostics("rename_after_explicit_refresh", marker, renamed)

        terminal_function = new_function.replace("return 2", "return 5")
        terminal_result = json.loads(terminal_tool(
            "sed -i " + shlex.quote("s/return 2/return 5/") + " " + shlex.quote(str(fixture)),
            task_id=task,
        ))
        assert terminal_result.get("error") is None, terminal_result
        assert terminal_result.get("exit_code") == 0, terminal_result
        assert terminal_function in fixture.read_text(encoding="utf-8")
        refresh("terminal_generated_edit")
        exact_source(renamed, terminal_function)
        observations.append(observe("terminal_generated_edit"))

        patch_source(terminal_function, "")
        patch_source(new_call, "def ace_fixture_caller():\n    return 3\n")
        refresh("delete_and_update_caller")
        assert not complete_graph_symbol_present(graph(renamed), renamed)
        assert renamed not in callees()
        exact_source("ace_fixture_caller", "def ace_fixture_caller():\n    return 3\n")
        observations.append(observe("delete_and_update_caller"))

        patch_source("def ace_fixture_caller():\n    return 3\n",
                     old_function + old_call)
        refresh("edit_then_revert")
        assert complete_graph_symbol_present(graph(marker), marker)
        assert not complete_graph_symbol_present(graph(renamed), renamed)
        assert marker in callees()
        exact_source(marker, old_function)
        observations.append(observe("edit_then_revert"))

        branched = marker + "_alternate_branch"
        branch_function = f"def {branched}():\n    return 4\n"
        branch_call = f"def ace_fixture_caller():\n    return {branched}()\n"
        run(["git", "switch", "-c", "ace-native-freshness-alternate"], cwd=checkout)
        patch_source(old_function, branch_function)
        patch_source(old_call, branch_call)
        run(["git", "add", "fixture.py"], cwd=checkout)
        run(["git", "-c", "user.name=ACE", "-c", "user.email=fixture@example.invalid",
             "commit", "-qm", "alternate fixture branch"], cwd=checkout)
        refresh("branch_switch_to_alternate")
        assert not complete_graph_symbol_present(graph(marker), marker)
        assert complete_graph_symbol_present(graph(branched), branched)
        current = callees()
        assert branched in current and marker not in current, current
        exact_source(branched, branch_function)
        observations.append(observe("branch_switch_to_alternate"))

        run(["git", "switch", "--detach", original_head], cwd=checkout)
        refresh("branch_switch_back")
        assert complete_graph_symbol_present(graph(marker), marker)
        assert not complete_graph_symbol_present(graph(branched), branched)
        current = callees()
        assert marker in current and branched not in current, current
        exact_source(marker, old_function)
        observations.append(observe("branch_switch_back"))

        # Separate experiment: never call refresh/index in the observation
        # window. The connected native client owns this checkout's watch.
        # Record the immediate and eventual graph answers, not just watch flags.
        watched = observe("watcher_before_edit")
        watch = watched["watch"]
        observations.append(watched)
        if watch.get("watched") is True and watch.get("strategy") == "git":
            interval = watch.get("poll_interval_ms")
            budget = min(130.0, max(20.0, 2 * interval / 1000 + 10)) if (
                isinstance(interval, int) and interval > 0) else 30.0
            watcher_marker = marker + "_watcher_only"
            watcher_function = f"def {watcher_marker}():\n    return 7\n"
            watcher_call = f"def ace_fixture_caller():\n    return {watcher_marker}()\n"
            started = time.monotonic()
            patch_source(old_function, watcher_function)
            patch_source(old_call, watcher_call)

            immediate = graph_current(marker, watcher_marker)
            eventual = immediate
            unknown_queries = int(immediate is None)
            while eventual is not True and time.monotonic() - started < budget:
                time.sleep(0.5)
                eventual = graph_current(marker, watcher_marker)
                unknown_queries += int(eventual is None)
            observations.append({
                **observe("watcher_only_rename"),
                "immediate_graph_current": immediate,
                "eventual_graph_current": eventual,
                "unknown_query_observations": unknown_queries,
                "observed_elapsed_ms": round((time.monotonic() - started) * 1000, 2),
                "observation_budget_ms": round(budget * 1000),
                "explicit_refresh_in_window": False,
            })
            # Restore and verify via the existing accepted explicit operation;
            # an observation of stale data cannot make the rest of the probe pass.
            patch_source(watcher_function, old_function)
            patch_source(watcher_call, old_call)
            refresh("restore_after_watcher_observation")
            assert complete_graph_symbol_present(graph(marker), marker)
            assert not complete_graph_symbol_present(graph(watcher_marker), watcher_marker)
            assert marker in callees()
        else:
            observations.append({"stage": "watcher_only_rename", "status": "NOT_RUN",
                                 "reason": "native_git_watch_not_observed"})
    finally:
        current_head = run(["git", "rev-parse", "HEAD"], cwd=checkout).stdout.strip()
        if current_head != original_head:
            run(["git", "switch", "--force", "--detach", original_head], cwd=checkout)
        fixture.write_bytes(original)
        clear_session_cwd(task)
    final_head = run(["git", "rev-parse", "HEAD"], cwd=checkout).stdout.strip()
    assert final_head == original_head, (original_head, final_head)
    print(json.dumps({"native_same_task_freshness": "PASS",
                      "head_unchanged": True, "observations": observations}, sort_keys=True),
          flush=True)


def observe_foreign_query(binary, project, marker, allowed_root):
    status, payload = search(binary, project, marker, allowed_root, check=False)
    if contains_symbol(payload, marker):
        return "FOREIGN_QUERY_VISIBLE"
    if isinstance(payload, dict) and (payload.get("isError") is True or "error" in payload):
        return "EXPLICIT_ERROR_NOT_AUTHORIZATION_PROOF"
    if status != 0:
        return "NONZERO_EXIT_NOT_AUTHORIZATION_PROOF"
    return "UNKNOWN_NO_SENTINEL"


def verify_native_operations(dispatch, checkout, project, marker):
    """Known source/graph oracles through the original Hermes tool handlers."""
    def call(tool, **args):
        return dispatch(tool, {"project": project, "format": "json", **args})

    def names(payload):
        return {name for name in (marker, "ace_fixture_caller", "ace_fixture_long")
                if contains_symbol(payload, name)}

    # Native structural paging: prove all known rows are recovered without
    # duplicates, and consume only the offsets returned by upstream.
    seen = set()
    offset = 0
    while True:
        page = call("search_graph", label="Function",
                    name_pattern="^ace_fixture_.*", limit=1, offset=offset)
        page_names = names(page)
        assert len(page_names) == 1 and not seen.intersection(page_names), page
        seen.update(page_names)
        if not page.get("has_more"):
            break
        next_offset = page["next_offset"]
        assert next_offset > offset and len(seen) < 4, page
        offset = next_offset
    assert seen == {marker, "ace_fixture_caller", "ace_fixture_long"}, seen

    # Independent ranked search and native semantic search. Do not equate
    # graph hints with exact source. Semantic scoring is upstream-owned.
    bm25 = call("search_graph", query=marker, label="Function", limit=20)
    assert bm25.get("search_mode") == "bm25", bm25
    qn_index = bm25["cols"].index("qn")
    assert any(row[qn_index].endswith("." + marker) for row in bm25["rows"]), bm25
    semantic = call("search_graph", semantic_query=[marker], semantic_limit=20)
    sem = semantic["semantic"]
    qn_index = sem["cols"].index("qn")
    assert any(row[qn_index].endswith("." + marker) for row in sem["rows"]), semantic

    grep = call("search_code", pattern=marker, mode="full")
    assert "fixture.py" in json.dumps(grep) and marker in json.dumps(grep), grep
    trace = call("trace_path", function_name="ace_fixture_caller",
                 direction="outbound", mode="calls", depth=1)
    assert trace["callees_total"] > 0 and marker in json.dumps(trace["callees"]), trace
    dataflow = call("trace_path", function_name="ace_fixture_caller",
                    direction="outbound", mode="data_flow", depth=1)
    assert dataflow.get("mode") == "data_flow", dataflow
    schema = call("get_graph_schema")
    assert "Function" in json.dumps(schema), schema
    query = call("query_graph", query="MATCH (f:Function) RETURN f.name", max_rows=1)
    rows = list(query["rows"])
    cursors = set()
    while query.get("has_more"):
        cursor = query["next_cursor"]
        assert cursor not in cursors and len(cursors) < 10, query
        cursors.add(cursor)
        query = call("query_graph", query="MATCH (f:Function) RETURN f.name",
                     max_rows=1, cursor=cursor)
        rows.extend(query["rows"])
    # CBM also indexes external/builtin functions. Assert complete fixture
    # membership and lossless pagination without mistaking those for source.
    row_names = [row[0] for row in rows]
    assert len(row_names) == len(set(row_names)), rows
    assert {name for name in row_names if name.startswith("ace_fixture_")} == seen, rows
    outline = call("get_file_outline", file_path="fixture.py", labels=["Function"], limit=1)
    assert marker in json.dumps(outline), outline
    architecture = call("get_architecture", aspects=["languages"])
    assert architecture, architecture
    coverage = call("check_index_coverage", paths=["fixture.py"])
    assert "fixture.py" in json.dumps(coverage), coverage
    status = call("index_status")
    assert status, status

    # Exact long source, retrieved by native line continuation. Compare each
    # byte range with the actual checked-out source, not a graph projection.
    # Deliberately keep both small and >50k-character native response cases.
    lines = (checkout / "fixture.py").read_text().splitlines(keepends=True)
    full = call("get_code_snippet", qualified_name="ace_fixture_long",
                source_mode="full", max_lines=500)
    start, end = full["start_line"], full["end_line"]
    expected = "".join(lines[start - 1:end])
    assert full["source"] == expected, (start, end, len(full["source"]), len(expected))
    assert len(full["source"].encode()) > 50000, len(full["source"])
    parts = []
    next_line = start
    while True:
        part = call("get_code_snippet", qualified_name=full["qualified_name"],
                    source_mode="full", start_line=next_line, max_lines=70)
        assert part["start_line"] == next_line
        assert part["source"] == "".join(lines[next_line - 1:part["end_line"]])
        parts.append(part["source"])
        if not part.get("source_truncated"):
            break
        assert part["next_start_line"] == part["end_line"] + 1
        assert part["next_start_line"] > next_line and len(parts) < 10
        next_line = part["next_start_line"]
    assert "".join(parts) == full["source"]
    missing = call("search_graph", label="Function", name_pattern="^not_a_fixture_symbol$")
    assert missing.get("returned", missing.get("count")) == 0, missing

    # A real tracked edit must appear in the upstream Git-diff operation.
    fixture = checkout / "fixture.py"
    original = fixture.read_bytes()
    try:
        fixture.write_bytes(original + b"\n# fixture edit for native impact detection\n")
        changed = call("detect_changes", scope="files", base_branch="HEAD")
        assert changed["changed_total"] >= 1 and "fixture.py" in json.dumps(changed["changed_files"]), changed
    finally:
        fixture.write_bytes(original)
    print(json.dumps({
        "native_operation_oracles": "PASS",
        "structural_paged_symbols": sorted(seen),
        "native_cursor_pages": len(cursors) + 1,
        "native_long_source_bytes": len(full["source"].encode()),
        "native_long_source_sha256": hashlib.sha256(full["source"].encode()).hexdigest(),
        "native_source_pages": len(parts),
        "model_spill_and_final_wire": "SEPARATE_PROBE_REQUIRED",
    }, sort_keys=True), flush=True)


def verify_native_spill(registry, checkout, project, prefix):
    # Exercise actual native CBM results through the upstream Hermes storage
    # layer, not a local replacement for the model-visible spill format.
    from tools.budget_config import DEFAULT_BUDGET
    from tools.tool_result_storage import maybe_persist_tool_result, extract_persisted_path, get_spillover_dir
    from tools.terminal_tool import record_session_cwd, clear_session_cwd
    from tools.code_execution_tool import execute_code
    from tools.mcp_tool_content import _truncate_mcp_text_result, _MCP_HARD_RESULT_CAP_CHARS

    tool = prefix + "get_code_snippet"
    threshold = DEFAULT_BUDGET.resolve_threshold(tool)
    assert threshold == 50000, threshold
    task = "fixture-spill"
    record_session_cwd(task, str(checkout))
    observed = []
    try:
        for max_lines in (70, 200, 500):
            raw = registry.dispatch(tool, {"project": project,
                "qualified_name": "ace_fixture_long", "source_mode": "full",
                "max_lines": max_lines, "format": "json"}, task_id=task)
            envelope = json.loads(raw)
            assert set(envelope) == {"result"}, envelope.keys()
            native_text = envelope["result"]
            source = json.loads(native_text)["source"]
            stored = maybe_persist_tool_result(raw, tool, f"fixture-spill-{max_lines}")
            path = extract_persisted_path(stored)
            row = {"chars": len(raw), "source_bytes": len(source.encode()), "spilled": path is not None}
            if len(raw) <= threshold:
                assert stored == raw and path is None
            else:
                assert path and "Full output saved to:" in stored
                archive = Path(path).resolve(strict=True)
                assert archive.parent == get_spillover_dir().resolve(strict=True)
                assert archive.read_bytes() == native_text.encode()
                digest = hashlib.sha256(archive.read_bytes()).hexdigest()
                # Actual Hermes recovery tool, without an extra native query.
                code = ("import hashlib\nfrom pathlib import Path\n"
                        f"assert hashlib.sha256(Path({str(archive)!r}).read_bytes()).hexdigest() == {digest!r}\n"
                        "print('NATIVE_SPILL_RECOVERED')\n")
                recovery = execute_code(code, task_id=task, enabled_tools=[])
                assert "NATIVE_SPILL_RECOVERED" in recovery and '"error":' not in recovery, recovery
                row["archive_sha256"] = digest
            observed.append(row)
        assert observed[0]["chars"] < threshold and observed[-1]["chars"] > threshold, observed
        assert abs(observed[1]["chars"] - threshold) < 6000, observed
        # The pathological limit is an independent upstream renderer fixture,
        # not a claim that CBM returned a real two-million-character result.
        cap = _MCP_HARD_RESULT_CAP_CHARS
        assert cap == 2000000
        at_cap = "x" * cap
        assert _truncate_mcp_text_result(at_cap) == at_cap
        capped = _truncate_mcp_text_result("A" + at_cap + "Z")
        assert capped.startswith("A") and capped.endswith("Z") and "TRUNCATED - 2 chars" in capped
        print(json.dumps({"native_spill_recovery": "PASS", "native_sizes": observed,
                          "upstream_renderer_cap_fixture": "PASS",
                          "full_agent_compaction_final_wire": "NOT_RUN"}, sort_keys=True), flush=True)
    finally:
        clear_session_cwd(task)


def verify_cbm_first_policy(checkout, project, marker, prefix):
    # Attach the policy to Hermes's real plugin context and invoke the real
    # dispatcher (not registry.dispatch, which skips pre/post callbacks).
    from hermes_cli.plugins import PluginContext, PluginManifest, get_plugin_manager, discover_plugins
    from model_tools import handle_function_call
    from tools.terminal_tool import record_session_cwd, clear_session_cwd

    path = (Path(__file__).resolve().parents[1] / "integrations" / "hermes" /
            "ace-workspace-routing" / "cbm_policy.py")
    spec = importlib.util.spec_from_file_location("ace_cbm_policy_fixture", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    discover_plugins()
    ctx = PluginContext(PluginManifest(name="ace-cbm-policy-fixture"), get_plugin_manager())
    events = []
    policy = module.CbmFirstPolicy("control", events.append, lambda *_: False)
    handles = policy.attach(ctx)
    session, task, turn = "fixture-policy-session", "fixture-policy-task", "fixture-policy-turn"
    policy.open_turn(session, task, turn, project, str(checkout))
    record_session_cwd(task, str(checkout))
    broad = {"target": "files", "pattern": "*.py", "path": str(checkout)}
    counter = 0

    def invoke(tool, args, *, active_turn=turn, skip=False):
        nonlocal counter
        counter += 1
        raw = handle_function_call(tool, args, task_id=task, session_id=session,
                                   turn_id=active_turn, tool_call_id=f"fixture-{counter}",
                                   api_request_id=f"{active_turn}:api:fixture",
                                   skip_pre_tool_call_hook=skip)
        return json.loads(raw)

    try:
        blocked = invoke("search_files", broad)
        assert "Try a relevant native CBM" in blocked.get("error", ""), blocked
        # Merely inspecting status must not count as discovery.
        assert "error" not in invoke(prefix + "index_status", {"project": project, "format": "json"})
        assert "native_attempt" not in {event["outcome"] for event in events}
        # A foreign project is not credited, and a skipped hook does not
        # retroactively count as a controlled attempt.
        assert "bound project" in invoke(prefix + "search_graph", {
            "project": "fixture-foreign", "name_pattern": marker, "format": "json"
        }).get("error", "")
        own = {"project": project, "name_pattern": marker, "format": "json"}
        assert "error" not in invoke(prefix + "search_graph", own, skip=True)
        # A redirect is bounded to one per turn. The skipped native call is
        # not credited, but the next broad search is deliberately allowed.
        unqualified = invoke("search_files", broad)
        assert "error" not in unqualified and "fixture.py" in json.dumps(unqualified), unqualified
        assert events[-1]["outcome"] == "fallback_unqualified_after_redirect", events
        assert "native_attempt" not in {event["outcome"] for event in events}, events
        result = invoke(prefix + "search_graph", own)
        assert contains_symbol(json.loads(result["result"]), marker), result
        allowed = invoke("search_files", broad)
        assert "error" not in allowed and "fixture.py" in json.dumps(allowed), allowed
        # A later turn never inherits the preceding discovery credit.
        summary = policy.close_turn(session, task, turn)
        assert summary["native_attempt_observed"] is True, summary
        assert summary["observation_complete"] is False, summary
        other = "fixture-next-turn"
        policy.open_turn(session, task, other, project, str(checkout))
        try:
            assert "Try a relevant native CBM" in invoke("search_files", broad, active_turn=other).get("error", "")
            literal = invoke("search_files", {"pattern": marker, "target": "content",
                                              "path": str(checkout)}, active_turn=other)
            assert "error" not in literal and marker in json.dumps(literal), literal
        finally:
            policy.close_turn(session, task, other)
        outcomes = {event["outcome"] for event in events}
        assert {"blocked_before_native_attempt", "foreign_project", "native_attempt",
                "uncontrolled_native_outcome", "fallback_native_attempt",
                "fallback_unqualified_after_redirect"} <= outcomes, events
        print(json.dumps({"native_dispatcher_cbm_first": "PASS",
                          "policy_outcomes": sorted(outcomes),
                          "security_boundary": "NOT_CERTIFIED"}, sort_keys=True), flush=True)
    finally:
        policy.close_turn(session, task, turn)
        clear_session_cwd(task)
        for handle in reversed(handles):
            handle.dispose()


def native_client_probe(raw, checkout, project, marker, foreign_project, foreign_marker):
    # Use the original installed server and actual pinned Hermes client. This
    # is a public offline fixture, not an operator profile or production route.
    from tools import mcp_tool
    from tools.mcp_tool_discovery import discover_mcp_tools
    from tools.mcp_tool_lifecycle import shutdown_mcp_servers
    from tools.registry import registry

    bootstrap = load_native_bootstrap()
    binary = Path(raw["mcp_servers"][NATIVE_ID]["command"]).resolve(strict=True)
    # The public synthetic fixture explicitly owns both comparison snapshots.
    expected_read = bootstrap.configure_native_profile(
        binary, os.environ["HERMES_HOME"],
        checkout, os.environ["CBM_CACHE_DIR"], os.environ["CBM_RUNTIME_DIR"],
        include=bootstrap.READ_TOOLS | {bootstrap.COMPARISON_TOOL}, authorized_comparison=True,
    )
    try:
        names = discover_mcp_tools([NATIVE_ID])
        assert len(names) == len(set(names)), names
        matching = [server for server in mcp_tool._servers.values() if server.name == NATIVE_ID]
        assert len(matching) == 1, names
        server = matching[0]
        assert server.initialize_result is not None and server.session is not None
        assert server._sampling is None and server._elicitation is None
        discovered = {tool.name for tool in server._tools}
        assert expected_read <= discovered, (expected_read - discovered, sorted(discovered))
        prefix = "mcp__codebase_memory_mcp__"
        assert set(names) == {prefix + name for name in expected_read}, names
        schemas = {name: registry.get_schema(name) for name in names}
        assert all(isinstance(schema, dict) for schema in schemas.values())
        print(json.dumps({
            "native_hermes_discovered": sorted(discovered),
            "native_hermes_registered": sorted(names),
            "native_schema_sha256": hashlib.sha256(
                json.dumps(schemas, sort_keys=True).encode()
            ).hexdigest(),
            "sampling_and_elicitation_handlers_absent": True,
        }, sort_keys=True), flush=True)

        def graph_result(selected, symbol):
            result = json.loads(registry.dispatch(prefix + "search_graph", {
                "project": selected, "name_pattern": symbol,
                "label": "Function", "format": "json",
            }, task_id="ace-fixture-left"))
            if "error" in result:
                return None, result
            payload = result.get("result")
            if isinstance(payload, str):
                payload = json.loads(payload)
            assert isinstance(payload, dict), result
            return payload, result

        own, envelope = graph_result(project, marker)
        assert contains_symbol(own, marker), envelope

        def dispatch(tool, args):
            envelope = json.loads(registry.dispatch(prefix + tool, args,
                                                    task_id="ace-fixture-left"))
            assert "error" not in envelope, (tool, envelope)
            payload = envelope.get("result")
            if isinstance(payload, str):
                payload = json.loads(payload)
            assert isinstance(payload, dict), (tool, envelope)
            assert "error" not in payload and payload.get("isError") is not True, (tool, payload)
            return payload

        verify_native_operations(dispatch, checkout, project, marker)
        verify_workspace_freshness(bootstrap, binary, checkout, project, marker, dispatch)
        # Compare watch ownership on the foreign fixture with the *same*
        # connected client, rather than assuming an explicit index registered it.
        try:
            sibling_status = dispatch("index_status", {"project": foreign_project, "format": "json"})
        except AssertionError:
            sibling_status = {}
        sibling_watch = sibling_status.get("watch")
        if isinstance(sibling_watch, dict):
            print(json.dumps({"foreign_project_watch_observation": {
                key: sibling_watch[key] for key in ("watched", "strategy", "reason", "poll_interval_ms")
                if key in sibling_watch}}, sort_keys=True), flush=True)
        else:
            print(json.dumps({"foreign_project_watch_observation": "UNKNOWN"}), flush=True)
        verify_native_spill(registry, checkout, project, prefix)
        compared = dispatch("compare_graphs", {"base_project": project, "target_project": foreign_project})
        assert marker in json.dumps(compared["nodes"]["removed"]), compared
        assert foreign_marker in json.dumps(compared["nodes"]["added"]), compared
        print(json.dumps({"authorized_fixture_comparison": "PASS"}), flush=True)
        verify_cbm_first_policy(checkout, project, marker, prefix)
        wrong, envelope = graph_result(project, foreign_marker)
        assert wrong is not None and not contains_symbol(wrong, foreign_marker), envelope
        foreign, envelope = graph_result(foreign_project, foreign_marker)
        foreign_observation = (
            "FOREIGN_QUERY_VISIBLE" if contains_symbol(foreign, foreign_marker)
            else "EXPLICIT_ERROR_NOT_AUTHORIZATION_PROOF" if foreign is None
            else "UNKNOWN_NO_SENTINEL"
        )
        projects_result = json.loads(registry.dispatch(prefix + "list_projects", {"format": "json"}))
        print(json.dumps({
            "native_hermes_tool_dispatch": "PASS",
            "native_hermes_foreign_project_query": foreign_observation,
            "native_hermes_foreign_project_listed": foreign_project in json.dumps(projects_result),
            "source_security_acceptance": "NOT_CERTIFIED",
        }, sort_keys=True), flush=True)
        return foreign_observation
    finally:
        shutdown_mcp_servers(names={NATIVE_ID})



def verify_harbor_turn_freshness(binary, checkout, project, bootstrap):
    """Real native dispatcher and CBM, synthetic native turn body (no LLM)."""
    from types import SimpleNamespace
    from agent import conversation_loop
    from model_tools import handle_function_call
    from tools.registry import registry
    from tools.terminal_tool import record_session_cwd, clear_session_cwd
    from tools.mcp_tool_discovery import discover_mcp_tools
    from tools.mcp_tool_lifecycle import shutdown_mcp_servers

    bootstrap.configure_native_profile(binary, os.environ["HERMES_HOME"], checkout,
        os.environ["CBM_CACHE_DIR"], os.environ["CBM_RUNTIME_DIR"])
    names = discover_mcp_tools([NATIVE_ID])
    assert bootstrap.NATIVE_TOOL_PREFIX + "search_graph" in names
    index_name = bootstrap.NATIVE_TOOL_PREFIX + bootstrap.INDEX_TOOL
    assert index_name not in names and registry.get_schema(index_name) is None
    original_refresh = bootstrap.refresh_connected_native
    observed = []
    def observe(*args, **kwargs):
        result = original_refresh(*args, **kwargs)
        if kwargs.get("host_only") and result is not None:
            observed.append(result)
        return result
    bootstrap.refresh_connected_native = observe
    original_turn, original_dispatch = conversation_loop.run_conversation, registry.dispatch
    task = "harbor-standalone-fixture"
    agent = SimpleNamespace(session_id="harbor-fixture-session")
    source = checkout / "harbor-freshness.py"
    source.write_text("def harbor_before():\n    return 1\n")

    def graph(symbol):
        envelope = json.loads(registry.dispatch(bootstrap.NATIVE_TOOL_PREFIX + "search_graph",
            {"project": project, "name_pattern": "^" + symbol + "$", "format": "json"},
            task_id=task, session_id=agent.session_id))
        assert "error" not in envelope, envelope
        payload = envelope.get("result")
        if isinstance(payload, str):
            payload = json.loads(payload)
        return complete_graph_symbol_present(payload, symbol)

    def turn(agent, user_message, task_id=None):
        assert graph("harbor_before")
        result = json.loads(handle_function_call("patch", {
            "mode": "replace", "path": str(source),
            "old_string": "def harbor_before(", "new_string": "def harbor_after(",
        }, task_id=task_id, session_id=agent.session_id))
        assert "error" not in result, result
        agent.session_id = "harbor-fixture-compression-child"
        assert graph("harbor_after")
        assert not graph("harbor_before")
        # No tool effect: same-size external write with restored mtime.
        previous = source.stat()
        source.write_text(source.read_text().replace("harbor_after", "harbor_outer"))
        os.utime(source, ns=(previous.st_atime_ns, previous.st_mtime_ns))
        after = source.stat()
        assert (after.st_mtime_ns, after.st_size) == (previous.st_mtime_ns, previous.st_size)
        assert graph("harbor_outer")
        assert not graph("harbor_after")
        return "PASS"

    conversation_loop.run_conversation = turn
    record_session_cwd(task, str(checkout))
    try:
        bootstrap.bind_harbor_turn_freshness(binary, checkout, project)
        assert conversation_loop.run_conversation(agent, "fixture", task_id=task) == "PASS"
        assert observed == [project] * 5, observed
        assert registry.get_schema(index_name) is None
        print(json.dumps({"standalone_harbor_native_read_after_edit": "PASS",
                          "standalone_harbor_external_edit_within_turn": "PASS",
                          "standalone_harbor_connected_maintenance": "PASS",
                          "index_tool_model_visible": False,
                          "provider_egress": "NOT_RUN", "harbor_task_pod": "NOT_RUN"}), flush=True)
    finally:
        conversation_loop.run_conversation = original_turn
        registry.dispatch = original_dispatch
        bootstrap.refresh_connected_native = original_refresh
        clear_session_cwd(task)
        source.unlink(missing_ok=True)
        shutdown_mcp_servers(names={NATIVE_ID})


def verify_harbor_compaction(binary, checkout, project, bootstrap):
    """Run original Hermes compressor and SQLite publication, not a model trial."""
    from unittest.mock import patch
    from agent import conversation_loop
    from agent.context_compressor import ContextCompressor
    from hermes_state import SessionDB
    from run_agent import AIAgent
    from tools.registry import registry
    from tools.mcp_tool_discovery import discover_mcp_tools
    from tools.mcp_tool_lifecycle import shutdown_mcp_servers

    names = discover_mcp_tools([NATIVE_ID])
    graph_name = bootstrap.NATIVE_TOOL_PREFIX + "search_graph"
    assert graph_name in names
    original_turn, original_dispatch = conversation_loop.run_conversation, registry.dispatch
    parent = "ace-harbor-compaction-parent"
    task = "ace-harbor-compaction-task"
    symbol = "harbor_compaction_source_marker"
    source = checkout / "harbor_compaction_fixture.py"
    source.write_text("def " + symbol + "():\n    return 17\n")
    summary_marker = "ACE_COMPACTION_CHECKPOINT_FIXTURE"
    tail = "Keep the latest user request exactly."
    with tempfile.TemporaryDirectory(prefix="ace-harbor-compaction-db-") as directory:
        db = SessionDB(db_path=Path(directory) / "state.db")
        endpoint = "http://127.0.0.1:8080/chatgpt_passthrough/backend-api/codex"

        def build_agent(session):
            with (patch("agent.process_bootstrap.OpenAI"),
                  patch("agent.model_metadata.get_model_context_length", return_value=100_000),
                  patch("agent.context_compressor.get_model_context_length", return_value=100_000)):
                agent = AIAgent(api_key="fixture-not-a-credential", base_url=endpoint,
                    provider="openai-codex", api_mode="codex_responses", model="fixture-model",
                    platform="cli", quiet_mode=True, skip_context_files=True, skip_memory=True,
                    skip_background_review=True, session_db=db, session_id=session,
                    cwd=str(checkout), enabled_toolsets=[], disabled_toolsets=[])
            assert agent.api_mode == "codex_responses"
            return agent

        db.create_session(parent, source="cli")
        db.update_session_cwd(parent, str(checkout), git_repo_root=str(checkout))
        for i in range(32):
            db.append_message(parent, "user", ("Historical task %d: " % i) + ("source evidence " * 220))
            db.append_message(parent, "assistant", ("Historical answer %d: " % i) + ("analysis detail " * 220))
        db.append_message(parent, "user", tail)
        db.append_message(parent, "assistant", "Latest answer remains in the transcript.")
        history = db.get_messages_as_conversation(parent)
        agent = build_agent(parent)
        compressor = ContextCompressor(model="fixture-model", provider="openai-codex",
            api_mode="codex_responses", base_url=endpoint, config_context_length=100_000,
            threshold_percent=.5, protect_first_n=2, protect_last_n=2, quiet_mode=True)
        compressor.bind_session_state(db, parent)
        agent.context_compressor = compressor
        agent.compression_in_place = False
        agent._compression_feasibility_checked = True
        summary_calls = []

        def summary(prompt, started_at):
            assert "Historical task" in prompt
            summary_calls.append(True)
            return "## Goal\nPreserve the task.\n## Critical Context\n" + summary_marker

        def graph(live_agent):
            envelope = json.loads(registry.dispatch(graph_name,
                {"project": project, "name_pattern": "^" + symbol + "$", "format": "json"},
                task_id=task, session_id=live_agent.session_id))
            assert "error" not in envelope, envelope
            payload = envelope["result"]
            if isinstance(payload, str):
                payload = json.loads(payload)
            assert complete_graph_symbol_present(payload, symbol), payload

        def turn(agent, user_message, task_id=None):
            assert task_id == task
            graph(agent)
            if user_message == "compress":
                with (patch.object(compressor, "_call_summary_llm", side_effect=summary),
                      patch("agent.conversation_compression._refresh_main_credential")):
                    compressed, _ = agent._compress_context(
                        history, "Fixture system prompt", approx_tokens=85_000,
                        task_id=task, force=True)
                assert summary_calls == [True]
                assert agent.session_id != parent, "native compression did not rotate"
                assert len(compressed) < len(history)
                assert summary_marker in json.dumps(compressed)
                assert tail in json.dumps(compressed)
                graph(agent)
            else:
                assert summary_marker in json.dumps(db.get_messages_as_conversation(agent.session_id))
            return "PASS"

        conversation_loop.run_conversation = turn
        try:
            bootstrap.bind_harbor_turn_freshness(binary, checkout, project)
            assert conversation_loop.run_conversation(agent, "compress", task_id=task) == "PASS"
            child = agent.session_id
            row = db.get_session(child)
            assert row and row["parent_session_id"] == parent, row
            persisted = db.get_messages_as_conversation(child)
            assert summary_marker in json.dumps(persisted), "summary was not durable"
            assert tail in json.dumps(persisted)
            resumed = build_agent(child)
            assert conversation_loop.run_conversation(resumed, "resume", task_id=task) == "PASS"
            print(json.dumps({"hermes_native_compression_publication": "PASS",
                "cbm_after_native_rotation_and_reopen": "PASS",
                "summary_provider": "FIXTURE", "actual_model_loop": "NOT_RUN",
                "provider_egress": "NOT_RUN"}), flush=True)
        finally:
            conversation_loop.run_conversation = original_turn
            registry.dispatch = original_dispatch
            source.unlink(missing_ok=True)
            shutdown_mcp_servers(names={NATIVE_ID})
            db.close()


def verify_runtime_binding(binary, workspaces, profile, bootstrap):
    """Actual ACE turn wrapper and native pre_llm_call lifecycle; no model wire.

    A synthetic relay returns the request headers only. Native Git allocation,
    indexing, plugin hook dispatch and hook result collection are real.
    """
    from concurrent.futures import ThreadPoolExecutor
    from types import SimpleNamespace
    from agent import conversation_loop, auxiliary_client, shell_hooks
    from agent.turn_context import _collect_pre_llm_call_context
    from hermes_cli.config import load_config_readonly
    from hermes_cli.plugins import discover_plugins
    from model_tools import handle_function_call
    from tools.mcp_tool_discovery import discover_mcp_tools
    from tools.mcp_tool_lifecycle import shutdown_mcp_servers
    from tools.registry import registry
    from tools.subagent_worktree import create_subagent_worktree
    from tools.process_registry import process_registry
    from tools.terminal_tool import record_session_cwd, clear_session_cwd

    source = workspaces / "runtime"
    source.mkdir()
    run(["git", "init", "-q", source])
    (source / "fixture.py").write_text("def runtime_base():\n    return 0\n")
    (source / ".gitignore").write_text(".worktrees/\n")
    run(["git", "add", "."], cwd=source)
    run(["git", "-c", "user.name=ACE", "-c", "user.email=fixture@example.invalid",
         "commit", "-qm", "base"], cwd=source)
    cases = [("root-runtime", source, False)]
    for name in ("runtime-left", "runtime-right"):
        info = create_subagent_worktree(str(source), subagent_id=name)
        assert info is not None
        checkout = Path(info["path"])
        (checkout / "fixture.py").write_text(
            "def " + name.replace("-", "_") + "():\n    return 1\n")
        cases.append((name, checkout, True))

    os.environ["CBM_ALLOWED_ROOT"] = str(workspaces)
    # Obtain exact project identities from the native index operation before
    # exercising the turn's own refresh and hook. A list-projects CLI response
    # returned empty stdout in hosted CI; do not treat that as a graph result.
    by_path = {checkout.resolve(): bootstrap.refresh_workspace(binary, workspaces, checkout)
               for _, checkout, _ in cases}
    bootstrap.configure_native_profile(binary, profile, source,
        include=bootstrap.READ_TOOLS | {bootstrap.INDEX_TOOL}, shared_worktrees=True)
    discover_plugins()
    assert bootstrap.NATIVE_TOOL_PREFIX + "search_graph" in discover_mcp_tools([NATIVE_ID])
    shell_hooks.register_from_config(load_config_readonly())
    spec = importlib.util.spec_from_file_location(
        "ace_runtime_binding_fixture",
        Path(__file__).resolve().parents[1] / "integrations/hermes/ace-workspace-routing/__init__.py",
    )
    routing = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(routing)
    original_turn = conversation_loop.run_conversation
    original_relay = auxiliary_client._relay_sync_completion

    def relay(client, request, *args, **kwargs):
        return request["extra_headers"]

    def turn(agent, user_message, conversation_history=None, stream_callback=None,
             task_id=None, **kwargs):
        if user_message == "Check external edit at next turn.":
            checkout = next(path for task, path, _ in cases if task == task_id)
            project = by_path[checkout.resolve()]
            for symbol, expected in ((agent.external_marker, True), (agent.previous_marker, False)):
                envelope = json.loads(registry.dispatch(bootstrap.NATIVE_TOOL_PREFIX + "search_graph",
                    {"project": project, "name_pattern": "^" + symbol + "$",
                     "label": "Function", "format": "json"},
                    task_id=task_id, session_id=agent.session_id))
                assert "error" not in envelope, envelope
                payload = envelope.get("result")
                if isinstance(payload, str):
                    payload = json.loads(payload)
                assert complete_graph_symbol_present(payload, symbol) is expected, payload
            return "external edit graph current"
        client = auxiliary_client.CodexAuxiliaryClient(SimpleNamespace(base_url="http://127.0.0.1:8080/chatgpt_passthrough/backend-api/codex", api_key="fixture"), "fixture-model")
        before = auxiliary_client._relay_sync_completion(client, {"extra_headers": {}})
        # Model only the upstream session transition (conversation_compression.py).
        # The actual shell hook, worktree resolution and relay wrapper below
        # must follow the new session without changing the bound checkout.
        agent.session_id = task_id + "-compression-child"
        context = _collect_pre_llm_call_context(
            agent, effective_task_id=task_id, turn_id="turn-" + task_id,
            original_user_message=user_message, messages=[], conversation_history=None,
        )
        # No explicit refresh in the fixture after this actual native edit.
        # The installed registry binding must reuse the bound native project
        # on the following read, even after the session identity rotated.
        checkout = next(path for task, path, _ in cases if task == task_id)
        project = by_path[checkout.resolve()]
        marker = "runtime_base" if task_id == "root-runtime" else task_id.replace("-", "_")
        renamed = marker + "_fresh"
        result = json.loads(handle_function_call("patch", {
            "mode": "replace", "path": str(checkout / "fixture.py"),
            "old_string": "def " + marker + "(", "new_string": "def " + renamed + "(",
        }, task_id=task_id, session_id=agent.session_id, turn_id="turn-" + task_id,
           tool_call_id="freshness-" + task_id))
        assert "error" not in result, result

        def exact_graph(symbol):
            envelope = json.loads(registry.dispatch(bootstrap.NATIVE_TOOL_PREFIX + "search_graph", {
                "project": project, "name_pattern": "^" + symbol + "$",
                "label": "Function", "format": "json",
            }, task_id=task_id, session_id=agent.session_id))
            assert "error" not in envelope, envelope
            payload = envelope.get("result")
            if isinstance(payload, str):
                payload = json.loads(payload)
            assert isinstance(payload, dict) and "error" not in payload, envelope
            assert payload.get("truncated") is False and payload.get("has_more") is False, payload
            assert payload.get("returned") == payload.get("total"), payload
            return payload
        assert contains_symbol(exact_graph(renamed), renamed)
        assert exact_graph(marker)["total"] == 0
        # An explicit native index still clears tracked dirty state. With
        # external writers enabled, a later read must nevertheless check the
        # native manifest again; an out-of-band edit may have intervened.
        next_marker = renamed + "_explicit"
        result = json.loads(handle_function_call("patch", {
            "mode": "replace", "path": str(checkout / "fixture.py"),
            "old_string": "def " + renamed + "(", "new_string": "def " + next_marker + "(",
        }, task_id=task_id, session_id=agent.session_id, turn_id="turn-" + task_id,
           tool_call_id="explicit-" + task_id))
        assert "error" not in result, result
        state = routing._FRESHNESS_SCOPE.get()
        assert state.dirty
        refresh_calls = []
        original_refresh = state.refresh
        def counted_refresh():
            refresh_calls.append(True)
            return original_refresh()
        state.refresh = counted_refresh
        explicit = registry.dispatch(bootstrap.NATIVE_TOOL_PREFIX + bootstrap.INDEX_TOOL,
            {"repo_path": str(checkout)}, task_id=task_id, session_id=agent.session_id)
        assert state._completed_native_index(explicit), explicit
        assert not state.dirty
        assert contains_symbol(exact_graph(next_marker), next_marker)
        assert exact_graph(renamed)["total"] == 0
        assert len(refresh_calls) == 2, refresh_calls

        # Native tracked background process, deliberately held at a gate until
        # the graph refusal has been observed. No arbitrary sleep as oracle.
        import shlex
        gate = checkout / ".ace-background-fixture-gate"
        background_marker = next_marker + "_background"
        command = shlex.join([sys.executable, "-c",
            "import pathlib,time; p=pathlib.Path('.ace-background-fixture-gate'); "
            "deadline=time.monotonic()+15; "
            "exec('while not p.exists():\\n if time.monotonic()>deadline: raise TimeoutError()\\n time.sleep(.02)'); "
            "f=pathlib.Path('fixture.py'); f.write_text(f.read_text().replace("
            + repr(next_marker) + "," + repr(background_marker) + "))"])
        process_registry.spawn_local(command, cwd=str(checkout),
            task_id=task_id, owner_task_id=task_id)
        try:
            assert process_registry.has_active_processes(task_id)
            blocked = json.loads(registry.dispatch(bootstrap.NATIVE_TOOL_PREFIX + "search_graph",
                {"project": project, "name_pattern": "^" + next_marker + "$", "format": "json"},
                task_id=task_id, session_id=agent.session_id))
            assert "background" in blocked.get("error", ""), blocked
        finally:
            gate.touch()
            deadline = time.monotonic() + 20
            while process_registry.has_active_processes(task_id) and time.monotonic() < deadline:
                time.sleep(.02)
            gate.unlink(missing_ok=True)
        assert not process_registry.has_active_processes(task_id)
        assert background_marker in (checkout / "fixture.py").read_text()
        assert contains_symbol(exact_graph(background_marker), background_marker)
        assert exact_graph(next_marker)["total"] == 0
        assert len(refresh_calls) == 4, refresh_calls

        # The native server accepts a path selector for the same project.
        # It must not bypass the ordered refresh merely because the model
        # used a path instead of the full indexed project name.
        alias_marker = background_marker + "_alias"
        result = json.loads(handle_function_call("patch", {
            "mode": "replace", "path": str(checkout / "fixture.py"),
            "old_string": "def " + background_marker + "(",
            "new_string": "def " + alias_marker + "(",
        }, task_id=task_id, session_id=agent.session_id, turn_id="turn-" + task_id,
           tool_call_id="alias-" + task_id))
        assert "error" not in result, result
        envelope = json.loads(registry.dispatch(bootstrap.NATIVE_TOOL_PREFIX + "search_graph",
            {"project": str(checkout), "name_pattern": "^" + alias_marker + "$",
             "label": "Function", "format": "json"},
            task_id=task_id, session_id=agent.session_id))
        assert "error" not in envelope, envelope
        payload = envelope.get("result")
        if isinstance(payload, str):
            payload = json.loads(payload)
        assert complete_graph_symbol_present(payload, alias_marker), payload
        assert exact_graph(background_marker)["total"] == 0
        assert len(refresh_calls) == 6, refresh_calls
        # CBM copies decoded JSON strings into NUL-terminated C strings.
        # The same bound project must still receive the ordered refresh.
        nul_marker = alias_marker + "_nul"
        result = json.loads(handle_function_call("patch", {
            "mode": "replace", "path": str(checkout / "fixture.py"),
            "old_string": "def " + alias_marker + "(",
            "new_string": "def " + nul_marker + "(",
        }, task_id=task_id, session_id=agent.session_id, turn_id="turn-" + task_id,
           tool_call_id="nul-" + task_id))
        assert "error" not in result, result
        envelope = json.loads(registry.dispatch(bootstrap.NATIVE_TOOL_PREFIX + "search_graph",
            {"project": project + "\0suffix", "name_pattern": "^" + nul_marker + "$",
             "label": "Function", "format": "json"},
            task_id=task_id, session_id=agent.session_id))
        assert "error" not in envelope, envelope
        payload = envelope.get("result")
        if isinstance(payload, str):
            payload = json.loads(payload)
        assert complete_graph_symbol_present(payload, nul_marker), payload
        assert exact_graph(alias_marker)["total"] == 0
        assert len(refresh_calls) == 8, refresh_calls
        # A completed write outside native tool dispatch, with unchanged
        # size and mtime, must be visible even before the next turn.
        assert not state.dirty
        external_marker = nul_marker[:-1] + "Y"
        source_file = checkout / "fixture.py"
        previous = source_file.stat()
        source_file.write_text(source_file.read_text().replace(nul_marker, external_marker))
        os.utime(source_file, ns=(previous.st_atime_ns, previous.st_mtime_ns))
        after = source_file.stat()
        assert (after.st_mtime_ns, after.st_size) == (previous.st_mtime_ns, previous.st_size)
        assert not state.dirty
        assert contains_symbol(exact_graph(external_marker), external_marker)
        assert exact_graph(nul_marker)["total"] == 0
        assert len(refresh_calls) == 10, refresh_calls
        return {"context": context, "before": before,
                "headers": auxiliary_client._relay_sync_completion(client, {"extra_headers": {}})}

    conversation_loop.run_conversation = turn
    auxiliary_client._relay_sync_completion = relay
    # Observe the real host maintenance route; never substitute native dispatch.
    connected_refreshes = []
    actual_connected_refresh = bootstrap.refresh_connected_native
    def observed_connected_refresh(*args, **kwargs):
        project = actual_connected_refresh(*args, **kwargs)
        if project is not None:
            connected_refreshes.append((kwargs["task_id"], project))
        return project
    bootstrap.refresh_connected_native = observed_connected_refresh
    with patch.object(routing, "load_native_bootstrap", return_value=bootstrap):
        routing.install_execution_binding(source,
            "http://127.0.0.1:8080/chatgpt_passthrough/backend-api/codex", bytes(range(32)),
            native_binary=binary)

    def invoke(case):
        task, checkout, child = case
        record_session_cwd(task, str(checkout))
        try:
            agent = SimpleNamespace(session_id=task + "-session", model="fixture",
                                    is_subagent=child, _subagent_id=task if child else None)
            result = conversation_loop.run_conversation(agent, "Find the fixture symbol.", task_id=task)
            # Out-of-band write AFTER the first turn ended; preserve size and
            # mtime so metadata-only coverage cannot certify the graph.
            source_file = checkout / "fixture.py"
            previous = ("runtime_base" if task == "root-runtime" else task.replace("-", "_")) + "_fresh_explicit_background_alias_nuY"
            external = previous[:-1] + "X"
            before = source_file.stat()
            text = source_file.read_text()
            assert previous in text and len(previous) == len(external)
            source_file.write_text(text.replace(previous, external))
            os.utime(source_file, ns=(before.st_atime_ns, before.st_mtime_ns))
            after = source_file.stat()
            assert (after.st_mtime_ns, after.st_size) == (before.st_mtime_ns, before.st_size)
            agent.previous_marker, agent.external_marker = previous, external
            assert conversation_loop.run_conversation(agent, "Check external edit at next turn.",
                task_id=task) == "external edit graph current"
            return result
        finally:
            clear_session_cwd(task)

    with ThreadPoolExecutor(max_workers=3) as pool:
        results = list(pool.map(invoke, cases))
    for (task, checkout, child), result in zip(cases, results):
        project = by_path[checkout.resolve()]
        context = result["context"]
        assert project in context and "search_graph" in context, (task, context)
        assert "check_index_coverage" in context, context
        expected = "hermes-worktree:" + checkout.relative_to(source).as_posix() if child else "root"
        assert result["headers"]["x-bf-ace-workspace"] == expected
        assert result["before"]["x-bf-ace-workspace"] == expected
        assert result["before"]["x-bf-session-id"] == task + "-session"
        assert result["headers"]["x-bf-session-id"] == task + "-compression-child"
        assert result["before"]["x-bf-ace-workspace-proof"] != result["headers"]["x-bf-ace-workspace-proof"]
        # Match the entire quoted project identifier rather than a substring of
        # a nested project's native name.
        assert 'graph project="' + project + '"' in context, (task, context)
    for task, checkout, _ in cases:
        project = by_path[checkout.resolve()]
        # Two turn boundaries and fourteen native graph reads, including
        # the completed external edits within and between turns. No refresh
        # for the refused active-background read or diagnostic calls.
        assert connected_refreshes.count((task, project)) == 16, connected_refreshes
    print(json.dumps({"shared_runtime_root_child_binding": "PASS",
                      "native_connected_refresh_reuse": "PASS",
                      "actual_native_pre_llm_dispatch": "PASS",
                      "native_bound_read_after_edit": "PASS",
                      "native_explicit_index_clears_dirty": "PASS",
                      "native_tracked_background_freshness": "PASS",
                      "native_project_path_freshness": "PASS",
                      "native_project_nul_freshness": "PASS",
                      "native_external_edit_within_turn": "PASS",
                      "native_external_edit_next_turn": "PASS",
                      "synthetic_relay_headers": "PASS", "provider_egress": "NOT_RUN"}), flush=True)
    shutdown_mcp_servers(names={NATIVE_ID})
    # This fixture process exits next; restore only the explicitly substituted
    # upstream functions used by the synthetic relay.
    conversation_loop.run_conversation = original_turn
    auxiliary_client._relay_sync_completion = original_relay


def verify_cutover_rollback(released, candidate, candidate_digest, root, bootstrap):
    """Exercise native migration and reversible cache replacement, not a live rollout."""
    import sqlite3
    from contextlib import closing

    bootstrap.verify_binary(released)
    candidate = candidate.resolve(strict=True)
    with candidate.open("rb") as stream:
        actual = hashlib.file_digest(stream, "sha256").hexdigest()
    assert actual == candidate_digest and actual != bootstrap.PINNED_LINUX_AMD64_SHA256
    assert run([candidate, "--version"]).stdout.strip() == NATIVE_ID + " " + NATIVE_VERSION
    try:
        bootstrap.verify_binary(candidate)
    except RuntimeError as exc:
        assert str(exc) == "Native CBM executable digest mismatch"
    else:
        raise AssertionError("Released verifier accepted experimental candidate")
    source, cache, runtime, backup, migrated = (
        root / name for name in ("source", "cache", "runtime", "released-backup", "migrated-cache"))
    root.mkdir(mode=0o700)
    for path in (source, cache, runtime):
        path.mkdir(mode=0o700)
    marker = "ace_cutover_known_symbol"
    (source / "fixture.py").write_text(f"def {marker}():\n    return 17\n")
    adr = "# Cutover fixture\n\n## Decision\n\nRetain this exact decision across migration and rollback.\n"
    old_cwd = Path.cwd()
    project = None
    active = None

    def start(binary):
        nonlocal active
        assert active is None
        run([binary, "daemon", "start"], cwd=source, timeout=30)
        active = binary

    def stop():
        nonlocal active
        if active is not None:
            run([active, "daemon", "stop"], cwd=source, timeout=30)
            active = None

    def index(binary):
        _, payload = native_call(binary, bootstrap.INDEX_TOOL,
                                 {"repo_path": str(source), "mode": "full"}, allowed_root=source)
        assert payload["status"] == "indexed", payload
        if project is not None:
            assert payload["project"] == project, payload
        return payload["project"]

    def inspect(binary):
        _, status = native_call(binary, "index_status", {"project": project, "verbose": True},
                                allowed_root=source)
        assert status["project"] == project and status["status"] == "ready", status
        assert status["root_path"] == str(source), status
        assert status["git"]["head_sha"] == source_sha, status
        _, graph = search(binary, project, marker, source)
        assert contains_symbol(graph, marker), graph
        _, decision = native_call(binary, "manage_adr", {"project": project, "mode": "get"},
                                  allowed_root=source)
        assert decision["content_complete"] is True and decision["content"] == adr, decision

    def database(directory):
        matches = []
        for path in directory.rglob("*.db"):
            with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
                if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='projects'").fetchone():
                    if db.execute("SELECT 1 FROM projects WHERE name=?", (project,)).fetchone():
                        matches.append((path, db.execute("PRAGMA user_version").fetchone()[0]))
        assert len(matches) == 1, matches
        return matches[0]

    def digest(path):
        with path.open("rb") as stream:
            return hashlib.file_digest(stream, "sha256").hexdigest()

    # These are disposable native state directories; no daemon or profile from
    # the enclosing Hermes lifecycle fixture is running or reused.
    with patch.dict(os.environ, {"CBM_CACHE_DIR": str(cache), "CBM_RUNTIME_DIR": str(runtime),
                                 "CBM_ALLOWED_ROOT": str(source)}):
        try:
            os.chdir(source)
            run(["git", "init", "-q"])
            run(["git", "add", "fixture.py"])
            run(["git", "-c", "user.name=ACE", "-c", "user.email=fixture@example.invalid",
                 "commit", "-qm", "cutover fixture"])
            source_sha = run(["git", "rev-parse", "HEAD"]).stdout.strip()
            start(released)
            project = index(released)
            _, written = native_call(released, "manage_adr", {
                "project": project, "mode": "update", "content": adr}, allowed_root=source)
            assert written["status"] == "updated", written
            inspect(released)
            stop()
            old_db, old_format = database(cache)
            assert old_format == 3, old_format
            old_relative = old_db.relative_to(cache)
            old_digest = digest(old_db)
            # Retain original closed state. The candidate sees only a copy at
            # the same absolute cache path, including any native sidecars.
            cache.rename(backup)
            shutil.copytree(backup, cache)
            assert digest(cache / old_relative) == old_digest
            start(candidate)
            index(candidate)
            inspect(candidate)
            migrated_db, new_format = database(cache)
            assert new_format == 4, new_format
            # A successful CLI response alone cannot establish a native no-op.
            unchanged_generation = (digest(migrated_db), migrated_db.stat().st_mtime_ns)
            index(candidate)
            inspect(candidate)
            assert (digest(migrated_db), migrated_db.stat().st_mtime_ns) == unchanged_generation, (
                "Unchanged candidate index rewrote its persisted generation")
            stop()
            assert digest(backup / old_relative) == old_digest, "Original generation changed"
            # Never open the migrated v4 cache using the released v3 executable.
            cache.rename(migrated)
            backup.rename(cache)
            restored, restored_format = database(cache)
            assert restored_format == 3 and digest(restored) == old_digest
            start(released)
            inspect(released)
            index(released)
            inspect(released)
            stop()
            assert database(cache)[1] == 3
            assert database(migrated)[1] == 4

            # Rehearse a second cutover with a later committed source revision.
            # Restoring a compatible cache must never restore obsolete source.
            original_source_sha = source_sha
            old_db, _ = database(cache)
            old_relative = old_db.relative_to(cache)
            old_digest = digest(old_db)
            cache.rename(backup)
            shutil.copytree(backup, cache)
            assert digest(cache / old_relative) == old_digest
            start(candidate)
            index(candidate)
            inspect(candidate)
            assert database(cache)[1] == 4
            previous_marker = marker
            marker = "ace_cutover_advanced_symbol"
            updated_source = f"def {marker}():\n    return 23\n"
            (source / "fixture.py").write_text(updated_source)
            run(["git", "add", "fixture.py"])
            run(["git", "-c", "user.name=ACE", "-c", "user.email=fixture@example.invalid",
                 "commit", "-qm", "advance source during candidate use"])
            source_sha = run(["git", "rev-parse", "HEAD"]).stdout.strip()
            assert source_sha != original_source_sha
            index(candidate)
            inspect(candidate)
            _, obsolete = search(candidate, project, previous_marker, source)
            assert not contains_symbol(obsolete, previous_marker), obsolete
            stop()
            assert digest(backup / old_relative) == old_digest
            advanced_migrated = root / "advanced-migrated-cache"
            cache.rename(advanced_migrated)
            backup.rename(cache)
            restored, restored_format = database(cache)
            assert restored_format == 3 and digest(restored) == old_digest
            start(released)
            # Do not expose the restored stale index before native refresh.
            index(released)
            inspect(released)
            _, obsolete = search(released, project, previous_marker, source)
            assert not contains_symbol(obsolete, previous_marker), obsolete
            assert (source / "fixture.py").read_text() == updated_source
            assert run(["git", "rev-parse", "HEAD"]).stdout.strip() == source_sha
            assert not run(["git", "status", "--porcelain"]).stdout.strip()
            stop()
            assert database(cache)[1] == 3
            assert database(advanced_migrated)[1] == 4
            print(json.dumps({"native_advanced_source_rollback": "PASS",
                "original_source_sha": original_source_sha, "current_source_sha": source_sha,
                "original_generation_unchanged": True, "old_symbol_absent": True,
                "current_symbol_and_adr": "PASS", "restored_format": restored_format,
                "provider_egress": "NOT_RUN"}), flush=True)
            print(json.dumps({"native_cutover_rollback": "PASS",
                "released_sha256": bootstrap.PINNED_LINUX_AMD64_SHA256,
                "candidate_sha256": actual, "source_sha": original_source_sha,
                "released_format": old_format, "candidate_format": new_format,
                "restored_format": restored_format,
                "original_generation_unchanged": True, "adr_roundtrip": "PASS",
                "project_root_head_and_symbol": "PASS", "released_verifier_rejects_candidate": "PASS",
                "scope": "disposable copied native cache; no live profile cutover",
                "provider_egress": "NOT_RUN"}), flush=True)
        finally:
            stop()
            os.chdir(old_cwd)


def main():
    verify_search_table_oracle()
    verify_direct_callee_oracle()
    verify_refresh_status_contract()
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--upstream", type=Path, required=True)
    parser.add_argument("--native", type=Path, required=True)
    parser.add_argument("--cutover-candidate", type=Path)
    parser.add_argument("--cutover-candidate-sha256")
    parser.add_argument("--isolated-fixture", action="store_true", required=True)
    args = parser.parse_args()
    if bool(args.cutover_candidate) != bool(args.cutover_candidate_sha256):
        parser.error("cutover candidate and its exact digest must be supplied together")
    if args.cutover_candidate_sha256 and not re.fullmatch(r"[a-f0-9]{64}", args.cutover_candidate_sha256):
        parser.error("cutover candidate digest must be a SHA-256")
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
    git_binary = shutil.which("git")
    if git_binary is None:
        raise RuntimeError("Git is required for native workspace routing qualification")
    # Preserve the selected executable's directory, including wrapper/symlink names.
    git_bin_dir = Path(git_binary).absolute().parent
    # Fail before the expensive native fixture when the selected Git cannot
    # emit the NUL-delimited linked-worktree format used by ACE routing.
    subprocess.run(
        [git_binary, "-C", str(upstream), "worktree", "list", "--porcelain", "-z"],
        capture_output=True, check=True, timeout=15,
    )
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
            "PATH": os.pathsep.join(map(str, (git_bin_dir, python_dir, binary.parent, "/usr/bin", "/bin"))),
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
        assert re.search(r"(?<![0-9.])0\.13\.0(?![0-9.])", version), version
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
        before_binary = hashlib.sha256(binary.read_bytes()).hexdigest()
        sys.path.insert(0, str(upstream))
        bootstrap = load_native_bootstrap()
        if args.cutover_candidate:
            verify_cutover_rollback(binary, args.cutover_candidate, args.cutover_candidate_sha256,
                                    root / "cutover", bootstrap)
        # Observe the unrestricted baseline's actual native discovery before
        # changing the profile; B below uses the upstream installer and hooks.
        from hermes_cli.config import load_config_readonly
        from tools.mcp_tool_discovery import discover_mcp_tools
        baseline = load_config_readonly()
        assert not any(isinstance(section, dict) and NATIVE_ID in section
                       for section in baseline.values())
        assert not any(hook.get("id") == NATIVE_ID for hook in
                       baseline.get("hooks", {}).get("pre_llm_call", []))
        assert not (profile / "skills" / "codebase-memory" / "SKILL.md").exists()
        assert discover_mcp_tools([NATIVE_ID]) == []
        print(json.dumps({"baseline_native_cbm_disabled": "PASS",
                          "provider_egress": "NOT_RUN"}), flush=True)
        bootstrap.install_original(binary, profile, root)
        # Native setup adds legitimate Hermes/CBM extension fields to the
        # upstream-owned server entry. A later ACE refresh must recognize the
        # already-correct upstream registration and preserve those fields,
        # rather than asking the pinned installer to rewrite the whole entry.
        bootstrap.configure_native_profile(
            binary, profile, root, include=bootstrap.READ_TOOLS, shared_worktrees=True)
        configured = load_config_readonly()
        assert bootstrap.original_install_is_current(binary, profile)
        # CBM subprocess variables belong to the Hermes server entry; launching
        # the profile installer does not export them into the parent process.
        # Refresh must reuse the registered shared cache/runtime in that case.
        storage = {name: os.environ.pop(name) for name in ("CBM_CACHE_DIR", "CBM_RUNTIME_DIR")}
        try:
            bootstrap.configure_native_profile(
                binary, profile, root, include=bootstrap.READ_TOOLS, shared_worktrees=True)
        finally:
            os.environ.update(storage)
        assert load_config_readonly() == configured
        from hermes_cli.config import load_env
        for name, value in storage.items():
            assert load_env().get(name) == value, (name, "shared profile environment missing")
        bootstrap.install_original(binary, profile, root)
        assert load_config_readonly() == configured
        assert hashlib.sha256(binary.read_bytes()).hexdigest() == before_binary
        assert unrelated_skill.read_bytes() == saved_skill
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
        shared_tools = bootstrap.activate_shared_profile(binary, profile, workspaces)
        assert bootstrap.INDEX_TOOL in shared_tools
        assert ("pre_llm_call", hooks[0].command) in shell_hooks.allowlisted_pairs()
        assert ("pre_llm_call", "/usr/bin/true") not in shell_hooks.allowlisted_pairs()
        effective = load_config_readonly()["mcp_servers"][NATIVE_ID]
        assert effective["env"]["CBM_CACHE_DIR"] == str(cache)
        assert effective["env"]["CBM_RUNTIME_DIR"] == str(runtime)
        assert effective["env"]["CBM_ALLOWED_ROOT"] == str(workspaces)
        projects = [bootstrap.refresh_workspace(binary, workspaces, checkout)
                    for checkout in (left, right)]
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
        # A shared Git common object database also reveals sibling commits.
        foreign_head = run(["git", "rev-parse", "HEAD"], cwd=right).stdout.strip()
        assert right_marker in run(["git", "show", foreign_head + ":fixture.py"], cwd=left).stdout
        print(json.dumps({
            "shared_git_object_visible": True,
            "foreign_project_query_observation": foreign,
            "same_uid_sibling_file_visible": sibling_visible,
        }, sort_keys=True), flush=True)
        os.environ["CBM_ALLOWED_ROOT"] = str(left)
        native_foreign = native_client_probe(raw, left, projects[0], left_marker, projects[1], right_marker)
        verify_harbor_turn_freshness(binary, left, projects[0], bootstrap)
        verify_harbor_compaction(binary, left, projects[0], bootstrap)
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
            # Same original configured hook, same native Hermes execution.
            # Only the serialized task cwd changes. No process chdir in the adapter.
            from concurrent.futures import ThreadPoolExecutor
            from contextvars import ContextVar, copy_context
            scoped = ContextVar("fixture_task_checkout", default=None)
            original = bootstrap.bind_task_hook_cwd(
                lambda kwargs: scoped.get() if kwargs.get("task_id") else None)
            try:
                def check_bound(checkout, project, other, task_id):
                    token = scoped.set(checkout)
                    try:
                        observation = shell_hooks.run_once(hooks[0], {
                            "session_id": task_id, "task_id": task_id,
                            "user_message": "Find the fixture symbol.",
                            "conversation_history": [],
                        })
                        context = (observation.get("parsed") or {}).get("context", "")
                        assert observation.get("returncode") == 0 and project in context, observation
                        assert other not in context, context
                        assert "search_graph" in context and "check_index_coverage" in context
                    finally:
                        scoped.reset(token)
                with ThreadPoolExecutor(max_workers=2) as pool:
                    futures = [
                        pool.submit(copy_context().run, check_bound, left, projects[0], projects[1], "left"),
                        pool.submit(copy_context().run, check_bound, right, projects[1], projects[0], "right"),
                    ]
                    for future in futures:
                        future.result()
                assert Path.cwd() == right
                print(json.dumps({"shared_worktree_native_activation": "PASS",
                                  "concurrent_task_hook_cwd": "PASS",
                                  "stock_cbm_first_guidance": "PASS"}), flush=True)
            finally:
                shell_hooks._serialize_payload = original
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
            "native_hermes_tool_dispatch": "PASS",
            "native_hermes_foreign_project_query": native_foreign,
            "source_security_acceptance": "NOT_CERTIFIED",
            "provider_egress": "NOT_RUN",
        }, sort_keys=True))
        verify_runtime_binding(binary, workspaces, profile, bootstrap)
        os.chdir(root.parent)


if __name__ == "__main__":
    main()
