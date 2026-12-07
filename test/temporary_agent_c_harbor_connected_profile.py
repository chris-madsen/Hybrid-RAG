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
    methods={"cli":call,"harbor_host_only":harbor_host_only}
    samples={name:{"status":[],"noop":[]} for name in methods}
    try:
        # Alternate order on the same runner, same live daemon, same source and
        # exact index arguments. Both paths use the original worker supervisor.
        for i in range(10):
            order=list(methods) if i%2==0 else list(reversed(methods))
            for name in order:
                for kind,tool,args in (("status","index_status",status_args),("noop",bootstrap.INDEX_TOOL,index_args)):
                    before=profile_files()
                    start=time.monotonic()
                    result=methods[name](tool,args)
                    elapsed=round((time.monotonic()-start)*1000,2)
                    assert result["project"]==project and result["status"]==("ready" if kind=="status" else "indexed")
                    samples[name][kind].append(elapsed)
                    summary=profile_summary(before) if kind=="noop" else None
                    if summary:
                        assert any(e.get("event")=="incremental.noop" for e in summary["routing"]),summary
                    print(json.dumps({"transport_sample":name,"kind":kind,"repetition":i,"wall_ms":elapsed,"native":summary}),flush=True)
        assert graph("aceCostMarkerOriginal")==1
        assert connected_calls==[project]*11 and registry.get_schema(prefix+bootstrap.INDEX_TOOL) is None
        print(json.dumps({"harbor_host_only_transport_profile":"PASS","connected_refresh_count":len(connected_calls),"index_tool_model_visible":False,"snapshot":commit,"tracked_files":count,
            "samples_ms":samples,"medians_ms":{name:{kind:round(statistics.median(v),2) for kind,v in kinds.items()} for name,kinds in samples.items()},
            "provider_egress":"NOT_RUN"}),flush=True)
    finally:
        shutdown_mcp_servers(names={bootstrap.NATIVE_ID})
