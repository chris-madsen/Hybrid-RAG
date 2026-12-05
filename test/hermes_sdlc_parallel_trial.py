"""Native controlled-process refill fixture, not owner-session E2E."""
import subprocess
import sys
from unittest.mock import patch

def parallel(source, board):
    with board(source) as (_, _, _, kb, _, dispatch, conn, ids, m, _, _, _, _, publish, activate):
        roots = ["SD01-code", "SD02-code", "SD03-code"]
        later = "SD04-code"
        for node in roots:
            activate(node)
        processes = {}
        def spawn(task, workspace, board=None):
            assert task.id not in processes
            proc = subprocess.Popen([sys.executable, "-c", "import sys; sys.stdin.readline()"],
                                    stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            processes[task.id] = proc
            return proc.pid
        def tick():
            return dispatch.dispatch_once(conn, spawn_fn=spawn, max_spawn=3,
                max_in_progress=3, max_in_progress_per_profile=3)
        try:
            with patch.object(dispatch, "_profile_exists_fn", return_value=lambda _: True), \
                 patch.object(dispatch, "_system_memory_sample", return_value={}):
                tick()
                assert set(processes) == {ids[n] for n in roots}
                assert all(p.poll() is None for p in processes.values())
                activate(later)
                tick()
                assert ids[later] not in processes
                first = ids[roots[0]]
                t = kb.get_task(conn, first)
                publish(roots[0], "review")
                assert kb.request_review(conn, first, reviewer=m["cards"][first]["reviewer"],
                                         summary="fixture handoff", expected_run_id=t.current_run_id)
                processes[first].communicate(input=b"finish\n", timeout=10)
                tick()
                assert ids[later] in processes
                assert all(processes[ids[n]].poll() is None for n in (*roots[1:], later))
                assert kb.get_task(conn, ids["SD01"]).status == "todo"
                assert kb.claim_review_task(conn, first) is None
                assert ids["SD01"] not in processes
        finally:
            for proc in processes.values():
                if proc.poll() is None:
                    proc.kill()
                    proc.communicate(timeout=10)
        print("Integrated protected native three-slot refill fixture PASS; not agent E2E")
