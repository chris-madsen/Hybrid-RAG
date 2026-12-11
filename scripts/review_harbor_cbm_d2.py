"""Offline D2 source-oracle review. No model calls, no keyword-based grades."""
from __future__ import annotations

import argparse
from collections import Counter, defaultdict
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


def _json_bytes(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True,
                      separators=(",", ":"), allow_nan=False).encode("utf-8")


def _tool_name(name):
    if not isinstance(name, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,160}", name):
        return "unknown"
    return name


def _call_key(name, args):
    return (name, sha(_json_bytes(args)))


def _scope_overlap(name, current, previous):
    """Flag overlapping requested scopes, not proof of equivalent results."""
    if name.endswith("__trace_path"):
        keys = ("project", "function_name", "mode", "include_tests")
        defaults = {"mode": "calls", "include_tests": False}
        if any(current.get(k, defaults.get(k)) != previous.get(k, defaults.get(k)) for k in keys):
            return False
        if current.get("offset", 0) or previous.get("offset", 0):
            return False
        depth, old_depth = current.get("depth"), previous.get("depth")
        direction, old_direction = current.get("direction"), previous.get("direction")
        return (type(depth) is int and type(old_depth) is int and depth <= old_depth
                and direction in ("inbound", "outbound", "both")
                and old_direction in (direction, "both"))
    if name == "read_file" or name.endswith("__get_code_snippet"):
        snippet = name != "read_file"
        identity = ("project", "qualified_name") if snippet else ("path",)
        start, length = ("start_line", "max_lines") if snippet else ("offset", "limit")
        if any(not isinstance(current.get(k), str) or current[k] != previous.get(k) for k in identity):
            return False
        a, b = current.get(start), previous.get(start)
        x, y = current.get(length), previous.get(length)
        return all(type(n) is int and n > 0 for n in (a, b, x, y)) and max(a, b) < min(a + x, b + y)
    return False


def _source_query(name, args):
    """Recognize non-paginated source searches, including a single bridge entry.

    Only metadata is used. Do not equate regex semantics across engines or
    claim that an overlapping request was redundant or successfully executed.
    Arbitrary shell commands are deliberately not interpreted.
    """
    if not isinstance(args, dict):
        return None
    if name == "tool_call":
        entries = args.get("calls")
        if not isinstance(entries, list) or len(entries) != 1 or not isinstance(entries[0], dict):
            return None
        name, args = entries[0].get("name"), entries[0].get("arguments")
        if not isinstance(name, str) or name == "tool_call" or not isinstance(args, dict):
            return None
    if name.endswith("__search_code") and args.get("mode") == "lines":
        if args.get("raw_offset", 0) != 0:
            return None
        engine = "cbm"
        project = args.get("project")
        # Exact anchored paths only; other regex/glob scopes stay uncertain.
        path_filter = args.get("path_filter")
        path = None
        if isinstance(path_filter, str) and path_filter.startswith("^") and path_filter.endswith("$"):
            # A bare regex dot is a wildcard, not an exact path character.
            raw_path = path_filter[1:-1]
            if re.fullmatch(r"(?:[a-zA-Z0-9_/-]|\\\.)+", raw_path):
                path = raw_path.replace(r"\.", ".")
        pattern, regex = args.get("pattern"), args.get("regex", True)
    elif name == "search_files" and args.get("target", "content") == "content":
        if args.get("offset", 0) != 0:
            return None
        engine, project = "native", None
        path = args.get("path")
        # A directory is not an exact file scope. Only a simple path with an
        # extension can be compared against an explicitly anchored CBM path.
        if not isinstance(path, str) or not re.fullmatch(r"[a-zA-Z0-9_./-]+\.[a-zA-Z0-9]+", path):
            path = None
        pattern, regex = args.get("pattern"), True
    else:
        return None
    if not isinstance(pattern, str) or not pattern or len(pattern) > 4096 or type(regex) is not bool:
        return None
    # Recognize simple symbol alternatives and callsite needles, not arbitrary
    # regex equivalence. foo|bar vs foo\( is a candidate, not identical intent.
    parts = pattern.split("|") if regex else [pattern]
    symbols = set()
    for part in parts:
        match = re.fullmatch(r"\^?([a-zA-Z_$][a-zA-Z0-9_$]{2,})(?:\\\()?\$?", part)
        if match:
            symbols.add(match.group(1))
    return engine, project, path, pattern, regex, symbols


