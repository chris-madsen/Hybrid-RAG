"""Park one currently eligible native route stage, including pre-OpenSpec work.

The existing policy chooses the stage; the native board owns operational
lifecycle. Canonical I/V phases still use prepare_projection. A fresh stage
input/authority requires a new protected epoch, never automatic re-execution.
"""
from .ace_sdlc_binding import (Assignment, PreparedProjection, canonical, digest,
    hex_id, token, gate_id, path_ok, positive_int, require)
from .ace_sdlc_policy import (Stage, Risk, Mode, RouteManifest, Authority,
                              DecisionCode, next_stage)

BRIEF = "docs/operations/ai-assisted-sdlc.md"


def _scope_allowed(stage, change, paths, mode):
    base = f"openspec/changes/{change}/"
    if stage is Stage.R:
        return all(p.startswith("docs/research/") for p in paths)
    if stage is Stage.S:
        return all(p in (base + "proposal.md", base + ".openspec.yaml")
                   or p.startswith(base + "specs/") for p in paths)
    if stage is Stage.A:
        return all(p == base + "design.md" for p in paths)
    if stage is Stage.P:
        return all(p == base + "tasks.md" or
                   (mode is Mode.HOTFIX and p.startswith("docs/plans/")) for p in paths)
    if stage is Stage.X:
        return all(p.startswith(base + "phases/") for p in paths)
    if stage is Stage.V:
        return not paths
    return bool(paths)


def prepare_route_stage(assignment, current_inputs, observations, *,
                        expected_scope_digest, approved_gate_catalog_digest,
                        brief_sha256, current_authority):
    """Bind the *actual* next stage with independently approved exact scope.

    Pre-plan stages have no canonical AC ownership. Do not invent a phase brief
    or spec for them. The host verifies instruction bytes and prior observations
    before calling. Canonical T1/T2 phase I/V use the existing phase adapter.
    """
    require(type(assignment) is Assignment and assignment.kind == "stage"
            and type(assignment.route) is RouteManifest
            and type(current_authority) is Authority
            and assignment.current_authority == current_authority, "INVALID_STAGE_ASSIGNMENT")
    route = assignment.route
    decision = next_stage(route, current_inputs, observations, current_authority=current_authority)
    require(decision.code is DecisionCode.STAGE_REQUIRED, "ROUTE_STAGE_NOT_ELIGIBLE")
    stage = decision.stage
    require(stage in (Stage.R, Stage.S, Stage.A, Stage.P, Stage.X)
            or (route.risk is Risk.T0 and route.request.phase_id is None),
            "CANONICAL_PHASE_ADAPTER_REQUIRED")
    change = route.request.change_id
    node = "route-" + stage.value
    require(assignment.phase == node and token(change), "ROUTE_STAGE_ID_MISMATCH")
    target = next(i for i in route.inputs if i.stage is stage)
    requirement = next(i for i in route.requirements if i.stage is stage)
    require(type(assignment.writes) is tuple and len(set(assignment.writes)) == len(assignment.writes)
            and all(path_ok(p) for p in assignment.writes)
            and _scope_allowed(stage, change, assignment.writes, route.mode), "INVALID_STAGE_WRITE_SCOPE")
    scope = dict(route=route.digest, stage=stage.value, writes=list(assignment.writes),
                 workspace=assignment.workspace, branch=assignment.branch,
                 profile=assignment.profile, reviewer=assignment.reviewer,
                 reviewers=list(assignment.reviewers), brief=brief_sha256,
                 priority=assignment.priority, max_runtime_seconds=assignment.max_runtime_seconds,
                 max_retries=assignment.max_retries)
    require(hex_id(brief_sha256) and hex_id(expected_scope_digest)
            and digest(scope) == expected_scope_digest, "STAGE_SCOPE_MISMATCH")
    require(token(assignment.profile) and assignment.profile == assignment.profile.lower()
            and token(assignment.reviewer) and assignment.reviewer == assignment.reviewer.lower()
            and assignment.profile != assignment.reviewer
            and type(assignment.reviewers) is tuple and assignment.reviewers
            and all(token(v) for v in assignment.reviewers)
            and len(set(assignment.reviewers)) == len(assignment.reviewers)
            and assignment.profile not in assignment.reviewers, "INVALID_REVIEW_LANE")
    require(type(assignment.gates) is tuple and all(type(g) is tuple and len(g) == 2
            and gate_id(g[0]) and type(g[1]) is tuple and g[1]
            and all(type(v) is str and v and "\x00" not in v for v in g[1])
            for g in assignment.gates), "INVALID_GATE_COMMANDS")
    gates = {k: list(v) for k, v in assignment.gates}
    require(len(gates) == len(assignment.gates)
            and set(gates) == set(requirement.evidence) - {"BUILD", "ARCH", "SEC", "PLAN"}
            and hex_id(approved_gate_catalog_digest)
            and digest(gates) == approved_gate_catalog_digest, "GATE_CATALOG_MISMATCH")
    require(path_ok(assignment.workspace, absolute=True)
            and positive_int(assignment.priority, 0) and positive_int(assignment.max_runtime_seconds)
            and positive_int(assignment.max_retries), "INVALID_NATIVE_ASSIGNMENT")
    projection = dict(mode="route-stage", change=change, source_sha=target.source_sha,
                      route_input_sha256=target.input_digest,
                      policy_sha256=current_authority.policy_digest, required_acs=[],
                      phases=[dict(id=node, kind="stage", brief=BRIEF, brief_sha256=brief_sha256,
                          profile=assignment.profile, skills=list(requirement.skills), owns=[],
                          writes=sorted(assignment.writes), workspace=assignment.workspace,
                          branch=assignment.branch, priority=assignment.priority,
                          max_runtime_seconds=assignment.max_runtime_seconds,
                          max_retries=assignment.max_retries, depends=[])])
    card = dict(phase=node, stage=stage.value, source_sha=target.source_sha,
                implementer=assignment.profile, reviewer=assignment.reviewer,
                reviewers=list(assignment.reviewers), gates=gates, route_digest=route.digest,
                requirement_digest=requirement.digest, stage_input_digest=target.input_digest)
    binding = dict(schema="ace.sdlc.projection-binding.v1", projection=digest(projection),
                   source_sha=target.source_sha, policy=current_authority.policy_digest,
                   route=route.digest, scope=expected_scope_digest,
                   gate_catalog=approved_gate_catalog_digest, cards={node: card})
    return PreparedProjection(canonical(projection), canonical(binding))
