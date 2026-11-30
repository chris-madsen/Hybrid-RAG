#!/usr/bin/env python3
"""Paired warm MCP measurement on Zod. Reuse upstream interactive MCP helpers."""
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

base, candidate, corpus = map(lambda x: Path(x).resolve(), sys.argv[1:])
# Frozen before execution from Zod's actual public source declarations.
regex_file = "packages/zod/src/v4/core/regexes.ts"
variables = ["cuid2", "extendedDuration", "html5Email", "rfc5322Email",
             "unicodeEmail", "browserEmail", "cidrv4", "base64url", "httpProtocol"]
functions = ["floatSafeRemainder", "defineLazy", "getElementAtPath", "promiseAllObject",
             "escapeRegex", "normalizeParams", "createTransparentProxy", "stringifyPrimitive"]
broad = ["parse", "string", "error", "schema", "type", "object", "validate", "email",
         "parse string schema validation", "object error array string"]
cases = {}
for name in variables:
    cases[f"variable:{name}"] = {"query": f"Find {name} in the regex definitions."}
    cases[f"label:{name}"] = {"query": name, "label": "Variable"}
for name in functions:
    cases[f"function:{name}"] = {"query": name}
for query in broad:
    cases[f"broad:{query}"] = {"query": query}

def load_helpers(root):
    spec = importlib.util.spec_from_file_location("cbm_interactive", root / "scripts/test_mcp_interactive.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod

def payload(response):
    result = response["result"]
    data = result.get("structuredContent") or json.loads(result["content"][0]["text"])
    assert isinstance(data, dict) and "error" not in data, data
    return data

def canonical(result):
    rows = [dict(zip(result["cols"], row)) for row in result["rows"]]
    return {"rows": rows, "total": result["total"], "total_relation": result["total_relation"],
            "saturated": result.get("candidate_window_saturated", False)}

def collect(root, arm, order):
    h = load_helpers(root)
    binary = root / "build/c/codebase-memory-mcp"
    with tempfile.TemporaryDirectory(prefix="cbm-public-bench-") as work:
        tmp = Path(work)
        cache, runtime = tmp/"cache", tmp/"runtime"
        cache.mkdir(mode=0o700)
        runtime.mkdir(mode=0o700)
        env = dict(os.environ, CBM_CACHE_DIR=str(cache), CBM_RUNTIME_DIR=str(runtime),
                   CBM_ALLOWED_ROOT=str(corpus.parent))
        responses = queue.Queue()
        transcript, stderr = [], []
        proc = subprocess.Popen([str(binary)], cwd=corpus, env=env, stdin=subprocess.PIPE,
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        threading.Thread(target=h.read_json_lines, args=(proc.stdout,responses,transcript), daemon=True).start()
        threading.Thread(target=h.drain,args=(proc.stderr,stderr),daemon=True).start()
        counter = 0
        def req(method, params, timeout=120):
            nonlocal counter
            counter += 1
            start = time.perf_counter_ns()
            reply = h.request(proc,responses,counter,method,params,timeout)
            return reply,(time.perf_counter_ns()-start)/1e6
        def tool(name,args,timeout=120):
            reply,elapsed = req("tools/call",{"name":name,"arguments":args},timeout)
            return payload(reply),elapsed
        try:
            req("initialize", h.INITIALIZE_PARAMS)
            h.send(proc,{"jsonrpc":"2.0","method":"notifications/initialized","params":{}})
            indexed, ms = tool("index_repository",{"repo_path":str(corpus),"mode":"full","persistence":False},900)
            assert indexed.get("status") == "indexed", indexed
            project = indexed["project"]
            print(json.dumps({"arm":arm,"index":indexed,"index_ms":ms}),flush=True)
            outline,_ = tool("get_file_outline",{"project":project,"file_path":regex_file,"format":"json","limit":200})
            nodes = [dict(zip(outline["cols"],row)) for row in outline["rows"]]
            expected = {name:[r["qn"] for r in nodes if r["name"]==name and r["label"]=="Variable"] for name in variables}
            print(json.dumps({"arm":arm,"outline_expected":expected}),flush=True)
            assert all(len(qns)==1 for qns in expected.values()),expected
            observations={}
            for case in order:
                args={"project":project,"format":"json","limit":10,**cases[case]}
                warm,_ = tool("search_graph",args)
                assert warm.get("search_mode")=="bm25",warm
                value=canonical(warm)
                timings=[]
                for _ in range(7):
                    observed,elapsed=tool("search_graph",args)
                    assert canonical(observed)==value,(case,"nondeterministic result")
                    timings.append(elapsed)
                timings.sort()
                observations[case]={"p50_ms":statistics.median(timings),
                    "p95_ms":timings[math.ceil(.95*len(timings))-1],"samples_ms":timings,**value}
                print(json.dumps({"arm":arm,"case":case,**observations[case]}),flush=True)
            return observations,expected,{"nodes":indexed.get("nodes"),"edges":indexed.get("edges")}
        finally:
            proc.stdin.close()
            try:
                proc.wait(timeout=30)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=10)
            stop=subprocess.run([str(binary),"daemon","stop"],env=env,capture_output=True,text=True,timeout=90)
            if stop.returncode:
                raise RuntimeError(f"private daemon stop failed: {stop.stderr}")

order=list(cases)
random.Random(363).shuffle(order)
before,expected,base_index=collect(base,"baseline",order)
after,expected_after,candidate_index=collect(candidate,"candidate",order)
assert expected==expected_after,(expected,expected_after)
assert base_index==candidate_index,(base_index,candidate_index)
def ids(x, non_variable=False):
    return [r["qn"] for r in x["rows"] if not non_variable or r["label"]!="Variable"]
summary={}
for group in ["variable","label","function","broad"]:
    keys=[key for key in cases if key.startswith(group+":")]
    result={"queries":len(keys),
        "same_top10":sum(ids(before[k])==ids(after[k]) for k in keys),
        "same_non_variable_top10":sum(ids(before[k],True)==ids(after[k],True) for k in keys),
        "median_p50_ms_before":statistics.median(before[k]["p50_ms"] for k in keys),
        "median_p50_ms_after":statistics.median(after[k]["p50_ms"] for k in keys),
        "max_p95_ms_before":max(before[k]["p95_ms"] for k in keys),
        "max_p95_ms_after":max(after[k]["p95_ms"] for k in keys),
        "saturated_before":sum(before[k]["saturated"] for k in keys),
        "saturated_after":sum(after[k]["saturated"] for k in keys)}
    if group in ("variable","label"):
        for arm,values in [("before",before),("after",after)]:
            result["expected_top10_hits_"+arm]=sum(bool(set(expected[k.split(":",1)[1]])&set(ids(values[k]))) for k in keys)
    summary[group]=result
print("BENCHMARK_SUMMARY "+json.dumps(summary,sort_keys=True),flush=True)
# Measurements, not an invented latency gate. Existing explicit-label queries must
# preserve output. Unlabelled changes and possible top-10 displacement need review.
assert all(before[k]["rows"]==after[k]["rows"] and before[k]["total"]==after[k]["total"] for k in cases if k.startswith("label:"))
