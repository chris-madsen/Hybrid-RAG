#!/usr/bin/env python3
"""Deterministic CBM-first hook transition tests, no model or fake security proof."""
import importlib.util
import json
from pathlib import Path
import unittest
from concurrent.futures import ThreadPoolExecutor

path = Path(__file__).resolve().parents[1] / "integrations/hermes/ace-workspace-routing/cbm_policy.py"
spec = importlib.util.spec_from_file_location("ace_cbm_policy_test", path)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
PREFIX = "mcp__codebase_memory_mcp__"
SEARCH = PREFIX + "search_graph"
BROAD = {"target": "files", "pattern": "*.py", "path": "."}
NATIVE = {"project": "p-left", "name_pattern": "fixture"}
OK = json.dumps({"result": json.dumps({"total": 0, "returned": 0, "has_more": False, "rows": []})})


class PolicyTest(unittest.TestCase):
    def setUp(self):
        self.events = []
        self.down = False
        self.policy = module.CbmFirstPolicy("control", self.events.append, lambda *_: self.down)
        self.policy.open_turn("s-left", "t-left", "turn-1", "p-left", "/left")
        self.policy.open_turn("s-right", "t-right", "turn-1", "p-right", "/right")

    def ids(self, call="call", side="left", turn="turn-1", api="api-default"):
        return dict(session_id="s-" + side, task_id="t-" + side,
                    turn_id=turn, tool_call_id=call, api_request_id=api)

    def blocked(self, side="left", turn="turn-1"):
        response = self.policy.before("search_files", BROAD, **self.ids(f"broad-{len(self.events)}", side, turn))
        return isinstance(response, dict) and response.get("action") == "block"

    def start(self, call="native", args=NATIVE):
        return self.policy.before(SEARCH, args, **self.ids(call))

    def finish(self, call="native", args=NATIVE, result=OK, status="ok"):
        self.policy.after(SEARCH, args, result, status, **self.ids(call))

    def test_scoped_attempt_and_status_are_distinct(self):
        self.assertTrue(self.blocked())
        self.policy.before(PREFIX + "index_status", {"project": "p-left"}, **self.ids("status"))
        self.policy.after(PREFIX + "index_status", {"project": "p-left"}, OK, "ok", **self.ids("status"))
        self.assertNotIn("native_attempt", [x["outcome"] for x in self.events])
        self.assertIsNone(self.start())
        self.finish()
        self.assertFalse(self.blocked())
        self.assertTrue(self.blocked("right"))

    def test_foreign_modified_skipped_and_reused_call(self):
        self.assertEqual(self.start(args={**NATIVE, "project": "p-right"})["action"], "block")
        self.finish("skipped")
        self.start("changed")
        self.finish("changed", {**NATIVE, "name_pattern": "changed"})
        self.start("reuse")
        self.start("reuse")
        self.start("reuse")
        self.finish("reuse")
        self.assertTrue(self.blocked())

    def test_confirmed_foreign_refusal_is_complete_but_not_discovery(self):
        for tool, status, changed, expected in (
            (SEARCH, "blocked", False, True),
            (PREFIX + "index_status", "blocked", False, True),
            (SEARCH, "ok", False, False),
            (SEARCH, "cancelled", False, False),
            (SEARCH, "blocked", True, False),
            (SEARCH, None, False, False),
        ):
            with self.subTest(tool=tool, status=status, changed=changed):
                events = []
                policy = module.CbmFirstPolicy("control", events.append, lambda *_: False)
                policy.open_turn("s-left", "t-left", "turn-1", "p-left", "/left")
                args = {**NATIVE, "project": "p-right"}
                self.assertEqual(policy.before(tool, args, **self.ids("native"))["action"], "block")
                if status is not None:
                    policy.after(tool, {**args, "project": "other"} if changed else args,
                                 '{"error":"bound project"}', status, **self.ids("native"))
                summary = policy.close_turn("s-left", "t-left", "turn-1")
                self.assertEqual(summary["observation_complete"], expected)
                self.assertFalse(summary["native_attempt_observed"])
                self.assertEqual("foreign_project_blocked" in [event["outcome"] for event in events], expected)

    def test_redirect_refusal_requires_matching_terminal_hook(self):
        for status, tool, changes, api, expected in (
            ("blocked", "search_files", {}, "api-default", True),
            ("ok", "search_files", {}, "api-default", False),
            ("cancelled", "search_files", {}, "api-default", False),
            ("blocked", "read_file", {}, "api-default", False),
            ("blocked", "search_files", {"pattern": "*.ts"}, "api-default", False),
            ("blocked", "search_files", {}, "api-other", False),
            (None, "search_files", {}, "api-default", False),
        ):
            with self.subTest(status=status, tool=tool, changes=changes, api=api):
                events = []
                policy = module.CbmFirstPolicy("control", events.append, lambda *_: False)
                policy.open_turn("s-left", "t-left", "turn-1", "p-left", "/left")
                self.assertEqual(policy.before("search_files", BROAD, **self.ids("broad"))["action"], "block")
                if status is not None:
                    policy.after(tool, {**BROAD, **changes}, '{"error":"redirect"}',
                                 status, **self.ids("broad", api=api))
                summary = policy.close_turn("s-left", "t-left", "turn-1")
                self.assertEqual(summary["observation_complete"], expected)
                self.assertEqual(summary["pending_calls"], int(status is None))
                self.assertTrue(summary["redirected"])
                self.assertFalse(summary["native_attempt_observed"])
                self.assertEqual("redirect_blocked" in [event["outcome"] for event in events], expected)

    def test_outage_and_unknown_errors(self):
        self.start("error")
        self.finish("error", result='{"error":"unavailable"}', status="error")
        self.assertTrue(self.blocked())
        self.down = True
        self.start("offline")
        self.finish("offline", result='{"error":"transport unavailable"}', status="error")
        self.assertFalse(self.blocked())
        self.assertIn("fallback_technical_unavailable", [x["outcome"] for x in self.events])

    def test_cancel_reset_and_parallel(self):
        self.start("cancel")
        self.policy.close_turn("s-left", "t-left", "turn-1")
        self.finish("cancel")
        self.policy.open_turn("s-left", "t-left", "turn-2", "p-left", "/left")
        self.assertTrue(self.blocked(turn="turn-2"))
        self.assertIsNone(self.policy.before("search_files", BROAD, **self.ids(turn="unknown")))
        self.policy.open_turn("s-left", "t-left", "turn-3", "p-left", "/left")
        with ThreadPoolExecutor(max_workers=2) as pool:
            list(pool.map(lambda call: self.policy.before(SEARCH, NATIVE, **self.ids(call, turn="turn-3")), ("a", "b")))
            list(pool.map(lambda call: self.policy.after(SEARCH, NATIVE, OK, "ok", **self.ids(call, turn="turn-3")), ("b", "a")))
        self.assertFalse(self.blocked(turn="turn-3"))
        self.assertFalse(self.blocked(turn="turn-2"))
        self.assertEqual(self.events[-1]["outcome"], "fallback_unqualified_after_redirect")

    def test_observe_and_no_shell_parser(self):
        policy = module.CbmFirstPolicy("observe", self.events.append, lambda *_: False)
        policy.open_turn("s-left", "t-left", "turn-1", "p-left", "/left")
        self.assertIsNone(policy.before("search_files", BROAD, **self.ids()))
        self.assertIn("would_block", [x["outcome"] for x in self.events])
        for tool, args in (
            ("search_files", {"pattern": "literal", "target": "content"}),
            ("search_files", {"pattern": "*.yaml", "target": "files"}),
            ("read_file", {"path": "fixture.py"}),
            ("write_file", {"path": "fixture.py", "content": "pass"}),
            ("terminal", {"command": "pytest"}),
            ("execute_code", {"code": "pass"}),
        ):
            self.assertIsNone(self.policy.before(tool, args, **self.ids(tool)))
        self.assertIn("uncontrolled_surface", [x["outcome"] for x in self.events])
        self.assertTrue(self.blocked())

    def test_outage_without_call_and_bounded_redirect(self):
        self.down = True
        self.assertFalse(self.blocked())
        self.assertIn("fallback_technical_unavailable", [x["outcome"] for x in self.events])
        self.down = False
        self.assertTrue(self.blocked("right"))
        self.assertIsNone(self.policy.before("search_files", BROAD, **self.ids("retry", "right")))
        self.assertIn("fallback_unqualified_after_redirect", [x["outcome"] for x in self.events])

    def test_arbitrary_text_and_error_envelopes_do_not_earn_credit(self):
        for i, payload in enumerate((
            {"result": "not a native result"},
            {"result": "{}"},
            {"result": '{"total":"0","returned":false,"has_more":null}'},
            {"result": "total: unknown\nreturned: 0\nhas_more: false\n"},
            {"result": '{"error":"failed"}'},
            {"result": '{"total":0,"returned":0,"has_more":false}', "isError": True},
            {"result": "total: 0\nreturned: 0\nhas_more: false\n", "structuredContent": {"error": "failed"}},
        )):
            call = f"invalid-{i}"
            self.start(call)
            self.finish(call, result=json.dumps(payload))
        self.assertNotIn("native_attempt", [x["outcome"] for x in self.events])
        self.assertTrue(self.blocked())

    def test_native_tree_and_request_identity(self):
        self.policy.before(SEARCH, NATIVE, **self.ids("first", api="api-1"))
        self.policy.after(SEARCH, NATIVE, OK, "ok", **self.ids("first", api="api-2"))
        self.assertNotIn("native_attempt", [x["outcome"] for x in self.events])
        self.policy.before(SEARCH, NATIVE, **self.ids("second", api="api-3"))
        self.policy.after(SEARCH, NATIVE, json.dumps({"result":
            "total: 0\nreturned: 0\nhas_more: false\n"}), "ok",
            **self.ids("second", api="api-3"))
        self.assertIn("native_attempt", [x["outcome"] for x in self.events])
        self.assertFalse(self.blocked())

    def test_search_graph_selectors_follow_pinned_argument_types(self):
        for selector in (
            {"name_pattern": "fixture"}, {"query": "fixture"},
            {"semantic_query": ["fixture", "caller"]}, {"kind": "Deployment"},
            {"namespace": "default"}, {"exclude_entry_points": True},
            {"max_degree": 0}, {"min_degree": 0},
        ):
            with self.subTest(selector=selector):
                self.assertTrue(module._native_discovery(SEARCH, {**selector, "project": "p-left"}))
        for selector in (
            {}, {"limit": 1}, {"name_pattern": 12}, {"query": "  "},
            {"semantic_query": []}, {"semantic_query": "fixture"},
            {"semantic_query": ["fixture", 7]}, {"semantic_query": [" "]},
            {"exclude_entry_points": False}, {"exclude_entry_points": "true"},
            {"max_degree": None}, {"max_degree": False}, {"max_degree": -1},
            {"min_degree": "0"}, {"min_degree": 1.5},
        ):
            with self.subTest(selector=selector):
                self.assertFalse(module._native_discovery(SEARCH, {**selector, "project": "p-left"}))

    def test_nonqualifying_selector_does_not_earn_fallback_credit(self):
        for selector in ({"max_degree": None}, {"name_pattern": 12}, {"query": "  "}):
            with self.subTest(selector=selector):
                events = []
                policy = module.CbmFirstPolicy("control", events.append, lambda *_: False)
                policy.open_turn("s-left", "t-left", "turn-1", "p-left", "/left")
                args = {**selector, "project": "p-left"}
                self.assertIsNone(policy.before(SEARCH, args, **self.ids("native")))
                policy.after(SEARCH, args, OK, "ok", **self.ids("native"))
                response = policy.before("search_files", BROAD, **self.ids("broad"))
                self.assertEqual(response["action"], "block")
                self.assertFalse(any(event["outcome"] == "native_attempt" for event in events))

    def test_non_entry_point_selector_earns_native_attempt(self):
        args = {"project": "p-left", "exclude_entry_points": True}
        self.start(args=args)
        self.finish(args=args)
        self.assertFalse(self.blocked())
        self.assertEqual(self.events[-1]["outcome"], "fallback_native_attempt")

    def test_text_selector_requires_nonblank_string(self):
        for name, key in (("search_code", "pattern"), ("query_graph", "query"),
                          ("trace_path", "function_name")):
            tool = PREFIX + name
            self.assertTrue(module._native_discovery(tool, {key: "fixture"}))
            for invalid in ("", " ", True, 12, ["fixture"]):
                with self.subTest(tool=name, value=invalid):
                    self.assertFalse(module._native_discovery(tool, {key: invalid}))
        self.assertTrue(module._native_discovery(PREFIX + "get_architecture", {"project": "p-left"}))

    def test_pinned_search_code_result_modes_and_budget_floor(self):
        # CBM v0.12.1 native renderer:14713-14720, 14801-14857,
        # 14927-14935 and 15117-15168. These are minimal header
        # fixtures, not a claim that the native provider ran.
        tool = PREFIX + "search_code"
        args = {"project": "p-left", "pattern": "fixture"}
        summary = {"total_results": 2, "raw_match_count": 0,
                   "result_offset": 0, "results_returned": 1, "has_more": True}
        for payload in (
            {**summary, "cols": ["qn"], "rows": [["fixture"]]},
            {**summary, "files": ["fixture.py"]},
            "results: 1  (cols: qn)\n  fixture\ntotal_results: 2\n"
            "raw_match_count: 0\nresult_offset: 0\nresults_returned: 1\nhas_more: true\n",
            {**summary, "results_returned": 0, "truncated": True,
             "truncation_reason": "output_budget"},
            "total_results: 2\nraw_match_count: 0\nresult_offset: 0\n"
            "results_returned: 0\nhas_more: true\ntruncated: true\n",
            {**summary, "total_results": 0, "results_returned": 0,
             "has_more": False, "cols": [], "rows": []},
        ):
            with self.subTest(payload=payload):
                events = []
                policy = module.CbmFirstPolicy("control", events.append, lambda *_: False)
                policy.open_turn("s-left", "t-left", "turn-1", "p-left", "/left")
                policy.before(tool, args, **self.ids("native"))
                policy.after(tool, args, json.dumps({"result": payload}), "ok", **self.ids("native"))
                self.assertIsNone(policy.before("search_files", BROAD, **self.ids("broad")))
                self.assertEqual(events[-1]["outcome"], "fallback_native_attempt")
        for payload in (
            {"results": [], "has_more": "no"},
            {**summary, "results_returned": False},
            {**summary, "raw_match_count": -1},
            "results: 1  (cols: qn)\nhas_more: true\n",
        ):
            self.assertFalse(module._successful_payload(tool, {"result": payload}))

    def test_pinned_query_graph_result_headers(self):
        tool = PREFIX + "query_graph"
        good = {"columns": ["name"], "rows": [["fixture"]],
                "returned": 1, "total": 1, "has_more": False}
        for payload in (
            good,
            "rows: 1  (cols: name)\n  fixture\nreturned: 1\ntotal: 1\nhas_more: false\n",
            "rows: 0\ncolumns_omitted: true\nreturned: 0\ntotal: 1\nhas_more: true\n",
            {"columns": [], "rows": [], "columns_omitted": True,
             "returned": 0, "total": 1, "has_more": True},
        ):
            self.assertTrue(module._successful_payload(tool, {"result": payload}))
        for payload in (
            {"rows": None, "total": 1},
            {**good, "rows": None},
            {**good, "returned": False},
            "rows: garbage\ntotal: 1\nhas_more: false\n",
        ):
            self.assertFalse(module._successful_payload(tool, {"result": payload}))

    def test_native_system_structure_ready_and_pending_are_distinct(self):
        # Pinned CBM emits an asynchronous JSON envelope and a nested static
        # projection, not the ordinary architecture counters. No new polling,
        # projection or formatter is implemented by this policy.
        tool = PREFIX + "get_architecture"
        args = {"project": "p-left", "aspects": ["system_structure"]}
        projection = {"schema_version": 1, "kind": "static_projection",
                      "project": "p-left", "status": "ready", "complete": True,
                      "totals": {"nodes": 7, "edges": 3}}
        ready = {"status": "ready", "generation": "native-generation", "result": projection}
        for payload, expected in (
            ({"status": "pending", "generation": "native-generation", "retry_after_ms": 100}, False),
            ({"status": "failed", "generation": "native-generation", "error": "index changed"}, False),
            ({**ready, "generation": ""}, False),
            ({**ready, "result": {**projection, "project": "p-right"}}, False),
            ({**ready, "result": {**projection, "schema_version": True}}, False),
            ({**ready, "result": {**projection, "complete": None}}, False),
            ({**ready, "result": {**projection, "totals": {"nodes": False, "edges": 3}}}, False),
            ({"project": "p-left", "total_nodes": 7, "total_edges": 3}, False),
            (ready, True),
            ({**ready, "result": {**projection, "status": "limited", "complete": False}}, True),
        ):
            with self.subTest(payload=payload):
                events = []
                policy = module.CbmFirstPolicy("control", events.append, lambda *_: False)
                policy.open_turn("s-left", "t-left", "turn-1", "p-left", "/left")
                policy.before(tool, args, **self.ids("native"))
                policy.after(tool, args, json.dumps({"result": json.dumps(payload)}),
                             "ok", **self.ids("native"))
                summary = policy.close_turn("s-left", "t-left", "turn-1")
                self.assertEqual(summary["native_attempt_observed"], expected)
                self.assertTrue(summary["observation_complete"])
        self.assertFalse(module._successful_payload(tool, {"result": ready}, {"project": "p-left"}))

    def test_ambiguous_broad_identity_never_claims_complete_observation(self):
        self.assertIsNone(self.policy.before("search_files", BROAD, **self.ids("no-api", api="")))
        summary = self.policy.close_turn("s-left", "t-left", "turn-1")
        self.assertFalse(summary["observation_complete"])
        self.assertFalse(summary["redirected"])

    def test_repeated_non_native_call_marks_observation_incomplete(self):
        self.policy.before("read_file", {"path": "fixture.py"}, **self.ids("reuse"))
        self.policy.before("read_file", {"path": "fixture.py"}, **self.ids("reuse"))
        summary = self.policy.close_turn("s-left", "t-left", "turn-1")
        self.assertFalse(summary["observation_complete"])

    def test_outage_observer_error_is_not_credit(self):
        def broken(*_):
            raise RuntimeError("private diagnostic")
        policy = module.CbmFirstPolicy("control", self.events.append, broken)
        policy.open_turn("s-left", "t-left", "turn-1", "p-left", "/left")
        self.assertEqual(policy.before("search_files", BROAD, **self.ids("first"))["action"], "block")
        self.assertIsNone(policy.before("search_files", BROAD, **self.ids("second")))
        self.assertNotIn("private diagnostic", json.dumps(self.events))
        self.assertNotIn("technical_unavailable", [x["outcome"] for x in self.events])

    def test_outage_recovery_requires_fresh_observation(self):
        self.down = True
        self.assertFalse(self.blocked())
        self.down = False
        self.assertTrue(self.blocked())
        self.assertFalse(self.blocked())
        self.assertEqual(self.events[-1]["outcome"], "fallback_unqualified_after_redirect")

    def test_missing_request_identity_and_cross_tool_reuse(self):
        self.policy.before(SEARCH, NATIVE, **self.ids("missing", api=""))
        self.policy.after(SEARCH, NATIVE, OK, "ok", **self.ids("missing", api=""))
        self.start("reused")
        self.policy.before("read_file", {"path": "fixture.py"}, **self.ids("reused"))
        self.finish("reused")
        self.assertTrue(self.blocked())

    def test_observer_failure_and_inflight_close_are_explicit(self):
        def broken(_):
            raise RuntimeError("private diagnostic")
        policy = module.CbmFirstPolicy("control", broken, lambda *_: False)
        policy.open_turn("s-left", "t-left", "turn-1", "p-left", "/left")
        self.assertEqual(policy.before("search_files", BROAD, **self.ids("broad"))["action"], "block")
        policy.after("search_files", BROAD, '{"error":"redirect"}', "blocked", **self.ids("broad"))
        policy.before(SEARCH, NATIVE, **self.ids("pending"))
        summary = policy.close_turn("s-left", "t-left", "turn-1")
        self.assertEqual(summary, {"observation_complete": False, "pending_calls": 1,
                                   "native_attempt_observed": False, "redirected": True})
        self.assertIsNone(policy.close_turn("s-left", "t-left", "turn-1"))

    def test_cancelled_and_blocked_outcomes_do_not_earn_credit(self):
        for status in ("cancelled", "blocked", None):
            call = str(status)
            self.start(call)
            self.finish(call, status=status)
        self.assertTrue(self.blocked())

    def test_outage_observer_binds_full_turn_not_just_project(self):
        observations = []
        def down(*identity):
            observations.append(identity)
            return identity[0] == "s-left"
        policy = module.CbmFirstPolicy("control", self.events.append, down)
        policy.open_turn("s-left", "t-left", "turn-1", "same-name", "/left")
        policy.open_turn("s-right", "t-right", "turn-1", "same-name", "/right")
        self.assertIsNone(policy.before("search_files", BROAD, **self.ids("a")))
        self.assertEqual(policy.before("search_files", BROAD, **self.ids("b", "right"))["action"], "block")
        self.assertEqual(observations, [
            ("s-left", "t-left", "turn-1", "same-name"),
            ("s-right", "t-right", "turn-1", "same-name")])
        self.assertEqual(self.events[-1]["api_request_id"], "api-default")

    def test_mismatched_post_marks_local_observation_incomplete(self):
        self.start("changed")
        self.finish("changed", {**NATIVE, "name_pattern": "changed"})
        summary = self.policy.close_turn("s-left", "t-left", "turn-1")
        self.assertFalse(summary["observation_complete"])
        self.assertFalse(summary["native_attempt_observed"])
        self.assertEqual(summary["pending_calls"], 0)

    def test_successful_observation_and_no_payload_retention(self):
        self.start(args={**NATIVE, "name_pattern": "private-symbol"})
        self.finish(args={**NATIVE, "name_pattern": "private-symbol"})
        summary = self.policy.close_turn("s-left", "t-left", "turn-1")
        self.assertTrue(summary["observation_complete"])
        self.assertTrue(summary["native_attempt_observed"])
        self.assertNotIn("private-symbol", json.dumps(self.events))
        self.assertNotIn("private-symbol", json.dumps(summary))
        self.assertNotIn("p-left", json.dumps(self.events))


if __name__ == "__main__":
    unittest.main()
