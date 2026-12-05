"""Owner-side composition of policy, native budget and protected control receipts.

The caller is the protected host, not a model tool. This code consumes verified
authority and observations; it cannot authenticate their human source itself.
It never starts a dispatcher, issues an egress permit or approves G02.
"""
import time
from pathlib import Path

from .ace_sdlc_binding import (Assignment, PreparedProjection, check_activation,
    digest, guard_manifest, require, hex_id)
from .ace_sdlc_route_stage import prepare_route_stage
from .ace_sdlc_native import _peer
from .ace_sdlc_evidence import observe_checkout, require_ancestor, predecessor_heads
from .ace_sdlc_budget_native import NativeBudget
from .ace_sdlc_loop_policy import Reservation, LoopCode


def authorize_claim(conn, db, source, root, prepared, assignment, current_inputs, observations,
                    *, expected_binding_digest, expected_manifest_digest, native_ids,
                    current_authority, expected_checkout_sha, executor, attempt_id,
                    resume_blocked=False):
    """Prepare a protected claim receipt for the exact eligible native card.

    Blocked cards need an explicit resume request. Source inputs and all
    observations must already have been independently verified by the owner.
    The guard rechecks the budget reservation and current native event in the
    actual claim transaction. An interrupted reservation is retained; reissue
    the same reservation identity rather than silently resetting its budget.
    """
    require(type(prepared) is PreparedProjection and type(assignment) is Assignment
            and hex_id(expected_binding_digest) and prepared.binding_digest == expected_binding_digest
            and type(resume_blocked) is bool, "INVALID_CONTROL_SCOPE")
    binding, projection = prepared.binding, prepared.projection
    require(binding["projection"] == prepared.projection_digest, "ALTERED_PROJECTION")
    if assignment.kind == "stage":
        rebuilt = prepare_route_stage(assignment, current_inputs, observations,
            expected_scope_digest=binding["scope"], approved_gate_catalog_digest=binding["gate_catalog"],
            brief_sha256=projection["phases"][0]["brief_sha256"], current_authority=current_authority)
        require(rebuilt == prepared, "STAGE_BINDING_CHANGED")
        node = assignment.phase
    else:
        _, eligible = check_activation(prepared, assignment, current_inputs, observations,
            expected_binding_digest=expected_binding_digest, current_authority=current_authority)
        require(eligible, "PHASE_NOT_ELIGIBLE")
        node = assignment.phase + ("-code" if assignment.kind == "code" else "")
    card = binding["cards"][node]
    phase = next(p for p in projection["phases"] if p["id"] == node)
    require(phase["profile"] == assignment.profile and phase["workspace"] == assignment.workspace
            and phase["branch"] == assignment.branch and phase["writes"] == sorted(assignment.writes)
            and phase["priority"] == assignment.priority
            and phase["max_runtime_seconds"] == assignment.max_runtime_seconds
            and phase["max_retries"] == assignment.max_retries
            and card["reviewer"] == assignment.reviewer and card["reviewers"] == list(assignment.reviewers)
            and card["gates"] == {k:list(v) for k,v in assignment.gates}, "ASSIGNMENT_CHANGED")

    routing = _peer("ace_sdlc_control_routing", "ace-workspace-routing/__init__.py")
    source = routing.verify_source(source, require_guard=True)
    from hermes_cli import kanban_db as kb, ace_sdlc_guard as g
    for mod, name in ((kb,"kanban_db.py"),(g,"ace_sdlc_guard.py")):
        require(Path(mod.__file__).resolve() == source / "hermes_cli" / name, "WRONG_NATIVE_MODULE")
    db = Path(db)
    require(db.is_absolute() and db.resolve(strict=True) == db
            and Path(conn.execute("PRAGMA database_list").fetchone()[2]).resolve() == db
            and not conn.in_transaction, "WRONG_BOARD_CONNECTION")
    g.attach(conn, db)
    require(g.is_sealed(conn), "UNSEALED_BOARD")
    m = g.validate_manifest(g.protected_json(g.manifest_path(db)))
    require(hex_id(expected_manifest_digest) and digest(m) == expected_manifest_digest
            and m.get("budget") is not None and executor in m["executors"], "UNTRUSTED_CONTROL_CONTEXT")
    actual = guard_manifest(prepared, expected_binding_digest=expected_binding_digest,
                            board=m["board"], graph_digest=g.graph_digest(conn),
                            native_ids=native_ids, executors=m["executors"])
    actual["budget"] = m["budget"]
    require(actual == m, "CONTROL_MANIFEST_CHANGED")
    task = native_ids[node]
    t = kb.get_task(conn, task)
    require(t is not None and t.workspace_path == phase["workspace"] and t.branch_name == phase["branch"],
            "NATIVE_ASSIGNMENT_CHANGED")
    routing.managed_checkout_selector(root, t.workspace_path, t.branch_name)
    checkout = observe_checkout(Path(t.workspace_path), expected_checkout_sha)
    require_ancestor(checkout, card["source_sha"])
    for head in predecessor_heads(conn, task):
        require_ancestor(checkout, head)

    budget = NativeBudget(conn, db, g, expected_manifest_digest=expected_manifest_digest)
    state = budget.read()
    require(not state.paused and not state.cancelled and state.settled_tokens is not None
            and state.settled_cost_micros is not None, "BUDGET_UNAVAILABLE")

    def publish(action, reservation=None):
        task_row = kb.get_task(conn, task)
        snap = dict(schema=g.SCHEMA, manifest=digest(m), board=m["board"], task=task,
                    phase=card["phase"], stage=card["stage"], action=action,
                    run=task_row.current_run_id, claim=digest(task_row.claim_lock),
                    event=g.latest_event(conn, task), source_sha=card["source_sha"],
                    policy=m["policy"], inputs=m["inputs"], checked_sha=checkout.commit,
                    tree_sha=checkout.tree)
        if action == "claim":
            snap.update(lane=task_row.status, assignee=task_row.assignee, reservation=reservation)
        receipt = dict(snap, snapshot=digest(snap), executor=executor, environment="protected-host-control",
                       timestamp=int(time.time()), artifact=digest({"scope": binding, "control": snap}),
                       verdict="PASS", owner_authorized=True)
        require(observe_checkout(checkout.path, checkout.commit) == checkout, "CONTROL_SOURCE_CHANGED")
        g.publish_evidence(conn, db, task, action, snap, receipt)

    if t.status in ("blocked", "scheduled", "triage"):
        require(resume_blocked, "EXPLICIT_RESUME_REQUIRED")
        publish("resume")
        require(kb.unblock_task(conn, task), "NATIVE_RESUME_FAILED")
    else:
        require(not resume_blocked, "UNEXPECTED_RESUME")
    current = kb.get_task(conn, task)
    require(current.status in ("ready", "review"), "NATIVE_CARD_NOT_ELIGIBLE")
    result = budget.reserve(task, Reservation(attempt_id, 1, 0), purpose="dispatch")
    require(result.code is LoopCode.RESERVATION_REQUIRED, "BUDGET_RESERVATION_DENIED")
    publish("claim", attempt_id)
    require(g.claim_allowed(conn, task), "PROTECTED_CLAIM_NOT_READY")
    return task
