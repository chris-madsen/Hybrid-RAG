"""Owner entry for real native SDLC boards, not a model-facing orchestrator.

The typed API takes authenticated owner inputs and independently verified
observations. Hermes owns dispatch and execution; the protected board owns
state. Use fresh board epochs when input/policy/authority changes.
"""
from dataclasses import asdict
import hashlib
from pathlib import Path
import re

from .ace_sdlc_binding import (Assignment, PreparedProjection, canonical, digest,
    hex_id, path_ok, require, prepare_projection, check_activation)
from .ace_sdlc_policy import Stage, DecisionCode, next_stage
from .ace_sdlc_route_stage import prepare_route_stage, BRIEF, _scope_allowed
from .ace_sdlc_native import publish_parked_board, _peer
from .ace_sdlc_runtime import (validate_settings, host_path, activate_initial,
    _read_blob, _git, _checkout)
from .ace_sdlc_evidence import observe_checkout
from .ace_sdlc_synthesis import NeutralInput


def bind_runtime(prepared, settings, *, expected_runtime_digest):
    """Select native Goal and bind the independently approved runtime settings."""
    require(type(prepared) is PreparedProjection, "INVALID_PREPARED_PROJECTION")
    projection, binding = prepared.projection, prepared.binding
    require(binding["projection"] == prepared.projection_digest, "ALTERED_PROJECTION")
    validate_settings(settings, binding["cards"])
    require(hex_id(expected_runtime_digest) and digest(settings) == expected_runtime_digest,
            "RUNTIME_CONFIG_MISMATCH")
    for p in projection["phases"]:
        p["goal_mode"] = True
        binding["cards"][p["id"]]["goal_mode"] = True
    binding.update(runtime=expected_runtime_digest, projection=digest(projection))
    return PreparedProjection(canonical(projection), canonical(binding))


def publish_runtime(conn, db, source, prepared, settings, *, expected_runtime_digest,
                    board, expected_native_ids=None):
    """Seal, install owner authorization, and release approved initial roots."""
    bound = bind_runtime(prepared, settings, expected_runtime_digest=expected_runtime_digest)
    from hermes_cli import kanban_db as kb, ace_sdlc_guard as g
    # Verify exact dedicated registered worktrees and native source before
    # publication. Profile provisioning and worker OS isolation are deployment inputs.
    routing = _peer("ace_sdlc_entry_routing","ace-workspace-routing/__init__.py")
    routing.verify_source(source, require_guard=True)
    for node in bound.projection["phases"]:
        if expected_native_ids is not None:
            continue  # Native reconciliation verifies the sealed graph; completed worktrees may be cleaned.
        checkout = Path(node["workspace"])
        root = checkout.parent.parent
        routing.managed_checkout_selector(root,str(checkout),node["branch"])
        if expected_native_ids is None:
            head = _git(checkout,"rev-parse","HEAD").decode().strip()
            checked = observe_checkout(checkout,head)
            from .ace_sdlc_evidence import require_ancestor
            require_ancestor(checked,bound.projection["source_sha"])
            require(hashlib.sha256(_git(checkout,"show",bound.projection["source_sha"]+":"+node["brief"])).hexdigest()
                    == node["brief_sha256"],"PHASE_BRIEF_CHANGED")
    ids, manifest = publish_parked_board(conn,db,source,bound,
        expected_binding_digest=bound.binding_digest,board=board,
        executors=[settings["executor"]],expected_native_ids=expected_native_ids)
    path = host_path(db)
    if path.exists() or path.is_symlink():
        require(g.protected_json(path) == settings,"RUNTIME_CONFIG_CHANGED")
    else:
        require(expected_native_ids is None,"MISSING_EXISTING_RUNTIME_CONFIG")
        g._atomic_json(path,settings)
    activate_initial(conn,kb,g)
    return ids,manifest,bound


