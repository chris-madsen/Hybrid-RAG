"""Actual pinned native stage-only route lifecycle, with offline fixture gates.

The owner/reviewer observations are deterministic fixtures, not a model
session or independent human review. No provider egress.
"""
from contextlib import closing
from hashlib import sha256
from pathlib import Path
import os
import sys
import tempfile
import time

from integrations.hermes.ace_sdlc_binding import Assignment, digest
from integrations.hermes.ace_sdlc_policy import (Request, Authority, Risk, Mode, Intent,
    Stage, StageInput, Observation, build_manifest, select_route, stage_requirement,
    next_stage, DecisionCode)
from integrations.hermes.ace_sdlc_route_stage import prepare_route_stage, BRIEF
from integrations.hermes.ace_sdlc_native import publish_parked_board
from integrations.hermes.ace_sdlc_control import authorize_claim
from integrations.hermes.ace_sdlc_budget_native import NativeBudget, contract
from integrations.hermes.ace_sdlc_loop_policy import Limits
from integrations.hermes.ace_sdlc_evidence import observe_checkout, execute_and_publish, run_trusted_offline


def qualify_route(source, git, repo_root, risk, mode):
    with tempfile.TemporaryDirectory(prefix="ace-sdlc-route-") as tmp:
        root = Path(tmp).resolve()
        os.environ["HERMES_HOME"] = str(root / "home")
        from hermes_cli import kanban_db as kb, kanban_db_connect as kbc, ace_sdlc_guard as g
        repo = root / "repo"
        repo.mkdir()
        git(repo, "init", "-q")
        git(repo, "config", "user.email", "fixture@example.invalid")
        git(repo, "config", "user.name", "Offline fixture")
        (repo / "fixture.py").write_text("assert 4 * 3 == 12\n")
        git(repo, "add", "fixture.py")
        git(repo, "commit", "-qm", "fixture")
        sha = git(repo, "rev-parse", "HEAD")
        verifier = root / "verifier"
        git(repo, "worktree", "add", "--detach", str(verifier), sha)
        checked = observe_checkout(verifier, sha)
        protected = {"fixture.py":sha256((verifier / "fixture.py").read_bytes()).hexdigest()}
        brief = sha256((repo_root / BRIEF).read_bytes()).hexdigest()
        req = Request("route-native-fixture", "example", risk, mode, Intent.FULL)
        auth = Authority(req.digest, risk, tuple(Stage), True, True, True, "2"*64)
        selected = select_route(req, auth)
        inputs = tuple(StageInput(s, "example", None, sha, digest([s.value,sha]), auth.policy_digest,
                    stage_requirement(s, selected.risk, selected.mode).digest) for s in selected.route)
        route = build_manifest(req, auth, inputs)
        observations = ()
        completed = []
        for stage in selected.route:
            decision = next_stage(route, inputs, observations, current_authority=auth)
            if stage is Stage.I and risk is Risk.T2:
                assert decision.code is DecisionCode.PHASE_REQUIRED
                break
            assert decision.code is DecisionCode.STAGE_REQUIRED and decision.stage is stage
            node = "route-"+stage.value
            workspace = repo / ".worktrees" / ("subagent-"+node)
            branch = "codex/"+node
            git(repo, "worktree", "add", "-qb", branch, str(workspace), sha)
            requirement = stage_requirement(stage, selected.risk, selected.mode)
            gates = tuple((n,(sys.executable,"-I","-B","fixture.py")) for n in requirement.evidence
                          if n not in ("BUILD","ARCH","SEC","PLAN"))
            a = Assignment(node,"stage",route,auth,"worker",str(workspace),branch,
                           ("fixture.py",) if stage is Stage.I else (),gates,"review",
                           ("independent-fixture",),1,60,2)
            scope = dict(route=route.digest,stage=stage.value,writes=list(a.writes),workspace=a.workspace,
                         branch=a.branch,profile=a.profile,reviewer=a.reviewer,reviewers=list(a.reviewers),
                         brief=brief,priority=a.priority,max_runtime_seconds=a.max_runtime_seconds,
                         max_retries=a.max_retries)
            catalog = digest({n:list(cmd) for n,cmd in gates})
            prepared = prepare_route_stage(a,inputs,observations,expected_scope_digest=digest(scope),
                approved_gate_catalog_digest=catalog,brief_sha256=brief,current_authority=auth)
            board_dir = root / node
            board_dir.mkdir(mode=0o700)
            db = board_dir / "kanban.db"
            with closing(kbc.connect(db)) as conn:
                ids,m = publish_parked_board(conn,db,source,prepared,
                    expected_binding_digest=prepared.binding_digest,board=node,executors=["fixture-executor"],
                    budget=contract(Limits(120_000,20,20,8,2,2,2,2),
                                    started_at_ms=time.time_ns()//1_000_000))
                tid=ids[node]
                def authorize(attempt,resume):
                    return authorize_claim(conn,db,source,repo,prepared,a,inputs,observations,
                        expected_binding_digest=prepared.binding_digest,expected_manifest_digest=digest(m),
                        native_ids=ids,current_authority=auth,expected_checkout_sha=sha,
                        executor="fixture-executor",attempt_id=attempt,resume_blocked=resume)
                def gate(action,reviews=None):
                    return execute_and_publish(conn,db,g,tid,action,checked,
                        expected_manifest_digest=digest(m),approved_catalog_digest=catalog,
                        protected_files=protected,executor="fixture-executor",
                        environment="offline-route-fixture",runner=run_trusted_offline,
                        independent_reviews=reviews)
                assert kb.claim_task(conn,tid) is None
                authorize("impl-"+node,True)
                claim=kb.claim_task(conn,tid)
                assert claim is not None
                gate("review")
                assert kb.request_review(conn,tid,reviewer="review",summary="fixture",
                                         expected_run_id=claim.current_run_id)
                budget=NativeBudget(conn,db,g,expected_manifest_digest=digest(m))
                budget.settle("impl-"+node,actual_tokens=0,actual_cost_micros=0)
                assert kb.claim_review_task(conn,tid) is None
                authorize("review-"+node,False)
                review=kb.claim_review_task(conn,tid)
                assert review is not None
                reviews={axis:dict(verdict="PASS",sha=sha,reviewer="independent-fixture",
                                  artifact=digest([node,axis,"fixture"]))
                         for axis in ("BUILD","ARCH","SEC","PLAN")}
                receipt=gate("done",reviews)
                assert kb.complete_task(conn,tid,result="fixture",expected_run_id=review.current_run_id)
                budget.settle("review-"+node,actual_tokens=0,actual_cost_micros=0)
                observations=(*observations,Observation(next(i for i in inputs if i.stage is stage),receipt))
                completed.append(stage.value)
        expected = ["R","S","A","P","X"] if risk is Risk.T2 else [s.value for s in selected.route]
        assert completed == expected
        if risk is not Risk.T2:
            assert next_stage(route,inputs,observations,current_authority=auth).code is DecisionCode.SCOPE_COMPLETE
        print("Native route-stage fixture PASS:",risk.value,mode.value,",".join(completed))
