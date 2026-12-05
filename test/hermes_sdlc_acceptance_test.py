from copy import deepcopy
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from integrations.hermes.ace_sdlc_acceptance import assess_matched_trials, METRICS, TREATMENTS
from integrations.hermes.ace_sdlc_binding import digest
from integrations.hermes.ace_sdlc_policy import PolicyError


class AcceptanceTest(unittest.TestCase):
    def fixture(self):
        exp = dict(source_sha="1"*40,model="fixture",effort="high",environment_digest="2"*64,
                   permissions_digest="3"*64,policy_digest="4"*64,
                   cases=[dict(id=s,scenario=s,input_digest=digest(s),oracle_digest=digest([s]),repeats=1)
                          for s in ("T0","T1","T2","hotfix")],
                   treatments={arm:dict(enforced=on,slots=slots,config_digest=digest(arm))
                               for arm,(on,slots) in TREATMENTS.items()})
        trials = []
        for arm, conf in exp["treatments"].items():
            for case in exp["cases"]:
                tid = arm+"-"+case["id"]
                trials.append(dict(arm=arm,case=case["id"],repeat=1,trial_id=tid,
                    experiment_digest=digest(exp),config_digest=conf["config_digest"],
                    input_digest=case["input_digest"],oracle_digest=case["oracle_digest"],
                    harbor_result_digest=digest([tid,"raw"]),native_trace_digest=digest([tid,"trace"]),
                    wire_digest=digest([tid,"wire"]),verifier="independent",
                    independent_result_digest=digest([tid,"review"]),claimed_accepted=True,
                    correct=case["id"]!="T2",metrics={k:10 for k in METRICS}))
        return exp,trials

    def assess(self, exp, trials, kind="offline-fixture"):
        return assess_matched_trials(exp,trials,expected_experiment_digest=digest(exp),evidence_kind=kind)

    def test_false_acceptance_and_all_trial_cost(self):
        exp,trials=self.fixture()
        result=self.assess(exp,trials)
        self.assertEqual(result["status"],"STRUCTURAL_ONLY")
        self.assertFalse(result["grants_release"])
        for arm in result["arms"].values():
            self.assertEqual(arm["false_accepts"],1)
            self.assertEqual(arm["accepted_correct"],3)
            self.assertEqual(arm["totals"]["input_tokens"],40)
            self.assertAlmostEqual(arm["tokens_per_accepted"],80/3)

    def test_unknown_or_missing_is_not_reviewable(self):
        exp,trials=self.fixture()
        self.assertEqual(self.assess(exp,trials[:-1],"observed")["status"],"INCOMPLETE")
        trials[0]["metrics"]["cost_micros"]=None
        result=self.assess(exp,trials,"observed")
        self.assertEqual(result["status"],"INCOMPLETE")
        self.assertIsNone(result["arms"][trials[0]["arm"]]["tokens_per_accepted"])

    def test_wrong_input_reused_trial_or_same_treatment_denied(self):
        exp,trials=self.fixture()
        for change in (lambda t:t[0].update(input_digest="0"*64),
                       lambda t:t[0].update(harbor_result_digest=t[1]["harbor_result_digest"]),
                       lambda t:t.append(deepcopy(t[0]))):
            bad=deepcopy(trials);change(bad)
            with self.assertRaises(PolicyError):
                self.assess(exp,bad)
        exp["treatments"]["enforced-parallel"]["slots"]=1
        with self.assertRaises(PolicyError):
            self.assess(exp,trials)


if __name__=="__main__":
    unittest.main()
