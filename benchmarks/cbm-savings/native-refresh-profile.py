"""Native CBM warm-refresh structural regression on a fixed ACE snapshot.

Run only in a disposable, unprivileged network/PID namespace. No model calls.
The cold oracle uses the same native binary and independently built stores.
"""
from __future__ import annotations
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
import statistics

repo = Path(__file__).resolve().parents[2]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("binary", type=Path)
parser.add_argument("--semantic-artifacts", action="store_true",
                    help="require equal native vector membership and payloads")
parser.add_argument("--experimental-sha256",
                    help="test-only digest of an independently built source candidate")
routes = parser.add_mutually_exclusive_group()
routes.add_argument("--expect-full-on-change", action="store_true")
routes.add_argument("--expect-semantic-repair", action="store_true")
parser.add_argument("--doc-candidates", action="store_true",
                    help="compare native document candidate rows")
parser.add_argument("--migration-from-released", type=Path,
                    help="first reproduce damage with the exact released binary, then migrate")
parser.add_argument("--ranked-search", action="store_true",
                    help="compare native BM25 and vector search pages, including rank/score")
parser.add_argument("--repetitions", type=int, default=3, choices=(1, 2, 3))
args = parser.parse_args()
if bool(args.experimental_sha256) != (args.expect_full_on_change or args.expect_semantic_repair):
    parser.error("experimental binary and explicit candidate route expectation must be paired")
if (args.doc_candidates or args.ranked_search) and not args.semantic_artifacts:
    parser.error("document candidates and ranked search require semantic-artifact qualification")
if args.experimental_sha256 and not args.semantic_artifacts:
    parser.error("experimental qualification requires semantic artifacts")
if args.migration_from_released and not args.experimental_sha256:
    parser.error("migration requires an independently built experimental candidate")
