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
