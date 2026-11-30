#!/usr/bin/env python3
"""Source-anchored known-item evaluation through real warm MCP sessions."""
import importlib.util
import json
import math
import os
from pathlib import Path
import queue
import random
import statistics
import subprocess
import sys
import tempfile
import threading
import time
from collections import Counter

root=Path(sys.argv[1]).resolve()
arm=sys.argv[2]
corpus=Path(sys.argv[3]).resolve()
data=json.loads(Path(sys.argv[4]).read_text())
spec=next(x for x in data["corpora"] if x["id"]==sys.argv[5])
out=Path(sys.argv[6])
assert subprocess.check_output(["git","-C",str(corpus),"rev-parse","HEAD"],text=True).strip()==spec["sha"]
for q in spec["queries"]:
    for r in q["qrels"]:
        line=(corpus/r["file"]).read_text(errors="replace").splitlines()[r["line"]-1].strip()
        assert line.startswith(r["evidence"]), (q["id"],r,line)
helper=importlib.util.spec_from_file_location("cbm_interactive",root/"scripts/test_mcp_interactive.py")
h=importlib.util.module_from_spec(helper)
helper.loader.exec_module(h)
binary=root/"build/c/codebase-memory-mcp"

def rows(d):
    return [dict(zip(d["cols"],r)) for r in d["rows"]]

def payload(response):
    result=response["result"]
    d=result.get("structuredContent") or json.loads(result["content"][0]["text"])
    assert isinstance(d,dict) and "error" not in d,d
    return d

def canonical(d):
    assert d["search_mode"]=="bm25",d
    return {"rows":rows(d),"total":d["total"],"relation":d["total_relation"],
            "saturated":d.get("candidate_window_saturated",False)}

def metrics(ranked, qrels):
    # These are known-item judgments, not an exhaustive set of relevant results.
    positives=set(qrels)
    if not positives:
        return None
    ids=[r["qn"] for r in ranked]
    grades=[qrels.get(qn,0) for qn in ids]
    gain=lambda gs:sum((2**g-1)/math.log2(i+2) for i,g in enumerate(gs))
    ideal=gain(sorted(qrels.values(),reverse=True)[:10])
    return {"recall10":len(set(ids)&positives)/len(positives),
            "judged_precision_lower_bound10":len(set(ids)&positives)/10,
            "mrr10":next((1/(i+1) for i,g in enumerate(grades) if g),0),
            "judged_ndcg10":gain(grades)/ideal}

def resolve(qrel, outline):
    found=[]
    for r in outline[qrel["file"]]:
        if r["name"]!=qrel["name"]: continue
        span=r["lines"].split("-")
        if not span[0].isdigit(): continue
        if not int(span[0])<=qrel["line"]<=int(span[-1]): continue
        found.append(r)
    return found

with tempfile.TemporaryDirectory(prefix="cbm-ranking-") as work:
    tmp=Path(work)
    cache,runtime=tmp/"cache",tmp/"runtime"
    cache.mkdir(mode=0o700); runtime.mkdir(mode=0o700)
    env=dict(os.environ,CBM_CACHE_DIR=str(cache),CBM_RUNTIME_DIR=str(runtime),
             CBM_ALLOWED_ROOT=str(corpus.parent))
    responses=queue.Queue(); transcript=[]; stderr=[]
    proc=subprocess.Popen([str(binary)],cwd=corpus,env=env,stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE,stderr=subprocess.PIPE)
    threading.Thread(target=h.read_json_lines,args=(proc.stdout,responses,transcript),daemon=True).start()
    threading.Thread(target=h.drain,args=(proc.stderr,stderr),daemon=True).start()
    counter=0
    def req(method,params,timeout=180):
        global counter
        counter+=1
        start=time.perf_counter_ns()
        response=h.request(proc,responses,counter,method,params,timeout)
        return response,(time.perf_counter_ns()-start)/1e6
    def tool(name,args,timeout=180):
        response,ms=req("tools/call",{"name":name,"arguments":args},timeout)
        return payload(response),ms
    try:
        req("initialize",h.INITIALIZE_PARAMS)
        h.send(proc,{"jsonrpc":"2.0","method":"notifications/initialized","params":{}})
        index,ms=tool("index_repository",{"repo_path":str(corpus),"mode":"full","persistence":False},1800)
        assert index.get("status")=="indexed",index
        project=index["project"]
        print("INDEX",arm,spec["id"],json.dumps(index),flush=True)
        outline={}
        for file in sorted({r["file"] for q in spec["queries"] for r in q["qrels"]}):
            collected=[]; off=0
            while True:
                page,_=tool("get_file_outline",{"project":project,"file_path":file,"format":"json","limit":100,"offset":off})
                batch=rows(page)
                assert page["offset"]==off and page["returned"]==len(batch),page
                collected+=batch
                if not page["has_more"]: break
                assert batch and off+len(batch)<=page["total"],page
                off+=len(batch)
            outline[file]=collected
        order=list(spec["queries"])
        random.Random(363).shuffle(order)
        observed={}
        for q in order:
            expected={}; unavailable=[]; wrong_label=[]
            for rel in q["qrels"]:
                found=resolve(rel,outline)
                matching=[r for r in found if rel["label"] is None or rel["label"]==r["label"]]
                if not matching:
                    unavailable.append(rel["name"])
                    if found: wrong_label.append({"name":rel["name"],"actual":[r["label"] for r in found],"expected":rel["label"]})
                for r in matching: expected[r["qn"]]=rel["grade"]
            args={"project":project,"query":q["query"],"format":"json","limit":10}
            if "label" in q: args["label"]=q["label"]
            value,_=tool("search_graph",args)
            value=canonical(value)
            samples=[]
            for _ in range(5):
                result,ms=tool("search_graph",args)
                assert canonical(result)==value,(q["id"],"unstable repeated search")
                samples.append(ms)
            rec={"id":q["id"],"kind":q["kind"],"query":q["query"],"expected":expected,
                 "unavailable":unavailable,"label_mismatch":wrong_label,
                 "metrics":metrics(value["rows"],expected),"samples_ms":samples,
                 "p50_ms":statistics.median(samples),**value}
            observed[q["id"]]=rec
            print("QUERY",arm,spec["id"],json.dumps(rec),flush=True)
        out.parent.mkdir(parents=True,exist_ok=True)
        out.write_text(json.dumps({"arm":arm,"corpus":spec["id"],"sha":spec["sha"],
            "index":index,"queries":observed},indent=2))
    finally:
        proc.stdin.close()
        try: proc.wait(timeout=30)
        except subprocess.TimeoutExpired:
            proc.kill();proc.wait(timeout=10)
        stop=subprocess.run([str(binary),"daemon","stop"],env=env,capture_output=True,text=True,timeout=90)
        if stop.returncode: raise RuntimeError(f"private daemon stop failed: {stop.stderr}")
