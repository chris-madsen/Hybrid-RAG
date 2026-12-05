"""Synthesis provenance and coverage tests; no independent agent execution."""
from dataclasses import asdict, replace
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from integrations.hermes.ace_sdlc_binding import digest  # noqa: E402
from integrations.hermes.ace_sdlc_policy import PolicyError  # noqa: E402
from integrations.hermes.ace_sdlc_synthesis import (  # noqa: E402
    Candidate, Choice, Comparison, NeutralInput, Outcome, Role, Synthesis,
    VerifiedIsolation, assess_synthesis,
)

N = NeutralInput("a" * 40, "b" * 64, "c" * 64, "d" * 64)
A = Candidate(Role.FREE_FORM, N, "session-a", "workspace-a", "e" * 64)
B = Candidate(Role.SKILLS_LED, N, "session-b", "workspace-b", "f" * 64)
NEUTRAL = digest(asdict(N))
ISO = VerifiedIsolation(A.digest, B.digest, NEUTRAL, "observer", "1" * 64, True, True, True)
AC = ("HSD-001", "HSD-002")
D = Comparison("D01", AC, "2" * 64, "3" * 64, "4" * 64, Choice.HYBRID, False)
C = Synthesis("canonical-owner", A.digest, B.digest, NEUTRAL, "5" * 64, (D,))


def assess(a=A, b=B, isolation=ISO, synthesis=C, **kwargs):
    options = dict(expected_canonical_digest=C.canonical_digest, required_acs=AC,
                   trusted_observers=("observer",), canonical_owner_session=C.owner_session)
    options.update(kwargs)
    return assess_synthesis(N, a, b, isolation, synthesis, **options)


class SynthesisTests(unittest.TestCase):
    def test_exact_verified_binding_is_reviewable_only(self):
        result = assess()
        self.assertEqual(result.outcome, Outcome.REVIEWABLE_SYNTHESIS)
        self.assertFalse(result.grants_transition)
        self.assertFalse(result.grants_egress)

    def test_missing_candidate_or_missing_isolation_is_not_independent(self):
        self.assertEqual(assess(a=None).outcome, Outcome.SINGLE_PLAN_REVIEW)
        self.assertEqual(assess(isolation=None).outcome, Outcome.INDEPENDENCE_NOT_ATTESTED)
        for b in (replace(B, session=A.session), replace(B, workspace=A.workspace)):
            self.assertEqual(assess(b=b).outcome, Outcome.INDEPENDENCE_NOT_ATTESTED)

    def test_no_cross_access_fresh_context_and_freeze_are_mandatory(self):
        for isolation in (replace(ISO, no_cross_access=False), replace(ISO, fresh_contexts=False),
                          replace(ISO, outputs_frozen_before_synthesis=False),
                          replace(ISO, observer=A.session), replace(ISO, a_digest="0" * 64)):
            self.assertEqual(assess(isolation=isolation).outcome, Outcome.INDEPENDENCE_NOT_ATTESTED)

    def test_input_and_synthesis_drift_are_stale(self):
        self.assertEqual(assess(b=replace(B, inputs=replace(N, source_sha="9" * 40))).outcome, Outcome.STALE)
        self.assertEqual(assess(synthesis=replace(C, canonical_digest="6" * 64)).outcome, Outcome.STALE)
        self.assertEqual(assess(synthesis=replace(C, b_digest="6" * 64)).outcome, Outcome.STALE)

    def test_only_canonical_owner_can_synthesize(self):
        for owner in (A.session, B.session, "other"):
            with self.assertRaises(PolicyError):
                assess(synthesis=replace(C, owner_session=owner))

    def test_unresolved_material_decision_remains_owner_gated(self):
        result = assess(synthesis=replace(C, comparisons=(replace(D, choice=Choice.UNRESOLVED,
                                                                 owner_review_required=True),)))
        self.assertEqual(result.outcome, Outcome.OWNER_REVIEW_REQUIRED)
        self.assertEqual(result.gated_decisions, ("D01",))
        with self.assertRaises(PolicyError):
            assess(synthesis=replace(C, comparisons=(replace(D, choice=Choice.UNRESOLVED),)))

    def test_comparison_requires_exact_ac_coverage_and_no_duplicate_decision(self):
        for comparisons in ((replace(D, acceptance_ids=(AC[0],)),), (D, D),
                            (replace(D, acceptance_ids=(*AC, "HSD-999")),)):
            with self.assertRaises(PolicyError):
                assess(synthesis=replace(C, comparisons=comparisons))

    def test_identical_outputs_are_not_by_themselves_proof_or_disproof(self):
        b = replace(B, output_digest=A.output_digest)
        self.assertEqual(assess(b=b).outcome, Outcome.INDEPENDENCE_NOT_ATTESTED)
        self.assertEqual(assess(b=b, isolation=replace(ISO, b_digest=b.digest),
                         synthesis=replace(C, b_digest=b.digest)).outcome, Outcome.REVIEWABLE_SYNTHESIS)


if __name__ == "__main__":
    unittest.main(verbosity=2)
