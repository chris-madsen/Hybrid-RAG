"""Protected host-side evidence execution; never a model tool.

The owner controls the checkout, independent command registry and runner.
The built-in subprocess runner is for reviewed, trusted offline code ONLY.
An untrusted candidate needs a separately qualified execution namespace and
an independently controlled source view. This module is not that sandbox,
does not authenticate an owner, and never enables generation or claims.
"""
from dataclasses import dataclass
from hashlib import sha256
import os
from pathlib import Path
import re
import signal
import subprocess
import tempfile
import time

from .ace_sdlc_binding import digest, hex_id, require, path_ok

from .ace_sdlc_policy import PolicyError


class GateFailed(PolicyError):
    def __init__(self, gate, exit_code):
        super().__init__("GATE_FAILED_OR_UNVERIFIED")
        self.gate, self.exit = gate, exit_code


AXES = frozenset(("BUILD", "ARCH", "SEC", "PLAN"))


def _git(checkout, *args):
    # Disable repository-provided hooks and fsmonitor. The checkout and its Git
    # metadata must be under the protected verifier's exclusive control.
    env = {"PATH": os.defpath, "LANG": "C", "GIT_CONFIG_NOSYSTEM": "1",
           "GIT_CONFIG_GLOBAL": os.devnull, "GIT_TERMINAL_PROMPT": "0"}
    return subprocess.check_output(
        ["git", "--no-optional-locks", "-c", "core.fsmonitor=false",
         "-c", "core.hooksPath=" + os.devnull, "-C", str(checkout), *args],
        env=env, stderr=subprocess.DEVNULL, timeout=30)


@dataclass(frozen=True)
class Checkout:
    path: Path
    commit: str
    tree: str


def observe_checkout(path, expected_commit):
    root = Path(path)
    require(root.is_absolute() and root.resolve(strict=True) == root
            and hex_id(expected_commit, 40), "INVALID_VERIFIER_CHECKOUT")
    require(Path(os.fsdecode(_git(root, "rev-parse", "--show-toplevel").strip())) == root,
            "VERIFIER_CHECKOUT_MISMATCH")
    head = _git(root, "rev-parse", "HEAD").decode("ascii").strip()
    tree = _git(root, "rev-parse", "HEAD^{tree}").decode("ascii").strip()
    require(head == expected_commit and hex_id(tree, 40), "STALE_VERIFIER_CHECKOUT")
    require(not _git(root, "status", "--porcelain=v1", "--untracked-files=all"),
            "DIRTY_VERIFIER_CHECKOUT")
    return Checkout(root, head, tree)


def require_ancestor(checkout, ancestor):
    require(hex_id(ancestor, 40), "INVALID_PREDECESSOR_HEAD")
    try:
        _git(checkout.path, "merge-base", "--is-ancestor", ancestor, checkout.commit)
    except subprocess.CalledProcessError:
        require(False, "PREDECESSOR_HEAD_NOT_INCLUDED")


def check_protected_files(checkout, protected):
    require(type(protected) is dict and protected, "MISSING_PROTECTED_GATE_FILES")
    for name, expected in protected.items():
        require(path_ok(name) and hex_id(expected), "INVALID_PROTECTED_GATE_FILE")
        file = checkout.path / name
        require(file.resolve(strict=True) == file and file.is_file(), "PROTECTED_FILE_ALIAS")
        require(sha256(file.read_bytes()).hexdigest() == expected, "PROTECTED_GATE_FILE_CHANGED")


@dataclass(frozen=True)
class CheckResult:
    command: tuple[str, ...]
    exit: int
    output_digest: str
    elapsed_ms: int

    def evidence(self):
        return {"command": list(self.command), "exit": self.exit,
                "artifact": digest({"command": list(self.command), "exit": self.exit,
                                    "output_sha256": self.output_digest,
                                    "elapsed_ms": self.elapsed_ms})}


