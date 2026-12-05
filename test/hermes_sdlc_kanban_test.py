"""Offline H04 contracts and opt-in native board tests; no model calls."""
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
import importlib.util
import os
import selectors
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

MODULE = Path(__file__).resolve().parents[1] / "integrations/hermes/ace-sdlc-kanban/projector.py"
spec = importlib.util.spec_from_file_location("ace_sdlc_projector", MODULE)
p = importlib.util.module_from_spec(spec)
spec.loader.exec_module(p)


def phase(pid, kind="code", depends=(), owns=(), writes=()):
    return dict(id=pid, kind=kind, brief=f"openspec/changes/demo/phases/{pid}.md",
                brief_sha256="c" * 64, profile="worker", skills=["ace-sdlc"],
                owns=list(owns), writes=list(writes), workspace=f"/tmp/ace-test/.worktrees/subagent-{pid}",
                branch=f"codex/demo-{pid}", priority=0, max_runtime_seconds=60,
                max_retries=2, depends=[dict(phase=k, kind=t) for k, t in depends])


def manifest():
    return dict(change="demo", source_sha="a" * 40, spec_sha256="b" * 64,
                policy_sha256="d" * 64, required_acs=["AC1", "AC2"], phases=[
                    phase("V", "verify", [("A", "integration"), ("B", "integration")]),
                    phase("A", owns=["AC1"], writes=["src/a.py"]),
                    phase("B", owns=["AC2"], writes=["src/b.py"]),
                ])


def params(m):
    return dict(expected_manifest_sha256=p.digest(m), expected_source_sha=m["source_sha"],
                expected_policy_sha256=m["policy_sha256"])


def candidate_manifest():
    m = manifest()
    m["required_acs"] = ["AC1"]
    m["phases"] = [phase("R", "stage"),
                   phase("A", "plan-a", [("R", "stage")], writes=["private/a.md"]),
                   phase("B", "plan-b", [("R", "stage")], writes=["private/b.md"]),
                   phase("C", "synthesis", [("A", "integration"), ("B", "integration")],
                         owns=["AC1"], writes=["openspec/changes/demo/tasks.md"])]
    m["phases"][1]["profile"] = "candidate-a"
    m["phases"][2]["profile"] = "candidate-b"
    return m


