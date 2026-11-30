#!/usr/bin/env python3
"""Compare A/B/F without treating unjudged broad results as irrelevant."""
import json,sys,statistics,math
from pathlib import Path
from collections import Counter
folder=Path(sys.argv[1])
corpus=sys.argv[2]
reports={arm:json.loads((folder/f"{arm}.json").read_text())["queries"] for arm in "ABF"}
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
for arm in "BF":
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
    for arm in "F":
        p=reports[arm][k]
        exit_code=int((folder/f"{arm}.e2e-exit").read_text())
        broad_smoke=(counts[arm]["Variable"]<10 and any(r["label"] in ("Function","Method") for r in p["rows"]) and (p["metrics"] or {}).get("recall10",0)>0)
        print("BROAD_REGRESSION",arm,dict(counts[arm]),"known-target metrics",p["metrics"],flush=True)
        print("CANDIDATE_SCREEN",arm,json.dumps({"original_e2e_pass":exit_code==0,
              "broad_smoke_pass":bool(broad_smoke),
              "eligible_for_review":exit_code==0 and bool(broad_smoke)}),flush=True)
# The baseline's reported saturation identifies a fixed paired subset, even
# when the patched arm chooses exhaustive FTS and no longer sets the flag.
sat=[k for k,q in base.items() if q["saturated"]]
paired={}
for arm,rr in reports.items():
    samples=[x for k in sat for x in rr[k]["samples_ms"]]
    if samples:
        paired[arm]={"queries":len(sat),"p50_ms":statistics.median(samples),
                     "p95_ms":percentile(samples,.95),
                     "exact_total":sum(rr[k]["relation"]=="eq" for k in sat)}
print("PAIRED_BASELINE_SATURATED",corpus,json.dumps(paired),flush=True)
(folder/"paired-saturated.json").write_text(json.dumps(paired,indent=2))
# Candidate acceptance is a separate review, not CI success alone.
(folder/"summary.json").write_text(json.dumps(summary,indent=2))

# The dataset has partial relevance judgments. Never call this acceptance of
# overall relevance; the gate rejects known losses and records the exact cases.
failures=[]
for key,old in base.items():
    new=reports["F"][key]
    if new["unavailable"] != old["unavailable"]:
        failures.append({"query":key,"reason":"unavailable qrels changed"})
    if old["kind"]=="variable" and new["metrics"] is not None and new["metrics"]["recall10"] != 1.0:
        failures.append({"query":key,"reason":"missing named variable","recall":new["metrics"]["recall10"]})
    if old["kind"] in ("broad","symbol") and old["metrics"] is not None:
        if new["metrics"]["recall10"] < old["metrics"]["recall10"]:
            failures.append({"query":key,"reason":"known-item recall regression","before":old["metrics"],"after":new["metrics"]})
        if new["metrics"]["judged_ndcg10"] + 1e-12 < old["metrics"]["judged_ndcg10"]:
            failures.append({"query":key,"reason":"judged ranking regression","before":old["metrics"],"after":new["metrics"]})
if corpus=="zod" and int((folder/"F.e2e-exit").read_text()) != 0:
    failures.append({"reason":"original native E2E failed"})
print("F_KNOWN_ITEM_GATE",json.dumps(failures),flush=True)
(folder/"known-item-gate.json").write_text(json.dumps(failures,indent=2))
if failures:
    raise SystemExit(1)
