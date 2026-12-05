import json
import sqlite3
import sys
import tempfile
import unittest
from contextlib import closing
from unittest.mock import patch
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'integrations/hermes/ace-sdlc-guard'))
import ace_sdlc_guard as g


class GuardTest(unittest.TestCase):
    def setUp(self):
        self.build_board()

    def build_board(self, pr_url=None):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.db = Path(self.tmp.name) / 'kanban.db'
        self.conn = sqlite3.connect(self.db, isolation_level=None)
        self.addCleanup(self.conn.close)
        c = self.conn
        columns = ','.join(f'{key} ' + ('INTEGER' if key == 'goal_mode' else 'TEXT') for key in g.FROZEN if key != 'id')
        c.executescript(f'''CREATE TABLE tasks(id TEXT PRIMARY KEY, {columns}, status TEXT,
            assignee TEXT, current_run_id INTEGER, claim_lock TEXT);
            CREATE TABLE task_links(parent_id TEXT, child_id TEXT);
            CREATE TABLE task_runs(id INTEGER PRIMARY KEY, task_id TEXT, status TEXT, claim_lock TEXT, profile TEXT);
            CREATE TABLE task_events(id INTEGER PRIMARY KEY, task_id TEXT, run_id INTEGER, kind TEXT, payload TEXT, created_at INTEGER);
            INSERT INTO tasks(id,status,assignee,goal_mode,workspace_kind,workspace_path,branch_name)
            VALUES ('p','blocked','impl',0,'worktree','/test/p','wt/p'),('c','todo','impl',0,'worktree','/test/c','wt/c');
            INSERT INTO task_links VALUES ('p','c');''')
        if pr_url:
            c.execute("UPDATE tasks SET completion_contract=? WHERE id='p'", (pr_url,))
        card = dict(phase='phase1', stage='I', implementer='impl', reviewer='review',
                    reviewers=['independent'], source_sha='a'*40, route_digest='1'*64,
                    requirement_digest='2'*64, stage_input_digest='3'*64, gates={'unit':['pytest','-q']})
        self.m = dict(schema=g.SCHEMA, board='unique-board', graph=g.graph_digest(c), policy='b'*64,
                      inputs='c'*64, executors=['trusted'], cards={'p':card, 'c':dict(card,phase='phase2')})
        self.write(g.manifest_path(self.db), self.m)
        g.receipt_path(self.db,'p','done').parent.mkdir(mode=0o700)
        g.seal_board(c,self.db)
        self.resume_parent()

    def resume_parent(self):
        self.conn.execute("INSERT INTO task_events(task_id,kind) VALUES ('p','owner_request')")
        event = self.conn.execute("SELECT MAX(id) FROM task_events WHERE task_id='p'").fetchone()[0]
        snap,r=self.receipt('resume')
        snap.update(run=None,claim=g.digest(None),event=event)
        r.update(snap,snapshot=g.digest(snap),owner_authorized=True)
        g.publish_evidence(self.conn,self.db,'p','resume',snap,r)
        self.conn.execute("UPDATE tasks SET status='ready' WHERE id='p'")

    def write(self,path,value):
        path.write_text(json.dumps(value)); path.chmod(0o600)

    def status(self,task='p'):
        return self.conn.execute('SELECT status FROM tasks WHERE id=?',(task,)).fetchone()[0]

    def reject(self,sql,params=()):
        before=self.conn.execute('SELECT * FROM tasks ORDER BY id').fetchall()
        with self.assertRaises(sqlite3.DatabaseError): self.conn.execute(sql,params)
        self.assertEqual(self.conn.execute('SELECT * FROM tasks ORDER BY id').fetchall(),before)
        self.assertEqual(self.status('c'),'todo')

    def authorize_claim(self):
        snap, r = self.receipt('claim')
        snap.update(run=None, claim=g.digest(None), event=g.latest_event(self.conn, 'p'),
                    lane=self.status(), assignee=self.conn.execute("SELECT assignee FROM tasks WHERE id='p'").fetchone()[0])
        r.update(snap, snapshot=g.digest(snap), owner_authorized=True)
        g.publish_evidence(self.conn, self.db, 'p', 'claim', snap, r)

    def claim(self, role='impl', run=1):
        self.authorize_claim()
        self.assertTrue(g.claim_allowed(self.conn, 'p'))
        self.conn.execute("UPDATE tasks SET status='running',current_run_id=?,claim_lock=? WHERE id='p'",(run,'lock'+str(run)))
        self.conn.execute("INSERT INTO task_runs VALUES (?,'p','running',?,?)",(run,'lock'+str(run),role))

    def receipt(self, action, attempt=1, **overrides):
        run=attempt
        card=self.m['cards']['p']; claim='lock'+str(run)
        snap=dict(schema=g.SCHEMA, manifest=g.digest(self.m), board=self.m['board'],task='p',phase=card['phase'],
                  stage=card['stage'],action=action,run=run,claim=g.digest(claim),event=None,source_sha=card['source_sha'],
                  policy=self.m['policy'],inputs=self.m['inputs'],checked_sha='d'*40,tree_sha='e'*40)
        r=dict(snap,snapshot=g.digest(snap),executor='trusted',environment='isolated',timestamp=1,artifact='f'*64,
               verdict='PASS',checks={'unit':{'command':['pytest','-q'],'exit':0,'artifact':'f'*64}},
               reviews={k:dict(verdict='PASS',sha='d'*40,reviewer='independent',artifact='f'*64)
                        for k in ('BUILD','ARCH','SEC','PLAN')})
        r.update(overrides)
        if action not in ('resume', 'claim'):
            # Invalid verdict/check/reviewer cases must fail even at publication.
            if not overrides:
                g.publish_evidence(self.conn,self.db,'p',action,snap,r)
            else:
                with self.assertRaises((g.Denied, KeyError)):
                    g.publish_evidence(self.conn,self.db,'p',action,snap,r)
                self.write(g.receipt_path(self.db,'p',action+'-snapshot'),snap)
                self.write(g.receipt_path(self.db,'p',action),r)
        return snap,r

    def to_review(self):
        self.claim();self.receipt('review')
        self.conn.execute("UPDATE tasks SET status='review',assignee='review',claim_lock=NULL,current_run_id=NULL WHERE id='p'")
        self.claim('review',2)

    def test_graph_and_policy_frozen(self):
        for sql in ("UPDATE tasks SET status='archived' WHERE id='p'", "DELETE FROM tasks WHERE id='p'",
                    "DELETE FROM task_links", "UPDATE task_links SET parent_id='c'", "INSERT INTO task_links VALUES ('c','p')",
                    "UPDATE tasks SET goal_mode=1 WHERE id='p'", "UPDATE tasks SET body='weaken' WHERE id='p'",
                    "UPDATE tasks SET workspace_path='/other' WHERE id='p'",
                    "UPDATE tasks SET assignee='admin' WHERE id='p'", "UPDATE tasks SET status='ready' WHERE id='c'"):
            with self.subTest(sql=sql): self.reject(sql)

    def test_direct_and_missing_evidence(self):
        self.reject("UPDATE tasks SET status='done' WHERE id='p'")
        self.claim();self.reject("UPDATE tasks SET status='done' WHERE id='p'")
        self.reject("UPDATE tasks SET status='review',assignee='review' WHERE id='p'")
        with self.assertRaises(g.Denied): self.receipt('done')
        self.reject("UPDATE tasks SET status='done' WHERE id='p'")

    def test_invalid_receipts(self):
        self.to_review()
        for change in (dict(verdict='FAIL'),dict(run=1),dict(board='other'),dict(policy='0'*64),
                       dict(checked_sha='0'*40),dict(executor='worker'),dict(checks={}),
                       dict(checks={'unit':dict(command=['pytest','-q'],exit=1,artifact='f'*64)}),
                       dict(reviews={}),dict(reviews={k:dict(verdict='PASS',sha='d'*40,reviewer='impl',artifact='f'*64)
                                     for k in ('BUILD','ARCH','SEC','PLAN')})):
            with self.subTest(change=change):
                self.receipt('done',2,**change);self.reject("UPDATE tasks SET status='done' WHERE id='p'")

    def test_snapshot_changed_and_manifest_missing(self):
        self.to_review();snap,_=self.receipt('done',2)
        self.write(g.receipt_path(self.db,'p','done-snapshot'),dict(snap,checked_sha='9'*40))
        self.reject("UPDATE tasks SET status='done' WHERE id='p'")
        self.receipt('done',2);g.manifest_path(self.db).unlink()
        self.reject("UPDATE tasks SET status='done' WHERE id='p'")

    def test_valid_completion_and_successor(self):
        self.to_review();self.receipt('done',2)
        self.conn.execute("UPDATE tasks SET status='done',claim_lock=NULL WHERE id='p'")
        self.assertEqual(self.status(),'done');self.assertEqual(self.status('c'),'todo')
        self.assertEqual(self.conn.execute("SELECT COUNT(*) FROM task_events WHERE kind='ace_sdlc_admitted'").fetchone()[0],5)
        self.conn.execute("UPDATE tasks SET status='ready' WHERE id='c'")
        self.assertEqual(self.status('c'),'ready')
        self.assertFalse(g.claim_allowed(self.conn, 'c'))
        with self.assertRaises(sqlite3.DatabaseError):self.conn.execute("UPDATE tasks SET status='todo' WHERE id='p'")

    def test_direct_connection_without_udf(self):
        with closing(sqlite3.connect(self.db)) as other:
            with self.assertRaises(sqlite3.DatabaseError):other.execute("UPDATE tasks SET status='done' WHERE id='p'")
        self.assertEqual(self.status(),'ready')

    def test_owner_resume_required(self):
        self.conn.execute("UPDATE tasks SET status='blocked' WHERE id='p'")
        self.conn.execute("INSERT INTO task_events(task_id) VALUES ('p')")
        self.reject("UPDATE tasks SET status='ready' WHERE id='p'")
        self.reject("UPDATE tasks SET status='todo' WHERE id='p'")
        self.resume_parent()
        self.conn.execute("UPDATE tasks SET status='blocked' WHERE id='p'")
        self.conn.execute("INSERT INTO task_events(task_id) VALUES ('p')")
        self.reject("UPDATE tasks SET status='ready' WHERE id='p'")

    def test_review_rework_rejects_stale_receipt(self):
        self.to_review();self.receipt('done',2)
        self.conn.execute("UPDATE tasks SET status='ready',assignee='impl',claim_lock=NULL,current_run_id=NULL WHERE id='p'")
        self.claim('impl',3);self.receipt('review',3)
        self.conn.execute("UPDATE tasks SET status='review',assignee='review',claim_lock=NULL,current_run_id=NULL WHERE id='p'")
        self.claim('review',4);self.reject("UPDATE tasks SET status='done' WHERE id='p'")

    def test_review_cannot_accept_a_different_head_or_tree(self):
        self.to_review()
        snap, receipt = self.receipt('done', 2)
        for key in ('checked_sha', 'tree_sha'):
            changed = dict(snap, **{key: '9'*40})
            changed_receipt = dict(receipt, **{key: '9'*40}, snapshot=g.digest(changed))
            if key == 'checked_sha':
                changed_receipt['reviews'] = {k:dict(v,sha='9'*40) for k,v in receipt['reviews'].items()}
            with self.assertRaisesRegex(g.Denied, "review head/tree"):
                g.publish_evidence(self.conn,self.db,'p','done',changed,changed_receipt)

    def test_exact_stage_bindings_required(self):
        for key in ('route_digest','requirement_digest','stage_input_digest'):
            m=json.loads(json.dumps(self.m))
            del m['cards']['p'][key]
            with self.assertRaises(g.Denied):g.validate_manifest(m)

    def test_each_claim_requires_fresh_authorization(self):
        self.assertFalse(g.claim_allowed(self.conn, 'p'))
        self.reject("UPDATE tasks SET status='running' WHERE id='p'")
        self.claim()
        self.conn.execute("UPDATE tasks SET status='ready',current_run_id=NULL,claim_lock=NULL WHERE id='p'")
        self.assertFalse(g.claim_allowed(self.conn, 'p'))
        self.reject("UPDATE tasks SET status='running' WHERE id='p'")
        self.claim(run=2)

    def test_owner_can_reopen_review(self):
        self.claim();self.receipt('review')
        self.conn.execute("UPDATE tasks SET status='review',assignee='review',current_run_id=NULL,claim_lock=NULL WHERE id='p'")
        self.reject("UPDATE tasks SET status='ready',assignee='impl' WHERE id='p'")
        snap,r=self.receipt('resume')
        snap.update(run=None,claim=g.digest(None),event=g.latest_event(self.conn,'p'))
        r.update(snap,snapshot=g.digest(snap),owner_authorized=True)
        g.publish_evidence(self.conn,self.db,'p','resume',snap,r)
        self.conn.execute("UPDATE tasks SET status='ready',assignee='impl' WHERE id='p'")
        self.assertEqual(self.status(),'ready')
        self.assertFalse(g.claim_allowed(self.conn,'p'))

    def test_exact_native_pr_binding(self):
        url = 'https://github.com/example/project/pull/42'
        self.build_board(pr_url=url)
        self.to_review()
        self.receipt('done', 2)
        self.reject("UPDATE tasks SET status='done' WHERE id='p'")
        for pr_url, sha in ((url.replace('/42','/43'), 'd'*40), (url, '9'*40)):
            self.conn.execute("INSERT INTO task_events(task_id,run_id,kind,payload) VALUES ('p',2,'pr_acceptance',?)",
                              (json.dumps(dict(ok=True,head_sha=sha,pr_url=pr_url)),))
            self.reject("UPDATE tasks SET status='done' WHERE id='p'")
        self.conn.execute("INSERT INTO task_events(task_id,run_id,kind,payload) VALUES ('p',2,'pr_acceptance',?)",
                          (json.dumps(dict(ok=True,head_sha='d'*40,pr_url=url)),))
        self.conn.execute("UPDATE tasks SET status='done' WHERE id='p'")
        self.assertEqual(self.status(),'done')

    def test_same_name_trigger_drift_denied(self):
        self.conn.execute("DROP TRIGGER ace_sdlc_tasks_delete")
        self.conn.execute("CREATE TRIGGER ace_sdlc_tasks_delete BEFORE DELETE ON tasks BEGIN SELECT 1; END")
        with closing(sqlite3.connect(self.db)) as other:
            with self.assertRaises(g.Denied): g.attach(other,self.db)

    def test_unprotected_receipt(self):
        self.to_review();self.receipt('done',2)
        g.receipt_path(self.db,'p','done').chmod(0o644)
        self.reject("UPDATE tasks SET status='done' WHERE id='p'")

    def test_revocation_and_transaction_rollback(self):
        self.to_review();snap,r=self.receipt('done',2)
        g.publish_evidence(self.conn,self.db,'p','done',snap,r)
        g.revoke_evidence(self.conn,self.db,'p','done')
        self.reject("UPDATE tasks SET status='done' WHERE id='p'")
        g.publish_evidence(self.conn,self.db,'p','done',snap,r)
        self.conn.execute("BEGIN IMMEDIATE")
        self.conn.execute("UPDATE tasks SET status='done' WHERE id='p'")
        self.conn.rollback()
        self.assertEqual(self.status(),'running')
        self.assertEqual(self.conn.execute("SELECT COUNT(*) FROM task_events WHERE kind='ace_sdlc_admitted'").fetchone()[0],4)

    def test_missing_trigger_fails_reconnect(self):
        self.conn.execute("DROP TRIGGER ace_sdlc_tasks_delete")
        with closing(sqlite3.connect(self.db)) as other:
            with self.assertRaises(g.Denied): g.attach(other,self.db)

    def test_failed_publication_cannot_commit_evidence(self):
        self.to_review()
        original = g._atomic_json
        def fail_after_receipt(path, value):
            original(path, value)
            if path == g.receipt_path(self.db, 'p', 'done'):
                raise OSError('simulated fsync failure')
        with patch.object(g, '_atomic_json', side_effect=fail_after_receipt):
            with self.assertRaises(OSError): self.receipt('done', 2)
        self.reject("UPDATE tasks SET status='done' WHERE id='p'")

    def test_publication_and_completion_share_writer_lock(self):
        self.to_review();self.receipt('done', 2)
        with closing(sqlite3.connect(self.db, timeout=0, isolation_level=None)) as other:
            g.attach(other, self.db)
            self.conn.execute('BEGIN IMMEDIATE')
            with self.assertRaises(sqlite3.OperationalError):
                g.revoke_evidence(other, self.db, 'p', 'done')
            self.conn.rollback()
            g.revoke_evidence(other, self.db, 'p', 'done')
        self.reject("UPDATE tasks SET status='done' WHERE id='p'")

    def test_unsealed_governed_board_denied(self):
        db = Path(self.tmp.name) / "unsealed.db"
        with closing(sqlite3.connect(db)) as other:
            other.executescript("CREATE TABLE tasks(tenant TEXT); INSERT INTO tasks VALUES ('ace-sdlc:test')")
            with self.assertRaises(g.Denied): g.attach(other, db)

    def test_ordinary_board_unchanged(self):
        db=Path(self.tmp.name)/'ordinary.db'
        with closing(sqlite3.connect(db)) as other:
            g.attach(other,db);self.assertFalse(g.is_sealed(other))
            other.executescript("CREATE TABLE tasks(id TEXT,status TEXT);INSERT INTO tasks VALUES ('p','ready');UPDATE tasks SET status='done'")
            self.assertEqual(other.execute('SELECT status FROM tasks').fetchone()[0],'done')


if __name__ == '__main__': unittest.main()
