"""Temporary no-egress native CBM cost measurement on an actual ACE tree."""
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

repo = Path(__file__).resolve().parents[1]
binary = Path(sys.argv[1]).resolve(strict=True)
assert os.geteuid() != 0
assert Path("/proc/1/comm").read_text().strip() == "runuser"
assert {line.split(":")[0].strip() for line in Path("/proc/net/dev").read_text().splitlines() if ":" in line} == {"lo"}
git = shutil.which("git")
assert git
python = sys.executable
with tempfile.TemporaryDirectory(prefix="ace-cbm-real-cost-") as directory:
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
    def refresh(kind, i):
        before=profile_files()
        start=time.monotonic()
        assert bootstrap.refresh_workspace(binary,workspace,workspace,environment=env)==project
        elapsed=round((time.monotonic()-start)*1000,2)
        profile=profile_summary(before)
        print(json.dumps({"warm_refresh":kind,"repetition":i,"wall_ms":elapsed,**profile}),flush=True)
        return elapsed
    # Warm cases alternate actual bytes. No Git commits during measurement.
    # A caller ensures we don't time a symbol-only index with no edges.
    cases={"noop":[],"body_edit":[],"comment_edit":[],"rename":[],"new_file":[],"delete_file":[]}
    name="aceCostMarkerOriginal"
    for i in range(3):
        cases["noop"].append(refresh("noop",i))
        marker.write_text(f"export function {name}(): number {{ return {10+i}; }}\n")
        cases["body_edit"].append(refresh("body_edit",i))
        assert graph(name)==1
        marker.write_text(f"// fixture comment {i}\nexport function {name}(): number {{ return {10+i}; }}\n")
        cases["comment_edit"].append(refresh("comment_edit",i))
        assert graph(name)==1
        new_name="aceCostMarkerRenamed" if name.endswith("Original") else "aceCostMarkerOriginal"
        marker.write_text(f"export function {new_name}(): number {{ return {10+i}; }}\n")
        caller.write_text(f'import {{ {new_name} }} from "./ace_native_refresh_cost_fixture";\nexport function aceCostCaller(): number {{ return {new_name}(); }}\n')
        cases["rename"].append(refresh("rename",i))
        assert graph(new_name)==1 and graph(name)==0
        name=new_name
        extra=workspace/"src"/"ace_native_refresh_extra.ts"
        extra.write_text("export function aceCostExtra(): number { return 7; }\n")
        cases["new_file"].append(refresh("new_file",i))
        assert graph("aceCostExtra")==1
        extra.unlink()
        cases["delete_file"].append(refresh("delete_file",i))
        assert graph("aceCostExtra")==0
    print(json.dumps({"warm_refresh_profile":"PASS","snapshot":commit,"tracked_files":count,
        "medians_ms":{k:round(statistics.median(v),2) for k,v in cases.items()},"samples_ms":cases,
        "source_symbol_oracle":"PASS","provider_egress":"NOT_RUN"}),flush=True)
