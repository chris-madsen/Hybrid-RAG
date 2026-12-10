"""Run with the pinned Hermes source and dependencies on PYTHONPATH.

Uses an owner-private temporary home, index and native stdio server on a
synthetic source fixture. No provider, cluster, real workspace or live profile.
Native policy callbacks are attached through Hermes's original plugin context.
"""
import argparse
import os, json, subprocess, tempfile, time, importlib.util
from pathlib import Path
from types import SimpleNamespace
root = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser(description="Offline native Hermes Tool Search and ACE policy contract")
parser.add_argument("--native", type=Path, required=True)
binary = parser.parse_args().native.resolve(strict=True)
with tempfile.TemporaryDirectory(prefix="ace-native-bridge-policy-") as raw:
    state=Path(raw)
    for k in ("HOME","HERMES_HOME","CBM_CACHE_DIR","CBM_RUNTIME_DIR","XDG_CONFIG_HOME","XDG_CACHE_HOME","XDG_DATA_HOME","XDG_STATE_HOME"):
        p=state/k;p.mkdir(mode=0o700);os.environ[k]=str(p)
    home=Path(os.environ["HERMES_HOME"])
    source=state/"public-fixture";source.mkdir(mode=0o700)
    (source/"fixture.py").write_text("def graph_target():\n    return 17\n\ndef graph_caller():\n    return graph_target()\n")
    os.environ["CBM_ALLOWED_ROOT"]=str(source)
    (home/"config.yaml").write_text('tools:\n  tool_search:\n    enabled: "on"\n    defer: []\n    listing: "auto"\n')
    def module(name,file):
        spec=importlib.util.spec_from_file_location(name,root/"integrations/hermes/ace-workspace-routing"/file)
        m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);return m
    bootstrap=module("native_bootstrap","native_bootstrap.py")
    policy_module=module("ace_cbm_policy_fixture","cbm_policy.py")
    bootstrap.install_original(binary,home,source)
    bootstrap.configure_native_profile(binary,home,source,os.environ["CBM_CACHE_DIR"],os.environ["CBM_RUNTIME_DIR"])
    index=json.loads(subprocess.check_output([str(binary),"cli","--quiet","index_repository","--repo-path",str(source),"--mode","fast"],text=True,timeout=25,cwd=source))
    project=index["project"];print("INDEX",project,index.get("nodes"),index.get("edges"),flush=True)
    from tools.mcp_tool_discovery import discover_mcp_tools
    from tools.mcp_tool_lifecycle import shutdown_mcp_servers
    from model_tools import handle_function_call,get_tool_definitions
    from hermes_cli.plugins import PluginContext,PluginManifest,get_plugin_manager,discover_plugins
    from agent.tool_executor import _tool_search_scoped_names,_unwrap_tool_search_call
    names=discover_mcp_tools([bootstrap.NATIVE_ID])
    print("DISCOVERED",names,flush=True)
    assert set(names)=={"mcp__codebase_memory_mcp__"+n for n in bootstrap.READ_TOOLS},names
    toolsets=["terminal","file",bootstrap.NATIVE_ID]
    definitions=get_tool_definitions(enabled_toolsets=toolsets,quiet_mode=True,skip_tool_search_assembly=True)
    assert set(names)<={t["function"]["name"] for t in definitions},definitions
    discover_plugins()
    ctx=PluginContext(PluginManifest(name="ace-native-bridge-policy-fixture"),get_plugin_manager())
    events=[]
    policy=policy_module.CbmFirstPolicy("control",events.append,lambda *_:False)
    handles=policy.attach(ctx)
    session,task,turn="native-bridge-session","native-bridge-task","native-bridge-turn"
    policy.open_turn(session,task,turn,project,str(source))
    count=0
    target="mcp__codebase_memory_mcp__search_graph"
    args={"project":project,"name_pattern":"^graph_target$","format":"json"}
    def bridge(a):return {"calls":[{"name":target,"arguments":a}]}
    def invoke(tool,a,scoped=toolsets,active_turn=turn):
        global count
        count+=1
        start=time.perf_counter()
        raw=handle_function_call(tool,a,task_id=task,session_id=session,turn_id=active_turn,
          tool_call_id=f"bridge-probe-{count}",api_request_id=f"{active_turn}:api:probe",enabled_toolsets=scoped)
        return json.loads(raw),(time.perf_counter()-start)*1000,len(raw.encode())
    try:
        # Use the actual pinned dispatcher and native stdio server, not a mock handler.
        agent=SimpleNamespace(enabled_toolsets=toolsets,disabled_toolsets=[])
        assert target in _tool_search_scoped_names(agent)
        assert _unwrap_tool_search_call(agent,"tool_call",bridge(args))==(target,args,None)
        direct,dt,db=invoke(target,args)
        deferred,bt,bb=invoke("tool_call",bridge(args))
        assert "error" not in direct and "error" not in deferred,(direct,deferred)
        assert json.loads(direct["result"])==json.loads(deferred["result"]),(direct,deferred)
        assert "graph_target" in deferred["result"]
        foreign,_,_=invoke("tool_call",bridge({**args,"project":"not-authorized-fixture"}))
        assert "bound project" in foreign.get("error",""),foreign
        summary=policy.close_turn(session,task,turn)
        print("POLICY",json.dumps(summary),[e["outcome"] for e in events],flush=True)
        assert summary["observation_complete"] and summary["native_attempt_observed"],summary
        assert [e["outcome"] for e in events].count("native_attempt")==2,events
        assert "foreign_project_blocked" in [e["outcome"] for e in events],events
        denied,_,_=invoke("tool_call",bridge(args),["terminal","file"],"baseline-no-policy")
        assert "not available" in denied.get("error",""),denied
        describe,_,desc_bytes=invoke("tool_describe",{"names":[target]},toolsets,"describe-no-policy")
        assert target in describe["tools"],describe
        print(json.dumps({"direct_ms":round(dt,2),"deferred_ms":round(bt,2),"direct_result_bytes":db,
          "deferred_result_bytes":bb,"describe_one_tool_bytes":desc_bytes,"identical_native_payload":True,
          "foreign_project_blocked":True,"baseline_tool_blocked":True,"provider_requests":0}),flush=True)
    finally:
        policy.close_turn(session,task,turn)
        for handle in reversed(handles):handle.dispose()
        shutdown_mcp_servers(names={bootstrap.NATIVE_ID})