class ValidationTests(unittest.TestCase):
    def test_integration_not_a_code_dependency(self):
        m = manifest()
        _, order = p.validate(m, **params(m))
        self.assertEqual(order[-1], "V")
        self.assertEqual(set(order[:-1]), {"A", "B"})

    def test_reject_invalid_graphs(self):
        cases = [
            (lambda m: m["phases"][1]["depends"].append(dict(phase="V", kind="stage")), "cyclic"),
            (lambda m: m["phases"][0]["depends"].append(dict(phase="X", kind="code")), "unknown parent"),
            (lambda m: m["phases"][2]["owns"].append("AC1"), "duplicate AC"),
            (lambda m: m["phases"][2].update(owns=[]), "AC ownership"),
            (lambda m: m["phases"][2].update(writes=["src"]), "write conflict"),
            (lambda m: m["phases"][2].update(writes=["../src"]), "write scope"),
            (lambda m: m["phases"][2].update(workspace=m["phases"][1]["workspace"]), "workspace"),
            (lambda m: m["phases"][2].update(branch=m["phases"][1]["branch"]), "branch"),
            (lambda m: m["phases"][2]["depends"].append(dict(phase="A", kind="integration")), "integration dependency"),
            (lambda m: m["phases"].append(deepcopy(m["phases"][1])), "phase id"),
            (lambda m: m["phases"][1].update(max_retries=True), "max_retries"),
            (lambda m: m["phases"][1].update(brief="openspec/changes/other/phases/A.md"), "canonical brief"),
            (lambda m: m["phases"][1].update(brief="openspec/changes/demo/phases/B.md"), "canonical brief"),
            (lambda m: m["phases"][1].update(writes=[]), "empty code write scope"),
            (lambda m: m["phases"][0].update(writes=["src/verify.py"]), "read-only"),
            (lambda m: m["phases"][1].update(workspace="/tmp/ace-test/A"), "workspace"),
            (lambda m: m["phases"][2].update(workspace="/tmp/.worktrees/t_native"), "workspace"),
            (lambda m: m["phases"][1].update(workspace="//tmp/.worktrees/subagent-A"), "workspace"),
            (lambda m: m["phases"][1].update(writes=["src/a b.py"]), "write scope"),
        ]
        for mutate, error in cases:
            with self.subTest(error=error):
                m = manifest()
                mutate(m)
                with self.assertRaisesRegex(p.ProjectionError, error):
                    p.validate(m, **params(m))

    def test_serialized_conflicting_writes(self):
        m = manifest()
        m["phases"][2].update(writes=["src"], depends=[dict(phase="A", kind="conflict")])
        _, order = p.validate(m, **params(m))
        self.assertLess(order.index("A"), order.index("B"))

    def test_stale_manifest_source_and_policy(self):
        m = manifest()
        for key in params(m):
            options = params(m)
            options[key] = "e" * len(options[key])
            with self.subTest(key=key), self.assertRaises(p.ProjectionError):
                p.validate(m, **options)

    def test_snapshot_does_not_alias_caller(self):
        m = manifest()
        data, _ = p.validate(m, **params(m))
        m["phases"][1]["writes"].append("elsewhere")
        self.assertEqual(data["phases"][1]["writes"], ["src/a.py"])

    def test_split_code_uses_one_canonical_brief_and_ac_owner(self):
        m = manifest()
        m["required_acs"] = ["AC1"]
        c = phase("P-code", writes=["src/p.py"])
        c["brief"] = "openspec/changes/demo/phases/P.md"
        v = phase("P", "verify", [("P-code", "code")], owns=["AC1"])
        m["phases"] = [c, v]
        _, order = p.validate(m, **params(m))
        self.assertEqual(order, ("P-code", "P"))
        for mutate in (lambda d: d["phases"][1].update(brief_sha256="e"*64),
                       lambda d: d["phases"][0].update(owns=["AC2"]),
                       lambda d: d["phases"][1].update(depends=[])):
            bad = deepcopy(m)
            mutate(bad)
            with self.assertRaises(p.ProjectionError):
                p.validate(bad, **params(bad))

    def test_candidate_fan_in(self):
        m = candidate_manifest()
        _, order = p.validate(m, **params(m))
        self.assertEqual(order[0], "R")
        self.assertEqual(order[-1], "C")
        for mutate in (
            lambda d: d["phases"][2]["depends"].append(dict(phase="A", kind="stage")),
            lambda d: d["phases"][3]["depends"].pop(),
            lambda d: d["phases"][2].update(profile="candidate-a"),
            lambda d: d["phases"][1].update(writes=["openspec/changes/demo/proposal.md"]),
            lambda d: d["phases"][3].update(writes=["private/a.md"]),
            lambda d: d["phases"][3].update(writes=[]),
            lambda d: d["phases"][3].update(writes=["src/not-canonical.py"]),
            lambda d: (d["phases"][1].update(owns=["AC1"]), d["phases"][3].update(owns=[])),
        ):
            with self.subTest(mutate=mutate):
                invalid = deepcopy(m)
                mutate(invalid)
                with self.assertRaises(p.ProjectionError):
                    p.validate(invalid, **params(invalid))


