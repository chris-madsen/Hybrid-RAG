#!/usr/bin/env python3
"""Compare the performance-only arm with the same ranking prototype."""
from pathlib import Path
import json, math, statistics, sys
folder=Path(sys.argv[1])
reports={a:json.loads((folder/f"{a}.json").read_text())["queries"] for a in ("B","P")}
base,trial=reports["B"],reports["P"]
assert set(base)==set(trial)
def profile(rows):
    return sorted((r["label"],round(r["rank"],9)) for r in rows)
def percentile(samples,p):
    return sorted(samples)[math.ceil(len(samples)*p)-1]
for key,b in base.items():
    p=trial[key]
    assert p["expected"]==b["expected"],key
    for field in ("total","relation","saturated"):
        assert p[field]==b[field],(key,field,b[field],p[field])
    assert profile(p["rows"])==profile(b["rows"]),(key,"rank profile")
    # Independent graph builds can choose different identities at equal score.
    b_rank={r["qn"]:r["rank"] for r in b["rows"]}
    p_rank={r["qn"]:r["rank"] for r in p["rows"]}
    assert all(abs(b_rank[n]-p_rank[n])<1e-9 for n in b_rank.keys()&p_rank.keys()),key
    if b_rank.keys()!=p_rank.keys():
        # A non-shared identity is allowed only at a score tied with another
        # row in that result; otherwise this needs review.
        for own,other in ((b_rank,p_rank),(p_rank,b_rank)):
            for name in own.keys()-other.keys():
                rank=own[name]
                assert sum(abs(x-rank)<1e-9 for x in own.values())>1 or abs(rank-max(own.values()))<1e-9,(key,name,rank)
summary={}
for group,keys in (("all",list(base)),("exact_total", [k for k,q in base.items() if q["relation"]=="eq"]),("bounded", [k for k,q in base.items() if q["saturated"]])):
    if not keys:continue
    summary[group]={}
    for arm,queries in reports.items():
        samples=[x for k in keys for x in queries[k]["samples_ms"]]
        summary[group][arm]={"queries":len(keys),"p50_ms":statistics.median(samples),"p95_ms":percentile(samples,.95)}
print("PERF_ONLY_SUMMARY",json.dumps(summary),flush=True)
(folder/"perf-summary.json").write_text(json.dumps(summary,indent=2))