def run_trusted_offline(checkout, command, *, timeout_seconds=120):
    """Run reviewed offline code, with bounded output and no inherited secrets.

    This is deliberately not a confinement claim: never point this runner at
    an untrusted worktree, and never run it in a worker's authority. Network
    isolation for the actual test is supplied by the existing host/CI boundary.
    """
    require(type(command) is tuple and command and all(type(v) is str and v and
            "\x00" not in v for v in command), "INVALID_COMMAND")
    require(type(timeout_seconds) is int and 0 < timeout_seconds <= 1800, "INVALID_TIMEOUT")
    start = time.monotonic_ns()
    # Discard raw output after digesting. Bound the total bytes in memory, and
    # terminate the whole process group when the command exceeds its budget.
    import selectors
    with tempfile.TemporaryDirectory(prefix="ace-sdlc-check-") as home:
        env = {"PATH": os.defpath, "HOME": home, "LANG": "C", "LC_ALL": "C",
               "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": os.devnull,
               "GIT_TERMINAL_PROMPT": "0", "PYTHONDONTWRITEBYTECODE": "1"}
        with subprocess.Popen(command, cwd=checkout.path, env=env,
                              stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                              stderr=subprocess.STDOUT, start_new_session=True,
                              close_fds=True) as proc:
            try:
                output = sha256()
                count = 0
                deadline = time.monotonic() + timeout_seconds
                with selectors.DefaultSelector() as selector:
                    selector.register(proc.stdout, selectors.EVENT_READ)
                    while True:
                        remaining = deadline - time.monotonic()
                        require(remaining > 0, "GATE_TIMEOUT")
                        if not selector.select(remaining):
                            require(False, "GATE_TIMEOUT")
                        data = os.read(proc.stdout.fileno(), 65536)
                        if not data:
                            break
                        count += len(data)
                        require(count <= 8 * 1024 * 1024, "GATE_OUTPUT_LIMIT")
                        output.update(data)
                exit_code = proc.wait(timeout=max(0.001, deadline - time.monotonic()))
            finally:
                # The command may have spawned background children even when
                # its parent exited. Never leave that process group running.
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                proc.wait()
    return CheckResult(command, exit_code, output.hexdigest(),
                       (time.monotonic_ns() - start) // 1_000_000)


def execute_checks(checkout, gates, *, approved_catalog_digest, protected_files, runner):
    """Execute the exact sealed commands using an owner-controlled runner.

    The caller supplies the approved digest independently, not calculated from
    an untrusted request. A failing command, timeout or source drift throws
    before a PASS receipt can be issued. Keep raw stdout/stderr out of evidence.
    """
    require(type(gates) is dict and gates and hex_id(approved_catalog_digest)
            and digest(gates) == approved_catalog_digest, "GATE_CATALOG_MISMATCH")
    require(callable(runner), "TRUSTED_RUNNER_REQUIRED")
    check_protected_files(checkout, protected_files)
    checks = {}
    for name, argv in sorted(gates.items()):
        require(type(name) is str and name and type(argv) is list and argv
                and all(type(v) is str and v and "\x00" not in v for v in argv), "INVALID_GATE")
        require(observe_checkout(checkout.path, checkout.commit) == checkout, "GATE_SOURCE_CHANGED")
        result = runner(checkout, tuple(argv))
        require(type(result) is CheckResult and result.command == tuple(argv)
                and type(result.exit) is int
                and hex_id(result.output_digest) and type(result.elapsed_ms) is int
                and result.elapsed_ms >= 0, "GATE_FAILED_OR_UNVERIFIED")
        require(observe_checkout(checkout.path, checkout.commit) == checkout, "GATE_SOURCE_CHANGED")
        check_protected_files(checkout, protected_files)
        if result.exit != 0:
            raise GateFailed(name, result.exit)
        checks[name] = result.evidence()
    return checks


def predecessor_heads(conn, task):
    """Bind the integrated checkout to actual admitted direct parents."""
    heads = []
    for (parent,) in conn.execute("SELECT parent_id FROM task_links WHERE child_id=?", (task,)):
        state = conn.execute("SELECT status FROM tasks WHERE id=?", (parent,)).fetchone()
        require(state is not None and state[0] == "done", "UNACCEPTED_PREDECESSOR")
        import json
        records = conn.execute("SELECT payload FROM task_events WHERE task_id=? "
                               "AND kind='ace_sdlc_admitted' ORDER BY id DESC", (parent,))
        done = next((p for (raw,) in records if (p := json.loads(raw)).get("action") == "done"), None)
        require(done is not None and hex_id(done.get("checked_sha"), 40), "MISSING_PREDECESSOR_EVIDENCE")
        heads.append(done["checked_sha"])
    return tuple(sorted(set(heads)))


def execute_and_publish(conn, db, guard, task, action, checkout, *, expected_manifest_digest,
                        approved_catalog_digest, protected_files, executor, environment,
                        runner, independent_reviews=None, verified_planning_heads=None):
    """Protected host only. Execute actual gates before native publication.

    The independent review records must be verified by the protected host from
    real artifacts, not a worker summary. The existing native guard rechecks
    the current attempt under its writer transaction. The verifier checkout
    must remain frozen and inaccessible to workers until transition admission.
    No control/claim receipt or owner approval can be issued by this function.
    """
    require(action in ("review", "done") and type(checkout) is Checkout,
            "INVALID_COMPLETION_ACTION")
    db = Path(db)
    guard.attach(conn, db)
    require(guard.is_sealed(conn), "UNSEALED_BOARD")
    m = guard.validate_manifest(guard.protected_json(guard.manifest_path(db)))
    require(hex_id(expected_manifest_digest) and digest(m) == expected_manifest_digest,
            "MANIFEST_CHANGED")
    card = m["cards"].get(task)
    require(card is not None and executor in m["executors"] and type(environment) is str
            and environment and len(environment) <= 128, "UNTRUSTED_EXECUTOR")
    row = conn.execute("SELECT status,current_run_id,claim_lock,assignee FROM tasks WHERE id=?", (task,)).fetchone()
    require(row is not None, "UNKNOWN_CARD")
    status, run, claim, assignee = row
    require(status == "running" and type(run) is int and run > 0 and claim,
            "NO_ACTIVE_ATTEMPT")
    require(assignee == (card["implementer"] if action == "review" else card.get("reviewer") or card["implementer"]),
            "WRONG_COMPLETION_ROLE")
    require(observe_checkout(checkout.path, checkout.commit) == checkout, "STALE_VERIFIER_CHECKOUT")
    require_ancestor(checkout, card["source_sha"])
    heads = predecessor_heads(conn, task)
    if verified_planning_heads is None:
        for head in heads:
            require_ancestor(checkout, head)
    else:
        require(card.get("planning", {}).get("role") == "C"
                and type(verified_planning_heads) is tuple
                and verified_planning_heads == heads, "UNVERIFIED_PLANNING_HANDOFF")
    reviews = independent_reviews
    if action == "done" and card.get("reviewer"):
        require(type(reviews) is dict and set(reviews) == AXES, "INDEPENDENT_REVIEW_REQUIRED")
    else:
        require(reviews is None, "UNEXPECTED_REVIEW_RECORDS")
    snapshot = dict(schema=guard.SCHEMA, manifest=digest(m), board=m["board"], task=task,
                    phase=card["phase"], stage=card["stage"], action=action, run=run,
                    claim=digest(claim), event=None, source_sha=card["source_sha"],
                    policy=m["policy"], inputs=m["inputs"], checked_sha=checkout.commit,
                    tree_sha=checkout.tree)
    checks = execute_checks(checkout, card["gates"], approved_catalog_digest=approved_catalog_digest,
                            protected_files=protected_files, runner=runner)
    receipt = dict(snapshot, snapshot=digest(snapshot), executor=executor, environment=environment,
                   timestamp=int(time.time()), artifact=digest({"snapshot": snapshot, "checks": checks,
                   "reviews": reviews}), verdict="PASS", checks=checks)
    if reviews is not None:
        receipt["reviews"] = reviews
    guard.publish_evidence(conn, db, task, action, snapshot, receipt)
    return digest(receipt)
