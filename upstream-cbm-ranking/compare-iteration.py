#!/usr/bin/env python3
"""Fast feedback against immutable prior judgments, not a paired timing benchmark."""
import json
import math
import statistics
import sys
from pathlib import Path
from collections import Counter

previous, results = map(Path, sys.argv[1:3])
corpus = sys.argv[3]
spec = next(c for c in json.loads(Path(sys.argv[4]).read_text())["corpora"] if c["id"] == corpus)
def load(path, arm):
    report = json.loads(path.read_text())
    assert report["arm"] == arm and report["corpus"] == corpus and report["sha"] == spec["sha"], path
    assert set(report["queries"]) == {q["id"] for q in spec["queries"]}, path
    return report["queries"]
baseline = load(previous / "A.json", "A")
prior = load(previous / "F.json", "F")
candidate = load(results / "candidate.json", "candidate")
failures = []
def profile(rows):
    return sorted((r["label"], round(r["rank"], 9)) for r in rows)
for key, old in baseline.items():
    new = candidate[key]
    assert new["query"] == old["query"] and new["kind"] == old["kind"], key
    assert new["expected"] == old["expected"], (key, "graph identity changed")
    if new["unavailable"] != old["unavailable"]:
        failures.append((key, "unavailable judgments changed"))
    if old["kind"] == "label":
        if (new["total"], new["relation"], profile(new["rows"])) != (old["total"], old["relation"], profile(old["rows"])):
            failures.append((key, "explicit label metadata or score-profile regression"))
    if old["kind"] == "variable" and new["metrics"] is not None and new["metrics"]["recall10"] != 1.0:
        failures.append((key, "missing named variable", new["metrics"]))
    if old["kind"] in ("broad", "symbol") and old["metrics"] is not None:
        for metric in ("recall10", "judged_ndcg10"):
            if new["metrics"][metric] + 1e-12 < old["metrics"][metric]:
                failures.append((key, metric, old["metrics"][metric], new["metrics"][metric]))
    if new["metrics"] != prior[key]["metrics"]:
        print("CHANGED_SINCE_F", key, prior[key]["metrics"], new["metrics"], flush=True)
if corpus == "zod":
    q = candidate["broad:parse string schema validation"]
    assert q["metrics"] is not None
    if sum(r["label"] == "Variable" for r in q["rows"]) == 10 or not any(r["label"] in ("Function", "Method") for r in q["rows"]) or not q["metrics"]["recall10"]:
        failures.append(("broad:parse string schema validation", "callable displacement"))
summary = {}
for kind in sorted({q["kind"] for q in candidate.values()}):
    queries = [q for q in candidate.values() if q["kind"] == kind]
    judged = [q["metrics"] for q in queries if q["metrics"] is not None]
    timings = sorted(x for q in queries for x in q["samples_ms"])
    summary[kind] = {"queries": len(queries), "p50_ms": statistics.median(timings),
                     "p95_ms": timings[math.ceil(.95 * len(timings)) - 1],
                     "metrics": {m: statistics.mean(q[m] for q in judged) for m in judged[0]} if judged else {}}
report = {"corpus": corpus, "summary": summary, "failures": failures,
          "baseline_run": 46435313279, "timings": "candidate only; cross-run comparisons not valid"}
print("ITERATION_RESULT", json.dumps(report, sort_keys=True), flush=True)
(results / "iteration.json").write_text(json.dumps(report, indent=2))
if failures:
    raise SystemExit(1)