def enter_stage(conn, db, source, assignment, inputs, observations, *, authority,
                scope_digest, gate_catalog_digest, brief_digest, settings,
                runtime_digest, board, expected_native_ids=None):
    prepared = prepare_route_stage(assignment,inputs,observations,
        expected_scope_digest=scope_digest,approved_gate_catalog_digest=gate_catalog_digest,
        brief_sha256=brief_digest,current_authority=authority)
    require(settings["approved"] == [assignment.phase],"INVALID_STAGE_AUTHORIZATION")
    return publish_runtime(conn,db,source,prepared,settings,expected_runtime_digest=runtime_digest,
                           board=board,expected_native_ids=expected_native_ids)


def enter_phases(conn, db, source, reports, assignments, observations, *, source_sha,
                 policy_digest, canonical_digest, gate_catalog_digest, settings,
                 runtime_digest, board, expected_native_ids=None):
    """Admit code and dependent verification on verified canonical facts.

    Verification may wait for its own exact code card. Its missing I
    observation is not fabricated; the native prerequisite must be done with
    a protected receipt and its accepted head must be in the verifier tree.
    """
    prepared = prepare_projection(reports,assignments,source_sha=source_sha,
        policy_digest=policy_digest,expected_canonical_digest=canonical_digest,
        expected_gate_catalog_digest=gate_catalog_digest)
    by_node = {a.phase+("-code" if a.kind=="code" else ""):a for a in assignments}
    require(type(observations) is dict and set(observations) == set(by_node),
            "MISSING_PHASE_OBSERVATIONS")
    eligible = set()
    for node,a in by_node.items():
        result, ok = check_activation(prepared,a,a.route.inputs,observations[node],
            expected_binding_digest=prepared.binding_digest,current_authority=a.current_authority)
        if ok:
            eligible.add(node)
            continue
        if a.kind == "verify" and result.code is DecisionCode.PREREQUISITE_REQUIRED and result.stage is Stage.I:
            code = by_node.get(a.phase+"-code")
            stage_input = next(i for i in a.route.inputs if i.stage is Stage.I)
            require(code is not None and code.route.inputs[-1] == stage_input
                    and a.route.inputs[-1].stage is Stage.V
                    and Stage.V in a.current_authority.allowed_stages
                    and Stage.V not in a.current_authority.blocked_material_stages,
                    "VERIFY_PREREQUISITE_MISMATCH")
            # The exact code card must independently be eligible; the native
            # graph and evidence publisher enforce its accepted output later.
            code_result, code_ok = check_activation(prepared,code,code.route.inputs,
                observations[a.phase+"-code"],expected_binding_digest=prepared.binding_digest,
                current_authority=code.current_authority)
            if code_ok:
                eligible.add(node)
    require(set(settings["approved"]) <= eligible and settings["approved"],
            "UNAUTHORIZED_PHASE_ACTIVATION")
    return publish_runtime(conn,db,source,prepared,settings,expected_runtime_digest=runtime_digest,
                           board=board,expected_native_ids=expected_native_ids)


