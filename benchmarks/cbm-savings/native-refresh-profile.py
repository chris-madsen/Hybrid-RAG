"""Native CBM warm-refresh structural regression on a fixed ACE snapshot.

Run only in a disposable, unprivileged network/PID namespace. No model calls.
The cold oracle uses the same native binary and independently built stores.
"""
from __future__ import annotations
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
binary = Path(sys.argv[1]).resolve(strict=True)
upstream = Path(sys.argv[2]).resolve(strict=True)
sys.path.insert(0, str(upstream))
assert os.geteuid() != 0
assert Path("/proc/1/comm").read_text().strip() == "runuser"
assert {line.split(":")[0].strip() for line in Path("/proc/net/dev").read_text().splitlines() if ":" in line} == {"lo"}
git = shutil.which("git")
assert git
python = sys.executable
with tempfile.TemporaryDirectory(prefix="ace-cbm-real-cost-") as directory:
    root = Path(directory).resolve()
    home, cache, runtime, workspace, profile = (root / name for name in ("home", "cache", "runtime", "source", "profile"))
    for d in (home, cache, runtime, workspace, profile):
        d.mkdir(mode=0o700)
    env = {"CBM_PROFILE": "1", "CBM_LOG_LEVEL": "info", "CBM_LOG_FORMAT": "json", "PATH": os.pathsep.join(map(str, (Path(git).parent, Path(python).parent, binary.parent, "/usr/bin", "/bin"))),
        "HOME": str(home), "HERMES_HOME": str(profile), "CBM_CACHE_DIR": str(cache), "CBM_RUNTIME_DIR": str(runtime),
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
    bootstrap.verify_binary(binary)
    with binary.open("rb") as stream:
        binary_digest = hashlib.file_digest(stream, "sha256").hexdigest()
    (profile/"config.yaml").write_text("model:\n  default: fixture-model\nterminal:\n  backend: local\n")
    bootstrap.install_original(binary,profile,workspace)
    bootstrap.configure_native_profile(binary,profile,workspace,cache,runtime,
        include=bootstrap.READ_TOOLS)
    # Match the diagnostic worker environment on both native transports.
    from hermes_cli.config import load_config_readonly, save_config
    config=load_config_readonly()["mcp_servers"][bootstrap.NATIVE_ID]
    config["env"].update({key:value for key,value in env.items() if key.startswith("CBM_")})
    save_config({"mcp_servers":{bootstrap.NATIVE_ID:config}},merge_existing=True,strip_defaults=False)
    assert bootstrap._connected_index_config_matches(load_config_readonly()["mcp_servers"][bootstrap.NATIVE_ID],
        binary,workspace,env,host_only=True)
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
                 for e in events if e.get("event") in {"pipeline.route","incremental.route","incremental.noop","incremental.force_full","incremental.closure_decline","incremental.closure_plan_done","delta.fallback","incremental.done_delta","pipeline.done"}]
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
        return {"worker_logs":len(logs),"routing":routing,"top_timings":sorted(timings,key=lambda x:x["ms"],reverse=True)[:14]}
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
    from tools.mcp_tool_discovery import discover_mcp_tools
    from tools.mcp_tool_lifecycle import shutdown_mcp_servers
    from tools.registry import registry
    prefix=bootstrap.NATIVE_TOOL_PREFIX
    names=discover_mcp_tools([bootstrap.NATIVE_ID])
    assert prefix+bootstrap.INDEX_TOOL not in names
    assert registry.get_schema(prefix+bootstrap.INDEX_TOOL) is None
    original_refresh=bootstrap.refresh_connected_native
    connected_calls=[]
    def observed_refresh(*args,**kwargs):
        result=original_refresh(*args,**kwargs)
        assert kwargs.get("host_only") and result is not None, "unexpected CLI fallback"
        connected_calls.append(result)
        return result
    bootstrap.refresh_connected_native=observed_refresh
    def persistent(tool,args):
        envelope=json.loads(registry.dispatch(prefix+tool,args,task_id="ace-transport-fixture"))
        assert "error" not in envelope and envelope.get("isError") is not True,envelope
        payload=envelope["result"]
        if isinstance(payload,str):
            payload=json.loads(payload)
        assert isinstance(payload,dict) and "error" not in payload and payload.get("isError") is not True
        return payload
    index_args={"repo_path":str(workspace)}
    status_args={"project":project,"format":"json"}
    assert persistent("index_status",status_args)["status"]=="ready"
    def harbor_host_only(tool,args):
        if tool==bootstrap.INDEX_TOOL:
            selected=bootstrap.refresh_workspace(binary,workspace,workspace,host_only=True)
            return {"project":selected,"status":"indexed"}
        return persistent(tool,args)
    assert harbor_host_only(bootstrap.INDEX_TOOL,index_args)["status"]=="indexed"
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
            db.rollback()
        return nodes,edges,refs
    initial=snapshot(cache)
    print(json.dumps({"surface_rows":initial[2][0],"populated_reference_blooms":initial[2][1],"scope":"stable native baseline"}),flush=True)
    def cold_oracle(kind, repetition):
        cold_cache=root/f"cold-cache-{kind}-{repetition}"
        cold_runtime=root/f"cold-runtime-{kind}-{repetition}"
        for directory in (cold_cache,cold_runtime):
            directory.mkdir(mode=0o700)
        cold_env={**env,"CBM_CACHE_DIR":str(cold_cache),"CBM_RUNTIME_DIR":str(cold_runtime)}
        def cold_call(args,input=None,check=True):
            return subprocess.run(list(map(str,args)),cwd=workspace,env=cold_env,input=input,capture_output=True,check=check,timeout=600)
        try:
            cold_call([binary,"daemon","start"])
            start=time.monotonic()
            result=json.loads(cold_call([binary,"cli","--quiet",bootstrap.INDEX_TOOL],json.dumps(index_args).encode()).stdout)
            ms=round((time.monotonic()-start)*1000,2)
            assert result["project"]==project and result["status"]=="indexed",result
            warm_nodes,warm_edges,_=snapshot(cache)
            cold_nodes,cold_edges,_=snapshot(cold_cache)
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
            return {"cold_ms":ms,"node_counts":[sum(warm_nodes.values()),sum(cold_nodes.values())],
                "edge_counts":[sum(warm_edges.values()),sum(cold_edges.values())],
                "warm_only_nodes":sum(added_n.values()),"cold_only_nodes":sum(removed_n.values()),
                "warm_only_edges":types(added_e),"cold_only_edges":types(removed_e),
                "structural_equivalence":not (added_n or removed_n or added_e or removed_e)}
        finally:
            cold_call([binary,"daemon","stop"],check=False)
    samples={name:[] for name in ("noop","body_edit","comment_edit","rename","add_definition","remove_definition","new_file","delete_file")}
    comparisons={kind: [] for kind in samples}
    def refresh(kind,i):
        before=profile_files()
        start=time.monotonic()
        result=harbor_host_only(bootstrap.INDEX_TOOL,index_args)
        elapsed=round((time.monotonic()-start)*1000,2)
        assert result["project"]==project and result["status"]=="indexed"
        profile=profile_summary(before)
        samples[kind].append(elapsed)
        comparison = cold_oracle(kind, i)
        comparisons[kind].append(comparison)
        print(json.dumps({"kind":kind,"repetition":i,"wall_ms":elapsed,
            "native":profile,"comparison":comparison}),flush=True)
        if not comparison["structural_equivalence"]:
            raise AssertionError(f"Native warm/full structural divergence: {kind}, repetition {i}")
    name="aceCostMarkerOriginal"
    try:
        for i in range(3):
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
        assert registry.get_schema(prefix+bootstrap.INDEX_TOOL) is None
        assert all(len(rows) == 3 and all(row["structural_equivalence"] for row in rows) for rows in comparisons.values())
        print(json.dumps({"native_delta_equivalence_profile":"PASS","tracked_files":count,
            "snapshot":commit,"binary_sha256":binary_digest,
            "binary_bytes":binary.stat().st_size,
            "medians_ms":{k:round(statistics.median(v),2) for k,v in samples.items()},
            "samples_ms":samples,"cold_comparisons":comparisons,
            "provider_egress":"NOT_RUN"}),flush=True)
    finally:
        try:
            shutdown_mcp_servers(names={bootstrap.NATIVE_ID})
        finally:
            subprocess.run([str(binary),"daemon","stop"], cwd=workspace, env=env,
                           capture_output=True, check=False, timeout=30)
