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
import subprocess
import sys
import tempfile
import time
from unittest.mock import patch

HERMES_REVISION = "5b147ab036d6d19131bff8d20701b5001eab844a"
NATIVE_VERSION = "0.12.1"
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
    from tools.terminal_tool import clear_session_cwd, record_session_cwd, terminal_tool

    fixture = checkout / "fixture.py"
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

    def refresh():
        selected = bootstrap.refresh_workspace(binary, checkout, checkout)
        assert selected == project, (selected, project)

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

    def observe(stage):
        status = dispatch("index_status", {"project": project, "format": "json"})
        watch = status.get("watch")
        assert isinstance(watch, dict) and isinstance(watch.get("watched"), bool), status
        fields = ("watched", "strategy", "poll_interval_ms", "last_scan_at", "reason")
        return {"stage": stage, "watch": {key: watch[key] for key in fields if key in watch}}

    def observe_without_refresh(stage, old_name, new_name=None):
        # Diagnostic only: a single native graph query observes both names,
        # without an explicit index request or a subsequent conversation.
        # Record the immediate answer and bounded convergence separately.
        pattern = "^(" + "|".join(re.escape(name) for name in (old_name, new_name) if name) + ")$"
        started = time.monotonic()
        samples = []
        while True:
            result = dispatch("search_graph", {
                "project": project, "name_pattern": pattern,
                "label": "Function", "format": "json",
            })
            assert result.get("has_more") is False and result.get("truncated", False) is False, result
            old_visible = contains_symbol(result, old_name)
            new_visible = contains_symbol(result, new_name) if new_name else False
            fresh = not old_visible and (new_visible if new_name else True)
            elapsed = round((time.monotonic() - started) * 1000)
            samples.append({"elapsed_ms": elapsed, "old_visible": old_visible,
                            "new_visible": new_visible, "fresh": fresh})
            if fresh or elapsed >= 6500:
                break
            time.sleep(0.25)
        print(json.dumps({"diagnostic": "native_without_explicit_refresh",
                          "stage": stage, "scope": "shared_linked_worktree_fixture",
                          "immediate": samples[0], "last": samples[-1],
                          "samples": len(samples), "watch": observe(stage)["watch"],
                          "qualification": "OBSERVATION_ONLY"}, sort_keys=True), flush=True)

    observations = [observe("initial")]
    assert contains_symbol(graph(marker), marker)
    assert not contains_symbol(graph(renamed), renamed)
    record_session_cwd(task, str(checkout))
    try:
        source = original.decode("utf-8")
        old_function = f"def {marker}():\n    return 1\n"
        new_function = f"def {renamed}():\n    return 2\n"
        old_call = f"def ace_fixture_caller():\n    return {marker}()\n"
        new_call = f"def ace_fixture_caller():\n    return {renamed}()\n"
        assert old_function in source and old_call in source
        patch_source(old_function, new_function)
        patch_source(old_call, new_call)
        assert new_function in fixture.read_text(encoding="utf-8")
        observe_without_refresh("rename_before_explicit_refresh", marker, renamed)
        refresh()
        assert not contains_symbol(graph(marker), marker)
        assert contains_symbol(graph(renamed), renamed)
        current = callees()
        assert renamed in current and marker not in current, current
        exact_source(renamed, new_function)
        observations.append(observe("rename_and_edit_without_head_change"))

        terminal_function = new_function.replace("return 2", "return 5")
        terminal_result = json.loads(terminal_tool(
            "sed -i " + shlex.quote("s/return 2/return 5/") + " " + shlex.quote(str(fixture)),
            task_id=task,
        ))
        assert terminal_result.get("error") is None, terminal_result
        assert terminal_result.get("exit_code") == 0, terminal_result
        assert terminal_function in fixture.read_text(encoding="utf-8")
        refresh()
        exact_source(renamed, terminal_function)
        observations.append(observe("terminal_generated_edit"))

        patch_source(terminal_function, "")
        patch_source(new_call, "def ace_fixture_caller():\n    return 3\n")
        assert terminal_function not in fixture.read_text(encoding="utf-8")
        observe_without_refresh("delete_before_explicit_refresh", renamed)
        refresh()
        assert not contains_symbol(graph(renamed), renamed)
        assert renamed not in callees()
        exact_source("ace_fixture_caller", "def ace_fixture_caller():\n    return 3\n")
        observations.append(observe("delete_and_update_caller"))

        patch_source("def ace_fixture_caller():\n    return 3\n",
                     old_function + old_call)
        refresh()
        assert contains_symbol(graph(marker), marker)
        assert not contains_symbol(graph(renamed), renamed)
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
        refresh()
        assert not contains_symbol(graph(marker), marker)
        assert contains_symbol(graph(branched), branched)
        current = callees()
        assert branched in current and marker not in current, current
        exact_source(branched, branch_function)
        observations.append(observe("branch_switch_to_alternate"))

        run(["git", "switch", "--detach", original_head], cwd=checkout)
        refresh()
        assert contains_symbol(graph(marker), marker)
        assert not contains_symbol(graph(branched), branched)
        current = callees()
        assert marker in current and branched not in current, current
        exact_source(marker, old_function)
        observations.append(observe("branch_switch_back"))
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