def prepare_planning(roles, inputs, observations, *, neutral, neutral_path, required_acs,
                     authority, approved_scope_digest, approved_gate_catalog_digest, brief_digest):
    """Build the native A/B -> C graph on one verified frozen neutral input.

    A and B have disjoint private source repositories and profiles. Only C
    owns canonical write scope. The native dispatcher, not this function,
    claims the two roots and releases C after both protected completions.
    """
    require(type(roles) is dict and set(roles)=={"A","B","C"}
            and all(type(a) is Assignment for a in roles.values()),"INVALID_PLANNING_ROLES")
    require(type(neutral) is NeutralInput and path_ok(neutral_path),"INVALID_NEUTRAL_INPUT")
    neutral.validate()
    route = roles["C"].route
    decision = next_stage(route,inputs,observations,current_authority=authority)
    require(decision.code is DecisionCode.STAGE_REQUIRED and decision.stage in (Stage.A,Stage.X),
            "PLANNING_STAGE_NOT_ELIGIBLE")
    stage = decision.stage
    requirement = next(x for x in route.requirements if x.stage is stage)
    target = next(x for x in route.inputs if x.stage is stage)
    change = route.request.change_id
    require(target.source_sha == neutral.source_sha and target.input_digest == digest(asdict(neutral))
            and authority.policy_digest == neutral.policy_digest and hex_id(brief_digest),"NEUTRAL_SCOPE_MISMATCH")
    require(type(required_acs) is tuple and required_acs and len(set(required_acs))==len(required_acs),
            "MISSING_COMPARISON_ACS")
    scopes, cards, phases, repositories, profiles, gates_all = {},{},[],[],set(),{}
    for role,kind in (("A","plan-a"),("B","plan-b"),("C","synthesis")):
        a = roles[role]
        node = "plan-"+role
        require(a.phase == node and a.kind == kind and a.route == route
                and a.current_authority == authority,"PLANNING_ASSIGNMENT_CHANGED")
        require(a.profile not in profiles and a.reviewer not in profiles,"SHARED_PLANNING_PROFILE")
        profiles.add(a.profile)
        if a.reviewer is not None:
            require(a.reviewer != a.profile,"SHARED_REVIEW_PROFILE")
            profiles.add(a.reviewer)
        workspace = Path(a.workspace)
        repo = workspace.parent.parent
        require(workspace.resolve(strict=True)==workspace and repo.resolve(strict=True)==repo,
                "INVALID_PLANNING_CHECKOUT")
        routing = _peer("ace_sdlc_planning_routing","ace-workspace-routing/__init__.py")
        routing.managed_checkout_selector(repo,a.workspace,a.branch)
        checked = observe_checkout(workspace,neutral.source_sha)
        common = Path(_git(workspace,"rev-parse","--path-format=absolute","--git-common-dir").decode().strip()).resolve()
        require(common == (repo/".git").resolve() and common not in repositories
                and not (common/"objects/info/alternates").exists()
                and all(not common.parent.is_relative_to(p.parent) and not p.parent.is_relative_to(common.parent)
                        for p in repositories),"SHARED_PLANNING_GIT_STORE")
        repositories.append(common)
        bundle = _read_blob(repo,neutral.source_sha,neutral_path)
        require(hashlib.sha256(bundle.encode("utf-8")).hexdigest()==neutral.bundle_digest,
                "NEUTRAL_BUNDLE_CHANGED")
        require(hashlib.sha256(_git(repo,"show",neutral.source_sha+":"+BRIEF)).hexdigest()==brief_digest,
                "PLANNING_BRIEF_CHANGED")
        require(type(a.writes) is tuple and a.writes and all(path_ok(w) for w in a.writes),
                "INVALID_PLANNING_WRITE_SCOPE")
        if role=="C":
            require(_scope_allowed(stage,change,a.writes,route.mode) and a.reviewer is not None,
                    "INVALID_CANONICAL_SYNTHESIS_SCOPE")
        else:
            require(len(a.writes)==1 and a.writes[0].startswith("docs/research/") and a.reviewer is None,
                    "PRIVATE_CANDIDATE_ARTIFACT_REQUIRED")
        gates = {k:list(v) for k,v in a.gates}
        required = (set(requirement.evidence)-{"BUILD","ARCH","SEC","PLAN"} if role=="C"
                    else {"candidate-output","frozen-neutral-input"})
        require(set(gates)==required and len(gates)==len(a.gates),"PLANNING_GATE_CATALOG_MISMATCH")
        gates_all[node] = gates
        scopes[node] = dict(profile=a.profile,reviewer=a.reviewer,reviewers=list(a.reviewers),
            workspace=a.workspace,branch=a.branch,writes=list(a.writes),priority=a.priority,
            max_runtime_seconds=a.max_runtime_seconds,max_retries=a.max_retries)
        phases.append(dict(id=node,kind=kind,brief=BRIEF,brief_sha256=brief_digest,
            profile=a.profile,skills=[] if role=="A" else list(requirement.skills),
            owns=list(required_acs) if role=="C" else [],writes=list(a.writes),
            workspace=a.workspace,branch=a.branch,priority=a.priority,
            max_runtime_seconds=a.max_runtime_seconds,max_retries=a.max_retries,
            neutral_path=neutral_path,depends=[dict(phase="plan-"+p,kind="integration") for p in ("A","B")] if role=="C" else []))
        cards[node] = dict(phase=node,stage=stage.value,source_sha=neutral.source_sha,
            implementer=a.profile,reviewer=a.reviewer,reviewers=list(a.reviewers),gates=gates,
            route_digest=route.digest,requirement_digest=requirement.digest,stage_input_digest=target.input_digest,
            planning=dict(role=role,neutral=digest(asdict(neutral)),repository=str(repo),
                artifact=a.writes[0] if role!="C" else None,neutral_path=neutral_path))
    require(digest(dict(route=route.digest,neutral=asdict(neutral),neutral_path=neutral_path,
        acs=list(required_acs),brief=brief_digest,scopes=scopes))==approved_scope_digest,
        "PLANNING_SCOPE_MISMATCH")
    require(digest(gates_all)==approved_gate_catalog_digest,"PLANNING_GATE_CATALOG_MISMATCH")
    projection = dict(mode="planning",change=change,source_sha=neutral.source_sha,
        policy_sha256=neutral.policy_digest,route_input_sha256=digest(asdict(neutral)),
        required_acs=list(required_acs),phases=phases)
    binding = dict(schema="ace.sdlc.projection-binding.v1",projection=digest(projection),
        source_sha=neutral.source_sha,policy=neutral.policy_digest,route=route.digest,
        scope=approved_scope_digest,gate_catalog=approved_gate_catalog_digest,cards=cards)
    return PreparedProjection(canonical(projection),canonical(binding))


