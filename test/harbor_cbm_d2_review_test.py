from __future__ import annotations

import json
from pathlib import Path
import tempfile
import unittest

from scripts.review_harbor_cbm_d2 import adjudicate, encode, prepare, profile_trajectory, sha


class RoundProfileTest(unittest.TestCase):
    def test_detects_rejected_wrapper_retry_and_overlapping_trace(self):
        name = "mcp__codebase_memory_mcp__trace_path"
        args = {"project": "p", "function_name": "f", "direction": "both", "depth": 2}

        def step(n, tool, arguments, content):
            return {"source": "agent", "step_id": n, "tool_calls": [
                {"function_name": tool, "arguments": arguments, "tool_call_id": str(n)}],
                "observation": {"results": [{"source_call_id": str(n), "content": content}]}}

        error = json.dumps({"error": f"'{name}' is a directly-listed tool, not a deferred one. "
                                     "Call it directly instead of via tool_call."})
        raw = encode({"steps": [{"source": "user"}, step(2, "tool_call", {"calls": [
            {"name": name, "arguments": args}]}, error), step(3, name, args, "private-evidence"),
            step(4, name, {**args, "direction": "inbound"}, "two"),
            {"source": "agent", "tool_calls": []}]})
        report = profile_trajectory(raw)
        self.assertEqual(report["modelResponseRounds"], 4)
        self.assertEqual(report["directRetriesAfterRejectedWrapper"], 1)
        self.assertEqual(report["overlappingRequestedScopes"], 1)
        self.assertEqual(report["exactRepeatedCalls"], 0)
        self.assertEqual(report["historyBytesProxy"], len(error.encode()) * 3 + 16 * 2 + 3)
        self.assertNotIn("private-evidence", json.dumps(report))
        self.assertIsNone(report["liveProfile"])

    def test_flags_cross_tool_source_candidates_without_leaking_queries(self):
        cbm = "mcp__codebase_memory_mcp__search_code"
        def step(n, tool, args):
            return {"source": "agent", "step_id": n, "tool_calls": [
                {"function_name": tool, "arguments": args, "tool_call_id": str(n)}]}
        args = {"project": "private-project", "mode": "lines",
                "pattern": "SecretSymbol|OtherSymbol", "regex": True, "context": 0}
        steps = [
            step(1, cbm, args),
            step(2, cbm, {**args, "context": 4}),
            step(3, "tool_call", {"calls": [{"name": "search_files", "arguments": {
                "pattern": r"SecretSymbol\(", "path": "/private/repo"}}]}),
            step(4, cbm, {**args, "raw_offset": 30}),
            step(5, "search_files", {"pattern": "SecretSymbol", "offset": 10}),
            step(6, "search_files", {"pattern": "SecretSymbol", "target": "files"}),
            step(7, "terminal", {"command": "rg SecretSymbol"}),
        ]
        report = profile_trajectory(encode({"steps": steps}))
        self.assertEqual(report["potentialSourceQueryOverlaps"], 2)
        self.assertEqual(report["potentialCrossToolSourceOverlaps"], 1)
        self.assertEqual(report["exactRepeatedCalls"], 0)
        self.assertNotIn("SecretSymbol", json.dumps(report))
        self.assertNotIn("/private/repo", json.dumps(report))
        self.assertNotIn("private-project", json.dumps(report))

    def test_does_not_match_disjoint_explicit_files_or_projects(self):
        cbm = "mcp__codebase_memory_mcp__search_code"
        args = {"project": "p", "mode": "lines", "pattern": "ExampleSymbol",
                "path_filter": r"^src/a\.ts$"}
        steps = [{"source": "agent", "tool_calls": [
            {"function_name": n, "arguments": a, "tool_call_id": str(i)}
        ]} for i, (n, a) in enumerate((
            (cbm, args),
            (cbm, {**args, "project": "q"}),
            ("search_files", {"pattern": "ExampleSymbol", "path": "/repo/src/b.ts"}),
        ))]
        report = profile_trajectory(encode({"steps": steps}))
        self.assertEqual(report["potentialSourceQueryOverlaps"], 0)
        self.assertEqual(report["potentialCrossToolSourceOverlaps"], 0)

    def test_regex_wildcard_and_unknown_project_are_not_disjoint(self):
        cbm = "mcp__codebase_memory_mcp__search_code"
        args = {"project": "p", "mode": "lines", "pattern": "ExampleSymbol",
                "path_filter": r"^src/a.b\.ts$"}
        steps = [{"source": "agent", "tool_calls": [
            {"function_name": n, "arguments": a, "tool_call_id": str(i)}
        ]} for i, (n, a) in enumerate((
            (cbm, args),
            ("search_files", {"pattern": "ExampleSymbol", "path": "/repo/src/aXb.ts"}),
            (cbm, {**args, "project": None}),
        ))]
        report = profile_trajectory(encode({"steps": steps}))
        self.assertEqual(report["potentialSourceQueryOverlaps"], 2)

    def test_unknown_project_is_not_known_disjoint_from_explicit_project(self):
        cbm = "mcp__codebase_memory_mcp__search_code"
        args = {"project": "p", "mode": "lines", "pattern": "ExampleSymbol"}
        steps = [{"source": "agent", "tool_calls": [
            {"function_name": cbm, "arguments": a, "tool_call_id": str(i)}
        ]} for i, a in enumerate((args, {**args, "project": None}))]
        report = profile_trajectory(encode({"steps": steps}))
        self.assertEqual(report["potentialSourceQueryOverlaps"], 1)
        self.assertEqual(report["potentialCrossToolSourceOverlaps"], 0)

    def test_native_round_usage_is_reconciled_without_claiming_physical_attempts(self):
        session = {"id": "session", "input_tokens": 10, "output_tokens": 3,
                   "cache_read_tokens": 20, "cache_write_tokens": 0, "reasoning_tokens": 0,
                   "api_call_count": 1, "messages": [], "system_prompt": "private"}
        raw_session = encode(session)
        identity = sha(b"session")
        scope = encode({"schemaVersion": 1, "scope": "native-persisted-session-tree",
                        "sessionSha256": sha(raw_session), "rootSessionIdSha256": identity,
                        "tipSessionIdSha256": identity, "segments": [{"idSha256": identity,
                        "kind": "primary", **{k: session[k] for k in (
                            "input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens",
                            "reasoning_tokens", "api_call_count")}}], "auxiliaryByTask": {}})
        trajectory = encode({"steps": [{"source": "agent", "tool_calls": []}],
                             "final_metrics": {"total_prompt_tokens": 30, "total_completion_tokens": 3,
                                               "total_cached_tokens": 20}})
        base = {"schemaVersion": 1, "sessionSha256": identity, "requestSha256": "a" * 64, "round": 1}
        pre = {**base, "event": "pre", "inputBytes": 100, "instructionsBytes": 20,
               "toolSchema": {"bytes": 40, "sha256": "b" * 64, "count": 2}}
        post = {**base, "event": "post", "usage": {k: session[k] for k in (
            "input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens", "reasoning_tokens")}}
        raw = b"".join(json.dumps(row).encode() + b"\n" for row in (pre, post))
        report = profile_trajectory(trajectory, raw_session, scope, raw)["liveProfile"]
        self.assertTrue(report["nativeCounterReconciliation"])
        self.assertEqual(report["componentTotals"]["toolSchemaBytes"]["observedBytes"], 40)
        self.assertIsNone(report["physicalAttemptCount"])
        bad = profile_trajectory(trajectory, raw_session, scope, raw + b"not-json\n")["liveProfile"]
        self.assertFalse(bad["nativeCounterReconciliation"])
        self.assertEqual(bad["invalidEvents"], 1)


