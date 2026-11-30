#!/usr/bin/env python3
"""Compare A/B/C/D without treating unjudged broad results as irrelevant."""
import json,sys,statistics,math
from pathlib import Path
from collections import Counter
folder=Path(sys.argv[1])
corpus=sys.argv[2]
reports={arm:json.loads((folder/f"{arm}.json").read_text())["queries"] for arm in "ABCD"}
base=reports["A"]
summary={}
def percentile(xs,p):
    return sorted(xs)[math.ceil(len(xs)*p)-1]
def rank_profile(rows):
    # ID order can vary between independently indexed graphs. Compare score multisets
    # and shared scores, and separately report actual identity changes.
    return sorted((r["label"],round(r["rank"],9)) for r in rows)
for arm,rr in reports.items():
    groups={}
    for kind in sorted({q["kind"] for q in base.values()}):
        keys=[k for k,q in base.items() if q["kind"]==kind]
        assert all(rr[k]["expected"]==base[k]["expected"] for k in keys),(corpus,arm,kind,"graph identity differs")
        judged=[rr[k]["metrics"] for k in keys if rr[k]["metrics"] is not None]
        samples=[x for k in keys for x in rr[k]["samples_ms"]]
        groups[kind]={"queries":len(keys),"indexed_judged":len(judged),
            "unavailable_qrels":sum(len(rr[k]["unavailable"]) for k in keys),
            "saturated":sum(rr[k]["saturated"] for k in keys),
            "max_variables_top10":max(sum(r["label"]=="Variable" for r in rr[k]["rows"]) for k in keys),
            "p50_ms":statistics.median(samples),"p95_ms":percentile(samples,.95),
            "same_top10":sum([r["qn"] for r in rr[k]["rows"]]==[r["qn"] for r in base[k]["rows"]] for k in keys),
            "same_total":sum(rr[k]["total"]==base[k]["total"] for k in keys),
            "same_rank_profile":sum(rank_profile(rr[k]["rows"])==rank_profile(base[k]["rows"]) for k in keys)}
        if judged:
            groups[kind].update({m:statistics.mean(x[m] for x in judged) for m in judged[0]})
    summary[arm]=groups
print("RANKING_SUMMARY",corpus,json.dumps(summary,sort_keys=True),flush=True)
# Explicit labels must preserve totals, score profiles and non-tied known-item hits.
for arm in "BCD":
    for k,q in base.items():
        if q["kind"]!="label":continue
        p=reports[arm][k]
        assert p["total"]==q["total"] and p["relation"]==q["relation"],(arm,k,"label metadata")
        assert rank_profile(p["rows"])==rank_profile(q["rows"]),(arm,k,"label score profile")
# Known regression must actually reproduce in B, rather than a synthetic pass.
if corpus=="zod":
    k="broad:parse string schema validation"
    counts={arm:Counter(r["label"] for r in rr[k]["rows"]) for arm,rr in reports.items()}
    assert counts["B"]["Variable"]==10 and counts["A"]["Variable"]==0,counts
    for arm in "CD":
        p=reports[arm][k]
        print("BROAD_REGRESSION",arm,dict(counts[arm]),"known-target metrics",p["metrics"],flush=True)
        print("RANKING_CANDIDATE_GATE",arm,
            "PASS" if counts[arm]["Variable"]<10 and any(r["label"] in ("Function","Method") for r in p["rows"]) and (p["metrics"] or {}).get("recall10",0)>0 else "FAIL",flush=True)
# Candidate acceptance is a separate review, not CI success alone.
(folder/"summary.json").write_text(json.dumps(summary,indent=2))