class ReadbackContractTests(unittest.TestCase):
    """Pure contract tests using supplied native row shapes, not a native DB."""
    def setUp(self):
        self.m = manifest()
        self.data, self.order = p.validate(self.m, **params(self.m))
        self.ids = {pid: "t_" + pid for pid in self.order}
        self.kb = Mock()
        self.cards = {}
        for node in self.data["phases"]:
            pid = node["id"]
            self.cards[self.ids[pid]] = SimpleNamespace(
                id=self.ids[pid], tenant="ace-sdlc:demo", idempotency_key="ace-sdlc:demo:" + pid,
                status="todo" if node["depends"] else "blocked", title="ACE demo/" + pid,
                body=p._body(self.data, node, p.digest(self.m)), assignee=node["profile"],
                created_by="ace-sdlc", workspace_kind="worktree", workspace_path=node["workspace"],
                branch_name=node["branch"], project_id=None, skills=node["skills"],
                priority=node["priority"], max_runtime_seconds=node["max_runtime_seconds"],
                max_retries=node["max_retries"], goal_mode=False, goal_max_turns=None,
                completion_contract="local-only", session_id=None, workflow_template_id=None,
                current_step_key=None, model_override=None, provider_override=None, reasoning_effort=None,
                current_run_id=None, claim_lock=None, worker_pid=None, started_at=None, completed_at=None)
        self.kb.list_tasks.side_effect = lambda *a, **k: list(self.cards.values())
        self.kb.get_task.side_effect = lambda conn, tid: self.cards.get(tid)
        self.kb.latest_run.return_value = None
        self.kb.list_events.return_value = [SimpleNamespace(id=1, kind="blocked", payload={"reason": "initial_status"})]
        self.kb.parent_ids.side_effect = lambda conn, tid: (
            [self.ids["A"], self.ids["B"]] if tid == self.ids["V"] else [])
        self.kb.child_ids.side_effect = lambda conn, tid: (
            [] if tid == self.ids["V"] else [self.ids["V"]])

    def inventory(self, expected=None):
        return p._inventory(self.kb, None, self.data, self.order, expected)

    def readback(self, parked=True, reviewers=None):
        p._readback(self.kb, None, self.data, self.ids, p.digest(self.m),
                    parked=parked, reviewers=reviewers or {})

    def test_foreign_partial_and_lost_board_rejected(self):
        self.assertEqual(self.inventory(self.ids), self.ids)
        foreign = SimpleNamespace(id="t_other", tenant="other", idempotency_key=None, status="ready")
        self.cards[foreign.id] = foreign
        with self.assertRaisesRegex(p.ProjectionError, "foreign card"):
            self.inventory()
        del self.cards[foreign.id]
        del self.cards[self.ids["B"]]
        with self.assertRaisesRegex(p.ProjectionError, "partial graph"):
            self.inventory()
        self.cards.clear()
        with self.assertRaisesRegex(p.ProjectionError, "lost graph"):
            self.inventory(self.ids)
        self.assertEqual(self.inventory(), {})

    def test_parked_replay_cannot_reseal_started_or_altered_card(self):
        self.readback()
        a = self.cards[self.ids["A"]]
        for field, altered in (("status", "ready"), ("started_at", 1), ("claim_lock", "foreign"),
                               ("completion_contract", "owner/repo"), ("session_id", "foreign"),
                               ("workflow_template_id", "foreign"), ("goal_max_turns", 1)):
            with self.subTest(field=field):
                original = getattr(a, field)
                setattr(a, field, altered)
                with self.assertRaises(p.ProjectionError):
                    self.readback()
                setattr(a, field, original)
        self.kb.list_events.return_value = []
        with self.assertRaisesRegex(p.ProjectionError, "sticky block"):
            self.readback()
        self.kb.list_events.return_value = [SimpleNamespace(id=1, kind="blocked", payload={"reason": "initial_status"})]
        self.kb.latest_run.return_value = object()
        with self.assertRaisesRegex(p.ProjectionError, "not pristine"):
            self.readback()

    def test_reconcile_accepts_only_bound_reviewer_without_mutation(self):
        a = self.cards[self.ids["A"]]
        a.status = "review"
        a.assignee = "reviewer"
        self.readback(parked=False, reviewers={"A": "reviewer"})
        with self.assertRaisesRegex(p.ProjectionError, "card drift"):
            self.readback(parked=False, reviewers={"A": "other"})
        with self.assertRaises(p.ProjectionError):
            self.readback()
        a.status = "ready"
        with self.assertRaisesRegex(p.ProjectionError, "implementation lane"):
            self.readback(parked=False, reviewers={"A": "reviewer"})
        a.status = "running"
        with self.assertRaisesRegex(p.ProjectionError, "current native claim"):
            self.readback(parked=False, reviewers={"A": "reviewer"})
        self.assertEqual(a.assignee, "reviewer")

    def test_native_ready_status_is_not_enough_when_parents_unfinished(self):
        self.cards[self.ids["V"]].status = "ready"
        with self.assertRaisesRegex(p.ProjectionError, "unfinished mandatory predecessor"):
            self.readback(parked=False)


@unittest.skipUnless(os.environ.get("ACE_HERMES_KANBAN_NATIVE_TEST") == "1",
                     "native Hermes tests require a disposable pinned installation and explicit opt-in")
class NativeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.db = self.root / "kanban.db"
        env = patch.dict(os.environ, {"HERMES_HOME": str(self.root / "home"),
            "HERMES_KANBAN_DB": str(self.db), "HERMES_KANBAN_BOARD": "default",
            "HERMES_KANBAN_WORKSPACES_ROOT": str(self.root / "workspaces")})
        env.start()
        self.addCleanup(env.stop)
        for name in tuple(os.environ):
            if name.startswith("HERMES_") and name not in {"HERMES_HOME", "HERMES_KANBAN_DB",
                    "HERMES_KANBAN_BOARD", "HERMES_KANBAN_WORKSPACES_ROOT"}:
                os.environ.pop(name)
        from hermes_cli import kanban_db, kanban_db_connect
        self.kb, self.kbc = kanban_db, kanban_db_connect
        self.conn = self.kbc.connect(self.db)
        self.addCleanup(self.conn.close)

    def fixture(self, candidate=False):
        data = candidate_manifest() if candidate else manifest()
        for node in data["phases"]:
            node["workspace"] = str(self.root / ".worktrees" / ("subagent-" + node["id"]))
        return data

    def test_atomic_projection_replay_and_parked_roots(self):
        m = self.fixture()
        ids = p.project(self.conn, m, **params(m))
        self.assertEqual(p.project(self.conn, m, **params(m), expected_native_ids=ids), ids)
        self.kb.recompute_ready(self.conn)
        self.assertEqual(self.kb.get_task(self.conn, ids["A"]).status, "blocked")
        self.assertEqual(self.kb.get_task(self.conn, ids["B"]).status, "blocked")
        self.assertEqual(self.kb.get_task(self.conn, ids["V"]).status, "todo")
        self.assertIsNone(self.kb.claim_task(self.conn, ids["V"]))
        self.assertEqual(set(self.kb.parent_ids(self.conn, ids["V"])), {ids["A"], ids["B"]})
        self.assertEqual(len(self.kb.list_tasks(self.conn)), 3)
        changed = deepcopy(m)
        changed["phases"][1]["priority"] = 1
        with self.assertRaisesRegex(p.ProjectionError, "card drift"):
            p.project(self.conn, changed, **params(changed))

    def test_rollback_at_each_create_and_no_partial_visibility(self):
        m = self.fixture()
        reader = self.kbc.connect(self.db)
        self.addCleanup(reader.close)
        original = self.kb.create_task
        for stop in range(1, 4):
            calls = 0
            def interrupted(*args, **kwargs):
                nonlocal calls
                tid = original(*args, **kwargs)
                calls += 1
                self.assertEqual(len(self.kb.list_tasks(reader)), 0)
                if calls == stop:
                    raise RuntimeError("injected interruption")
                return tid
            with patch.object(self.kb, "create_task", interrupted):
                with self.assertRaisesRegex(RuntimeError, "interruption"):
                    p.project(self.conn, m, **params(m))
            self.assertEqual(len(self.kb.list_tasks(reader)), 0)
        self.assertEqual(len(p.project(self.conn, m, **params(m))), 3)

    def test_two_concurrent_projectors(self):
        m = self.fixture()
        barrier = threading.Barrier(2, timeout=10)
        def project_once():
            conn = self.kbc.connect(self.db)
            try:
                barrier.wait()
                return p.project(conn, m, **params(m))
            finally:
                conn.close()
        with ThreadPoolExecutor(max_workers=2) as pool:
            first, second = [pool.submit(project_once) for _ in range(2)]
            self.assertEqual(first.result(timeout=30), second.result(timeout=30))
        self.assertEqual(len(self.kb.list_tasks(self.conn)), 3)

    def test_native_candidate_fan_in(self):
        m = self.fixture(candidate=True)
        ids = p.project(self.conn, m, **params(m))
        self.assertEqual(set(self.kb.parent_ids(self.conn, ids["C"])), {ids["A"], ids["B"]})
        for candidate in ("A", "B"):
            self.assertEqual(self.kb.parent_ids(self.conn, ids[candidate]), [ids["R"]])
            self.assertEqual(self.kb.get_task(self.conn, ids[candidate]).status, "todo")
        self.assertIsNone(self.kb.claim_task(self.conn, ids["C"]))

    def test_archived_card_replay_refused(self):
        m = self.fixture()
        ids = p.project(self.conn, m, **params(m))
        self.assertTrue(self.kb.archive_task(self.conn, ids["A"]))
        with self.assertRaisesRegex(p.ProjectionError, "archived"):
            p.project(self.conn, m, **params(m))
        self.assertEqual(len(self.kb.list_tasks(self.conn, include_archived=True)), 3)

    def test_foreign_board_and_lost_graph_are_not_republished(self):
        m = self.fixture()
        foreign = self.kb.create_task(self.conn, title="unrelated", assignee="worker")
        with self.assertRaisesRegex(p.ProjectionError, "foreign card"):
            p.project(self.conn, m, **params(m))
        self.assertEqual([x.id for x in self.kb.list_tasks(self.conn)], [foreign])
        self.assertTrue(self.kb.delete_task(self.conn, foreign))
        ids = p.project(self.conn, m, **params(m))
        for tid in ids.values():
            self.assertTrue(self.kb.delete_task(self.conn, tid))
        with self.assertRaisesRegex(p.ProjectionError, "lost graph"):
            p.project(self.conn, m, **params(m), expected_native_ids=ids)
        self.assertEqual(self.kb.list_tasks(self.conn), [])

    def test_reconcile_review_handoff_without_recreating_or_reassigning(self):
        m = self.fixture()
        ids = p.project(self.conn, m, **params(m))
        tid = ids["A"]
        # Ordinary unsealed disposable board: not proof of C's protected admission.
        self.assertTrue(self.kb.unblock_task(self.conn, tid))
        with self.assertRaisesRegex(p.ProjectionError, "not pristine"):
            p.project(self.conn, m, **params(m), expected_native_ids=ids)
        run = self.kb.claim_task(self.conn, tid)
        self.assertIsNotNone(run)
        self.assertTrue(self.kb.request_review(self.conn, tid, summary="controlled handoff",
                                             reviewer="reviewer", expected_run_id=run.current_run_id))
        self.assertEqual(p.reconcile(self.conn, m, **params(m), expected_native_ids=ids,
                                     reviewers={"A": "reviewer"}), ids)
        with self.assertRaises(p.ProjectionError):
            p.reconcile(self.conn, m, **params(m), expected_native_ids=ids, reviewers={})
        self.assertEqual(self.kb.get_task(self.conn, tid).assignee, "reviewer")
        self.assertEqual(self.kb.get_task(self.conn, ids["V"]).status, "todo")

    def test_native_reclaim_preserves_card_and_rejects_old_run(self):
        kb, conn = self.kb, self.conn
        tid = kb.create_task(conn, title="retry fixture", assignee="worker")
        old = kb.claim_task(conn, tid)
        self.assertIsNotNone(old)
        self.assertTrue(kb.reclaim_task(conn, tid, reason="controlled fixture"))
        new = kb.claim_task(conn, tid)
        self.assertIsNotNone(new)
        self.assertNotEqual(old.current_run_id, new.current_run_id)
        self.assertFalse(kb.complete_task(conn, tid, summary="stale", expected_run_id=old.current_run_id))
        self.assertEqual(kb.get_task(conn, tid).current_run_id, new.current_run_id)
        self.assertEqual(kb.get_task(conn, tid).status, "running")
        self.assertTrue(kb.complete_task(conn, tid, summary="current", expected_run_id=new.current_run_id))

    def test_native_dispatch_refill_with_barrier_processes(self):
        """Native DB/dispatcher plus real controlled subprocesses, not agent E2E."""
        from hermes_cli import kanban_db_dispatch as dispatch
        kb, conn = self.kb, self.conn
        roots = [kb.create_task(conn, title=x, assignee="worker", priority=10)
                 for x in ("A", "B", "C")]
        a, b, c = roots
        d = kb.create_task(conn, title="D", assignee="worker", parents=[a])
        e = kb.create_task(conn, title="E", assignee="worker", parents=[b, c])
        processes = {}
        def cleanup():
            for proc in processes.values():
                if proc.poll() is None:
                    proc.kill()
                proc.wait(timeout=10)
                for pipe in (proc.stdin, proc.stdout):
                    if pipe is not None and not pipe.closed:
                        pipe.close()
        self.addCleanup(cleanup)
        def spawn(task, workspace, board=None):
            self.assertNotIn(task.id, processes)
            proc = subprocess.Popen([sys.executable, "-c",
                                     "import sys; print('READY', flush=True); sys.stdin.readline()"],
                                    stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
            processes[task.id] = proc
            with selectors.DefaultSelector() as selector:
                selector.register(proc.stdout, selectors.EVENT_READ)
                self.assertTrue(selector.select(timeout=10), "worker never reached barrier")
                self.assertEqual(proc.stdout.readline(), b"READY\n")
            return proc.pid
        def tick():
            return dispatch.dispatch_once(conn, spawn_fn=spawn, max_spawn=3,
                                          max_in_progress=3, max_in_progress_per_profile=3)
        with patch.object(dispatch, "_profile_exists_fn", return_value=lambda _: True), \
             patch.object(dispatch, "_system_memory_sample", return_value={}):
            result = tick()
            self.assertEqual({row[0] for row in result.spawned}, set(roots))
            self.assertEqual(set(processes), set(roots))
            self.assertTrue(all(proc.poll() is None for proc in processes.values()))
            run_id = kb.get_task(conn, a).current_run_id
            self.assertTrue(kb.complete_task(conn, a, summary="controlled fixture completion", expected_run_id=run_id))
            processes[a].communicate(input=b"finish\n", timeout=10)
            result = tick()
            self.assertEqual([row[0] for row in result.spawned], [d])
            self.assertIn(d, processes)
            self.assertIsNone(processes[b].poll())
            self.assertIsNone(processes[c].poll())
            self.assertIsNone(processes[d].poll())
            self.assertNotIn(e, processes)
            self.assertEqual(kb.get_task(conn, e).status, "todo")


if __name__ == "__main__":
    unittest.main(verbosity=2)
