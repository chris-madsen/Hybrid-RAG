"""Offline canonical binding regression. Optional combined-tree peer validation."""
from dataclasses import replace
from pathlib import Path
import copy
import importlib.util
import json
import subprocess
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from integrations.hermes.ace_sdlc_binding import (  # noqa: E402
    Assignment, PreparedProjection, canonical, canonical_phase_input,
    check_activation, digest, guard_manifest, prepare_projection,
)
from integrations.hermes.ace_sdlc_policy import (  # noqa: E402
    Authority, DecisionCode, Intent, Mode, Observation, PolicyError, Request, Risk,
    Stage, StageInput, build_manifest, select_route, stage_requirement,
)

WITH_PEERS = "--with-peers" in sys.argv
if WITH_PEERS:
    sys.argv.remove("--with-peers")

SOURCE = "1" * 40
POLICY = "2" * 64
CHANGE = "015-hermes-native-sdlc"


def actual_reports():
    reports = []
    for phase in sorted((ROOT / "openspec/changes" / CHANGE / "phases").glob("*.md")):
        result = subprocess.run(["node", str(ROOT / "scripts/ace-phase-plan-check.mjs"),
            "--root", str(ROOT), "--change", CHANGE, "--phase", phase.stem,
            "--json", "--emit-canonical"], check=True, capture_output=True, text=True)
        reports.append(json.loads(result.stdout))
    return reports


def assignment(fact, *, stage=Stage.I):
    phase = fact["phase"]
    request = Request("request-" + phase + "-" + stage.value, CHANGE, Risk.T2, Mode.STANDARD,
                      Intent.STAGE, stage, phase)
    authority = Authority(request.digest, Risk.T2, (stage,), True, True, True, POLICY)
    selection = select_route(request, authority)
    required = selection.route[:selection.route.index(stage) + 1]
    inputs = tuple(StageInput(s, CHANGE, phase if s in (Stage.I, Stage.V) else None,
                              SOURCE, canonical_phase_input(SOURCE, fact) if s is stage else "3" * 64,
                              POLICY, stage_requirement(s, selection.risk, selection.mode).digest)
                   for s in required)
    route = build_manifest(request, authority, inputs)
    # Test-only commands. No command in this fixture is executed or accepted.
    gates = tuple((name, ("fixture-check", name)) for name in route.requirements[-1].evidence
                  if name not in ("BUILD", "ARCH", "SEC", "PLAN"))
    return Assignment(phase, "code" if stage is Stage.I else "verify", route, authority,
                      "worker-" + phase.lower(), "/repo/.worktrees/subagent-" + phase + "-" + stage.value,
                      "codex/task-" + phase + "-" + stage.value, tuple(fact["writes"]) if stage is Stage.I else (), gates,
                      "review-" + phase.lower(), ("independent-" + phase.lower(),), 10, 300, 2)


def compile_bundle(reports, assignments, **kwargs):
    defaults = dict(source_sha=SOURCE, policy_digest=POLICY,
                    expected_canonical_digest=digest(sorted((r["canonical"] for r in reports),
                                                          key=lambda f: f["phase"])),
                    expected_gate_catalog_digest=digest({a.phase + ("-code" if a.kind == "code" else ""): dict(a.gates) for a in assignments}))
    defaults.update(kwargs)
    return prepare_projection(reports, assignments, **defaults)


def seal_input(prepared, **kwargs):
    defaults = dict(expected_binding_digest=prepared.binding_digest, board="board-epoch-1",
                    graph_digest="4" * 64,
                    native_ids={p["id"]: "t_" + p["id"] for p in prepared.projection["phases"]},
                    executors=["trusted-publisher"])
    defaults.update(kwargs)
    return guard_manifest(prepared, **defaults)


def load_peer(name, relative):
    path = ROOT / relative
    if not path.is_file():
        raise AssertionError(f"Combined-tree peer missing: {relative}")
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


class BindingTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.reports = actual_reports()
        cls.assignments = tuple(assignment(r["canonical"], stage=stage)
            for r in cls.reports for stage in ((Stage.I, Stage.V) if r["canonical"]["writes"] else (Stage.V,)))
        cls.prepared = compile_bundle(cls.reports, cls.assignments)

    def test_exact_canonical_exports_and_peer_shape(self):
        p = self.prepared.projection
        self.assertEqual(len(p["phases"]), 18)
        self.assertEqual(len(p["required_acs"]), 20)
        self.assertEqual(p["source_sha"], SOURCE)
        self.assertEqual(p["policy_sha256"], POLICY)
        self.assertFalse(self.prepared.grants_transition)
        self.assertFalse(self.prepared.grants_egress)
        self.assertEqual(self.prepared.projection_digest, digest(p))
        manifest = seal_input(self.prepared)
        self.assertEqual(manifest["inputs"], self.prepared.binding_digest)
        for a in self.assignments:
            card = manifest["cards"]["t_" + a.phase + ("-code" if a.kind == "code" else "")]
            self.assertEqual(card["route_digest"], a.route.digest)
            self.assertEqual(card["requirement_digest"], a.route.requirements[-1].digest)
            self.assertEqual(card["stage_input_digest"], a.route.inputs[-1].input_digest)
            self.assertEqual(card["gates"], {k: list(v) for k, v in a.gates})

    def test_deterministic_order_and_immutable_outputs(self):
        other = compile_bundle(list(reversed(self.reports)), tuple(reversed(self.assignments)))
        self.assertEqual(self.prepared, other)
        projection = self.prepared.projection
        projection["phases"].clear()
        self.assertEqual(len(self.prepared.projection["phases"]), 18)

    def test_missing_duplicate_and_mixed_canonical_exports_denied(self):
        bad = copy.deepcopy(self.reports)
        bad[-1]["canonical"]["tasks_sha256"] = "9" * 64
        duplicate = copy.deepcopy(self.reports)
        duplicate[1]["canonical"]["owns"] = duplicate[0]["canonical"]["owns"]
        not_ready = copy.deepcopy(self.reports)
        not_ready[0]["verdict"] = "BLOCKED"
        missing_check = copy.deepcopy(self.reports)
        missing_check[0]["checks"] = []
        for reports in (self.reports[:-1], [*self.reports, self.reports[0]], bad,
                        duplicate, not_ready, missing_check):
            with self.subTest(reports=len(reports)), self.assertRaises(PolicyError):
                compile_bundle(reports, self.assignments)

    def test_assignment_cannot_widen_scope_change_route_or_gate_catalog(self):
        a = self.assignments[0]
        for changed in (replace(a, writes=(*a.writes, "unrelated.py")),
                        replace(a, gates=a.gates[:-1]),
                        replace(a, workspace="/repo/.worktrees/t_native"),
                        replace(a, reviewer=a.profile),
                        replace(a, current_authority=replace(a.current_authority, offline_code=False)),
                        replace(a, route=replace(a.route, selected=(Stage.V,)))):
            with self.subTest(changed=changed), self.assertRaises(PolicyError):
                compile_bundle(self.reports, (changed, *self.assignments[1:]))
        with self.assertRaises(PolicyError):
            compile_bundle(self.reports, self.assignments, expected_gate_catalog_digest="0" * 64)
        with self.assertRaises(PolicyError):
            compile_bundle(self.reports, self.assignments, expected_canonical_digest="0" * 64)
        with self.assertRaises(PolicyError):
            compile_bundle(self.reports, self.assignments, source_sha="9" * 40)

    def test_verify_cannot_acquire_implementation_write_scope(self):
        a = next(a for a in self.assignments if a.kind == "verify")
        f = next(r["canonical"] for r in self.reports if r["canonical"]["phase"] == a.phase)
        changed = tuple(replace(a, writes=tuple(f["writes"])) if v.phase == a.phase and v.kind == a.kind else v
                        for v in self.assignments)
        with self.assertRaisesRegex(PolicyError, "VERIFY_MUST_BE_READ_ONLY"):
            compile_bundle(self.reports, changed)

    def test_integration_only_dependency_releases_independent_code(self):
        phases = {p["id"]: p for p in self.prepared.projection["phases"]}
        for r in self.reports:
            f = r["canonical"]
            pid = f["phase"]
            code, verify = phases[pid + "-code"], phases[pid]
            self.assertEqual(code["owns"], [])
            self.assertEqual(verify["owns"], f["owns"])
            self.assertEqual(verify["writes"], [])
            self.assertIn({"phase": pid + "-code", "kind": "code"}, verify["depends"])
            for e in f["depends"]:
                if e["kind"] == "integration":
                    self.assertNotIn(e, code["depends"])
                    self.assertIn(e, verify["depends"])

    def test_seal_identity_and_binding_tamper(self):
        ids = {p["id"]: "t_" + p["id"] for p in self.prepared.projection["phases"]}
        ids[next(iter(ids))] = list(ids.values())[-1]
        with self.assertRaises(PolicyError):
            seal_input(self.prepared, native_ids=ids)
        with self.assertRaises(PolicyError):
            seal_input(self.prepared, expected_binding_digest="0" * 64)
        changed = self.prepared.projection
        changed["phases"][0]["skills"] = ["foreign-skill"]
        with self.assertRaises(PolicyError):
            seal_input(PreparedProjection(canonical(changed), self.prepared.binding_json))

    def test_activation_rechecks_scope_freshness_and_prerequisites(self):
        a = self.assignments[0]
        current = a.route.inputs
        auth = a.current_authority
        def check(inputs, seen, authority=auth, budget=False, selected=a, prepared=self.prepared):
            return check_activation(prepared, selected, inputs, seen,
                expected_binding_digest=self.prepared.binding_digest,
                current_authority=authority, budget_exhausted=budget)

        result, eligible = check(current, ())
        self.assertEqual(result.code, DecisionCode.PREREQUISITE_REQUIRED)
        self.assertFalse(eligible)
        observed = tuple(Observation(i, "5" * 64) for i in current[:-1])
        result, eligible = check(current, observed)
        self.assertEqual(result.code, DecisionCode.STAGE_REQUIRED)
        self.assertTrue(eligible)
        self.assertFalse(result.grants_transition)
        for authority, budget in ((replace(auth, offline_code=False), False), (auth, True)):
            self.assertFalse(check(current, observed, authority, budget)[1])
        self.assertFalse(check(current, (*observed, Observation(current[-1], "5" * 64)))[1])

        with self.assertRaises(PolicyError):
            check(current, observed, selected=replace(a, route=replace(a.route, selected=(Stage.V,))))
        with self.assertRaises(PolicyError):
            check(current, observed, prepared=PreparedProjection(self.prepared.projection_json, "{}"))

    @unittest.skipUnless(WITH_PEERS, "Combined B/C source tree required; run --with-peers")
    def test_actual_peer_validators_on_combined_tree(self):
        b = load_peer("ace_sdlc_peer_projector", "integrations/hermes/ace-sdlc-kanban/projector.py")
        c = load_peer("ace_sdlc_peer_guard", "integrations/hermes/ace-sdlc-guard/ace_sdlc_guard.py")
        data, order = b.validate(self.prepared.projection,
            expected_manifest_sha256=self.prepared.projection_digest,
            expected_source_sha=SOURCE, expected_policy_sha256=POLICY)
        self.assertEqual(data, self.prepared.projection)
        self.assertEqual(set(order), {a.phase + ("-code" if a.kind == "code" else "") for a in self.assignments})
        self.assertEqual(c.validate_manifest(seal_input(self.prepared)), seal_input(self.prepared))


if __name__ == "__main__":
    unittest.main(verbosity=2)