def enter_planning(conn,db,source,roles,inputs,observations,*,neutral,neutral_path,
                   required_acs,authority,scope_digest,gate_catalog_digest,brief_digest,
                   settings,runtime_digest,board,expected_native_ids=None):
    prepared = prepare_planning(roles,inputs,observations,neutral=neutral,neutral_path=neutral_path,
        required_acs=required_acs,authority=authority,approved_scope_digest=scope_digest,
        approved_gate_catalog_digest=gate_catalog_digest,brief_digest=brief_digest)
    require(set(settings["approved"])==set(prepared.binding["cards"]),"PLANNING_SCOPE_NOT_APPROVED")
    return publish_runtime(conn,db,source,prepared,settings,expected_runtime_digest=runtime_digest,
        board=board,expected_native_ids=expected_native_ids)

def record_reviews(conn, db, source, task_id, record):
    """Import independently verified review evidence from the protected owner.

    This is not a reviewer generator. The caller authenticates actual reviewers
    and artifacts; a model summary must never be treated as this record.
    """
    from hermes_cli import kanban_db as kb, ace_sdlc_guard as g
    from .ace_sdlc_runtime import runtime_context, review_path
    routing = _peer("ace_sdlc_review_routing","ace-workspace-routing/__init__.py")
    routing.verify_source(source,require_guard=True)
    actual_db,manifest,_ = runtime_context(conn,g)
    require(actual_db == Path(db),"WRONG_BOARD_CONNECTION")
    task = kb.get_task(conn,task_id)
    card = manifest["cards"].get(task_id)
    require(task is not None and card is not None and task.status=="running"
            and card.get("reviewer")==task.assignee and type(task.current_run_id) is int,
            "NOT_ACTIVE_REVIEW")
    checked = _checkout(task)
    require(type(record) is dict and set(record)=={"task","run","sha","reviews"}
            and record["task"]==task_id and record["run"]==task.current_run_id
            and record["sha"]==checked.commit,"STALE_INDEPENDENT_REVIEWS")
    reviews = record["reviews"]
    require(type(reviews) is dict and set(reviews)=={"BUILD","ARCH","SEC","PLAN"},
            "INDEPENDENT_REVIEW_REQUIRED")
    for item in reviews.values():
        require(type(item) is dict and item.get("verdict")=="PASS"
                and item.get("sha")==checked.commit and item.get("reviewer") in card["reviewers"]
                and hex_id(item.get("artifact")),"INVALID_INDEPENDENT_REVIEW")
    g._atomic_json(review_path(actual_db,g,task_id),record)
