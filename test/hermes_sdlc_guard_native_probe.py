"""Offline conformance probe: actual pinned native DB functions, synthetic receipts.

Run only after the explicit guard installer on a disposable pinned checkout.
No gateway, agent, provider, or dispatch process is launched.
"""
import json
import os
import sqlite3
import sys
import tempfile
from contextlib import closing
from pathlib import Path


def main(source):
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        os.environ['HERMES_HOME'] = str(root / 'home')
        for key in list(os.environ):
            if key.startswith('HERMES_KANBAN_'):
                os.environ.pop(key)
        sys.path.insert(0, str(source))
        from hermes_cli import kanban_db as kb
        from hermes_cli import kanban_db_connect as kbc
        from hermes_cli import kanban_db_dispatch as kbd
        from hermes_cli import ace_sdlc_guard as g
        assert Path(g.__file__).resolve().is_relative_to(source)
        db = root / 'kanban.db'
        with closing(kbc.connect(db)) as conn:
            def create(name, parents, status):
                return kb.create_task(conn, title=name, assignee='impl', created_by='ace-sdlc',
                    tenant='ace-sdlc:fixture', workspace_kind='worktree', workspace_path=str(root / name),
                    branch_name='wt/' + name, project_id='', parents=parents, initial_status=status,
                    goal_mode=False, completion_contract='local-only')
            parent = create('parent', [], 'blocked')
            child = create('child', [parent], 'running')
            card = dict(phase='phase1', stage='I', implementer='impl', reviewer='review',
                        reviewers=['independent'], source_sha='a'*40, route_digest='1'*64,
                        requirement_digest='2'*64, stage_input_digest='3'*64, gates={'fixture':['fixture']})
            m = dict(schema=g.SCHEMA, board='native-offline-fixture', graph=g.graph_digest(conn),
                     policy='b'*64, inputs='c'*64, executors=['trusted'],
                     cards={parent:card,child:dict(card,phase='phase2')})
            manifest = g.manifest_path(db)
            manifest.write_text(json.dumps(m)); manifest.chmod(0o600)
            g.receipt_path(db,parent,'done').parent.mkdir(mode=0o700)
            g.seal_board(conn,db)
        # Reopen through the actual patched connection path, not direct UDF setup.
        with closing(kbc.connect(db)) as conn:
            def blocked(fn):
                try:
                    result = fn()
                except sqlite3.DatabaseError:
                    result = False
                assert result is False or result is None
                assert kb.get_task(conn,child).status == 'todo'
            def publish(action):
                t = kb.get_task(conn,parent)
                event = None
                if action in ('resume', 'claim'):
                    event = g.latest_event(conn,parent)
                snap = dict(schema=g.SCHEMA,manifest=g.digest(m),board=m['board'],task=parent,
                            phase=card['phase'],stage=card['stage'],action=action,run=t.current_run_id,
                            claim=g.digest(t.claim_lock),event=event,source_sha=card['source_sha'],
                            policy=m['policy'],inputs=m['inputs'],checked_sha='d'*40,tree_sha='e'*40)
                if action == 'claim':
                    snap.update(lane=t.status, assignee=t.assignee)
                receipt = dict(snap,snapshot=g.digest(snap),executor='trusted',environment='synthetic-native-fixture',
                               timestamp=1,artifact='f'*64,verdict='PASS',owner_authorized=True,
                               checks={'fixture':dict(command=['fixture'],exit=0,artifact='f'*64)},
                               reviews={k:dict(verdict='PASS',sha='d'*40,reviewer='independent',artifact='f'*64)
                                        for k in ('BUILD','ARCH','SEC','PLAN')})
                g.publish_evidence(conn,db,parent,action,snap,receipt)
            assert kb.recompute_ready(conn) == 0
            blocked(lambda: kb.unblock_task(conn,parent))
            blocked(lambda: kb.archive_task(conn,parent))
            blocked(lambda: kb.unlink_tasks(conn,parent,child))
            blocked(lambda: kb.delete_task(conn,parent))
            publish('resume')
            assert kb.unblock_task(conn,parent)
            assert kb.claim_task(conn,parent) is None
            assert not kbd._lane_rows(conn, 'ready')
            publish('claim')
            assert [r['id'] for r in kbd._lane_rows(conn, 'ready')] == [parent]
            impl = kb.claim_task(conn,parent)
            assert impl is not None
            blocked(lambda: kb.complete_task(conn,parent,result='claimed success',force=True))
            blocked(lambda: kb.request_review(conn,parent,reviewer='review',summary='claimed success',expected_run_id=impl.current_run_id))
            publish('review')
            assert kb.request_review(conn,parent,reviewer='review',summary='fixture',expected_run_id=impl.current_run_id)
            # Native review reopen needs fresh owner authority; it returns to the implementation lane.
            blocked(lambda: kb.reopen_review_task(conn,parent))
            publish('resume')
            assert kb.reopen_review_task(conn,parent)
            assert kb.get_task(conn,parent).status == 'ready'
            assert kb.get_task(conn,parent).assignee == 'impl'
            publish('claim')
            impl = kb.claim_task(conn,parent)
            assert impl is not None
            publish('review')
            assert kb.request_review(conn,parent,reviewer='review',summary='fresh fixture',expected_run_id=impl.current_run_id)

            assert kb.claim_review_task(conn,parent) is None
            assert not kbd._lane_rows(conn, 'review')
            publish('claim')
            assert [r['id'] for r in kbd._lane_rows(conn, 'review')] == [parent]
            reviewer = kb.claim_review_task(conn,parent)
            assert reviewer is not None
            blocked(lambda: kb.complete_task(conn,parent,result='claimed success',expected_run_id=reviewer.current_run_id))
            publish('done')
            assert kb.schedule_task(conn,parent,reason='wait for owner',expected_run_id=reviewer.current_run_id)
            blocked(lambda: kb.unblock_task(conn,parent))
            publish('resume')
            assert kb.unblock_task(conn,parent)
            assert kb.get_task(conn,parent).status == 'review'
            assert kb.claim_review_task(conn,parent) is None
            publish('claim')
            reviewer = kb.claim_review_task(conn,parent)
            assert reviewer is not None
            # The prior review attempt's PASS is stale even for the same source.
            blocked(lambda: kb.complete_task(conn,parent,result='old evidence',expected_run_id=reviewer.current_run_id))
            ok, implementer = kb.request_changes(conn,parent,reason='fixture rework',expected_run_id=reviewer.current_run_id)
            assert ok and implementer == 'impl'
            assert kb.get_task(conn,parent).status == 'ready'
            assert kb.claim_task(conn,parent) is None
            publish('claim')
            impl = kb.claim_task(conn,parent)
            assert impl is not None
            publish('review')
            assert kb.request_review(conn,parent,reviewer='review',summary='reworked fixture',expected_run_id=impl.current_run_id)
            publish('claim')
            reviewer = kb.claim_review_task(conn,parent)
            assert reviewer is not None
            publish('done')
            assert kb.complete_task(conn,parent,result='verified fixture',expected_run_id=reviewer.current_run_id)
            assert kb.get_task(conn,parent).status == 'done'
            assert kb.get_task(conn,child).status == 'ready'
            assert kb.claim_task(conn,child) is None
            assert conn.execute("SELECT COUNT(*) FROM task_events WHERE kind='ace_sdlc_admitted'").fetchone()[0] == 13
        print('Native lifecycle conformance fixture PASS; no real agent/provider/host isolation acceptance')


if __name__ == '__main__':
    main(Path(sys.argv[1]).resolve(strict=True))
