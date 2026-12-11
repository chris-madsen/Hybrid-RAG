"""Offline D2 source-oracle review. No model calls, no keyword-based grades."""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import re
import secrets

if __package__:
    from .run_harbor_cbm_cohort import TOOL_SEARCH_MODE, artifact_bytes, native_final_answer, native_reported_usage, sha
else:
    from run_harbor_cbm_cohort import TOOL_SEARCH_MODE, artifact_bytes, native_final_answer, native_reported_usage, sha

ROOT = Path(__file__).resolve().parents[1]
FROZEN = ROOT / "benchmarks/cbm-savings"
GRADES = {"pass", "partial", "fail"}
VERDICTS = {"supported", "incomplete", "contradicted"}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def encode(value):
    return (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode()


def frozen_review_input():
    prereg = json.loads((FROZEN / "native-d1-d5-preregistration-medium-v1.json").read_bytes())
    oracle_raw = (ROOT / prereg["oracle"]["path"]).read_bytes()
    questions_raw = (ROOT / prereg["questionManifest"]["path"]).read_bytes()
    require(sha(oracle_raw) == prereg["oracle"]["sha256"]
            and sha(questions_raw) == prereg["questionManifest"]["sha256"], "Frozen oracle or questions changed")
    oracle = json.loads(oracle_raw)
    require(oracle["sourceCommit"] == prereg["repository"]["commit"], "Oracle source mismatch")
    question = next(q for q in json.loads(questions_raw)["questions"] if q["id"] == "D2")
    d2 = oracle["sourceOracle"]["D2"]
    criteria = [
        {"id": f"{group}-{i}", "sourceEvidence": fact}
        for group in ("directCallSites", "aliasCallSites", "immediateCallees", "depthTwoCallees")
        for i, fact in enumerate(d2[group], 1)
    ]
    criteria.append({"id": "reExport", "sourceEvidence": d2["reExport"]})
    for key in ("requestPathClarification", "errorShapeClarification", "procedurePipelineClarification"):
        criteria.append({"id": key, "sourceEvidence": d2[key]})
    criteria.append({"id": "depthTwoInbound", "sourceEvidence":
                     "Question requires depth-two callers; verify each branch in the pinned source. "
                     "The frozen oracle does not enumerate every second-level caller."})
    return {"questionId": "D2", "question": question, "rubric": oracle["rubric"],
            "sourceCommit": oracle["sourceCommit"], "oracleSha256": sha(oracle_raw),
            "questionSha256": sha(questions_raw), "criteria": criteria}


def review_input(trial, arm):
    raw = artifact_bytes(trial, trial / "result.json")
    result = json.loads(raw)
    trial_config = result["config"]
    config = trial_config["agent"]
    kwargs = config["kwargs"]
    task_path = result["task_id"]["path"]
    task = trial_config.get("task") or {}
    environment = trial_config.get("environment") or {}
    namespace = (environment.get("kwargs") or {}).get("namespace")
    require(isinstance(task_path, str) and re.fullmatch(r"/work/tasks/D2/r[1-3]", task_path)
            and task.get("path") == task_path
            and environment.get("type") == "kubernetes"
            and isinstance(namespace, str) and namespace.startswith("ace-harbor-")
            and result["exception_info"] is None and result["reward_valid"] is True
            and result["verifier_result"]["rewards"].get("artifact_integrity") == 1
            and config["model_name"] == "openai-codex/gpt-6-luna"
            and kwargs["reasoning_effort"] == "medium"
            and kwargs["cbm_native"]["enabled"] is (arm == "cbm"),
            "Unexpected D2 trial identity or integrity")
    trajectory = artifact_bytes(trial, trial / "agent/trajectory.json")
    session = artifact_bytes(trial, trial / "agent/hermes-session.jsonl")
    answer = native_final_answer(trajectory, session)
    mode = kwargs.get("tool_search_mode", "off")
    require(mode in ("off", TOOL_SEARCH_MODE), "Unexpected Tool Search mode")
    # Match the entire retained trial configuration, except Harbor-generated
    # per-trial identifiers and the one experimental treatment.
    shared = {key: value for key, value in trial_config.items()
              if key not in {"trial_name", "trials_dir", "job_id", "agent"}}
    shared["agent"] = {**config, "kwargs": {
        key: value for key, value in kwargs.items() if key != "cbm_native"}}
    usage = result.get("agent_result") or {}
    input_tokens, output_tokens = usage.get("n_input_tokens"), usage.get("n_output_tokens")
    tip_reported = None
    reported = None
    if type(input_tokens) is int and input_tokens > 0 and type(output_tokens) is int and output_tokens >= 0:
        # The Harbor agent_result may describe only the latest physical
        # session after Hermes compaction or delegation. Keep it as a clearly
        # labeled diagnostic, never as an accepted complete-task ratio.
        tip_reported = {"inputTokens": input_tokens, "outputTokens": output_tokens,
                        "totalTokens": input_tokens + output_tokens}
        scope_path = trial / "agent/hermes-main-usage.json"
        scope_raw = (artifact_bytes(trial, scope_path, 262144)
                     if scope_path.exists() or scope_path.is_symlink() else None)
        checked = native_reported_usage(session, input_tokens, output_tokens, scope_raw,
                                        require_scope=True)
        if checked["status"] == "REPORTED":
            reported = {"inputTokens": checked["uncachedInputTokens"] +
                        checked["cacheReadTokens"] + checked["cacheWriteTokens"],
                        "outputTokens": output_tokens,
                        "totalTokens": input_tokens + output_tokens,
                        "scope": checked["scope"],
                        "usageScopeSha256": checked["usageScopeSha256"]}
    return (task_path, shared, answer.decode("utf-8"),
            {"arm": arm, "answerSha256": sha(answer), "resultSha256": sha(raw),
             "trajectorySha256": sha(trajectory), "sessionSha256": sha(session),
             "tipReportedUsage": tip_reported, "reportedUsage": reported})


def prepare(native_trial, cbm_trial, output):
    frozen = frozen_review_input()
    native = review_input(native_trial, "native")
    cbm = review_input(cbm_trial, "cbm")
    require(native[:2] == cbm[:2], "Pair task or runtime settings mismatch")
    entries, bindings = [], {}
    for _, _, answer, binding in (native, cbm):
        item_id = secrets.token_hex(16)
        entries.append({"id": item_id, "answer": answer, "answerSha256": binding["answerSha256"]})
        bindings[item_id] = binding
    packet = {"schemaVersion": 1, **frozen, "items": sorted(entries, key=lambda x: x["id"]),
              "reviewInstructions": "Judge exact answer text against the pinned source and rubric. "
              "For every criterion supply supported/incomplete/contradicted, a source-grounded reason "
              "with file/range, and an exact answer quote for supported/contradicted. Supported means "
              "both factually correct and source-cited in the answer. Report additional incorrect "
              "claims. An answer can reveal its own tool provenance; no arm or usage metadata is provided."}
    packet_raw = encode(packet)
    output.mkdir(mode=0o700, parents=True, exist_ok=False)
    (output / "review-packet.json").write_bytes(packet_raw)
    (output / "private-binding.json").write_bytes(encode({
        "schemaVersion": 1, "packetSha256": sha(packet_raw), "taskPath": native[0],
        "runtimeVersion": native[1]["agent"]["kwargs"]["version"],
        "toolSearchMode": native[1]["agent"]["kwargs"].get("tool_search_mode", "off"),
        "cohortNamespace": native[1]["environment"]["kwargs"]["namespace"], "bindings": bindings,
    }))
    return packet


def adjudicate(bundle, review_path, output):
    packet_raw = (bundle / "review-packet.json").read_bytes()
    packet = json.loads(packet_raw)
    binding_raw = (bundle / "private-binding.json").read_bytes()
    binding = json.loads(binding_raw)
    review_raw = review_path.read_bytes()
    review = json.loads(review_raw)
    require(packet["schemaVersion"] == binding["schemaVersion"] == review["schemaVersion"] == 1
            and binding["packetSha256"] == review["packetSha256"] == sha(packet_raw)
            and all(packet.get(k) == v for k, v in frozen_review_input().items()),
            "Review does not bind to the frozen packet")
    require(isinstance(review.get("reviewer"), str) and review["reviewer"].strip(), "Reviewer required")
    entries = {item["id"]: item for item in packet["items"]}
    decisions = {item["id"]: item for item in review["items"]}
    require(len(entries) == len(packet["items"]) == len(decisions) == len(review["items"]) == 2
            and set(entries) == set(decisions) == set(binding["bindings"])
            and {b["arm"] for b in binding["bindings"].values()} == {"native", "cbm"}, "Review pair mismatch")
    criterion_ids = {c["id"] for c in packet["criteria"]}
    results = []
    for item_id, item in entries.items():
        evidence = binding["bindings"][item_id]
        require(item["answerSha256"] == evidence["answerSha256"] == sha(item["answer"].encode()),
                "Answer digest mismatch")
        decision = decisions[item_id]
        require(decision["grade"] in GRADES and isinstance(decision.get("reason"), str)
                and decision["reason"].strip(), "Grade and rationale required")
        findings = decision["findings"]
        require(set(findings) == criterion_ids, "Every source-oracle criterion requires a decision")
        for finding in findings.values():
            require(finding["verdict"] in VERDICTS and isinstance(finding.get("reason"), str)
                    and finding["reason"].strip(), "Finding rationale required")
            if finding["verdict"] in {"supported", "contradicted"}:
                quote = finding.get("quote")
                require(isinstance(quote, str) and quote.strip() and quote in item["answer"],
                        "Finding must cite exact answer text")
        additional = decision["additionalIncorrectClaims"]
        require(isinstance(additional, list) and all(isinstance(s, str) and s.strip() for s in additional),
                "Additional incorrect claims must be explicit")
        if decision["grade"] == "pass":
            require(all(f["verdict"] == "supported" for f in findings.values()) and not additional,
                    "PASS requires every criterion and no incorrect claim")
        results.append({**evidence, "grade": decision["grade"], "reason": decision["reason"],
                        "findings": findings, "additionalIncorrectClaims": additional})
    report = {"schemaVersion": 1, "questionId": "D2", "qualityBasis": "manual-source-oracle-review",
              "reviewer": review["reviewer"], "packetSha256": sha(packet_raw),
              "bindingSha256": sha(binding_raw), "reviewSha256": sha(review_raw),
              "oracleSha256": packet["oracleSha256"], "questionSha256": packet["questionSha256"],
              "sourceCommit": packet["sourceCommit"], "taskPath": binding["taskPath"],
              "independenceVerified": False, "fiveXClaimAllowed": False,
              "results": sorted(results, key=lambda x: x["arm"])}
    report["toolSearchMode"] = binding.get("toolSearchMode", "off")
    require(report["toolSearchMode"] in ("off", TOOL_SEARCH_MODE), "Unexpected Tool Search mode")
    by_arm = {entry["arm"]: entry for entry in results}
    tip_n, tip_c = (by_arm["native"].get("tipReportedUsage"),
                    by_arm["cbm"].get("tipReportedUsage"))
    report["pairedTipUsage"] = None
    if tip_n is not None and tip_c is not None:
        report["pairedTipUsage"] = {
            "basis": "diagnostic last-session Harbor counters; not full-task usage",
            "nativeTotalTokens": tip_n["totalTokens"],
            "cbmTotalTokens": tip_c["totalTokens"],
            "diagnosticNativeOverCbm": tip_n["totalTokens"] / tip_c["totalTokens"],
            "acceptedTaskRatio": None,
        }
    n, c = by_arm["native"].get("reportedUsage"), by_arm["cbm"].get("reportedUsage")
    report["pairedReportedUsage"] = None
    if n is not None and c is not None:
        for usage in (n, c):
            require(type(usage.get("inputTokens")) is int and usage["inputTokens"] > 0
                    and type(usage.get("outputTokens")) is int and usage["outputTokens"] >= 0
                    and usage.get("totalTokens") == usage["inputTokens"] + usage["outputTokens"],
                    "Invalid reported usage")
        both_pass = all(entry["grade"] == "pass" for entry in results)
        ratio = n["totalTokens"] / c["totalTokens"]
        report["pairedReportedUsage"] = {
            "basis": "validated persisted native session lineage; not provider cost",
            "nativeUsageScopeSha256": n["usageScopeSha256"],
            "cbmUsageScopeSha256": c["usageScopeSha256"],
            "nativeTotalTokens": n["totalTokens"], "cbmTotalTokens": c["totalTokens"],
            "diagnosticNativeOverCbm": ratio, "bothPass": both_pass,
            "acceptedTaskRatio": ratio if both_pass else None,
        }
    with output.open("xb") as file:
        file.write(encode(report))
    return report


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    pack = commands.add_parser("prepare")
    pack.add_argument("--native", type=Path, required=True)
    pack.add_argument("--cbm", type=Path, required=True)
    pack.add_argument("--output", type=Path, required=True)
    grade = commands.add_parser("adjudicate")
    grade.add_argument("--bundle", type=Path, required=True)
    grade.add_argument("--review", type=Path, required=True)
    grade.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if args.command == "prepare":
        prepare(args.native, args.cbm, args.output)
    else:
        adjudicate(args.bundle, args.review, args.output)


if __name__ == "__main__":
    main()
