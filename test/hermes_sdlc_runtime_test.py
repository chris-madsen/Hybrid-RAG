"""Focused native SDLC runtime contracts; no model or provider calls."""
from contextlib import closing
from dataclasses import replace
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from hermes_sdlc_route_stage_test import RouteStageTest
from hermes_sdlc_binding_test import load_peer
from integrations.hermes.ace_sdlc_binding import digest
from integrations.hermes.ace_sdlc_entry import bind_runtime, enter_stage, record_reviews
from integrations.hermes.ace_sdlc_policy import Risk, Mode, Stage, build_manifest, PolicyError
from integrations.hermes.ace_sdlc_evidence import run_trusted_offline


def settings(nodes, protected):
    return dict(executor="fixture",docker="/usr/bin/docker",
                image="fixture@sha256:"+"f"*64,approved=list(nodes),
                protected_files={n:protected for n in nodes})


def git(root,*args):
    return subprocess.check_output(["git","-C",str(root),*args],stderr=subprocess.DEVNULL,
                                   text=True,timeout=30).strip()


class RuntimeBindingTest(unittest.TestCase):
    def test_goal_and_exact_runtime_scope(self):
        fixture=RouteStageTest()
        prepared=fixture.prepare(*fixture.make(Risk.T0,Mode.STANDARD,Stage.R))
        config=settings(["route-R"],{"fixture.py":"a"*64})
        bound=bind_runtime(prepared,config,expected_runtime_digest=digest(config))
        self.assertTrue(bound.projection["phases"][0]["goal_mode"])
        self.assertTrue(bound.binding["cards"]["route-R"]["goal_mode"])
        self.assertEqual(bound.binding["runtime"],digest(config))
        self.assertFalse(bound.grants_egress)
        p=load_peer("runtime_projection","integrations/hermes/ace-sdlc-kanban/projector.py")
        p.validate(bound.projection,expected_manifest_sha256=bound.projection_digest,
                   expected_source_sha="1"*40,expected_policy_sha256="2"*64)
        with self.assertRaises(PolicyError):
            bind_runtime(prepared,config,expected_runtime_digest="0"*64)

    def test_private_planning_mounts(self):
        plugin=load_peer("runtime_planning_mounts","integrations/hermes/ace-workspace-routing/__init__.py")
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp).resolve()
            terminal=plugin.docker_worktree_settings(root,{})
            plugin.check_private_planning_mounts(root,terminal)
            terminal["docker_volumes"].append("/tmp/shared:/shared")
            with self.assertRaisesRegex(RuntimeError,"PLANNING_SHARED_MOUNT_DENIED"):
                plugin.check_private_planning_mounts(root,terminal)

    def test_planning_fan_in_no_shared_candidate_scope(self):
        p=load_peer("runtime_planning_projection","integrations/hermes/ace-sdlc-kanban/projector.py")
        phases=[]
        for role,kind in (("A","plan-a"),("B","plan-b"),("C","synthesis")):
            phases.append(dict(id="plan-"+role,kind=kind,brief="docs/operations/ai-assisted-sdlc.md",
                brief_sha256="a"*64,profile="role-"+role.lower(),skills=[] if role=="A" else ["ace-sdlc"],
                owns=["AC1"] if role=="C" else [],
                writes=["openspec/changes/example/design.md"] if role=="C" else ["docs/research/"+role+".md"],
                workspace="/"+role+"/.worktrees/subagent-plan",branch="codex/plan-"+role,
                priority=1,max_runtime_seconds=60,max_retries=2,neutral_path="neutral.md",
                depends=[dict(phase="plan-"+v,kind="integration") for v in ("A","B")] if role=="C" else []))
        data=dict(mode="planning",change="example",source_sha="1"*40,policy_sha256="2"*64,
                  route_input_sha256="3"*64,required_acs=["AC1"],phases=phases)
        def validate():
            return p.validate(data,expected_manifest_sha256=p.digest(data),
                expected_source_sha="1"*40,expected_policy_sha256="2"*64)
        _,order=validate()
        self.assertEqual(order[-1],"plan-C")
        phases[2]["depends"].pop()
        with self.assertRaises(p.ProjectionError):
            validate()


