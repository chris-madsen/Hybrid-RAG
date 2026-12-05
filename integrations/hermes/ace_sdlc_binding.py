"""Bind checked OpenSpec facts and protected assignments to native SDLC inputs.

Pure, developer-side preparation only. The caller must independently verify the
Git snapshot, current authority, exact installed policy, gate registry and native
readback. Neither these digests nor a prepared manifest authorize a transition,
receipt publication, workspace access, or external generation.
"""
from dataclasses import dataclass
from hashlib import sha256
import json
import re

from .ace_sdlc_policy import (
    Authority, RouteManifest, Stage, StageInput, PolicyError,
    build_manifest, next_stage, DecisionCode,
)


def require(ok, message):
    if not ok:
        raise PolicyError(message)


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True,
                      allow_nan=False)


def digest(value):
    return sha256(canonical(value).encode("ascii")).hexdigest()


def hex_id(value, size=64):
    return type(value) is str and re.fullmatch(r"[a-f0-9]{%d}" % size, value) is not None


def token(value):
    return type(value) is str and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,127}", value) is not None


def gate_id(value):
    return type(value) is str and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_:-]{0,127}", value) is not None


def token_list(values):
    return (type(values) is list and all(token(v) for v in values)
            and len(set(values)) == len(values))


def path_ok(value, *, absolute=False):
    if type(value) is not str or not re.fullmatch(r"[A-Za-z0-9._/-]+", value):
        return False
    if value.startswith("/") != absolute:
        return False
    return all(x and x not in (".", "..", ".git") for x in value.removeprefix("/").split("/"))


def overlap(a, b):
    return a == b or a.startswith(b + "/") or b.startswith(a + "/")


def positive_int(value, minimum=1):
    return type(value) is int and minimum <= value <= 2**31 - 1


FACT_FIELDS = {"schema", "change", "phase", "design_blob_sha", "spec_sha256",
               "tasks_sha256", "brief", "brief_sha256", "required_acs",
               "phase_ids", "owns", "depends", "writes"}


def _facts(reports):
    require(type(reports) is list and reports, "EMPTY_CANONICAL_EXPORTS")
    facts = {}
    common = None
    all_acs = []
    for report in reports:
        require(type(report) is dict and report.get("verdict") == "READY_FOR_PHASE_REVIEW",
                "CANONICAL_REPORT_NOT_READY")
        checks = report.get("checks")
        require(type(checks) is list and checks and all(type(c) is dict and c.get("status") == "PASS"
                for c in checks) and sum(c.get("id") == "CANONICAL_EXPORT" for c in checks) == 1,
                "CANONICAL_CHECKS_MISSING")
        fact = report.get("canonical")
        require(type(fact) is dict and set(fact) == FACT_FIELDS
                and fact["schema"] == "ace.sdlc.canonical-phase.v1", "CANONICAL_EXPORT_FIELDS")
        change, phase = fact["change"], fact["phase"]
        require(token(change) and token(phase) and phase not in facts
                and report.get("change") == change and report.get("phase") == phase,
                "CANONICAL_PHASE_IDENTITY")
        require(fact["brief"] == f"openspec/changes/{change}/phases/{phase}.md",
                "CANONICAL_BRIEF_PATH")
        require(hex_id(fact["design_blob_sha"], 40) and all(hex_id(fact[k])
                for k in ("spec_sha256", "tasks_sha256", "brief_sha256")), "CANONICAL_DIGEST")
        require(all(token_list(fact[k]) and fact[k] for k in ("required_acs", "phase_ids", "owns")),
                "CANONICAL_INVENTORY")
        require(type(fact["writes"]) is list and all(path_ok(p) for p in fact["writes"])
                and len(set(fact["writes"])) == len(fact["writes"]), "CANONICAL_WRITES")
        edges = fact["depends"]
        require(type(edges) is list and all(type(e) is dict and set(e) == {"phase", "kind"}
                and token(e["phase"]) and e["phase"] != phase
                and e["kind"] in ("stage", "code", "integration", "conflict") for e in edges),
                "CANONICAL_EDGES")
        require(len({e["phase"] for e in edges}) == len(edges), "DUPLICATE_EDGE")
        key = (change, fact["design_blob_sha"], fact["spec_sha256"], fact["tasks_sha256"],
               tuple(fact["required_acs"]), tuple(fact["phase_ids"]))
        require(common is None or common == key, "MIXED_CANONICAL_SNAPSHOTS")
        common = key
        facts[phase] = fact
        all_acs.extend(fact["owns"])
    require(set(facts) == set(common[5]), "INCOMPLETE_PHASE_INVENTORY")
    require(len(all_acs) == len(set(all_acs)) and set(all_acs) == set(common[4]),
            "AC_OWNERSHIP_MISMATCH")
    require(all(e["phase"] in facts for f in facts.values() for e in f["depends"]),
            "UNKNOWN_DEPENDENCY")
    return facts, common