def observe_harbor_session_project(profile, workspace, project, expected_tools):
    """Use actual Hermes discovery/registry to observe native project aliasing."""
    from hermes_cli.config import load_config_readonly, save_config
    from agent import shell_hooks
    from tools import mcp_tool
    from tools.mcp_tool_discovery import discover_mcp_tools
    from tools.mcp_tool_lifecycle import shutdown_mcp_servers
    from tools.registry import registry
    import logging
    from model_tools import get_tool_definitions
    from tools.mcp_schema_cache import config_fingerprint, get_cached_entry
    from tools.mcp_tool_config import _load_mcp_config
    prefix = "mcp__codebase_memory_mcp__"
    expected = {prefix + name for name in expected_tools}
    initial = _load_mcp_config()[NATIVE_ID]
    initial_fingerprint = config_fingerprint(initial)
    cache_errors = []
    class CacheErrors(logging.Handler):
        def emit(self, record):
            # Synthetic fixture only; record the exact upstream cache failure.
            if "schema cache write failed" in record.getMessage():
                cache_errors.append(record.getMessage())
    cache_logger = logging.getLogger("tools.mcp_tool")
    handler = CacheErrors()
    previous_level = cache_logger.level
    cache_logger.setLevel(logging.DEBUG)
    cache_logger.addHandler(handler)

    def snapshot():
        raw = get_tool_definitions([NATIVE_ID], quiet_mode=True, skip_tool_search_assembly=True)
        visible = get_tool_definitions([NATIVE_ID], quiet_mode=True)
        raw_names = {d["function"]["name"] for d in raw}
        visible_names = {d["function"]["name"] for d in visible}
        assert raw_names == expected, raw_names
        assert len(raw) == len(raw_names) and len(visible) == len(visible_names)
        def size(defs):
            return len(json.dumps(defs, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode())
        def digest(defs):
            ordered = sorted(defs, key=lambda d: d["function"]["name"])
            return hashlib.sha256(json.dumps(ordered, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
        matching = [server for server in mcp_tool._servers.values() if server.name == NATIVE_ID]
        return {"live_connections": sum(server.session is not None for server in matching),
                "raw_count": len(raw), "raw_schema_bytes": size(raw), "raw_schema_sha256": digest(raw),
                "visible_count": len(visible), "visible_schema_bytes": size(visible),
                "visible_schema_sha256": digest(visible), "visible_names": sorted(visible_names)}

    try:
        started = time.monotonic()
        names = discover_mcp_tools([NATIVE_ID])
        eager_ms = round((time.monotonic() - started) * 1000)
        assert set(names) == expected, names
        eager = snapshot()
        assert eager["live_connections"] == 1, eager
        initial_cache_hit = get_cached_entry(NATIVE_ID, initial_fingerprint) is not None

        def call(tool, **args):
            result = json.loads(registry.dispatch(prefix + tool, {**args, "format": "json"}))
            assert "error" not in result, result
            payload = result["result"]
            return json.loads(payload) if isinstance(payload, str) else payload

        projects = call("list_projects")
        status = call("index_status", project=project, verbose=True)
        assert status["project"] == project and status["root_path"] == str(workspace), status
        assert contains_symbol(call("search_graph", project=project,
                                    name_pattern="^harbor_fixture_symbol$"), "harbor_fixture_symbol")
        config = load_config_readonly()
        hooks = [spec for spec in shell_hooks.iter_configured_hooks(config)
                 if spec.event == "pre_llm_call" and Path(shlex.split(spec.command)[0]).is_relative_to(profile)]
        assert len(hooks) == 1, hooks
        hook = shell_hooks.run_once(hooks[0], {"session_id": "harbor-fixture",
            "task_id": "harbor-fixture", "user_message": "Find the fixture symbol.",
            "conversation_history": [], "is_first_turn": True, "platform": "cli"})
        context = (hook.get("parsed") or {}).get("context", "")
        assert projects["total"] == 1 and projects["projects"][0]["name"] == project, projects
        assert status["watch"]["watched"] is True, status
        assert 'graph project="' + project + '"' in context, hook
        print(json.dumps({"harbor_native_session": "PASS",
                          "declared_project": project, "projects": projects,
                          "watch": status.get("watch"),
                          "hook_project_matches": 'graph project="' + project + '"' in context,
                          "hook_context": context,
                          "registered_tool_count": len(names)}, sort_keys=True), flush=True)
    finally:
        shutdown_mcp_servers(names={NATIVE_ID})

    effective = load_config_readonly()["mcp_servers"][NATIVE_ID]
    entry = {**effective, "lazy": True}
    save_config({"mcp_servers": {NATIVE_ID: entry}}, merge_existing=True, strip_defaults=False)
    configured = _load_mcp_config()[NATIVE_ID]
    assert configured.get("lazy") is True, "native config did not retain lazy"
    fingerprint = config_fingerprint(configured)
    cache_hit = get_cached_entry(NATIVE_ID, fingerprint) is not None
    before_restart = {"initial_cache_hit": initial_cache_hit,
                      "same_fingerprint": initial_fingerprint == fingerprint,
                      "cache_hit": cache_hit, "cache_write_errors": list(cache_errors)}
    matching = [server for server in mcp_tool._servers.values() if server.name == NATIVE_ID]
    live_before_discovery = sum(server.session is not None for server in matching)
    assert live_before_discovery == 0, "eager shutdown was incomplete"
    try:
        started = time.monotonic()
        names = discover_mcp_tools([NATIVE_ID])
        lazy_ms = round((time.monotonic() - started) * 1000)
        assert set(names) == expected, names
        lazy = snapshot()
        # Distinguish an actual cache hit from native eager fallback. Do not
        # silently treat a connected server as successful deferred startup.
        print(json.dumps({"native_lazy_startup_observation": {
            **before_restart, "live_before_discovery": live_before_discovery,
            "live_after_discovery": lazy["live_connections"], "lazy_configured": True,
            "eager": eager, "lazy": lazy}}, sort_keys=True), flush=True)
        started = time.monotonic()
        assert contains_symbol(call("search_graph", project=project,
                                    name_pattern="^harbor_fixture_symbol$"), "harbor_fixture_symbol")
        first_call_ms = round((time.monotonic() - started) * 1000)
        connected = snapshot()
        assert connected["live_connections"] == 1, connected
        deferred = cache_hit and lazy["live_connections"] == 0
        print(json.dumps({"native_lazy_schema_diagnostic": "PASS" if deferred else "DEFERRED_START_NOT_OBSERVED",
                          "native_schema_cache_hit": cache_hit,
                          "eager_discovery_ms": eager_ms, "warm_lazy_discovery_ms": lazy_ms,
                          "lazy_first_call_ms": first_call_ms, "eager": eager,
                          "warm_lazy": lazy, "after_first_call": connected,
                          "raw_schema_equal": eager["raw_schema_sha256"] == lazy["raw_schema_sha256"],
                          "visible_schema_equal": eager["visible_schema_sha256"] == lazy["visible_schema_sha256"],
                          "provider_tokens": "NOT_MEASURED"}, sort_keys=True), flush=True)
    finally:
        shutdown_mcp_servers(names={NATIVE_ID})

    # First lazy discovery may legitimately fall back to eager; repeat without
    # editing config to see whether upstream write-through made a warm hit.
    if not deferred:
        warm_cache_hit = get_cached_entry(NATIVE_ID, fingerprint) is not None
        try:
            started = time.monotonic()
            names = discover_mcp_tools([NATIVE_ID])
            warm_ms = round((time.monotonic() - started) * 1000)
            assert set(names) == expected, names
            warm = snapshot()
            started = time.monotonic()
            assert contains_symbol(call("search_graph", project=project,
                                        name_pattern="^harbor_fixture_symbol$"), "harbor_fixture_symbol")
            wake_ms = round((time.monotonic() - started) * 1000)
            print(json.dumps({"native_second_lazy_discovery": {
                "cache_hit": warm_cache_hit, "startup_ms": warm_ms,
                "first_call_ms": wake_ms, "schemas": warm,
                "deferred_start_observed": warm_cache_hit and warm["live_connections"] == 0,
                "schema_equal_to_eager": warm["visible_schema_sha256"] == eager["visible_schema_sha256"],
                "cache_write_errors": cache_errors}},
                sort_keys=True), flush=True)
        finally:
            shutdown_mcp_servers(names={NATIVE_ID})
    cache_logger.removeHandler(handler)
    cache_logger.setLevel(previous_level)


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
    last_wire_bytes = 0

    def invoke(tool, args, *, active_turn=turn, skip=False):
        nonlocal counter, last_wire_bytes
        counter += 1
        raw = handle_function_call(tool, args, task_id=task, session_id=session,
                                   turn_id=active_turn, tool_call_id=f"fixture-{counter}",
                                   api_request_id=f"{active_turn}:api:fixture",
                                   skip_pre_tool_call_hook=skip,
                                   enabled_toolsets=[NATIVE_ID])
        last_wire_bytes = len(raw.encode("utf-8"))
        return json.loads(raw)

    def verify_format_pairs():
        # Actual Hermes result envelopes, no custom conversion or token estimates.
        cases = [
            ("structural", "search_graph", {"name_pattern": "^" + marker + "$", "label": "Function"}, marker),
            ("bm25", "search_graph", {"query": marker, "label": "Function"}, marker),
            ("semantic", "search_graph", {"semantic_query": [marker]}, marker),
            ("code", "search_code", {"pattern": marker, "mode": "full"}, marker),
            ("calls", "trace_path", {"function_name": "ace_fixture_caller", "direction": "outbound", "mode": "calls", "depth": 1}, marker),
            ("data_flow", "trace_path", {"function_name": "ace_fixture_caller", "direction": "outbound", "mode": "data_flow", "depth": 1}, marker),
            ("cypher", "query_graph", {"query": "MATCH (f:Function) WHERE f.name = '" + marker + "' RETURN f.name"}, marker),
            ("architecture", "get_architecture", {"aspects": ["languages"]}, project),
        ]
        rows = []
        for label, tool, selector, sentinel in cases:
            row = {"case": label, "tool": tool}
            for fmt in ("default", "json"):
                active_turn = f"fixture-format-{label}-{fmt}"
                policy.open_turn(session, task, active_turn, project, str(checkout))
                try:
                    args = {"project": project, **selector}
                    if fmt == "json":
                        args["format"] = "json"
                    envelope = invoke(prefix + tool, args, active_turn=active_turn)
                    assert "error" not in envelope, (label, fmt, envelope)
                    payload = envelope["result"]
                    assert isinstance(payload, str) and sentinel in payload, (label, fmt, envelope)
                    if fmt == "json":
                        parsed = json.loads(payload)
                        assert isinstance(parsed, dict) and "error" not in parsed, (label, parsed)
                    row[fmt] = {"native_utf8_bytes": len(payload.encode("utf-8")),
                                "hermes_envelope_utf8_bytes": last_wire_bytes,
                                "native_sha256": hashlib.sha256(payload.encode("utf-8")).hexdigest()}
                finally:
                    summary = policy.close_turn(session, task, active_turn)
                row[fmt]["native_attempt_observed"] = summary["native_attempt_observed"]
                row[fmt]["observation_complete"] = summary["observation_complete"]
            rows.append(row)
        print(json.dumps({"native_format_pairs": "OBSERVATION_ONLY",
                          "known_fixture_sentinel_in_both": True, "measurements": rows,
                          "token_usage": "NOT_MEASURED",
                          "full_agent_compaction_final_wire": "NOT_RUN"}, sort_keys=True), flush=True)

    def verify_deferred_bridge():
        from types import SimpleNamespace
        from agent.tool_executor import _parse_tool_call
        active_turn = "fixture-native-tool-bridge"
        policy.open_turn(session, task, active_turn, project, str(checkout))
        try:
            target = prefix + "search_graph"
            args = {"project": project, "name_pattern": "^" + marker + "$", "format": "json"}
            wrapper = {"calls": [{"name": target, "arguments": args}]}
            agent = SimpleNamespace(enabled_toolsets=[NATIVE_ID], disabled_toolsets=[])
            model_call = SimpleNamespace(id="fixture-bridge",
                function=SimpleNamespace(name="tool_call", arguments=json.dumps(wrapper)))
            parsed = _parse_tool_call(agent, model_call)
            assert parsed.parse_error is None and parsed.scope_block is None, parsed
            assert parsed.name == target and parsed.args == args, parsed
            assert model_call.function.name == "tool_call"
            result = invoke("tool_call", wrapper, active_turn=active_turn)
            assert contains_symbol(json.loads(result["result"]), marker), result
            foreign = {"calls": [{"name": target, "arguments": {**args, "project": "fixture-foreign"}}]}
            assert "bound project" in invoke("tool_call", foreign, active_turn=active_turn).get("error", "")
        finally:
            summary = policy.close_turn(session, task, active_turn)
        assert summary["native_attempt_observed"] is True and summary["observation_complete"] is True, summary
        print(json.dumps({"native_tool_search_bridge": "PASS",
                          "native_agent_call_parser": "PASS",
                          "full_agent_loop": "NOT_RUN",
                          "policy_summary": summary}, sort_keys=True), flush=True)

    def verify_system_structure():
        args = {"project": project, "aspects": ["system_structure"]}
        deadline = time.monotonic() + 8
        statuses = []
        while time.monotonic() < deadline:
            active_turn = f"fixture-system-structure-{len(statuses)}"
            policy.open_turn(session, task, active_turn, project, str(checkout))
            try:
                envelope = invoke(prefix + "get_architecture", args, active_turn=active_turn)
                assert "error" not in envelope, envelope
                payload = json.loads(envelope["result"])
            finally:
                summary = policy.close_turn(session, task, active_turn)
            status = payload.get("status")
            statuses.append(status)
            assert summary["observation_complete"] is True, summary
            if status == "ready":
                assert payload["result"]["project"] == project, payload
                assert summary["native_attempt_observed"] is True, summary
                print(json.dumps({"native_system_structure": "PASS", "statuses": statuses,
                                  "projection_status": payload["result"]["status"],
                                  "projection_complete": payload["result"]["complete"],
                                  "policy_attempt": True}, sort_keys=True), flush=True)
                return
            assert status == "pending" and summary["native_attempt_observed"] is False, (payload, summary)
            args["expected_generation"] = payload["generation"]
            delay = payload["retry_after_ms"]
            assert type(delay) is int and 0 < delay <= 3000, payload
            time.sleep(delay / 1000)
        raise AssertionError("Native architecture job did not finish in the diagnostic window")

    try:
        blocked = invoke("search_files", broad)
        assert "Try a relevant native CBM" in blocked.get("error", ""), blocked
        assert events[-1]["outcome"] == "redirect_blocked", events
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
            next_summary = policy.close_turn(session, task, other)
        assert next_summary["observation_complete"] is True, next_summary
        assert next_summary["native_attempt_observed"] is False, next_summary
        outcomes = {event["outcome"] for event in events}
        assert {"blocked_before_native_attempt", "foreign_project", "native_attempt",
                "uncontrolled_native_outcome", "fallback_native_attempt",
                "fallback_unqualified_after_redirect"} <= outcomes, events
        print(json.dumps({"native_dispatcher_cbm_first": "PASS",
                          "policy_outcomes": sorted(outcomes),
                          "security_boundary": "NOT_CERTIFIED"}, sort_keys=True), flush=True)
        verify_format_pairs()
        verify_deferred_bridge()
        verify_system_structure()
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
    from tools.subagent_worktree import create_subagent_worktree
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
        context = _collect_pre_llm_call_context(
            agent, effective_task_id=task_id, turn_id="turn-" + task_id,
            original_user_message=user_message, messages=[], conversation_history=None,
        )
        client = auxiliary_client.CodexAuxiliaryClient(SimpleNamespace(base_url="http://127.0.0.1:8080/chatgpt_passthrough/backend-api/codex", api_key="fixture"), "fixture-model")
        return {"context": context, "headers": auxiliary_client._relay_sync_completion(
            client, {"extra_headers": {}})}

    conversation_loop.run_conversation = turn
    auxiliary_client._relay_sync_completion = relay
    routing.install_execution_binding(source,
        "http://127.0.0.1:8080/chatgpt_passthrough/backend-api/codex", bytes(range(32)),
        native_binary=binary)

    def invoke(case):
        task, checkout, child = case
        record_session_cwd(task, str(checkout))
        try:
            agent = SimpleNamespace(session_id=task + "-session", model="fixture",
                                    is_subagent=child, _subagent_id=task if child else None)
            return conversation_loop.run_conversation(agent, "Find the fixture symbol.", task_id=task)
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
        assert result["headers"]["x-bf-session-id"] == task + "-session"
        # Match the entire quoted project identifier rather than a substring of
        # a nested project's native name.
        assert 'graph project="' + project + '"' in context, (task, context)
    print(json.dumps({"shared_runtime_root_child_binding": "PASS",
                      "actual_native_pre_llm_dispatch": "PASS",
                      "synthetic_relay_headers": "PASS", "provider_egress": "NOT_RUN"}), flush=True)
    # This fixture process exits next; restore only the explicitly substituted
    # upstream functions used by the synthetic relay.
    conversation_loop.run_conversation = original_turn
    auxiliary_client._relay_sync_completion = original_relay


def main():
    verify_search_table_oracle()
    verify_direct_callee_oracle()
    verify_refresh_status_contract()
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
        before_binary = hashlib.sha256(binary.read_bytes()).hexdigest()
        sys.path.insert(0, str(upstream))
        bootstrap = load_native_bootstrap()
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
        bootstrap.install_original(binary, profile, root)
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
