"""Offline policy oracles; never native transition or provider acceptance."""
from dataclasses import FrozenInstanceError, replace
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from integrations.hermes.ace_sdlc_policy import (  # noqa: E402
    Authority, DecisionCode, Intent, Mode, Observation, PolicyError, Request,
    Risk, Stage, StageInput, build_manifest, next_stage as decide, select_route, stage_requirement,
)


SHA = "a" * 40
DIGEST = "b" * 64
POLICY = "c" * 64
ARTIFACT = "d" * 64
CHANGE = "015-hermes-native-sdlc"


def fixture(risk=Risk.T2, *, mode=Mode.STANDARD, floor=None, intent=Intent.FULL,
            target=None, phase="SD01", allowed=None, offline=True, bounded=True,
            known_invariant=True, blocked=()):
    request = Request("request-1", CHANGE, risk, mode, intent, target, phase)
    authority = Authority(request.digest, floor if floor is not None else risk,
                          tuple(Stage) if allowed is None else allowed, offline,
                          bounded, known_invariant, POLICY, blocked)
    selection = select_route(request, authority)
    required = selection.route if intent is Intent.FULL else selection.route[:selection.route.index(selection.target) + 1]
    inputs = tuple(StageInput(s, CHANGE, phase if s in (Stage.I, Stage.V) else None,
                              SHA, DIGEST, POLICY, stage_requirement(s, selection.risk, selection.mode).digest) for s in required)
    return request, authority, inputs


def next_stage(manifest, inputs, seen, **kwargs):
    return decide(manifest, inputs, seen, current_authority=kwargs.pop("current_authority", manifest.authority), **kwargs)


def observations(inputs):
    return tuple(Observation(i, ARTIFACT) for i in inputs)