class D2ReviewTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.native = self.trial("native", False)
        self.cbm = self.trial("cbm", True)
        self.bundle = self.root / "bundle"
        self.packet = prepare(self.native, self.cbm, self.bundle)
        self.review_path = self.root / "review.json"
        self.out = self.root / "report.json"
        self.review = {
            "schemaVersion": 1,
            "packetSha256": sha((self.bundle / "review-packet.json").read_bytes()),
            "reviewer": "synthetic fixture reviewer",
            "items": [{
                "id": item["id"], "grade": "partial", "reason": "Incomplete citations",
                "findings": {criterion["id"]: {"verdict": "incomplete", "reason": "Fixture omission"}
                             for criterion in self.packet["criteria"]},
                "additionalIncorrectClaims": [],
            } for item in self.packet["items"]],
        }

    def trial(self, name, cbm):
        path = self.root / name
        (path / "agent").mkdir(parents=True)
        result = {"task_id": {"path": "/work/tasks/D2/r1"}, "exception_info": None,
                  "reward_valid": True, "verifier_result": {"rewards": {"artifact_integrity": 1}},
                  "config": {"task": {"path": "/work/tasks/D2/r1"},
                             "environment": {"type": "kubernetes", "kwargs": {
                                 "namespace": "ace-harbor-cbm-medium-fixture",
                                 "pod_labels": {"ace-harbor-run": "ace-harbor-cbm-medium-fixture"}}},
                             "trial_name": name, "trials_dir": "/output/" + name, "job_id": name,
                             "agent": {"model_name": "openai-codex/gpt-6-luna",
                                       "kwargs": {"version": "v0.22.4", "reasoning_effort": "medium",
                                                  "cbm_native": {"enabled": cbm}}}}}
        answer = "A fixture answer " + ("two" if cbm else "one")
        (path / "result.json").write_bytes(encode(result))
        (path / "agent/trajectory.json").write_bytes(encode({
            "schema_version": "ATIF-v1.2", "steps": [{"source": "agent", "message": answer}]}))
        (path / "agent/hermes-session.jsonl").write_bytes(encode({
            "messages": [{"role": "assistant", "content": answer}]}))
        return path

    def grade(self):
        self.review_path.write_bytes(encode(self.review))
        return adjudicate(self.bundle, self.review_path, self.out)

    def test_blind_packet_and_manual_quality(self):
        self.assertEqual(len(self.packet["items"]), 2)
        for item in self.packet["items"]:
            self.assertEqual(set(item), {"id", "answer", "answerSha256"})
        result = self.grade()
        self.assertEqual({r["arm"]: r["grade"] for r in result["results"]},
                         {"native": "partial", "cbm": "partial"})
        self.assertFalse(result["independenceVerified"])
        self.assertFalse(result["fiveXClaimAllowed"])

    def test_mixed_tool_search_modes_rejected(self):
        path = self.cbm / "result.json"
        result = json.loads(path.read_bytes())
        result["config"]["agent"]["kwargs"]["tool_search_mode"] = "eager-core-manifest"
        path.write_bytes(encode(result))
        with self.assertRaisesRegex(ValueError, "runtime settings mismatch"):
            prepare(self.native, self.cbm, self.root / "mixed")

    def test_all_current_driver_modes_prepare_and_adjudicate(self):
        for mode in ("off", "eager-core-manifest", "selective-cbm", "cbm-primary", "graph-primary", "bounded-primary"):
            with self.subTest(mode=mode):
                for trial in (self.native, self.cbm):
                    path = trial / "result.json"
                    result = json.loads(path.read_bytes())
                    result["config"]["agent"]["kwargs"]["tool_search_mode"] = mode
                    path.write_bytes(encode(result))
                self.bundle = self.root / ("matched-" + mode)
                self.out = self.root / ("report-" + mode + ".json")
                packet = prepare(self.native, self.cbm, self.bundle)
                self.review["packetSha256"] = sha((self.bundle / "review-packet.json").read_bytes())
                for item, new in zip(self.review["items"], packet["items"]):
                    item["id"] = new["id"]
                report = self.grade()
                self.assertEqual(report["toolSearchMode"], mode)
                self.assertFalse(report["independenceVerified"])
                self.assertFalse(report["fiveXClaimAllowed"])

    def test_unknown_tool_search_mode_rejected(self):
        for trial in (self.native, self.cbm):
            path = trial / "result.json"
            result = json.loads(path.read_bytes())
            result["config"]["agent"]["kwargs"]["tool_search_mode"] = "unknown"
            path.write_bytes(encode(result))
        with self.assertRaisesRegex(ValueError, "TOOL_SEARCH_MODE_INVALID"):
            prepare(self.native, self.cbm, self.root / "unknown")

    def test_different_cohort_environment_rejected(self):
        path = self.cbm / "result.json"
        result = json.loads(path.read_bytes())
        env = result["config"]["environment"]["kwargs"]
        env["namespace"] = env["pod_labels"]["ace-harbor-run"] = "ace-harbor-cbm-medium-other"
        path.write_bytes(encode(result))
        with self.assertRaisesRegex(ValueError, "runtime settings mismatch"):
            prepare(self.native, self.cbm, self.root / "different-cohort")

    def test_missing_cohort_namespace_rejected(self):
        for trial in (self.native, self.cbm):
            path = trial / "result.json"
            result = json.loads(path.read_bytes())
            del result["config"]["environment"]["kwargs"]["namespace"]
            path.write_bytes(encode(result))
        with self.assertRaisesRegex(ValueError, "Unexpected D2 trial identity"):
            prepare(self.native, self.cbm, self.root / "missing-cohort")

    def test_task_config_must_match_task_identity(self):
        path = self.cbm / "result.json"
        result = json.loads(path.read_bytes())
        result["config"]["task"]["path"] = "/work/tasks/D2/r2"
        path.write_bytes(encode(result))
        with self.assertRaisesRegex(ValueError, "Unexpected D2 trial identity"):
            prepare(self.native, self.cbm, self.root / "different-task")

    def test_different_extra_instructions_rejected(self):
        path = self.cbm / "result.json"
        result = json.loads(path.read_bytes())
        result["config"]["extra_instructions"] = "Different question"
        path.write_bytes(encode(result))
        with self.assertRaisesRegex(ValueError, "runtime settings mismatch"):
            prepare(self.native, self.cbm, self.root / "different-instructions")

    def test_matched_mode_reports_usage_but_partial_is_not_accepted(self):
        for trial, tokens in ((self.native, 200), (self.cbm, 90)):
            path = trial / "result.json"
            result = json.loads(path.read_bytes())
            result["config"]["agent"]["kwargs"]["tool_search_mode"] = "eager-core-manifest"
            result["agent_result"] = {"n_input_tokens": tokens, "n_output_tokens": 10}
            path.write_bytes(encode(result))
        self.bundle = self.root / "matched"
        packet = prepare(self.native, self.cbm, self.bundle)
        self.review["packetSha256"] = sha((self.bundle / "review-packet.json").read_bytes())
        for item, new in zip(self.review["items"], packet["items"]):
            item["id"] = new["id"]
        report = self.grade()
        self.assertEqual(report["toolSearchMode"], "eager-core-manifest")
        # No persisted lineage file: these are tip counters only. A complete
        # task-level token ratio must NOT be accepted, even when both answers
        # later receive a passing grade.
        self.assertIsNone(report["pairedReportedUsage"])
        usage = report["pairedTipUsage"]
        self.assertEqual(usage["nativeTotalTokens"], 210)
        self.assertEqual(usage["cbmTotalTokens"], 100)
        self.assertAlmostEqual(usage["diagnosticNativeOverCbm"], 2.1)
        self.assertIsNone(usage["acceptedTaskRatio"])
        self.assertFalse(report["fiveXClaimAllowed"])

    def test_passing_grade_never_promotes_tip_only_usage(self):
        for trial, tokens in ((self.native, 200), (self.cbm, 90)):
            path = trial / "result.json"
            result = json.loads(path.read_bytes())
            result["agent_result"] = {"n_input_tokens": tokens, "n_output_tokens": 10}
            path.write_bytes(encode(result))
        self.bundle = self.root / "all-pass-unscoped"
        packet = prepare(self.native, self.cbm, self.bundle)
        self.review["packetSha256"] = sha((self.bundle / "review-packet.json").read_bytes())
        for item, new in zip(self.review["items"], packet["items"]):
            item["id"] = new["id"]
            item["grade"] = "pass"
            item["reason"] = "Synthetic reviewer accepts the fixture"
            for finding in item["findings"].values():
                finding.update(verdict="supported", reason="Synthetic fixture",
                               quote="A fixture")
        report = self.grade()
        self.assertTrue(all(entry["grade"] == "pass" for entry in report["results"]))
        self.assertIsNone(report["pairedReportedUsage"])
        self.assertEqual(report["pairedTipUsage"]["nativeTotalTokens"], 210)
        self.assertIsNone(report["pairedTipUsage"]["acceptedTaskRatio"])
        self.assertFalse(report["fiveXClaimAllowed"])

    def test_accepted_token_ratio_requires_verified_native_lineage(self):
        for trial, tokens in ((self.native, 200), (self.cbm, 90)):
            result_path = trial / "result.json"
            result = json.loads(result_path.read_bytes())
            result["agent_result"] = {"n_input_tokens": tokens, "n_output_tokens": 10}
            result_path.write_bytes(encode(result))
            session_path = trial / "agent/hermes-session.jsonl"
            session = json.loads(session_path.read_bytes())
            session.update(id="test-session-" + trial.name,
                           input_tokens=tokens, output_tokens=10,
                           cache_read_tokens=0, cache_write_tokens=0,
                           reasoning_tokens=0, api_call_count=2)
            session_raw = encode(session)
            session_path.write_bytes(session_raw)
            identity = sha(session["id"].encode())
            scope = {
                "schemaVersion": 1, "scope": "native-persisted-session-tree",
                "sessionSha256": sha(session_raw),
                "rootSessionIdSha256": identity, "tipSessionIdSha256": identity,
                "segments": [{"idSha256": identity, "kind": "primary",
                              "input_tokens": tokens, "output_tokens": 10,
                              "cache_read_tokens": 0, "cache_write_tokens": 0,
                              "reasoning_tokens": 0, "api_call_count": 2}],
                "auxiliaryByTask": {},
            }
            (trial / "agent/hermes-main-usage.json").write_bytes(encode(scope))
        self.bundle = self.root / "scoped"
        packet = prepare(self.native, self.cbm, self.bundle)
        self.review["packetSha256"] = sha((self.bundle / "review-packet.json").read_bytes())
        for item, new in zip(self.review["items"], packet["items"]):
            item["id"] = new["id"]
        report = self.grade()
        usage = report["pairedReportedUsage"]
        self.assertEqual(usage["nativeTotalTokens"], 210)
        self.assertEqual(usage["cbmTotalTokens"], 100)
        self.assertAlmostEqual(usage["diagnosticNativeOverCbm"], 2.1)
        self.assertEqual(len(usage["nativeUsageScopeSha256"]), 64)
        self.assertFalse(usage["bothPass"])
        self.assertIsNone(usage["acceptedTaskRatio"])

    def test_forged_lineage_never_accepted_as_token_savings(self):
        for trial, tokens in ((self.native, 200), (self.cbm, 90)):
            path = trial / "result.json"
            result = json.loads(path.read_bytes())
            result["agent_result"] = {"n_input_tokens": tokens, "n_output_tokens": 10}
            path.write_bytes(encode(result))
        # A file claiming a native scope but with no binding to the exported
        # session cannot justify a complete-task ratio.
        (self.native / "agent/hermes-main-usage.json").write_bytes(encode({
            "schemaVersion": 1, "scope": "native-persisted-session-tree",
            "sessionSha256": "0" * 64, "segments": [],
        }))
        self.bundle = self.root / "untrusted-scope"
        packet = prepare(self.native, self.cbm, self.bundle)
        self.review["packetSha256"] = sha((self.bundle / "review-packet.json").read_bytes())
        for item, new in zip(self.review["items"], packet["items"]):
            item["id"] = new["id"]
        report = self.grade()
        self.assertIsNone(report["pairedReportedUsage"])
        self.assertIsNone(report["pairedTipUsage"]["acceptedTaskRatio"])

    def test_pass_requires_all_supported(self):
        self.review["items"][0]["grade"] = "pass"
        with self.assertRaisesRegex(ValueError, "PASS requires"):
            self.grade()

    def test_missing_criterion_rejected(self):
        self.review["items"][0]["findings"].pop(next(iter(self.review["items"][0]["findings"])))
        with self.assertRaisesRegex(ValueError, "Every source-oracle criterion"):
            self.grade()

    def test_fabricated_quote_rejected(self):
        finding = next(iter(self.review["items"][0]["findings"].values()))
        finding.update(verdict="supported", quote="not in the answer")
        with self.assertRaisesRegex(ValueError, "exact answer text"):
            self.grade()

    def test_changed_packet_rejected(self):
        path = self.bundle / "review-packet.json"
        path.write_bytes(path.read_bytes() + b"\n")
        with self.assertRaisesRegex(ValueError, "frozen packet"):
            self.grade()

    def test_changed_answer_binding_rejected(self):
        path = self.bundle / "private-binding.json"
        binding = json.loads(path.read_bytes())
        binding["bindings"][self.packet["items"][0]["id"]]["answerSha256"] = "0" * 64
        path.write_bytes(encode(binding))
        with self.assertRaisesRegex(ValueError, "Answer digest mismatch"):
            self.grade()


if __name__ == "__main__":
    unittest.main()