def _source_query_overlap(current, previous):
    if current is None or previous is None:
        return False
    engine, project, path, pattern, regex, symbols = current
    old_engine, old_project, old_path, old_pattern, old_regex, old_symbols = previous
    if engine == old_engine == "cbm" and project and old_project and project != old_project:
        return False
    if path and old_path:
        # Absolute native and relative CBM file paths may refer to the same
        # file. Different known filenames rule out overlap, not directories.
        a, b = path.rstrip("/"), old_path.rstrip("/")
        if not (a == b or a.endswith("/" + b) or b.endswith("/" + a)):
            return False
    return ((pattern == old_pattern and regex == old_regex)
            or bool(symbols & old_symbols))


def profile_trajectory(trajectory_raw, session_raw=None, scope_raw=None, profile_raw=None):
    """Metadata-only diagnostic; never turn a trajectory proxy into provider usage."""
    trajectory = json.loads(trajectory_raw)
    steps = [step for step in trajectory["steps"] if step.get("source") == "agent"]
    rounds, results, exact, wrapper = [], [], set(), set()
    prior_scopes = defaultdict(list)
    prior_source_queries = []
    for i, step in enumerate(steps, 1):
        observations = {item["source_call_id"]: item["content"]
                        for item in (step.get("observation") or {}).get("results", [])}
        calls, count, repeats, retries = [], 0, 0, 0
        known_bytes = 0
        unknown = 0
        for call in step.get("tool_calls") or []:
            name = _tool_name(call.get("function_name"))
            args = call.get("arguments")
            if isinstance(args, str):
                try:
                    args = json.loads(args)
                except ValueError:
                    args = None
            key = _call_key(name, args) if isinstance(args, dict) else None
            count += 1
            repeat = key is not None and key in exact
            retry = key is not None and key in wrapper
            repeats += repeat
            retries += retry
            overlap = (not repeat and isinstance(args, dict)
                       and any(_scope_overlap(name, args, old) for old in prior_scopes[name]))
            source_query = _source_query(name, args)
            source_overlap = False
            cross_tool_overlap = False
            if source_query is not None:
                for old in prior_source_queries:
                    if _source_query_overlap(source_query, old):
                        source_overlap = True
                        cross_tool_overlap |= source_query[0] != old[0]
                prior_source_queries.append(source_query)
            if isinstance(args, dict):
                prior_scopes[name].append(args)
            if key is not None:
                exact.add(key)
            content = observations.get(call.get("tool_call_id"))
            size = len(content.encode("utf-8")) if isinstance(content, str) else None
            unknown += size is None
            known_bytes += size or 0
            # A native Tool Search rejection is not an executed CBM retrieval.
            # Only classify a wrapper retry when the recorded result proves
            # this directly-listed-tool rejection, not any arbitrary error.
            if name == "tool_call" and isinstance(args, dict) and isinstance(content, str):
                try:
                    error = json.loads(content).get("error")
                except (ValueError, AttributeError):
                    error = None
                if isinstance(error, str):
                    for inner in args.get("calls") or []:
                        if not isinstance(inner, dict):
                            continue
                        inner_name = _tool_name(inner.get("name"))
                        if error == (f"'{inner_name}' is a directly-listed tool, not a deferred one. "
                                     "Call it directly instead of via tool_call.") and isinstance(inner.get("arguments"), dict):
                            wrapper.add(_call_key(inner_name, inner["arguments"]))
            row = {"name": name, "resultBytes": size, "exactRepeat": repeat,
                   "directRetryAfterRejectedWrapper": retry, "requestedScopeOverlap": overlap,
                   "potentialSourceQueryOverlap": source_overlap,
                   "potentialCrossToolSourceOverlap": cross_tool_overlap}
            calls.append(row)
            if size is not None:
                results.append({"round": i, "name": name, "resultBytes": size})
        rounds.append({"round": i, "toolCalls": count, "resultsBytes": known_bytes,
                       "unknownResultCount": unknown, "exactRepeats": repeats,
                       "directRetriesAfterRejectedWrapper": retries, "tools": calls})
    metrics = trajectory.get("final_metrics") or {}
    fields = ("total_prompt_tokens", "total_completion_tokens", "total_cached_tokens")
    reported = {key: metrics.get(key) if type(metrics.get(key)) is int and metrics[key] >= 0 else None
                for key in fields}
    inventory = None
    scoped = None
    if session_raw is not None:
        session = json.loads(session_raw)
        prompt, tools = session.get("system_prompt"), session.get("tool_names")
        inventory = {
            "systemPromptBytes": len(prompt.encode("utf-8")) if isinstance(prompt, str) else None,
            "serializedInventoryBytes": len(tools.encode("utf-8")) if isinstance(tools, str) else None,
            "persistedSkillPreloadMarker": ('with the "codebase-memory" skill preloaded' in prompt
                                             if isinstance(prompt, str) else None),
            "scope": "persisted session snapshot, not per-request wire payload",
        }
        scoped = native_reported_usage(session_raw, reported["total_prompt_tokens"],
                                       reported["total_completion_tokens"], scope_raw, require_scope=True)
    live = None
    if profile_raw is not None:
        live = _profile_native_rounds(profile_raw, scoped, reported["total_completion_tokens"])
    return {
        "schemaVersion": 1, "trajectorySha256": sha(trajectory_raw),
        "sessionSha256": sha(session_raw) if session_raw is not None else None,
        "trajectoryReportedUsage": reported, "nativeScopedUsage": scoped,
        "rounds": rounds, "modelResponseRounds": len(rounds),
        "toolCalls": sum(r["toolCalls"] for r in rounds),
        "singleToolRounds": sum(r["toolCalls"] == 1 for r in rounds),
        "toolResultBytes": sum(r["resultsBytes"] for r in rounds),
        "unknownToolResults": sum(r["unknownResultCount"] for r in rounds),
        "exactRepeatedCalls": sum(r["exactRepeats"] for r in rounds),
        "overlappingRequestedScopes": sum(t["requestedScopeOverlap"] for r in rounds for t in r["tools"]),
        "potentialSourceQueryOverlaps": sum(t["potentialSourceQueryOverlap"] for r in rounds for t in r["tools"]),
        "potentialCrossToolSourceOverlaps": sum(t["potentialCrossToolSourceOverlap"] for r in rounds for t in r["tools"]),
        "sourceOverlapScope": "candidate overlap of source search patterns or simple symbol needles; not proof of duplicate results, excludes pagination and arbitrary shell commands",
        "directRetriesAfterRejectedWrapper": sum(r["directRetriesAfterRejectedWrapper"] for r in rounds),
        "historyBytesProxy": sum(r["resultsBytes"] * (len(rounds) - r["round"]) for r in rounds),
        "historyProxyScope": "hypothetical full retention into later observed rounds; not measured wire bytes or tokens",
        "largestToolResults": sorted(results, key=lambda x: -x["resultBytes"])[:5],
        "persistedInventory": inventory, "liveProfile": live,
    }