def canonical_phase_input(source_sha, fact):
    """The protected source verifier supplies source_sha, never a worker."""
    require(hex_id(source_sha, 40), "INVALID_SOURCE_SHA")
    return digest({"source_sha": source_sha, "canonical": fact})


@dataclass(frozen=True, slots=True)
class Assignment:
    phase: str
    kind: str
    route: RouteManifest
    current_authority: Authority
    profile: str
    workspace: str
    branch: str
    writes: tuple[str, ...]
    gates: tuple[tuple[str, tuple[str, ...]], ...]
    reviewer: str
    reviewers: tuple[str, ...]
    priority: int
    max_runtime_seconds: int
    max_retries: int


@dataclass(frozen=True, slots=True)
class PreparedProjection:
    projection_json: str
    binding_json: str

    @property
    def projection(self):
        return json.loads(self.projection_json)

    @property
    def binding(self):
        return json.loads(self.binding_json)

    @property
    def projection_digest(self):
        return sha256(self.projection_json.encode("ascii")).hexdigest()

    @property
    def binding_digest(self):
        return sha256(self.binding_json.encode("ascii")).hexdigest()

    @property
    def grants_transition(self):
        return False

    @property
    def grants_egress(self):
        return False


def prepare_projection(reports, assignments, *, source_sha, policy_digest,
                       expected_canonical_digest, expected_gate_catalog_digest):
    """Prepare B's exact parked manifest and a digest-bound card contract for C.

    All exports and assignments are from the protected caller. The two expected
    digests must come from its independently checked snapshot and reviewed
    command registry, not from the untrusted payload being inspected. This
    function deliberately does not resolve worktrees, validate owner signatures,
    publish a board, or assert prerequisite acceptance.
    """
    require(hex_id(source_sha, 40) and hex_id(policy_digest), "INVALID_SOURCE_POLICY")
    facts, common = _facts(reports)
    ordered = [facts[p] for p in sorted(facts)]
    require(hex_id(expected_canonical_digest) and digest(ordered) == expected_canonical_digest,
            "CANONICAL_BUNDLE_MISMATCH")
    require(type(assignments) is tuple and all(type(a) is Assignment for a in assignments),
            "INVALID_ASSIGNMENTS")
    # Each phase has one acceptance milestone; code is an independently
    # authorized operational card, not another AC owner or canonical task.
    by_phase = {(a.phase, a.kind): a for a in assignments}
    expected = {(pid, "verify") for pid in facts} | {(pid, "code") for pid, f in facts.items() if f["writes"]}
    require(len(by_phase) == len(assignments) and set(by_phase) == expected,
            "ASSIGNMENT_PHASE_MISMATCH")
    node_ids = {key: key[0] + ("-code" if key[1] == "code" else "") for key in expected}
    require(len(set(node_ids.values())) == len(node_ids), "OPERATIONAL_NODE_COLLISION")
    def code_node(pid):
        return node_ids.get((pid, "code"), pid)
    phases, cards, gate_catalog = [], {}, {}
    workspaces, branches = [], set()
    for pid, kind in sorted(by_phase):
        a, f = by_phase[(pid, kind)], facts[pid]
        node = node_ids[(pid, kind)]
        m = a.route
        require(type(m) is RouteManifest and type(a.current_authority) is Authority
                and m == build_manifest(m.request, m.authority, m.inputs)
                and a.current_authority == m.authority, "STALE_OR_ALTERED_ROUTE")
        require(m.request.change_id == common[0] and m.request.phase_id == pid
                and m.authority.policy_digest == policy_digest, "ROUTE_PHASE_POLICY_MISMATCH")
        stage = {"code": Stage.I, "verify": Stage.V}.get(a.kind)
        require(stage is not None and m.selected == (stage,)
                and stage in a.current_authority.allowed_stages, "ASSIGNMENT_ROUTE_SCOPE")
        require(stage is not Stage.I or a.current_authority.offline_code, "OFFLINE_CODE_NOT_AUTHORIZED")
        # A board can be prepared before its prerequisite evidence is accepted.
        # It is parked; the protected activation boundary must check actual
        # next_stage, current claim, G02 and all integration prerequisites.
        target = m.inputs[-1]
        require(target.stage is stage and target.source_sha == source_sha
                and target.input_digest == canonical_phase_input(source_sha, f),
                "ROUTE_CANONICAL_INPUT_MISMATCH")
        requirement = m.requirements[-1]
        require(target.requirement_digest == requirement.digest, "REQUIREMENT_DIGEST_MISMATCH")
        edges = []
        if kind == "code":
            # Integration/acceptance is deliberately not a source prerequisite.
            edges = [{"phase": code_node(e["phase"]), "kind": e["kind"]}
                     for e in f["depends"] if e["kind"] in ("code", "conflict")]
            edges += [{"phase": e["phase"], "kind": "stage"}
                      for e in f["depends"] if e["kind"] == "stage"]
        else:
            if (pid, "code") in node_ids:
                edges.append({"phase": code_node(pid), "kind": "code"})
            edges += [{"phase": e["phase"], "kind": e["kind"]}
                      for e in f["depends"] if e["kind"] in ("integration", "stage")]
            # Source/write ordering is already enforced by the code milestone.
            # A purely read-only phase still needs its explicit prerequisites.
            if (pid, "code") not in node_ids:
                edges += [{"phase": code_node(e["phase"]), "kind": e["kind"]}
                          for e in f["depends"] if e["kind"] in ("code", "conflict")]
        require(len({e["phase"] for e in edges}) == len(edges), "DUPLICATE_OPERATIONAL_EDGE")
        require(type(a.writes) is tuple and all(path_ok(w) for w in a.writes)
                and len(set(a.writes)) == len(a.writes) and set(a.writes) <= set(f["writes"]),
                "WRITE_SCOPE_WIDENED")
        require(a.kind != "code" or a.writes, "EMPTY_CODE_SCOPE")
        require(a.kind != "verify" or not a.writes, "VERIFY_MUST_BE_READ_ONLY")
        require(token(a.profile) and a.profile == a.profile.lower()
                and token(a.reviewer) and a.reviewer == a.reviewer.lower()
                and a.profile != a.reviewer, "INVALID_REVIEW_LANE")
        require(type(a.reviewers) is tuple and a.reviewers and all(token(r) for r in a.reviewers)
                and len(set(a.reviewers)) == len(a.reviewers) and a.profile not in a.reviewers,
                "INVALID_REVIEWER_SCOPE")
        require(path_ok(a.workspace, absolute=True)
                and re.fullmatch(r"subagent-[A-Za-z0-9_-]+", a.workspace.rsplit("/", 1)[-1])
                and a.workspace.rsplit("/", 2)[-2] == ".worktrees"
                and not any(overlap(a.workspace, w) for w in workspaces),
                "INVALID_WORKSPACE_SELECTOR")
        require(type(a.branch) is str and re.fullmatch(r"codex/[A-Za-z0-9][A-Za-z0-9_-]{0,127}", a.branch)
                and a.branch not in branches, "INVALID_BRANCH")
        require(positive_int(a.priority, 0) and positive_int(a.max_runtime_seconds)
                and positive_int(a.max_retries), "INVALID_ATTEMPT_LIMIT")
        workspaces.append(a.workspace)
        branches.add(a.branch)
        require(type(a.gates) is tuple and all(type(g) is tuple and len(g) == 2 and gate_id(g[0])
                and type(g[1]) is tuple and g[1] and all(type(v) is str and v and "\x00" not in v
                for v in g[1]) for g in a.gates), "INVALID_GATE_COMMANDS")
        gates = {name: list(argv) for name, argv in a.gates}
        # C receives exact commands, not labels masquerading as executed proof.
        # Review axes remain independent review receipts in addition to gates.
        required = set(requirement.evidence) - {"BUILD", "ARCH", "SEC", "PLAN"}
        require(len(gates) == len(a.gates) and set(gates) == required, "GATE_REQUIREMENT_MISMATCH")
        gate_catalog[node] = gates
        phases.append({"id": node, "kind": a.kind, "brief": f["brief"], "brief_sha256": f["brief_sha256"],
                       "profile": a.profile, "skills": list(requirement.skills), "owns": f["owns"] if kind == "verify" else [],
                       "writes": sorted(a.writes), "workspace": a.workspace, "branch": a.branch,
                       "priority": a.priority, "max_runtime_seconds": a.max_runtime_seconds,
                       "max_retries": a.max_retries, "depends": edges})
        cards[node] = {"phase": pid, "stage": stage.value, "source_sha": source_sha,
                      "implementer": a.profile, "reviewer": a.reviewer,
                      "reviewers": list(a.reviewers), "gates": gates,
                      "route_digest": m.digest, "requirement_digest": requirement.digest,
                      "stage_input_digest": target.input_digest}
    require(hex_id(expected_gate_catalog_digest)
            and digest(gate_catalog) == expected_gate_catalog_digest, "GATE_CATALOG_MISMATCH")
    projection = {"change": common[0], "source_sha": source_sha, "spec_sha256": common[2],
                  "policy_sha256": policy_digest, "required_acs": list(common[4]), "phases": phases}
    binding = {"schema": "ace.sdlc.projection-binding.v1", "projection": digest(projection),
               "source_sha": source_sha, "policy": policy_digest, "canonical": expected_canonical_digest,
               "design": common[1], "tasks": common[3], "spec": common[2],
               "gate_catalog": expected_gate_catalog_digest, "cards": cards}
    return PreparedProjection(canonical(projection), canonical(binding))


