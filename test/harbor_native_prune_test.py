"""Offline regression against the real pinned Hermes compressor; no provider calls."""
import json
import unittest
from unittest.mock import patch
from agent.context_compressor import ContextCompressor

def pair(i, name, args, body):
    return [{"role":"assistant","content":"","tool_calls":[{"id":i,"type":"function",
            "function":{"name":name,"arguments":json.dumps(args)}}]},
            {"role":"tool","tool_call_id":i,"content":body}]

BODY = "unique evidence: " + "line 17 is the binding; " * 500
DUP = "[Duplicate tool output"

class NativePruneTests(unittest.TestCase):
    def setUp(self):
        with patch("agent.context_compressor.get_model_context_length", return_value=100000):
            self.c = ContextCompressor(model="test/model",quiet_mode=True,
                                       protect_first_n=1,protect_last_n=2,
                                       config_context_length=100000)
    def prune(self, m):
        snapshot = json.dumps(m)
        r,n=self.c._prune_old_tool_results(m,2,min_prune_chars=8000)
        self.assertEqual(json.dumps(m),snapshot)
        self.assertEqual(len(r),len(m))
        self.assertEqual([x.get("tool_calls") for x in r],[x.get("tool_calls") for x in m])
        return r,n
    def test_protected_skill_not_replaced_by_later_demoted_copy(self):
        m=[{"role":"user","content":"start"}]+pair("skill","skill_view",{"name":"codebase-memory"},BODY)+pair("copy","read_file",{"path":"skill.md"},BODY)+[{"role":"assistant","content":"continue"}]*12+[{"role":"user","content":"Follow codebase-memory instructions"}]
        r,n=self.prune(m)
        self.assertEqual(r[2]["content"],BODY)
        self.assertTrue(r[4]["content"].startswith("[read_file]"))
        self.assertEqual(n,1)
    def test_pending_same_body_delivered_for_both_calls(self):
        m=[{"role":"user","content":"run"},{"role":"assistant","content":"","tool_calls":[{"id":i,"type":"function","function":{"name":"read_file","arguments":json.dumps({"path":i})}} for i in ("a","b")]}]+[{"role":"tool","tool_call_id":i,"content":BODY} for i in ("a","b")]
        r,n=self.prune(m)
        self.assertEqual([r[i]["content"] for i in (2,3)],[BODY,BODY])
        self.assertEqual(n,0)
    def test_old_copies_summarized_with_call_specific_metadata(self):
        m=[{"role":"user","content":"start"}]+pair("a","read_file",{"path":"a.py"},BODY)+pair("b","read_file",{"path":"b.py"},BODY)+[{"role":"assistant","content":"done"}]*4
        r,n=self.prune(m)
        self.assertIn("a.py",r[2]["content"])
        self.assertIn("b.py",r[4]["content"])
        self.assertFalse(any(x.get("content","").startswith(DUP) for x in r))
        self.assertEqual(n,2)
    def test_duplicate_small_body_still_removed(self):
        body="exact small evidence " * 100
        m=[{"role":"user","content":"start"}]+pair("a","read_file",{"path":"a.py"},body)+pair("b","read_file",{"path":"b.py"},body)+[{"role":"assistant","content":"done"}]*3
        r,n=self.prune(m)
        self.assertTrue(r[2]["content"].startswith(DUP))
        self.assertEqual(r[4]["content"],body)
        self.assertEqual(n,1)
    def test_proactive_public_entry_preserves_protected_body(self):
        self.c.proactive_prune_tokens = 1
        self.c.proactive_prune_min_reclaim_tokens = 1
        m = ([{"role": "user", "content": "start"}]
             + pair("skill", "skill_view", {"name": "codebase-memory"}, BODY)
             + pair("copy", "read_file", {"path": "skill.md"}, BODY)
             + [{"role": "assistant", "content": "continue"}] * 12
             + [{"role": "user", "content": "Follow codebase-memory instructions"}])
        r, n = self.c.prune_tool_results_only(m, current_tokens=20000)
        self.assertIsNot(r, m)
        self.assertEqual(n, 1)
        self.assertEqual(r[2]["content"], BODY)
        self.assertIn("skill.md", r[4]["content"])
        self.assertEqual(m[4]["content"], BODY)

    def test_surrogates_not_false_duplicates(self):
        a,b="x"*300+"\ud800","x"*300+"\ud801"
        m=[{"role":"user","content":"start"}]+pair("a","read_file",{"path":"a.py"},a)+pair("b","read_file",{"path":"b.py"},b)+[{"role":"assistant","content":"done"}]*3
        r,n=self.prune(m)
        self.assertEqual(r[2]["content"],a)
        self.assertEqual(r[4]["content"],b)
        self.assertEqual(n,0)

if __name__ == "__main__":
    unittest.main()