def _profile_native_rounds(raw, scoped, output_tokens):
    """Correlate native lifecycle events by hashed logical request identity.

    Retries/physical sends and auxiliary usage have separate scopes. Missing
    or unmatched events cannot justify complete per-request accounting.
    """
    def count(value):
        return value if type(value) is int and value >= 0 else None

    def digest(value):
        return value if isinstance(value, str) and re.fullmatch(r"[a-f0-9]{64}", value) else None

    def counts(value):
        kinds = ("tool_output", "tool_call", "reasoning", "system", "developer", "user", "assistant", "other")
        return ({k: count(v) for k, v in value.items() if k in kinds}
                if isinstance(value, dict) else None)

    usage_keys = ("input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens", "reasoning_tokens")
    groups, event_counts = defaultdict(list), Counter()
    invalid = 0
    for line in raw.splitlines():
        try:
            event = json.loads(line)
            if not isinstance(event, dict) or event.get("schemaVersion") != 1:
                raise ValueError()
            kind = event.get("event")
            if kind not in ("pre", "post", "error", "auxiliary", "tool"):
                raise ValueError()
            event_counts[kind] += 1
            if kind in ("auxiliary", "tool"):
                continue
            sid, rid = digest(event.get("sessionSha256")), digest(event.get("requestSha256"))
            if not sid or not rid:
                raise ValueError()
            groups[(sid, rid)].append(event)
        except (ValueError, TypeError, UnicodeError):
            invalid += 1
    rounds, totals = [], Counter()
    complete = not invalid and bool(groups)
    for (sid, rid), events in groups.items():
        pre = [e for e in events if e["event"] == "pre"]
        post = [e for e in events if e["event"] == "post"]
        errors = [e for e in events if e["event"] == "error"]
        # Keep each pre-attempt profile separately. A successful logical
        # response can cover multiple physical requests; never infer that count.
        profiles = []
        for e in pre:
            schema = e.get("toolSchema")
            profiles.append({
                "round": count(e.get("round")), "retry": count(e.get("retry")),
                "inputBytes": count(e.get("inputBytes")), "instructionsBytes": count(e.get("instructionsBytes")),
                "instructionsSha256": digest(e.get("instructionsSha256")),
                "toolSchemaBytes": count(schema.get("bytes")) if isinstance(schema, dict) else None,
                "toolSchemaSha256": digest(schema.get("sha256")) if isinstance(schema, dict) else None,
                "inputItemBytesByKind": counts(e.get("inputItemBytesByKind")),
                "repeatedItemBytesByKind": counts(e.get("repeatedItemBytesByKind")),
                "cbmSkillPreloadMarker": e.get("cbmSkillPreloadMarker") if type(e.get("cbmSkillPreloadMarker")) is bool else None,
                "cbmSkillAutoLoadMarker": e.get("cbmSkillAutoLoadMarker") if type(e.get("cbmSkillAutoLoadMarker")) is bool else None,
                "approxInputTokens": count(e.get("approxInputTokens")),
            })
        usage = post[0].get("usage") if len(post) == 1 else None
        values = {k: count(usage.get(k)) for k in usage_keys} if isinstance(usage, dict) else None
        valid = bool(pre) and values is not None and all(v is not None for v in values.values())
        if valid:
            totals.update(values)
        else:
            complete = False
        rounds.append({"sessionSha256": sid, "requestSha256": rid,
                       "preAttempts": profiles, "errorEvents": len(errors),
                       "postEvents": len(post), "normalizedProviderUsage": values if valid else None})
    if not scoped or scoped.get("status") != "REPORTED":
        reconciled = None
    else:
        expected = {"input_tokens": scoped["uncachedInputTokens"],
                    "output_tokens": output_tokens,
                    "cache_read_tokens": scoped["cacheReadTokens"],
                    "cache_write_tokens": scoped["cacheWriteTokens"],
                    "reasoning_tokens": scoped["reasoningTokens"]}
        reconciled = (complete and len(rounds) == scoped["logicalModelCalls"]
                      and all(type(v) is int and totals[k] == v for k, v in expected.items()))
    attempts = [p for r in rounds for p in r["preAttempts"]]
    components = {}
    for key in ("instructionsBytes", "toolSchemaBytes", "inputBytes"):
        values = [p[key] for p in attempts if p[key] is not None]
        components[key] = {"observedBytes": sum(values), "observedAttempts": len(values),
                           "allAttempts": len(attempts)}
    return {"scope": "Hermes native pre/post lifecycle events, not physical sends",
            "componentTotals": components,
            "profileSha256": sha(raw), "eventCounts": dict(event_counts), "invalidEvents": invalid,
            "logicalRounds": rounds, "allObservedRoundsHaveUsage": complete,
            "observedNormalizedUsage": dict(totals), "nativeCounterReconciliation": reconciled,
            "physicalAttemptCount": None}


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
    profile = commands.add_parser("profile")
    profile.add_argument("--trajectory", type=Path, required=True)
    profile.add_argument("--session", type=Path)
    profile.add_argument("--usage-scope", type=Path)
    profile.add_argument("--round-profile", type=Path)
    profile.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if args.command == "profile":
        def read(path, limit=64 * 1024 * 1024):
            return artifact_bytes(path.parent, path, limit) if path is not None else None
        report = profile_trajectory(read(args.trajectory), read(args.session),
                                    read(args.usage_scope, 262144), read(args.round_profile, 4 * 1024 * 1024))
        with args.output.open("xb") as file:
            file.write(encode(report))
    elif args.command == "prepare":
        prepare(args.native, args.cbm, args.output)
    else:
        adjudicate(args.bundle, args.review, args.output)


if __name__ == "__main__":
    main()