def guard_manifest(prepared, *, expected_binding_digest, board, graph_digest,
                   native_ids, executors):
    """Derive C's immutable seal inputs after protected exact native readback.

    native_ids and graph_digest must come from B/C's trusted transaction/readback,
    not a model or client. This function never seals, publishes or unblocks.
    The existing C schema binds the complete per-card contract through its
    manifest digest, and the complete route/projection bundle through inputs.
    """
    require(type(prepared) is PreparedProjection and hex_id(expected_binding_digest)
            and prepared.binding_digest == expected_binding_digest, "PROJECTION_BINDING_MISMATCH")
    binding, projection = prepared.binding, prepared.projection
    require(binding["projection"] == prepared.projection_digest
            and binding["source_sha"] == projection["source_sha"]
            and binding["policy"] == projection["policy_sha256"], "ALTERED_PROJECTION")
    require(token(board) and hex_id(graph_digest) and token_list(executors) and executors,
            "INVALID_GUARD_CONTEXT")
    require(type(native_ids) is dict and set(native_ids) == set(binding["cards"])
            and all(token(v) for v in native_ids.values())
            and len(set(native_ids.values())) == len(native_ids), "NATIVE_ID_MISMATCH")
    manifest = {"schema": "ace.hermes.sdlc.v1", "board": board, "graph": graph_digest,
            "policy": binding["policy"], "inputs": expected_binding_digest,
            "executors": list(executors),
            "cards": {native_ids[pid]: card for pid, card in binding["cards"].items()}}
    if "runtime" in binding:
        require(hex_id(binding["runtime"]), "INVALID_RUNTIME_BINDING")
        manifest["runtime"] = binding["runtime"]
    return manifest


