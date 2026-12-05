"""Pure H09 policy tests; actual protected accounting is an integration gate."""
from dataclasses import replace
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from integrations.hermes.ace_sdlc_loop_policy import (  # noqa: E402
    GateStatus, JudgeVerdict, LearningTarget, Limits, LoopCode, Reservation,
    Snapshot, evaluate_loop, learning_policy, reserve_attempt, reserve_snapshot, settle_snapshot,
)
from integrations.hermes.ace_sdlc_policy import PolicyError, Stage  # noqa: E402

LIMITS = Limits(1000, 100, 1000, 5, 3, 2, 3, 2)
EMPTY = Snapshot(10, 0, 0, ())
ACTIVE = Snapshot(10, 10, 100, ("a", "b"), (Reservation("b", 50, 400),))


def evaluate(snapshot=EMPTY, gates=GateStatus.UNKNOWN, reviews=GateStatus.UNKNOWN,
             judge=JudgeVerdict.UNAVAILABLE, failed_owner=None):
    return evaluate_loop(LIMITS, snapshot, stage=Stage.V, gates=gates, reviews=reviews,
                         judge=judge, failed_owner=failed_owner)


class LoopTests(unittest.TestCase):
    def test_aggregate_settled_and_reserved_budget(self):
        result = reserve_attempt(LIMITS, ACTIVE, Reservation("c", 30, 400))
        self.assertEqual((result.code, result.remaining_tokens, result.remaining_cost_micros),
                         (LoopCode.RESERVATION_REQUIRED, 10, 100))
        self.assertFalse(result.grants_egress)
        self.assertEqual(reserve_attempt(LIMITS, ACTIVE, Reservation("c", 41, 1)).code, LoopCode.PAUSED_BUDGET)
        self.assertEqual(reserve_attempt(LIMITS, ACTIVE, Reservation("c", 1, 501)).code, LoopCode.PAUSED_BUDGET)

    def test_attempt_replay_even_after_settlement(self):
        for identifier in ("a", "b"):
            self.assertEqual(reserve_attempt(LIMITS, ACTIVE, Reservation(identifier, 1, 0)).code,
                             LoopCode.DUPLICATE_ATTEMPT)

    def test_unknown_usage_not_zero(self):
        for snapshot in (replace(EMPTY, settled_tokens=None), replace(EMPTY, settled_cost_micros=None)):
            self.assertEqual(reserve_attempt(LIMITS, snapshot, Reservation("a", 1, 0)).code,
                             LoopCode.PAUSED_UNKNOWN_USAGE)
            self.assertEqual(evaluate(snapshot, GateStatus.PASS, GateStatus.PASS).code,
                             LoopCode.PAUSED_UNKNOWN_USAGE)

    def test_wall_attempt_and_active_caps(self):
        for snapshot in (replace(EMPTY, elapsed_ms=1000), replace(EMPTY, started_attempts=tuple("abcde")),
                         replace(EMPTY, settled_tokens=100), replace(EMPTY, settled_cost_micros=1000)):
            self.assertEqual(evaluate(snapshot, GateStatus.PASS, GateStatus.PASS).code, LoopCode.PAUSED_BUDGET)
        active = Snapshot(1, 0, 0, tuple("abc"), tuple(Reservation(x, 1, 1) for x in "abc"))
        self.assertEqual(reserve_attempt(LIMITS, active, Reservation("d", 1, 1)).code, LoopCode.PAUSED_BUDGET)

    def test_identical_failures_no_progress_nudges(self):
        for snapshot in (replace(EMPTY, identical_failures=2), replace(EMPTY, no_progress=3),
                         replace(EMPTY, verify_nudges=2)):
            self.assertEqual(evaluate(snapshot, GateStatus.PASS, GateStatus.PASS).code,
                             LoopCode.PAUSED_NO_PROGRESS)

    def test_cancel_and_pause(self):
        self.assertEqual(evaluate(replace(EMPTY, paused=True)).code, LoopCode.PAUSED)
        self.assertEqual(evaluate(replace(EMPTY, cancelled=True, paused=True)).code, LoopCode.CANCELLED)
        self.assertEqual(reserve_attempt(LIMITS, replace(EMPTY, cancelled=True), Reservation("a", 1, 1)).code,
                         LoopCode.CANCELLED)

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

    def test_reserve_and_settle_snapshot_without_double_counting(self):
        decision, reserved = reserve_snapshot(LIMITS, EMPTY, Reservation("a", 30, 300))
        self.assertEqual(decision.code, LoopCode.RESERVATION_REQUIRED)
        self.assertEqual(reserved.started_attempts, ("a",))
        self.assertEqual(reserved.active, (Reservation("a", 30, 300),))
        settled = settle_snapshot(reserved, "a", actual_tokens=20, actual_cost_micros=200)
        self.assertEqual((settled.settled_tokens, settled.settled_cost_micros, settled.active), (20, 200, ()))
        self.assertEqual(settled.started_attempts, ("a",))
        self.assertEqual(reserve_snapshot(LIMITS, settled, Reservation("a", 1, 1))[1], settled)
        with self.assertRaisesRegex(PolicyError, "UNKNOWN_OR_SETTLED_ATTEMPT"):
            settle_snapshot(settled, "a", actual_tokens=20, actual_cost_micros=200)

    def test_unknown_settlement_pauses_and_overrun_is_recorded(self):
        _, reserved = reserve_snapshot(LIMITS, EMPTY, Reservation("a", 30, 300))
        unknown = settle_snapshot(reserved, "a", actual_tokens=None, actual_cost_micros=100)
        self.assertIsNone(unknown.settled_tokens)
        self.assertEqual(reserve_attempt(LIMITS, unknown, Reservation("b", 1, 1)).code,
                         LoopCode.PAUSED_UNKNOWN_USAGE)
        overrun = settle_snapshot(reserved, "a", actual_tokens=40, actual_cost_micros=100)
        self.assertTrue(overrun.paused)
        self.assertEqual(overrun.settled_tokens, 40)
        self.assertEqual(reserve_attempt(LIMITS, overrun, Reservation("b", 1, 1)).code, LoopCode.PAUSED)

    def test_cancelled_work_still_accounts_observed_usage(self):
        _, reserved = reserve_snapshot(LIMITS, EMPTY, Reservation("a", 30, 300))
        settled = settle_snapshot(replace(reserved, cancelled=True), "a",
                                  actual_tokens=3, actual_cost_micros=10)
        self.assertTrue(settled.cancelled)
        self.assertEqual((settled.settled_tokens, settled.settled_cost_micros), (3, 10))
        self.assertEqual(reserve_snapshot(LIMITS, settled, Reservation("b", 1, 1))[1], settled)

    def test_invalid_budget_data_denied(self):
        for snapshot in (replace(EMPTY, elapsed_ms=-1), replace(EMPTY, settled_tokens=True),
                         replace(EMPTY, started_attempts=("a", "a")),
                         replace(EMPTY, active=(Reservation("orphan", 1, 1),))):
            with self.assertRaises(PolicyError):
                evaluate(snapshot)
        with self.assertRaises(PolicyError):
            reserve_attempt(LIMITS, EMPTY, Reservation("a", -1, 0))
        with self.assertRaises(PolicyError):
            reserve_attempt(replace(LIMITS, attempts=1), EMPTY, Reservation("a", 1, 0))


if __name__ == "__main__":
    unittest.main(verbosity=2)
