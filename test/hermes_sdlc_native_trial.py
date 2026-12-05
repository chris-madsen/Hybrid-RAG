"""Integrated, network-disabled native SDLC board conformance.

Actual pinned Hermes DB/dispatcher, A/B/C adapters and D source/worktree checks.
Synthetic owner/reviewer authority, actual trusted fixture commands, controlled subprocesses and a disposable Git fixture;
this is NOT a model session, real Skill execution, sandbox or provider trial.
"""
from contextlib import closing, contextmanager
from dataclasses import replace
from hashlib import sha256
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "test"))
import hermes_sdlc_binding_test as fixture
from integrations.hermes.ace_sdlc_binding import check_activation
from integrations.hermes.ace_sdlc_native import publish_parked_board
from integrations.hermes.ace_sdlc_policy import Observation, Stage, Risk, Mode
from integrations.hermes.ace_sdlc_evidence import observe_checkout, execute_and_publish, run_trusted_offline
from integrations.hermes.ace_sdlc_control import authorize_claim


def git(root, *args):
    return subprocess.check_output(["git", "-C", str(root), *args], text=True,
                                   stderr=subprocess.DEVNULL, timeout=30).strip()


def denied(fn):
    try:
        value = fn()
    except (sqlite3.DatabaseError, RuntimeError, ValueError):
        return
    assert value is False or value is None, "unapproved operation succeeded"


@contextmanager
def board(source):
    with tempfile.TemporaryDirectory(prefix="ace-sdlc-integrated-") as tmp:
        root = Path(tmp).resolve()
        os.environ["HERMES_HOME"] = str(root / "home")
        for key in list(os.environ):
            if key.startswith("HERMES_KANBAN_"):
                os.environ.pop(key)
        sys.path.insert(0, str(source))
        from hermes_cli import kanban_db as kb, kanban_db_connect as kbc
        from hermes_cli import ace_sdlc_guard as g
        from hermes_cli import kanban_db_dispatch as dispatch
        assert Path(g.__file__).resolve().is_relative_to(source)
        routing = fixture.load_peer("ace_sdlc_integrated_routing",
                                    "integrations/hermes/ace-workspace-routing/__init__.py")
        routing.verify_source(source, require_guard=True)
        projector = fixture.load_peer("ace_sdlc_integrated_projector",
                                      "integrations/hermes/ace-sdlc-kanban/projector.py")
        checkout = root / "repo"
        checkout.mkdir()
        git(checkout, "init", "-q")
        git(checkout, "config", "user.email", "fixture@example.invalid")
        git(checkout, "config", "user.name", "Offline fixture")
        (checkout / "fixture.py").write_text("value = 1\nassert value == 1\n")
        git(checkout, "add", "fixture.py")
        git(checkout, "commit", "-qm", "offline fixture")
        fixture.SOURCE = git(checkout, "rev-parse", "HEAD")
        tree = git(checkout, "rev-parse", "HEAD^{tree}")
        verifier = root / "verifier"
        git(checkout, "worktree", "add", "--detach", str(verifier), fixture.SOURCE)
        checked = observe_checkout(verifier, fixture.SOURCE)
        protected = {"fixture.py": sha256((verifier / "fixture.py").read_bytes()).hexdigest()}
        reports = fixture.actual_reports()
        assignments = tuple(
            replace(fixture.assignment(r["canonical"], stage=stage),
                    workspace=str(checkout / ".worktrees" / ("subagent-" + r["canonical"]["phase"] + "-" + stage.value)),
                    gates=tuple((name, (sys.executable, "-I", "-B", "fixture.py"))
                                for name, _ in fixture.assignment(r["canonical"], stage=stage).gates))
            for r in reports for stage in (Stage.I, Stage.V))
        for a in assignments:
            git(checkout, "worktree", "add", "-qb", a.branch, a.workspace, fixture.SOURCE)
        prepared = fixture.compile_bundle(reports, assignments)
        options = dict(expected_manifest_sha256=prepared.projection_digest,
                       expected_source_sha=fixture.SOURCE, expected_policy_sha256=fixture.POLICY)
        db = root / "kanban.db"
        with closing(kbc.connect(db)) as conn:
            denied(lambda: publish_parked_board(conn, db, source, prepared,
                expected_binding_digest="0"*64, board="integrated-fixture", executors=["trusted-publisher"]))
            assert not kb.list_tasks(conn)
            ids, m = publish_parked_board(conn, db, source, prepared,
                expected_binding_digest=prepared.binding_digest, board="integrated-fixture",
                executors=["trusted-publisher"])
            assert len(ids) == 18
            assert publish_parked_board(conn, db, source, prepared,
                expected_binding_digest=prepared.binding_digest, board="integrated-fixture",
                executors=["trusted-publisher"], expected_native_ids=ids) == (ids, m)
        with closing(kbc.connect(db)) as conn:
            def publish(node, action):
                tid = ids[node]
                card = m["cards"][tid]
                t = kb.get_task(conn, tid)
                if action in ("review", "done"):
                    reviews = ({k: dict(verdict="PASS", sha=fixture.SOURCE,
                               reviewer=card["reviewers"][0], artifact="f"*64)
                               for k in ("BUILD", "ARCH", "SEC", "PLAN")} if action == "done" else None)
                    execute_and_publish(conn, db, g, tid, action, checked,
                        expected_manifest_digest=g.digest(m), approved_catalog_digest=g.digest(card["gates"]),
                        protected_files=protected, executor="trusted-publisher",
                        environment="offline-native-fixture", runner=run_trusted_offline,
                        independent_reviews=reviews)
                    return
                event = g.latest_event(conn, tid) if action in ("resume", "claim") else None
                snap = dict(schema=g.SCHEMA, manifest=g.digest(m), board=m["board"], task=tid,
                            phase=card["phase"], stage=card["stage"], action=action,
                            run=t.current_run_id, claim=g.digest(t.claim_lock), event=event,
                            source_sha=card["source_sha"], policy=m["policy"], inputs=m["inputs"],
                            checked_sha=fixture.SOURCE, tree_sha=tree)
                if action == "claim":
                    snap.update(lane=t.status, assignee=t.assignee)
                receipt = dict(snap, snapshot=g.digest(snap), executor="trusted-publisher",
                               environment="synthetic-native-fixture", timestamp=1, artifact="f"*64,
                               verdict="PASS", owner_authorized=True,
                               checks={name: dict(command=argv, exit=0, artifact="f"*64)
                                       for name, argv in card["gates"].items()},
                               reviews={k: dict(verdict="PASS", sha=fixture.SOURCE,
                                               reviewer=card["reviewers"][0], artifact="f"*64)
                                        for k in ("BUILD", "ARCH", "SEC", "PLAN")})
                g.publish_evidence(conn, db, tid, action, snap, receipt)

            def activate(node):
                a = next(a for a in assignments if a.phase + ("-code" if a.kind == "code" else "") == node)
                observed = tuple(Observation(i, "5"*64) for i in a.route.inputs[:-1])
                decision, eligible = check_activation(prepared, a, a.route.inputs, observed,
                    expected_binding_digest=prepared.binding_digest, current_authority=a.current_authority)
                assert eligible and not decision.grants_transition
                t = kb.get_task(conn, ids[node])
                authorize_claim(conn, db, source, checkout, prepared, a, a.route.inputs, observed,
                    expected_binding_digest=prepared.binding_digest, expected_manifest_digest=g.digest(m),
                    native_ids=ids, current_authority=a.current_authority, expected_checkout_sha=fixture.SOURCE,
                    executor="trusted-publisher", resume_blocked=t.status == "blocked")

            yield root, checkout, db, kb, g, dispatch, conn, ids, m, prepared, projector, options, routing, publish, activate


