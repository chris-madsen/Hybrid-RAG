"""Actual route policy to native-compatible one-stage manifest."""
from dataclasses import replace
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from integrations.hermes.ace_sdlc_binding import Assignment, digest
from integrations.hermes.ace_sdlc_policy import (Request, Authority, Risk, Mode, Intent, Stage,
    StageInput, Observation, build_manifest, select_route, stage_requirement, PolicyError)
from integrations.hermes.ace_sdlc_route_stage import prepare_route_stage
from hermes_sdlc_binding_test import load_peer


class RouteStageTest(unittest.TestCase):
    def make(self, risk, mode, stage, *, intent=Intent.FULL, allowed=None, seen=True):
        request = Request("route-fixture", "example", risk, mode, intent,
                          stage if intent is Intent.STAGE else None)
        authority = Authority(request.digest, risk, allowed or tuple(Stage), True, True, True, "2"*64)
        selected = select_route(request, authority)
        inputs = tuple(StageInput(s, "example", None, "1"*40, "3"*64,
                       "2"*64, stage_requirement(s, selected.risk, selected.mode).digest)
                       for s in selected.route[:selected.route.index(selected.target)+1])
        route = build_manifest(request, authority, inputs)
        index = selected.route.index(stage)
        observations = tuple(Observation(v, "4"*64) for v in inputs[:index]) if seen else ()
        req = stage_requirement(stage, selected.risk, selected.mode)
        gates = tuple((n, ("fixture", n)) for n in req.evidence if n not in ("BUILD","ARCH","SEC","PLAN"))
        writes = ("fixture.py",) if stage is Stage.I else ()
        a = Assignment("route-"+stage.value, "stage", route, authority, "worker",
            "/repo/.worktrees/subagent-stage", "codex/stage", writes, gates, "review",
            ("reviewer",), 1, 60, 2)
        return a, inputs, observations

    def prepare(self, a, inputs, observations):
        scope = dict(route=a.route.digest, stage=a.phase.removeprefix("route-"), writes=list(a.writes),
                     workspace=a.workspace, branch=a.branch, profile=a.profile,
                     reviewer=a.reviewer, reviewers=list(a.reviewers), brief="5"*64,
                     priority=a.priority, max_runtime_seconds=a.max_runtime_seconds, max_retries=a.max_retries)
        return prepare_route_stage(a, inputs, observations, expected_scope_digest=digest(scope),
            approved_gate_catalog_digest=digest({k:list(v) for k,v in a.gates}),
            brief_sha256="5"*64, current_authority=a.current_authority)

    def test_t2_planning_and_t0_routes_use_native_projection(self):
        projector = load_peer("route_stage_projector", "integrations/hermes/ace-sdlc-kanban/projector.py")
        for risk, mode, stages in ((Risk.T2,Mode.STANDARD,(Stage.R,Stage.S,Stage.A,Stage.P,Stage.X)),
                                  (Risk.T0,Mode.STANDARD,(Stage.R,Stage.I,Stage.V)),
                                  (Risk.T0,Mode.HOTFIX,(Stage.P,Stage.I,Stage.V))):
            for stage in stages:
                with self.subTest(stage=stage,risk=risk,mode=mode):
                    bundle = self.prepare(*self.make(risk,mode,stage))
                    self.assertFalse(bundle.grants_transition)
                    self.assertEqual(bundle.projection["required_acs"], [])
                    _, order = projector.validate(bundle.projection,
                        expected_manifest_sha256=bundle.projection_digest,
                        expected_source_sha="1"*40, expected_policy_sha256="2"*64)
                    self.assertEqual(order, ("route-"+stage.value,))

    def test_explicit_stage_missing_prerequisite_never_expands(self):
        a,inputs,observations = self.make(Risk.T2,Mode.STANDARD,Stage.A,intent=Intent.STAGE,seen=False)
        with self.assertRaisesRegex(PolicyError,"ROUTE_STAGE_NOT_ELIGIBLE"):
            self.prepare(a,inputs,observations)

    def test_plan_cannot_write_source_and_t2_i_requires_canonical(self):
        a,inputs,observations = self.make(Risk.T2,Mode.STANDARD,Stage.S)
        with self.assertRaisesRegex(PolicyError,"INVALID_STAGE_WRITE_SCOPE"):
            self.prepare(replace(a,writes=("src/private.ts",)),inputs,observations)
        with self.assertRaises(PolicyError):
            self.prepare(*self.make(Risk.T2,Mode.STANDARD,Stage.I))


if __name__ == "__main__":
    unittest.main()
