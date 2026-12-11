"""Offline native SessionDB oracle for parent, child and compression usage."""
import copy
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from hermes_state import SessionDB
from scripts.harbor_native_usage import collect_native_usage, validate_native_usage


class NativeUsageTest(unittest.TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.db = SessionDB(db_path=Path(self.temp.name) / "state.db")
        self.addCleanup(self.db.close)
        self.add("p", 10)
        self.add("d", 20, "p", {"_delegate_from": "p"}, "subagent")
        self.db.end_session("d", "compression")
        self.add("d2", 30, "d", {}, "subagent")
        self.add("nested", 40, "d2", {"_delegate_from": "d2"}, "subagent")
        self.db.end_session("nested", "agent_close")
        self.db.end_session("d2", "agent_close")
        self.add("branch", 900, "p", {"_branched_from": "p"})
        self.add("reset", 800, "p", {"_reset_from": "p"})
        self.db.record_auxiliary_usage("p", "compression", input_tokens=5)
        self.db.record_auxiliary_usage("d2", "compression", input_tokens=700)
        self.db.end_session("p", "compression")
        self.add("p2", 50, "p")
        self.add("other", 600)

    def add(self, sid, n, parent=None, config=None, source="cli"):
        self.db.create_session(sid, source, model="fixture",
                               parent_session_id=parent, model_config=config)
        self.db.update_token_counts(sid, model="fixture", input_tokens=n,
                                    output_tokens=n//10, cache_read_tokens=2,
                                    cache_write_tokens=1, reasoning_tokens=1, api_call_count=1)

    def raw(self, sid="p2"):
        return (json.dumps(self.db.export_session(sid))+"\n").encode()

    def test_exact_native_scope(self):
        raw = self.raw()
        report = collect_native_usage(self.db, raw)
        totals = validate_native_usage(raw, report)
        self.assertEqual(len(report["segments"]), 5)
        self.assertEqual(totals, {"input_tokens":150, "output_tokens":15,
                                "cache_read_tokens":10, "cache_write_tokens":5,
                                "reasoning_tokens":5, "api_call_count":5})
        self.assertEqual(sum(r["kind"]=="delegate" for r in report["segments"]),3)
        self.assertEqual(json.loads(raw)["input_tokens"],50)
        self.assertEqual(report["auxiliaryByTask"]["compression"]["input_tokens"],705)
        self.assertEqual(report["auxiliaryByTask"]["compression"]["api_calls"],2)

    def test_still_running_delegate_is_unknown(self):
        self.add("running", 90, "p2", {"_delegate_from":"p2"}, "subagent")
        with self.assertRaisesRegex(ValueError, "still active"):
            collect_native_usage(self.db, self.raw())

    def test_unmarked_delegate_is_unknown(self):
        self.add("unmarked", 90, "p2", {}, "subagent")
        self.db.end_session("unmarked", "agent_close")
        with self.assertRaisesRegex(ValueError, "ownership unavailable"):
            collect_native_usage(self.db, self.raw())

    def test_unselected_compression_sibling_is_unknown(self):
        self.add("ambiguous", 90, "p")
        self.db.end_session("ambiguous", "agent_close")
        with self.assertRaisesRegex(ValueError, "Unselected native compression continuation"):
            collect_native_usage(self.db, self.raw())

    def test_integrity(self):
        raw = self.raw()
        report = collect_native_usage(self.db, raw)
        for modify in (
            lambda x: x.update(sessionSha256="0"*64),
            lambda x: x["segments"].append(copy.deepcopy(x["segments"][0])),
            lambda x: x["segments"][1].update(input_tokens=1),
            lambda x: x["segments"][0].update(output_tokens=True),
        ):
            bad = copy.deepcopy(report)
            modify(bad)
            with self.assertRaises(ValueError):
                validate_native_usage(raw,bad)


if __name__ == "__main__":
    unittest.main()