def native_trial(source):
    """Actual patched DB, admission refresh and handoff, controlled native identity.

    The gate runs an actual command in the CI network namespace. The fixture
    substitutes only Docker execution and real independent reviewer identity.
    """
    sys.path.insert(0,str(source))
    from hermes_cli import kanban_db as kb, kanban_db_connect as kbc, ace_sdlc_guard as g
    from hermes_cli import kanban_db_dispatch as dispatch
    from hermes_cli import ace_sdlc_runtime as runtime
    with tempfile.TemporaryDirectory(prefix="ace-runtime-") as tmp:
        root=Path(tmp).resolve()
        os.environ["HERMES_HOME"]=str(root/"home")
        home=root/"home"
        home.mkdir(mode=0o700)
        installer=load_peer("runtime_skill_installer","scripts/install-hermes-worktree-routing.py")
        installer.install_managed_skills(ROOT,source,home)
        from hermes_constants import set_hermes_home_override, reset_hermes_home_override
        from agent.skill_commands import build_preloaded_skills_prompt
        home_token=set_hermes_home_override(home)
        try:
            identifiers=runtime.managed_skill_identifiers(["ace-sdlc","sdlc-review"],"fixture")
            prompt,loaded,missing=build_preloaded_skills_prompt(identifiers,task_id="fixture")
            assert prompt and set(loaded)=={"ace-sdlc","sdlc-review"} and not missing
            skill=home/"skills/ace-managed/ace-sdlc/SKILL.md"
            original=skill.read_bytes()
            skill.write_bytes(original+b"\nchanged")
            try:
                runtime.managed_skill_identifiers(["ace-sdlc"],"fixture")
            except ValueError:
                pass
            else:
                raise AssertionError("Changed protected Skill was admitted")
            finally:
                skill.write_bytes(original)
        finally:
            reset_hermes_home_override(home_token)
        repo=root/"repo"
        repo.mkdir()
        git(repo,"init","-q")
        git(repo,"config","user.email","fixture@example.invalid")
        git(repo,"config","user.name","Offline fixture")
        brief=repo/"docs/operations/ai-assisted-sdlc.md"
        brief.parent.mkdir(parents=True)
        brief.write_text("Fixture stage instructions\n")
        (repo/"fixture.py").write_text("assert 2+2==4\n")
        git(repo,"add",".")
        git(repo,"commit","-qm","fixture")
        head=git(repo,"rev-parse","HEAD")
        fixture=RouteStageTest()
        a,inputs,_=fixture.make(Risk.T0,Mode.STANDARD,Stage.R)
        inputs=tuple(replace(i,source_sha=head) for i in inputs)
        route=build_manifest(a.route.request,a.current_authority,inputs)
        workspace=repo/".worktrees/subagent-stage"
        git(repo,"worktree","add","-qb",a.branch,str(workspace),head)
        a=replace(a,route=route,workspace=str(workspace),
                  gates=tuple((name,(sys.executable,"-I","-B","fixture.py")) for name,_ in a.gates))
        brief_digest=sha256(brief.read_bytes()).hexdigest()
        scope=dict(route=a.route.digest,stage="R",writes=list(a.writes),workspace=a.workspace,
                   branch=a.branch,profile=a.profile,reviewer=a.reviewer,reviewers=list(a.reviewers),
                   brief=brief_digest,priority=a.priority,max_runtime_seconds=a.max_runtime_seconds,
                   max_retries=a.max_retries)
        config=settings(["route-R"],{"fixture.py":sha256((repo/"fixture.py").read_bytes()).hexdigest()})
        db=root/"kanban.db"
        with closing(kbc.connect(db)) as conn:
            ids,manifest,_=enter_stage(conn,db,source,a,inputs,(),authority=a.current_authority,
                scope_digest=digest(scope),gate_catalog_digest=digest({k:list(v) for k,v in a.gates}),
                brief_digest=brief_digest,settings=config,runtime_digest=digest(config),board="fixture")
            tid=ids["route-R"]
            assert kb.get_task(conn,tid).goal_mode
            assert [r["id"] for r in dispatch._lane_rows(conn,"ready")]==[tid]
            assert kb.claim_task(conn,tid)
            def handoff(action):
                task=kb.get_task(conn,tid)
                with kb.write_txn(conn):
                    kb._append_event(conn,tid,"worker_bound",{"pid":os.getpid(),"claim_lock":task.claim_lock},
                                     run_id=task.current_run_id)
                env=dict(HERMES_KANBAN_TASK=tid,HERMES_KANBAN_DB=str(db),
                         HERMES_KANBAN_RUN_ID=str(task.current_run_id),HERMES_KANBAN_CLAIM_LOCK=task.claim_lock,
                         HERMES_KANBAN_BOARD="fixture")
                with patch.dict(os.environ,env),patch.object(runtime,"docker_runner",return_value=runtime.run_trusted_offline):
                    failure=runtime.before_handoff(conn,kb,g,tid,task.current_run_id,action)
                    assert failure is None, failure
                return task
            task=handoff("review")
            assert kb.request_review(conn,tid,summary="fixture",reviewer=a.reviewer,
                                     expected_run_id=task.current_run_id)
            assert [r["id"] for r in dispatch._lane_rows(conn,"review")]==[tid]
            assert kb.claim_review_task(conn,tid)
            reviewer=kb.get_task(conn,tid)
            record_reviews(conn,db,source,tid,dict(task=tid,run=reviewer.current_run_id,sha=head,
                reviews={axis:dict(verdict="PASS",sha=head,reviewer="reviewer",artifact="f"*64)
                         for axis in ("BUILD","ARCH","SEC","PLAN")}))
            task=handoff("done")
            assert kb.complete_task(conn,tid,result="fixture",expected_run_id=task.current_run_id)
            assert kb.get_task(conn,tid).status=="done"
        print("Native SDLC entry, Goal flag, dispatcher activation and automatic gate handoff fixture passed")


if __name__=="__main__":
    if len(sys.argv)==2 and Path(sys.argv[1]).is_dir():
        native_trial(Path(sys.argv[1]).resolve())
    else:
        unittest.main()