def single_slot(source):
    with board(source) as (_, checkout, db, kb, g, dispatch, conn, ids, m, prepared, projector, options, routing, publish, activate):
        node = "SD01-code"
        tid = ids[node]
        successor = ids["SD01"]
        assert not dispatch._lane_rows(conn, "ready")
        denied(lambda: kb.unblock_task(conn, tid))
        denied(lambda: kb.claim_task(conn, successor))
        activate(node)
        assert [row["id"] for row in dispatch._lane_rows(conn, "ready")] == [tid]
        claim = kb.claim_task(conn, tid)
        assert claim is not None
        context = dict(db=str(db), board=m["board"], task_id=tid, profile=claim.assignee,
                       workspace=claim.workspace_path, branch=claim.branch_name)
        routing.require_managed_board(context)
        routing.managed_checkout_selector(checkout, claim.workspace_path, claim.branch_name)
        denied(lambda: routing.require_managed_board(dict(context, board="foreign-board")))
        denied(lambda: routing.managed_checkout_selector(checkout, claim.workspace_path, "codex/wrong"))
        denied(lambda: kb.complete_task(conn, tid, result="false done", force=True))
        assert kb.get_task(conn, successor).status == "todo"
        publish(node, "review")
        assert kb.request_review(conn, tid, reviewer=m["cards"][tid]["reviewer"],
                                 summary="fixture handoff", expected_run_id=claim.current_run_id)
        assert kb.claim_review_task(conn, tid) is None
        publish(node, "claim")
        review = kb.claim_review_task(conn, tid)
        assert review is not None
        denied(lambda: kb.complete_task(conn, tid, result="unverified review", expected_run_id=review.current_run_id))
        publish(node, "done")
        assert kb.complete_task(conn, tid, result="verified fixture", expected_run_id=review.current_run_id)
        assert kb.get_task(conn, successor).status == "ready"
        assert kb.claim_task(conn, successor) is None
        assert not dispatch._lane_rows(conn, "ready")
        assert projector.reconcile(conn, prepared.projection, expected_native_ids=ids,
            reviewers={p: m["cards"][tid]["reviewer"] for p, tid in ids.items()}, **options) == ids
        print("Integrated parked graph -> exact guard -> protected native claim/review/release PASS")


def host_admission(source):
    with board(source) as (_, _, _, kb, _, dispatch, conn, ids, m, _, _, _, _, _, activate):
        assert "budget" not in m
        activate("SD01-code")
        activate("SD01-code")
        assert kb.claim_task(conn, ids["SD01-code"]) is not None
        assert not dispatch._lane_rows(conn, "ready")
        print("Protected host claim without token or cost accounting PASS")


if __name__ == "__main__":
    source = Path(sys.argv[1]).resolve(strict=True)
    single_slot(source)
    from hermes_sdlc_parallel_trial import parallel
    from hermes_sdlc_route_native_trial import qualify_route
    parallel(source, board)
    host_admission(source)
    for risk, mode in ((Risk.T2,Mode.STANDARD),(Risk.T0,Mode.STANDARD),(Risk.T0,Mode.HOTFIX)):
        qualify_route(source, git, ROOT, risk, mode)