class PolicyTests(unittest.TestCase):
    def test_route_matrix(self):
        for risk, expected in ((Risk.T0, "RIV"), (Risk.T1, "RPIV"), (Risk.T2, "RSAPXIV")):
            with self.subTest(risk=risk):
                request, authority, inputs = fixture(risk)
                manifest = build_manifest(request, authority, inputs)
                self.assertEqual("".join(s.value for s in manifest.route), expected)
                self.assertEqual(next_stage(manifest, inputs, ()).stage, Stage.R)
                self.assertEqual(next_stage(manifest, inputs, observations(inputs)).code, DecisionCode.SCOPE_COMPLETE)
                self.assertFalse(next_stage(manifest, inputs, ()).grants_transition)

    def test_hotfix_matrix_and_escalation(self):
        for risk, expected in ((Risk.T0, "PIV"), (Risk.T1, "PIV"), (Risk.T2, "RSAPXIV")):
            with self.subTest(risk=risk):
                r, a, i = fixture(risk, mode=Mode.HOTFIX)
                self.assertEqual("".join(s.value for s in build_manifest(r, a, i).route), expected)
        r, a, i = fixture(Risk.T0, mode=Mode.HOTFIX, floor=Risk.T2)
        self.assertEqual(build_manifest(r, a, i).risk, Risk.T2)
        self.assertEqual(build_manifest(r, a, i).mode, Mode.STANDARD)
        r, a, i = fixture(Risk.T1, mode=Mode.HOTFIX, known_invariant=False)
        self.assertEqual(build_manifest(r, a, i).route, tuple(Stage))
        r, a, i = fixture(Risk.T0, mode=Mode.HOTFIX, bounded=False)
        self.assertEqual(build_manifest(r, a, i).risk, Risk.T2)

    def test_unknown_risk_and_wrong_request_rejected(self):
        r, a, i = fixture()
        for changed in (replace(a, risk_floor=None), replace(a, request_digest="f" * 64),
                        replace(a, offline_code="true"), replace(a, allowed_stages=(Stage.R, Stage.R))):
            with self.subTest(authority=changed), self.assertRaises(PolicyError):
                build_manifest(r, changed, i)

    def test_stage_only_does_not_expand_or_execute_predecessor(self):
        r, a, i = fixture(intent=Intent.STAGE, target=Stage.S, allowed=(Stage.S,))
        m = build_manifest(r, a, i)
        self.assertEqual(m.selected, (Stage.S,))
        missing = next_stage(m, i, ())
        self.assertEqual((missing.code, missing.stage), (DecisionCode.PREREQUISITE_REQUIRED, Stage.R))
        self.assertEqual(next_stage(m, i, observations(i[:1])).stage, Stage.S)
        self.assertEqual(next_stage(m, i, observations(i)).code, DecisionCode.SCOPE_COMPLETE)
        with self.assertRaises(PolicyError):
            build_manifest(r, replace(a, allowed_stages=(Stage.R,)), i)

    def test_phase_only_requires_exact_phase_and_owner_scope(self):
        r, a, i = fixture(intent=Intent.PHASE, allowed=(Stage.I,))
        m = build_manifest(r, a, i)
        self.assertEqual(m.selected, (Stage.I,))
        self.assertEqual(next_stage(m, i, observations(i[:-1])).stage, Stage.I)
        wrong = replace(i[-1], phase_id="SD02")
        with self.assertRaises(PolicyError):
            build_manifest(r, a, (*i[:-1], wrong))
        m = build_manifest(r, replace(a, offline_code=False), i)
        self.assertEqual(next_stage(m, i, observations(i[:-1])).code, DecisionCode.DENIED_SCOPE)

    def test_full_scope_can_plan_but_not_implicitly_implement(self):
        r, a, i = fixture(phase=None, offline=False)
        m = build_manifest(r, a, i)
        self.assertEqual(next_stage(m, i, ()).stage, Stage.R)
        self.assertEqual(next_stage(m, i, observations(i[:-2])).code, DecisionCode.DENIED_SCOPE)
        m = build_manifest(r, replace(a, offline_code=True), i)
        self.assertEqual(next_stage(m, i, observations(i[:-2])).code, DecisionCode.PHASE_REQUIRED)

    def test_stale_manifest_and_precise_resume(self):
        r, a, i = fixture()
        m = build_manifest(r, a, i)
        old = observations(i)
        changed = (*i[:2], replace(i[2], input_digest="e" * 64), *i[3:])
        self.assertEqual(next_stage(m, changed, old).code, DecisionCode.STALE_MANIFEST)
        new = build_manifest(r, a, changed)
        result = next_stage(new, changed, old)
        self.assertEqual(result.stage, Stage.A)
        self.assertEqual(result.reused, (Stage.R, Stage.S))
        self.assertEqual(result.invalidated, (Stage.A, Stage.P, Stage.X, Stage.I, Stage.V))
        self.assertNotEqual(m.digest, new.digest)

    def test_freshness_not_inferred_from_artifact_presence(self):
        r, a, i = fixture()
        m = build_manifest(r, a, i)
        foreign = Observation(replace(i[0], change_id="foreign"), ARTIFACT)
        self.assertEqual(next_stage(m, i, (foreign,)).stage, Stage.R)
        with self.assertRaises(PolicyError):
            next_stage(m, i, (Observation(i[0], "PASS"),))
        with self.assertRaises(PolicyError):
            next_stage(m, i, (observations(i)[0], observations(i)[0]))
        self.assertEqual(next_stage(m, i, observations(i[1:])).stage, Stage.R)

    def test_new_g02_blocks_only_affected_action(self):
        r, a, i = fixture(blocked=(Stage.I,))
        m = build_manifest(r, a, i)
        self.assertEqual(next_stage(m, i, ()).stage, Stage.R)
        self.assertEqual(next_stage(m, i, observations(i[:-2])).code, DecisionCode.BLOCKED_G02)
        m = build_manifest(r, replace(a, blocked_material_stages=()), i)
        self.assertEqual(next_stage(m, i, observations(i[:-2])).stage, Stage.I)

    def test_exhaustion_cannot_be_scope_complete(self):
        r, a, i = fixture()
        m = build_manifest(r, a, i)
        self.assertEqual(next_stage(m, i, observations(i), budget_exhausted=True).code, DecisionCode.PAUSED_BUDGET)
        with self.assertRaises(PolicyError):
            next_stage(m, i, (), budget_exhausted="false")

    def test_immutable_registry_and_manifest(self):
        r, a, i = fixture()
        m = build_manifest(r, a, i)
        self.assertEqual(m.digest, build_manifest(r, a, i).digest)
        self.assertEqual(m.requirements[2].skills, ("ace-plan-refinement", "ace-architecture-design"))
        self.assertIn("candidate-preparation", m.requirements[2].evidence)
        self.assertIn("minimal-requirements-design", stage_requirement(Stage.P, Risk.T1, Mode.STANDARD).evidence)
        self.assertTrue({"BUILD", "ARCH", "SEC", "PLAN"} <= set(m.requirements[-2].evidence))
        self.assertIn("ace-plan-refinement", m.requirements[4].skills)
        with self.assertRaises(FrozenInstanceError):
            m.risk = Risk.T0
        self.assertFalse(m.grants_egress)
        self.assertFalse(m.grants_transition)

    def test_malformed_input_and_out_of_route_target(self):
        r, a, i = fixture()
        for inputs in (i[:-1], (i[1], i[0], *i[2:]), (replace(i[0], source_sha="bad"), *i[1:]),
                       (replace(i[0], policy_digest="f" * 64), *i[1:])):
            with self.subTest(inputs=inputs), self.assertRaises(PolicyError):
                build_manifest(r, a, inputs)
        bad = replace(r, risk=Risk.T0, intent=Intent.STAGE, target=Stage.X, phase_id=None)
        with self.assertRaises(PolicyError):
            select_route(bad, replace(a, request_digest=bad.digest, risk_floor=Risk.T0))

    def test_revoked_authority_and_altered_manifest(self):
        r, a, i = fixture()
        m = build_manifest(r, a, i)
        self.assertEqual(next_stage(m, i, (), current_authority=replace(a, offline_code=False)).code, DecisionCode.STALE_MANIFEST)
        with self.assertRaises(PolicyError):
            next_stage(replace(m, selected=(Stage.V,)), i, ())

    def test_compressed_evidence_cannot_satisfy_full_plan(self):
        r, a, i = fixture()
        m = build_manifest(r, a, i)
        _, _, hotfix = fixture(Risk.T1, mode=Mode.HOTFIX)
        partial = (*observations(i[:3]), Observation(hotfix[0], ARTIFACT))
        self.assertEqual(next_stage(m, i, partial).stage, Stage.P)
        with self.assertRaises(PolicyError):
            build_manifest(r, a, (*i[:3], hotfix[0], *i[4:]))

    def test_verify_is_not_code_or_acceptance_grant(self):
        r, a, i = fixture(intent=Intent.STAGE, target=Stage.V, allowed=(Stage.V,), offline=False)
        m = build_manifest(r, a, i)
        self.assertEqual(next_stage(m, i, observations(i[:-1])).stage, Stage.V)
        result = next_stage(m, i, observations(i))
        self.assertEqual(result.code, DecisionCode.SCOPE_COMPLETE)
        self.assertFalse(result.grants_transition)
        self.assertFalse(result.grants_egress)


if __name__ == "__main__":
    unittest.main(verbosity=2)
