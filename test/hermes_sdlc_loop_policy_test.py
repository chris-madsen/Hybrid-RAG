"""Native control and deterministic rework policy; no usage admission."""
from dataclasses import replace
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from integrations.hermes.ace_sdlc_loop_policy import (  # noqa: E402
    GateStatus, JudgeVerdict, LearningTarget, NativeControl, LoopCode,
    evaluate_loop, learning_policy,
)
from integrations.hermes.ace_sdlc_policy import PolicyError, Stage  # noqa: E402

EMPTY = NativeControl()


def evaluate(control=EMPTY, gates=GateStatus.UNKNOWN, reviews=GateStatus.UNKNOWN,
             judge=JudgeVerdict.UNAVAILABLE, failed_owner=None):
    return evaluate_loop(control, stage=Stage.V, gates=gates, reviews=reviews,
                         judge=judge, failed_owner=failed_owner)


class LoopTests(unittest.TestCase):
    def test_native_pause_cancel_and_stall(self):
        self.assertEqual(evaluate(replace(EMPTY, paused=True)).code, LoopCode.PAUSED)
        self.assertEqual(evaluate(replace(EMPTY, cancelled=True, paused=True)).code, LoopCode.CANCELLED)
        self.assertEqual(evaluate(replace(EMPTY, stalled=True)).code, LoopCode.PAUSED_NO_PROGRESS)
        with self.assertRaises(PolicyError):
            evaluate(replace(EMPTY, paused="false"))

    def test_judge_cannot_replace_deterministic_gate_or_review(self):
        self.assertEqual(evaluate(judge=JudgeVerdict.DONE).code, LoopCode.VERIFY_REQUIRED)
        self.assertEqual(evaluate(gates=GateStatus.PASS, judge=JudgeVerdict.DONE).code, LoopCode.REVIEW_REQUIRED)
        for judge in (JudgeVerdict.DONE, JudgeVerdict.UNAVAILABLE):
            decision = evaluate(gates=GateStatus.PASS, reviews=GateStatus.PASS, judge=judge)
            self.assertEqual(decision.code, LoopCode.PROTECTED_COMPLETION_REQUIRED)
            self.assertFalse(decision.grants_transition)

    def test_rework_owned_stage_and_semantic_pause(self):
        decision = evaluate(gates=GateStatus.FAIL, judge=JudgeVerdict.DONE, failed_owner=Stage.I)
        self.assertEqual((decision.code, decision.stage), (LoopCode.REWORK_REQUIRED, Stage.I))
        decision = evaluate(gates=GateStatus.PASS, reviews=GateStatus.FAIL, failed_owner=Stage.A)
        self.assertEqual((decision.code, decision.stage), (LoopCode.REWORK_REQUIRED, Stage.A))
        self.assertEqual(evaluate(judge=JudgeVerdict.WAIT).code, LoopCode.PAUSED)
        with self.assertRaises(PolicyError):
            evaluate(gates=GateStatus.FAIL)

    def test_learning_requires_exact_approval_and_never_changes_policy(self):
        for target in (LearningTarget.SKILL, LearningTarget.MEMORY):
            for approved, expected in ((None, LoopCode.LEARNING_REVIEW_REQUIRED),
                                       ("b" * 64, LoopCode.LEARNING_REVIEW_REQUIRED),
                                       ("a" * 64, LoopCode.LEARNING_WRITE_RECHECK)):
                self.assertEqual(learning_policy(target=target, proposal_digest="a" * 64,
                    approved_digest=approved, affects_protected_policy=False).code, expected)
        for target, protected in ((LearningTarget.POLICY, False), (LearningTarget.GATE, False),
                                  (LearningTarget.SKILL, True)):
            self.assertEqual(learning_policy(target=target, proposal_digest="a" * 64,
                approved_digest="a" * 64, affects_protected_policy=protected).code, LoopCode.DENIED)

if __name__ == "__main__":
    unittest.main(verbosity=2)