binary = args.binary.resolve(strict=True)
assert os.geteuid() != 0
assert Path("/proc/1/comm").read_text().strip() == "runuser"
assert {line.split(":")[0].strip() for line in Path("/proc/net/dev").read_text().splitlines() if ":" in line} == {"lo"}
git = shutil.which("git")
assert git
python = sys.executable
with tempfile.TemporaryDirectory(prefix="cbm-") as directory:
    root = Path(directory).resolve()
    home, cache, runtime, workspace = (root / name for name in ("home", "cache", "runtime", "source"))
    for d in (home, cache, runtime, workspace):
        d.mkdir(mode=0o700)
    env = {"CBM_PROFILE": "1", "CBM_LOG_LEVEL": "info", "CBM_LOG_FORMAT": "json", "PATH": os.pathsep.join(map(str, (Path(git).parent, Path(python).parent, binary.parent, "/usr/bin", "/bin"))),
        "HOME": str(home), "CBM_CACHE_DIR": str(cache), "CBM_RUNTIME_DIR": str(runtime),
        "CBM_ALLOWED_ROOT": str(workspace), "XDG_CACHE_HOME": str(home / ".cache"),
        "XDG_CONFIG_HOME": str(home / ".config"), "XDG_DATA_HOME": str(home / ".local/share"),
        "XDG_STATE_HOME": str(home / ".local/state"), "LANG": "C.UTF-8",
        "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null"}
    def run(args, cwd=workspace, input=None, timeout=600):
        return subprocess.run(list(map(str, args)), cwd=cwd, env=env, input=input,
                              capture_output=True, check=True, timeout=timeout)
    commit = "aced757ddf9e2e5ebc4cdc373217ed94e9a6d601"
    run([git,"cat-file","-e",commit+"^{tree}"],cwd=repo)
    archive = root / "snapshot.tar"
    with archive.open("wb") as stream:
        subprocess.run([git,"archive",commit], cwd=repo, env=env, stdout=stream, check=True, timeout=120)
    run(["tar","-xf",archive,"-C",workspace])
    archive.unlink()
    marker = workspace / "src" / "ace_native_refresh_cost_fixture.ts"
    caller = workspace / "src" / "ace_native_refresh_cost_caller.ts"
    marker.write_text("export function aceCostMarkerOriginal(): number { return 1; }\n")
    late_caller = workspace / "src" / "ace_native_refresh_late_caller.ts"
    late_caller.write_text('import { aceCostLateDefinition } from "./ace_native_refresh_cost_fixture";\nexport function aceCostLateCaller(): number { return aceCostLateDefinition(); }\n')
    caller.write_text('import { aceCostMarkerOriginal } from "./ace_native_refresh_cost_fixture";\nexport function aceCostCaller(): number { return aceCostMarkerOriginal(); }\n')
    run([git,"init","-q"])
    run([git,"add","-f","."])
    run([git,"-c","user.name=ACE","-c","user.email=fixture@example.invalid","commit","-qm","snapshot"])
    files = run([git,"ls-files","-z"]).stdout.split(b"\0")
    count = sum(bool(x) for x in files)
    os.environ.clear()
    os.environ.update(env)
    spec = importlib.util.spec_from_file_location("native_bootstrap", repo / "integrations/hermes/ace-workspace-routing/native_bootstrap.py")
    bootstrap = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(bootstrap)
    with binary.open("rb") as stream:
        binary_digest = hashlib.file_digest(stream, "sha256").hexdigest()
    if args.experimental_sha256:
        # Isolated benchmark only. Never change the production verifier or pin.
        assert binary_digest == args.experimental_sha256
        assert run([binary, "--version"]).stdout.decode().strip() == bootstrap.NATIVE_ID + " 0.12.1"
    else:
        bootstrap.verify_binary(binary)
    candidate = binary
    if args.migration_from_released:
        binary = args.migration_from_released.resolve(strict=True)
        bootstrap.verify_binary(binary)
        assert binary != candidate
    run([binary,"daemon","start"], timeout=30)
    def call(tool, args):
        result = run([binary,"cli","--quiet",tool], input=json.dumps(args).encode())
        payload = json.loads(result.stdout)
        assert isinstance(payload,dict) and not payload.get("error") and not payload.get("isError"), tool
        return payload
    log_dir=cache/"logs"
    def profile_files():
        return set(log_dir.glob(".worker-log-*"))
    def profile_summary(before):
        logs=sorted(profile_files()-before)
        events=[]
        for log in logs:
            for line in log.read_text(errors="replace").splitlines():
                try:
                    row=json.loads(line)
                    if isinstance(row,dict):
                        events.append(row)
                except ValueError:
                    # Some roles may use upstream text logs despite JSON preference.
                    if " msg=" in line:
                        import shlex
                        try:
                            row=dict(part.split("=",1) for part in shlex.split(line) if "=" in part)
                            row["event"]=row.get("msg")
                            events.append(row)
                        except ValueError:
                            pass
        routing=[{k:v for k,v in e.items() if k in {"event","path","route","reason","generation","files","changed","closure","surface_changed","elapsed_ms"}}
                 for e in events if e.get("event") in {"pipeline.route","incremental.route","incremental.noop","incremental.force_full","incremental.closure_decline","incremental.closure_plan_done","delta.fallback","incremental.done_delta","delta.semantic_rebuilt","pipeline.done"}]
        timings=[]
        for e in events:
            if e.get("event") in {"pass.timing","publish.timing","finalize.timing","prof","pipeline.discover"} or (str(e.get("event","")).startswith("delta.") and "elapsed_ms" in e):
                val=e.get("elapsed_ms",e.get("ms"))
                if val is not None:
                    try:
                        timings.append({"event":e["event"],"phase":e.get("pass",e.get("block",e.get("phase",""))),"sub":e.get("sub",""),"ms":float(val)})
                    except (ValueError,TypeError):
                        pass
        assert logs and routing, {"worker_log_count":len(logs),"parsed_records":len(events)}
        diagnostics = [e for e in events if str(e.get("event","")).startswith(("delta.", "gbuf.dump_failed", "pipeline.stage")) and ("err" in e or "phase" in e or e.get("event") in {"delta.err", "delta.semantic_check", "delta.patch_done", "delta.semantic_sql_failed", "delta.semantic_copy_counts", "gbuf.dump_failed"})]
        fingerprint_ms = [float(e["ms"]) for e in events if e.get("event") == "prof"
                          and e.get("phase") == "index_startup" and e.get("sub") == "build_fingerprint"]
        return {"worker_logs":len(logs),"routing":routing,"diagnostics":diagnostics,
                "worker_build_fingerprint_ms":fingerprint_ms,
                "top_timings":sorted(timings,key=lambda x:x["ms"],reverse=True)[:14]}
    before=profile_files()
    start=time.monotonic()
    index=call("index_repository",{"repo_path":str(workspace),"mode":"full"})
    initial=(time.monotonic()-start)*1000
    assert index["status"]=="indexed"
    project=index["project"]
    print(json.dumps({"warm_profile_setup":"PASS","snapshot":commit,"tracked_files":count,"cold_ms":round(initial,2),"profile":profile_summary(before)}),flush=True)
    def graph(symbol):
        payload=call("search_graph",{"project":project,"name_pattern":"^"+symbol+"$","label":"Function","format":"json"})
        assert payload["has_more"] is False and payload["truncated"] is False and payload["returned"]==payload["total"]
        return payload["total"]
    assert graph("aceCostMarkerOriginal")==1
    index_args={"repo_path":str(workspace),"mode":"full"}
    # Test-only structural oracle matches upstream graph_compare_nodes/edges:
    # stable identities, not row IDs or timestamps. Same absolute source path
    # and project ID in independent native stores. No production cache reader.
    import sqlite3
    from collections import Counter
    def snapshot(store_dir):
        matches=[]
        for path in store_dir.rglob("*.db"):
            with sqlite3.connect(path.as_uri()+"?mode=ro",uri=True) as db:
                if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='projects'").fetchone():
                    continue
                if db.execute("SELECT 1 FROM projects WHERE name=?",(project,)).fetchone():
                    matches.append(path)
        assert len(matches)==1, matches
        with sqlite3.connect(matches[0].as_uri()+"?mode=ro",uri=True) as db:
            db.execute("BEGIN")
            nodes=Counter(db.execute("SELECT qualified_name,label,coalesce(file_path,'') FROM nodes WHERE project=?",(project,)))
            edges=Counter(db.execute("SELECT s.qualified_name,s.label,coalesce(s.file_path,''),t.qualified_name,t.label,coalesce(t.file_path,''),e.type,coalesce(e.local_name_gen,'') FROM edges e JOIN nodes s ON s.id=e.source_id JOIN nodes t ON t.id=e.target_id WHERE e.project=?",(project,)))
            refs=db.execute("SELECT count(*),sum(CASE WHEN ref_bloom IS NOT NULL AND length(ref_bloom)>0 THEN 1 ELSE 0 END) FROM lsp_surface WHERE project=?",(project,)).fetchone()
            artifacts = {}
            if args.semantic_artifacts:
                for table in ("node_vectors", "token_vectors"):
                    present = db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)).fetchone()
                    if not present:
                        artifacts[table] = None
                        continue
                    if table == "node_vectors":
                        # Left join preserves orphan vectors rather than hiding them.
                        query = ("SELECT n.qualified_name,n.label,n.file_path,v.vector "
                                 "FROM node_vectors v LEFT JOIN nodes n ON n.id=v.node_id AND n.project=v.project "
                                 "WHERE v.project=?")
                    else:
                        query = "SELECT token,idf,vector FROM token_vectors WHERE project=?"
                    records = Counter()
                    keys = Counter()
                    orphan_count = 0
                    for row in db.execute(query, (project,)):
                        if table == "node_vectors":
                            key = tuple(row[:3])
                            if key[0] is None:
                                orphan_count += 1
                                continue
                            payload = hashlib.sha256(row[3]).hexdigest()
                        else:
                            key = (row[0],)
                            payload = (row[1], hashlib.sha256(row[2]).hexdigest())
                        keys[key] += 1
                        records[(key, payload)] += 1
                    artifacts[table] = (keys, records, orphan_count)
            if args.semantic_artifacts:
                # Compare the native scores/probabilities, not just edge identities.
                artifacts["semantic_edge_properties"] = Counter(
                    (*row[:3], json.dumps(json.loads(row[3] or "{}"),
                                          sort_keys=True, separators=(",", ":")))
                    for row in db.execute(
                        "SELECT s.qualified_name,t.qualified_name,e.type,e.properties "
                        "FROM edges e JOIN nodes s ON s.id=e.source_id JOIN nodes t ON t.id=e.target_id "
                        "WHERE e.project=? AND e.type IN ('SIMILAR_TO','SEMANTICALLY_RELATED')",
                        (project,)))
            if args.ranked_search:
                # The contentless FTS index's document-size table retains
                # every indexed rowid, including deleted graph nodes. The
                # stable-key join detects ghost documents that affect BM25.
                fts_rows = Counter()
                fts_orphans = 0
                for row in db.execute(
                    "SELECT n.qualified_name,n.label,n.file_path,hex(f.sz) "
                    "FROM nodes_fts_docsize f LEFT JOIN nodes n ON n.id=f.id"
                ):
                    if row[0] is None:
                        fts_orphans += 1
                    else:
                        fts_rows[row] += 1
                artifacts["fts_documents"] = (fts_rows, fts_orphans)
            if args.doc_candidates:
                artifacts["doc_link_candidates"] = Counter(db.execute(
                    "SELECT section_qn,target_qn,rank,score,p,evidence "
                    "FROM doc_link_candidates WHERE project=?", (project,)))
            db.rollback()
        return nodes,edges,refs,artifacts
    initial=snapshot(cache)
    print(json.dumps({"surface_rows":initial[2][0],"populated_reference_blooms":initial[2][1],"scope":"stable native baseline"}),flush=True)
    def ranked_search(invoke, artifacts):
        symbol = marker.read_text().split("function ", 1)[1].split("(", 1)[0]
        # Native semantic indexing splits camelCase; the query accepts
        # individual keywords, not an identifier lookup. Keep the original
        # raw identifier query as a diagnostic alongside the corrected form.
        suffix = {"aceCostMarkerOriginal": "original", "aceCostMarkerRenamed": "renamed"}[symbol]
        keywords = ["ace", "cost", "marker", suffix]
        vocabulary = artifacts["token_vectors"][0]
        membership = {term: (term,) in vocabulary for term in [symbol, *keywords]}
        assert all(membership[word] for word in keywords), (symbol, membership)
        queries = [
            ("bm25_symbol", {"query": symbol, "label": "Function", "limit": 20}, False, True),
            ("semantic_raw_identifier", {"semantic_query": [symbol], "semantic_limit": 20}, True, False),
            ("semantic_symbol_keywords", {"semantic_query": keywords, "semantic_limit": 20}, True, False),
            ("bm25_workspace", {"query": "workspace", "label": "Function", "limit": 20}, False, False),
            ("semantic_workspace_refresh", {"semantic_query": ["workspace", "refresh"],
                                            "semantic_limit": 20}, True, False),
        ]
        pages = {}
        for name, query, semantic, positive in queries:
            result = invoke("search_graph", {"project": project, "format": "json", **query})
            assert not result.get("error") and not result.get("isError"), (name, result)
            table = result["semantic"] if semantic else result
            expected = ["qn", "label", "file", "score"] if semantic else ["qn", "label", "file", "lines", "rank"]
            assert table["cols"] == expected, (name, table["cols"])
            assert result.get("truncation_reason") != "output_budget", (name, result)
            if not semantic:
                assert result["total_relation"] == "eq" and not result.get("candidate_window_saturated"), (name, result)
            assert result["returned"] == len(table["rows"]) and 0 < len(table["rows"]) <= 20, (name, result)
            assert len({row[0] for row in table["rows"]}) == len(table["rows"]), (name, result)
            marker_rank = next((i + 1 for i, row in enumerate(table["rows"])
                                if row[0].endswith("." + symbol)), None)
            # Follow the native continuation for all unsaturated BM25 pages.
            # Do not sort the response or accept a repeated/missing row.
            if not semantic:
                all_rows = list(table["rows"])
                next_page = result
                while next_page["has_more"]:
                    offset = next_page["next_offset"]
                    assert offset == len(all_rows), (name, offset, len(all_rows))
                    next_page = invoke("search_graph", {
                        "project": project, "format": "json", **query, "offset": offset})
                    assert not next_page.get("error") and not next_page.get("isError"), (name, next_page)
                    assert next_page["cols"] == expected, (name, next_page)
                    assert next_page["total_relation"] == "eq" and next_page["total"] == result["total"], (name, next_page)
                    assert not next_page.get("candidate_window_saturated"), (name, next_page)
                    assert next_page.get("truncation_reason") != "output_budget", (name, next_page)
                    assert 0 < next_page["returned"] == len(next_page["rows"]) <= 20, (name, next_page)
                    all_rows.extend(next_page["rows"])
                    assert len(all_rows) <= result["total"], (name, len(all_rows))
                assert len(all_rows) == result["total"], (name, len(all_rows), result["total"])
                assert len({row[0] for row in all_rows}) == len(all_rows), (name, "duplicate across pages")
                assert all(x[-1] <= y[-1] for x, y in zip(all_rows, all_rows[1:])), (name, "rank order")
            pages[name] = {"cols": table["cols"], "rows": table["rows"],
                "marker_rank": marker_rank, "positive_required": positive,
                **{key: result[key] for key in ("total", "total_relation", "returned",
                    "has_more", "next_offset", "truncated", "truncation_reason",
                    "semantic_total", "semantic_total_relation", "semantic_returned",
                    "semantic_has_more", "semantic_next_offset") if key in result}}
            if not semantic:
                pages[name]["all_rows"] = all_rows
            if semantic and "semantic_query" in query:
                pages[name]["query_token_membership"] = {
                    token: (token,) in vocabulary for token in query["semantic_query"]}
        return pages
    def cold_oracle(kind, repetition, previous_cold=None):
        # Keep Unix-domain socket paths short even for the confirmation run.
        # Each oracle gets distinct directories; never recycle a live daemon.
        cold_cache = Path(tempfile.mkdtemp(prefix="c-", dir=root))
        cold_runtime = Path(tempfile.mkdtemp(prefix="r-", dir=root))
        cold_env={**env,"CBM_CACHE_DIR":str(cold_cache),"CBM_RUNTIME_DIR":str(cold_runtime)}
        def cold_call(args,input=None,check=True):
            return subprocess.run(list(map(str,args)),cwd=workspace,env=cold_env,input=input,capture_output=True,check=check,timeout=600)
        try:
            started = cold_call([binary,"daemon","start"], check=False)
            if started.returncode:
                raise RuntimeError(f"Cold daemon start failed ({kind}, {repetition}): {started.stderr.decode(errors='replace')[:2000]}")
            start=time.monotonic()
            result=json.loads(cold_call([binary,"cli","--quiet",bootstrap.INDEX_TOOL],json.dumps(index_args).encode()).stdout)
            ms=round((time.monotonic()-start)*1000,2)
            assert result["project"]==project and result["status"]=="indexed",result
            warm_nodes,warm_edges,_,warm_artifacts=snapshot(cache)
            cold_nodes,cold_edges,_,cold_artifacts=snapshot(cold_cache)
            if args.ranked_search:
                warm_artifacts["ranked_search"] = ranked_search(call, warm_artifacts)
                cold_artifacts["ranked_search"] = ranked_search(
                    lambda tool, arguments: json.loads(cold_call(
                        [binary, "cli", "--quiet", tool], json.dumps(arguments).encode()).stdout),
                    cold_artifacts)
            # The independent cold graph is also a positive reference oracle:
            # equal graphs that both omit the intended edge are not a useful
            # qualification of the newly-resolvable-reference fixture.
            if kind in {"add_definition", "remove_definition"}:
                def has_late_call(edges):
                    return any(row[0].endswith("aceCostLateCaller")
                               and row[3].endswith("aceCostLateDefinition")
                               and row[6] == "CALLS" for row in edges)
                assert has_late_call(cold_edges) == (kind == "add_definition"), (
                    "Independent cold graph did not exercise the intended late CALLS edge", kind)
            added_n=warm_nodes-cold_nodes
            removed_n=cold_nodes-warm_nodes
            added_e=warm_edges-cold_edges
            removed_e=cold_edges-warm_edges
            def types(rows):
                out=Counter()
                for row,count in rows.items():
                    out[row[6]]+=count
                return dict(out)
            result = {"cold_ms":ms,"node_counts":[sum(warm_nodes.values()),sum(cold_nodes.values())],
                "edge_counts":[sum(warm_edges.values()),sum(cold_edges.values())],
                "warm_only_nodes":sum(added_n.values()),"cold_only_nodes":sum(removed_n.values()),
                "warm_only_edges":types(added_e),"cold_only_edges":types(removed_e),
                "structural_equivalence":not (added_n or removed_n or added_e or removed_e),
                "warm_only_edge_examples":[[list(row),n] for row,n in sorted(added_e.items())[:20]],
                "cold_only_edge_examples":[[list(row),n] for row,n in sorted(removed_e.items())[:20]]}
            if args.semantic_artifacts:
                report = {}
                for table in ("node_vectors", "token_vectors"):
                    warm = warm_artifacts[table]
                    cold = cold_artifacts[table]
                    assert cold is not None and sum(cold[0].values()) > 0, (
                        "Full-mode cold oracle must contain vectors", table)
                    warm_keys, warm_rows, warm_orphans = warm if warm is not None else (Counter(), Counter(), 0)
                    cold_keys, cold_rows, cold_orphans = cold
                    assert cold_orphans == 0, ("Independent full-mode oracle has orphan vectors", table, cold_orphans)
                    missing = cold_keys - warm_keys
                    extra = warm_keys - cold_keys
                    report[table] = {
                        "warm_rows": sum(warm_keys.values()) + warm_orphans,
                        "warm_orphan_rows": warm_orphans,
                        "cold_orphan_rows": cold_orphans,
                        "cold_rows": sum(cold_keys.values()),
                        "missing_keys": sum(missing.values()),
                        "extra_keys": sum(extra.values()),
                        "missing_key_examples": [list(k) for k in list(missing)[:10]],
                        "extra_key_examples": [list(k) for k in list(extra)[:10]],
                        "warm_only_payloads": sum((warm_rows-cold_rows).values()),
                        "cold_only_payloads": sum((cold_rows-warm_rows).values()),
                        "equal": warm is not None and not warm_orphans and warm_rows == cold_rows,
                    }
                w, c = warm_artifacts["semantic_edge_properties"], cold_artifacts["semantic_edge_properties"]
                assert sum(c.values()) > 0, "Full oracle must exercise scored semantic edges"
                report["semantic_edge_properties"] = {
                    "warm_rows": sum(w.values()), "cold_rows": sum(c.values()),
                    "warm_only_rows": sum((w-c).values()), "cold_only_rows": sum((c-w).values()),
                    "warm_only_examples": [list(row) for row in sorted(w-c)[:10]],
                    "cold_only_examples": [list(row) for row in sorted(c-w)[:10]],
                    "equal": w == c}
                if args.doc_candidates:
                    w, c = warm_artifacts["doc_link_candidates"], cold_artifacts["doc_link_candidates"]
                    assert sum(c.values()) > 0, "Full oracle must exercise document candidates"
                    report["doc_link_candidates"] = {"warm_rows": sum(w.values()),
                        "cold_rows": sum(c.values()), "warm_only_rows": sum((w-c).values()),
                        "cold_only_rows": sum((c-w).values()), "equal": w == c}
                if args.ranked_search:
                    w, wo = warm_artifacts["fts_documents"]
                    c, co = cold_artifacts["fts_documents"]
                    assert sum(c.values()) > 0 and co == 0, "Invalid cold FTS oracle"
                    report["fts_documents"] = {
                        "warm_rows": sum(w.values()), "cold_rows": sum(c.values()),
                        "warm_orphans": wo, "cold_orphans": co,
                        "warm_only_rows": sum((w-c).values()),
                        "cold_only_rows": sum((c-w).values()),
                        "equal": wo == 0 and w == c,
                    }
                    for name, warm_page in warm_artifacts["ranked_search"].items():
                        cold_page = cold_artifacts["ranked_search"][name]
                        positive_ok = (not cold_page["positive_required"] or
                            (warm_page["marker_rank"] is not None and cold_page["marker_rank"] is not None))
                        report[name] = {"warm_rows": len(warm_page["rows"]),
                            "cold_rows": len(cold_page["rows"]),
                            "warm_marker_rank": warm_page["marker_rank"],
                            "cold_marker_rank": cold_page["marker_rank"],
                            "query_token_membership": cold_page.get("query_token_membership"),
                            "positive_oracle": positive_ok,
                            "ordered_page_equivalence": warm_page == cold_page,
                            "equal": warm_page == cold_page and positive_ok}
                        if name == "semantic_symbol_keywords":
                            # Exact identifier recall is independent of generation equivalence.
                            report[name]["identifier_top20_status"] = ("PASS" if
                                warm_page["marker_rank"] is not None and cold_page["marker_rank"] is not None
                                else "FAIL")
                        if not report[name]["equal"] or report[name].get("identifier_top20_status") == "FAIL":
                            report[name]["warm_page"] = warm_page
                            report[name]["cold_page"] = cold_page
                result["semantic_artifacts"] = report
                result["semantic_equivalence"] = all(row["equal"] for row in report.values())
            if previous_cold is not None:
                prior_nodes, prior_edges, prior_artifacts = previous_cold
                result["cold_repeat_equivalence"] = prior_nodes == cold_nodes and prior_edges == cold_edges
                if args.semantic_artifacts:
                    result["cold_repeat_semantic_equivalence"] = prior_artifacts == cold_artifacts
            return result, (cold_nodes,cold_edges,cold_artifacts)
        finally:
            cold_call([binary,"daemon","stop"],check=False)
            shutil.rmtree(cold_cache)
            shutil.rmtree(cold_runtime)
    samples={name:[] for name in ("noop","body_edit","comment_edit","rename","add_definition","remove_definition","new_file","delete_file")}
    comparisons={kind: [] for kind in samples}
    def refresh(kind,i):
        before=profile_files()
        start=time.monotonic()
        result=call(bootstrap.INDEX_TOOL,index_args)
        elapsed=round((time.monotonic()-start)*1000,2)
        assert result["project"]==project and result["status"]=="indexed"
        profile=profile_summary(before)
        samples[kind].append(elapsed)
        comparison, cold_graph = cold_oracle(kind, i)
        if not comparison["structural_equivalence"] or not comparison.get("semantic_equivalence", True):
            # Preserve the primary RED even if the secondary daemon fails.
            print(json.dumps({"kind":kind,"repetition":i,"wall_ms":elapsed,
                "native":profile,"comparison":comparison,"stage":"primary_red"}),flush=True)
            confirmation, _ = cold_oracle(kind, f"{i}-confirmation", cold_graph)
            comparison["confirmation"] = confirmation
        comparisons[kind].append(comparison)
        print(json.dumps({"kind":kind,"repetition":i,"wall_ms":elapsed,
            "native":profile,"comparison":comparison}),flush=True)
        if args.expect_full_on_change:
            if kind == "noop":
                assert any(row["event"] == "incremental.noop" for row in profile["routing"]), profile
            else:
                assert any(row["event"] == "incremental.force_full" and
                           row.get("reason") == "semantic_artifacts_require_full"
                           for row in profile["routing"]), profile
        if args.expect_semantic_repair:
            assert len(profile["worker_build_fingerprint_ms"]) == profile["worker_logs"], profile
            if kind == "noop":
                assert any(row["event"] == "incremental.noop" for row in profile["routing"]), profile
            elif kind in {"body_edit", "comment_edit", "remove_definition"}:
                assert any(row["event"] == "delta.semantic_rebuilt" for row in profile["routing"]), profile
                assert any(row["event"] == "incremental.done_delta" for row in profile["routing"]), profile
                assert not any(row["event"] == "pipeline.route" and row.get("path") == "full"
                               for row in profile["routing"]), profile
            else:
                assert any(row["event"] == "pipeline.route" and row.get("path") == "full"
                           for row in profile["routing"]), profile
        if not comparison["structural_equivalence"] or not comparison.get("semantic_equivalence", True):
            raise AssertionError(f"Native warm/full divergence: {kind}, repetition {i}")
    name="aceCostMarkerOriginal"
    try:
        if args.migration_from_released:
            marker.write_text("export function aceCostMarkerOriginal(): number { return 777; }\n")
            before = profile_files()
            assert call(bootstrap.INDEX_TOOL, index_args)["status"] == "indexed"
            old_profile = profile_summary(before)
            damaged = snapshot(cache)[3]["node_vectors"]
            assert damaged is not None and damaged[2] > 0, "Released damage was not reproduced"
            assert any(row["event"] == "incremental.route" and row.get("route") == "closure_repair"
                       for row in old_profile["routing"]), old_profile
            print(json.dumps({"migration_released_red": "PASS", "orphan_rows": damaged[2],
                              "native": old_profile}), flush=True)
            run([binary, "daemon", "stop"], timeout=30)
            binary = candidate
            run([binary, "daemon", "start"], timeout=30)
            before = profile_files()
            start = time.monotonic()
            result = call(bootstrap.INDEX_TOOL, index_args)
            elapsed = round((time.monotonic()-start)*1000, 2)
            assert result["project"] == project and result["status"] == "indexed"
            profile = profile_summary(before)
            comparison, _ = cold_oracle("format_migration", 0)
            print(json.dumps({"migration_candidate": "PASS" if
                              comparison["structural_equivalence"] and comparison["semantic_equivalence"]
                              else "FAIL", "wall_ms": elapsed, "native": profile,
                              "comparison": comparison}), flush=True)
            assert any(row["event"] == "pipeline.route" and row.get("path") == "format_change_reindex"
                       for row in profile["routing"]), profile
            assert comparison["structural_equivalence"] and comparison["semantic_equivalence"], comparison
        for i in range(args.repetitions):
            refresh("noop",i)
            marker.write_text(f"export function {name}(): number {{ return {10+i}; }}\n")
            refresh("body_edit",i)
            assert graph(name)==1
            marker.write_text(f"// fixture comment {i}\nexport function {name}(): number {{ return {10+i}; }}\n")
            refresh("comment_edit",i)
            assert graph(name)==1
            new_name="aceCostMarkerRenamed" if name.endswith("Original") else "aceCostMarkerOriginal"
            marker.write_text(f"export function {new_name}(): number {{ return {10+i}; }}\n")
            caller.write_text(f'import {{ {new_name} }} from "./ace_native_refresh_cost_fixture";\nexport function aceCostCaller(): number {{ return {new_name}(); }}\n')
            refresh("rename",i)
            assert graph(new_name)==1 and graph(name)==0
            name=new_name
            # The caller is unchanged and initially references a missing symbol.
            # Adding its definition must not miss newly resolvable dependencies.
            original = marker.read_text()
            marker.write_text(original + "export function aceCostLateDefinition(): number { return 9; }\n")
            refresh("add_definition",i)
            assert graph("aceCostLateDefinition")==1
            marker.write_text(original)
            refresh("remove_definition",i)
            assert graph("aceCostLateDefinition")==0
            extra=workspace/"src"/"ace_native_refresh_extra.ts"
            extra.write_text("export function aceCostExtra(): number { return 7; }\n")
            refresh("new_file",i)
            assert graph("aceCostExtra")==1
            extra.unlink()
            refresh("delete_file",i)
            assert graph("aceCostExtra")==0
        assert all(len(rows) == args.repetitions and all(row["structural_equivalence"] and row.get("semantic_equivalence", True) for row in rows) for rows in comparisons.values())
        print(json.dumps({"native_delta_equivalence_profile":"PASS","transport":"native_cli","tracked_files":count,
            "snapshot":commit,"binary_sha256":binary_digest,
            "binary_bytes":binary.stat().st_size,
            "semantic_artifacts_required":args.semantic_artifacts,
            "experimental_candidate":bool(args.experimental_sha256),
            "document_candidates_required":args.doc_candidates,
            "ranked_search_required":args.ranked_search,
            "semantic_identifier_top20_status": ("PASS" if all(
                row["semantic_artifacts"]["semantic_symbol_keywords"]["identifier_top20_status"] == "PASS"
                for group in comparisons.values() for row in group) else "FAIL") if args.ranked_search else "NOT_RUN",
            "semantic_quality_acceptance":"NOT_ESTABLISHED",
            "expected_semantic_repair":args.expect_semantic_repair,
            "medians_ms":{k:round(statistics.median(v),2) for k,v in samples.items()},
            "samples_ms":samples,"cold_comparisons":comparisons,
            "provider_egress":"NOT_RUN"}),flush=True)
    finally:
        subprocess.run([str(binary),"daemon","stop"], cwd=workspace, env=env,
                       capture_output=True, check=False, timeout=30)