def check_activation(prepared, assignment, current_inputs, observations, *,
                     expected_binding_digest, current_authority):
    """Check policy readiness for the exact prepared card, not native admission."""
    require(type(prepared) is PreparedProjection and type(assignment) is Assignment
            and hex_id(expected_binding_digest)
            and prepared.binding_digest == expected_binding_digest, "PROJECTION_BINDING_MISMATCH")
    binding, projection = prepared.binding, prepared.projection
    require(binding["projection"] == prepared.projection_digest, "ALTERED_PROJECTION")
    node = assignment.phase + ("-code" if assignment.kind == "code" else "")
    card = binding["cards"].get(node)
    require(card is not None and type(assignment.route) is RouteManifest
            and card["route_digest"] == assignment.route.digest,
            "ACTIVATION_ROUTE_MISMATCH")
    expected = {"code": Stage.I, "verify": Stage.V}.get(assignment.kind)
    require(expected is not None and assignment.route.selected == (expected,)
            and card["stage"] == expected.value, "ASSIGNMENT_ROUTE_SCOPE")
    result = next_stage(assignment.route, current_inputs, observations,
                        current_authority=current_authority)
    # This bool is only a prerequisite for the protected caller's separate
    # source/claim, dependency, gate, G02 and isolation checks.
    return result, result.code is DecisionCode.STAGE_REQUIRED and result.stage is expected
