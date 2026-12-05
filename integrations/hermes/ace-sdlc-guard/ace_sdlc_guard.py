"""Opt-in transaction guard for a sealed native Hermes Kanban board.

This is not a sandbox: only the trusted Hermes host may access the board,
manifest and receipts. See the accompanying H05 contract before activation.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import sqlite3
import stat
import tempfile
import time
from pathlib import Path


class Denied(ValueError):
    """Invalid configuration or untrusted evidence."""


SCHEMA = "ace.hermes.sdlc.v1"
HEX = re.compile(r"[0-9a-f]{64}\Z")
SHA = re.compile(r"[0-9a-f]{40}\Z")
# Native dispatch may change run, timing and failure fields, not the prebound workspace.
FROZEN = ("id", "title", "body", "priority", "created_by", "created_at",
          "workspace_kind", "workspace_path", "branch_name", "project_id", "tenant", "idempotency_key",
          "workflow_template_id", "current_step_key", "skills", "model_override",
          "provider_override", "reasoning_effort", "max_runtime_seconds",
          "max_retries", "goal_mode", "goal_max_turns", "completion_contract")


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":"),
                                     ensure_ascii=True, allow_nan=False).encode()).hexdigest()


def require(ok, message):
    if not ok:
        raise Denied(message)


def unique(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, "duplicate JSON key")
        result[key] = value
    return result


def protected_json(path):
    # The deployment must additionally protect all ancestors and the DB/WAL.
    directory = path.parent.lstat()
    require(stat.S_ISDIR(directory.st_mode) and directory.st_uid == os.geteuid()
            and not directory.st_mode & 0o022, "unprotected evidence directory")
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as stream:
        info = os.fstat(stream.fileno())
        require(stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid()
                and not info.st_mode & 0o077 and info.st_size <= 1024 * 1024,
                "unprotected evidence file")
        raw = stream.read(1024 * 1024 + 1)
    require(len(raw) <= 1024 * 1024, "oversized evidence")
    result = json.loads(raw, object_pairs_hook=unique)
    require(type(result) is dict, "invalid evidence object")
    return result


def graph_digest(conn):
    tasks = conn.execute("SELECT " + ",".join(FROZEN) + " FROM tasks ORDER BY id").fetchall()
    links = conn.execute("SELECT parent_id,child_id FROM task_links ORDER BY parent_id,child_id").fetchall()
    return digest([list(map(list, tasks)), list(map(list, links))])


def manifest_path(db):
    return db.with_name(db.name + ".ace-sdlc.json")


def receipt_path(db, task, action):
    return db.with_name(db.name + ".ace-evidence") / (digest([task, action]) + ".json")


def validate_manifest(m):
    require(m.get("schema") == SCHEMA and type(m.get("board")) is str and m["board"], "invalid board")
    for field in ("graph", "policy", "inputs"):
        require(type(m.get(field)) is str and HEX.fullmatch(m[field]), "invalid manifest digest")
    require(type(m.get("executors")) is list and m["executors"] and
            all(type(x) is str and x for x in m["executors"]), "missing trusted executors")
    budget = m.get("budget")
    if budget is not None:
        fields = {"wall_ms", "tokens", "cost_micros", "attempts", "inflight_attempts",
                  "identical_failures", "no_progress", "verify_nudges"}
        require(type(budget) is dict and set(budget) == {"limits", "started_at_ms"}
                and type(budget["started_at_ms"]) is int and budget["started_at_ms"] > 0
                and type(budget["limits"]) is dict and set(budget["limits"]) == fields
                and all(type(v) is int and v > 0 for v in budget["limits"].values())
                and budget["limits"]["inflight_attempts"] <= budget["limits"]["attempts"],
                "invalid sealed budget")
    require(type(m.get("cards")) is dict and m["cards"], "missing card contracts")
    for card in m["cards"].values():
        require(type(card) is dict and all(type(card.get(k)) is str and card[k]
                for k in ("phase", "stage", "implementer", "source_sha")), "invalid card contract")
        require(SHA.fullmatch(card["source_sha"]), "invalid source SHA")
        require(card["stage"] in ("R", "S", "A", "P", "X", "I", "V"), "invalid stage")
        for field in ("route_digest", "requirement_digest", "stage_input_digest"):
            require(type(card.get(field)) is str and HEX.fullmatch(card[field]), "missing exact stage binding")
        reviewer = card.get("reviewer")
        require(reviewer is None or (type(reviewer) is str and reviewer and reviewer != card["implementer"]),
                "reviewer must be distinct")
        require(card["stage"] not in ("I", "V") or reviewer is not None, "implementation/verify requires review")
        if reviewer:
            require(type(card.get("reviewers")) is list and card["reviewers"] and
                    all(type(x) is str and x and x != card["implementer"] for x in card["reviewers"]),
                    "missing authorized independent reviewers")
        gates = card.get("gates")
        require(type(gates) is dict and gates, "missing required checks")
        for name, command in gates.items():
            require(name and type(command) is list and command and all(type(x) is str and x for x in command),
                    "invalid check command")
    return m


def verify_receipt(m, card, task, action, run, claim, event, snapshot, receipt):
    # All fields below are checked against trusted inputs, not the tool summary.
    expected = dict(schema=SCHEMA, manifest=digest(m), board=m["board"], task=task,
                    phase=card["phase"], stage=card["stage"], action=action,
                    run=run, claim=digest(claim), event=event, source_sha=card["source_sha"],
                    policy=m["policy"], inputs=m["inputs"])
    require(all(k in snapshot and type(snapshot[k]) is type(v) and snapshot[k] == v
                for k, v in expected.items()), "stale source snapshot")
    for key in ("checked_sha", "tree_sha"):
        require(type(snapshot.get(key)) is str and SHA.fullmatch(snapshot[key]), "invalid checked source")
    expected.update(checked_sha=snapshot["checked_sha"], tree_sha=snapshot["tree_sha"], snapshot=digest(snapshot))
    require(all(k in receipt and type(receipt[k]) is type(v) and receipt[k] == v
                for k, v in expected.items()), "stale or foreign receipt")
    require(type(receipt.get("executor")) is str and receipt["executor"] in m["executors"], "missing executor")
    require(type(receipt.get("environment")) is str and receipt["environment"], "missing environment")
    require(type(receipt.get("timestamp")) is int and receipt["timestamp"] > 0, "missing timestamp")
    require(type(receipt.get("artifact")) is str and HEX.fullmatch(receipt["artifact"]), "missing artifact digest")
    require(receipt.get("verdict") == "PASS", "no successful evidence")
    if action in ("resume", "claim"):
        require(receipt.get("owner_authorized") is True, "missing protected authority")
        return
    checks = receipt.get("checks")
    require(type(checks) is dict and set(checks) == set(card["gates"]), "missing or extra checks")
    for name, command in card["gates"].items():
        check = checks[name]
        require(type(check) is dict and check.get("command") == command and type(check.get("exit")) is int
                and check["exit"] == 0 and type(check.get("artifact")) is str
                and HEX.fullmatch(check["artifact"]), "failed or invalid check")
    if action == "done" and card.get("reviewer"):
        reviews = receipt.get("reviews")
        require(type(reviews) is dict and set(reviews) == {"BUILD", "ARCH", "SEC", "PLAN"}, "missing reviews")
        for item in reviews.values():
            require(type(item) is dict and item.get("verdict") == "PASS" and item.get("sha") == snapshot["checked_sha"]
                    and type(item.get("reviewer")) is str and item["reviewer"]
                    and item["reviewer"] in card["reviewers"] and type(item.get("artifact")) is str
                    and HEX.fullmatch(item["artifact"]), "invalid independent review")


def verify_files(conn, db, m, card, task, action, run, claim, event):
    snapshot = protected_json(receipt_path(db, task, action + "-snapshot"))
    receipt = protected_json(receipt_path(db, task, action))
    verify_receipt(m, card, task, action, run, claim, event, snapshot, receipt)
    require_review_head(conn, task, card, action, snapshot)
    receipt_digest = digest(receipt)
    # File replacement is not a commit. Require the latest trusted publication
    # event in the same native board transaction, so failed/partial writes deny.
    latest = conn.execute("SELECT payload FROM task_events WHERE task_id=? "
                          "AND kind='ace_sdlc_evidence' ORDER BY id DESC", (task,))
    publication = next((p for (raw,) in latest if (p := json.loads(raw)).get("action") == action), None)
    require(publication == dict(action=action, snapshot=digest(snapshot), receipt=receipt_digest),
            "missing or revoked publication")
    return snapshot, receipt_digest


def require_review_head(conn, task, card, action, snapshot):
    if action != "done" or not card.get("reviewer"):
        return
    rows = conn.execute("SELECT payload FROM task_events WHERE task_id=? "
                        "AND kind='ace_sdlc_admitted' ORDER BY id DESC", (task,))
    prior = next((p for (raw,) in rows if (p := json.loads(raw)).get("action") == "review"), None)
    require(prior is not None and prior.get("checked_sha") == snapshot["checked_sha"]
            and prior.get("tree_sha") == snapshot["tree_sha"], "review head/tree differs from implementation handoff")


def latest_event(conn, task):
    return conn.execute("SELECT MAX(id) FROM task_events WHERE task_id=? "
                        "AND (kind IS NULL OR kind NOT IN ('ace_sdlc_evidence','ace_sdlc_budget'))", (task,)).fetchone()[0]


def governed(conn):
    columns = {r[1] for r in conn.execute("PRAGMA table_info(tasks)")}
    return "tenant" in columns and conn.execute(
        "SELECT 1 FROM tasks WHERE tenant LIKE 'ace-sdlc:%' LIMIT 1").fetchone() is not None


def claim_evidence(conn, db, m, card, task, status, run, claim, assignee):
    require(status in ("ready", "review") and run is None and claim is None
            and assignee == (card["reviewer"] if status == "review" else card["implementer"]),
            "not claimable")
    require(conn.execute("SELECT 1 FROM task_links l LEFT JOIN tasks p ON p.id=l.parent_id "
                         "WHERE l.child_id=? AND (p.id IS NULL OR p.status!='done') LIMIT 1",
                         (task,)).fetchone() is None, "unfinished mandatory predecessor")
    event = latest_event(conn, task)
    require(type(event) is int, "missing activation event")
    snapshot, receipt_digest = verify_files(conn, db, m, card, task, "claim", run, claim, event)
    require(snapshot.get("lane") == status and snapshot.get("assignee") == assignee,
            "stale activation lane")
    if status == "review":
        require_review_head(conn, task, card, "done", snapshot)
    if m.get("budget") is not None:
        require_budget_claim(conn, m, task, status, run, claim, assignee, event, snapshot)
    return snapshot, receipt_digest


def require_budget_claim(conn, m, task, status, run, claim, assignee, event, snapshot):
    """Check the current reservation inside the same native claim transaction."""
    budget = m["budget"]
    row = conn.execute("SELECT payload FROM task_events WHERE task_id=? AND kind='ace_sdlc_budget' "
                       "ORDER BY id DESC LIMIT 1", (min(m["cards"]),)).fetchone()
    require(row is not None, "missing aggregate budget state")
    record = json.loads(row[0])
    require(record.get("schema") == "ace.sdlc.native-budget.v1"
            and record.get("manifest") == digest(m) and record.get("contract") == digest(budget),
            "foreign aggregate budget")
    state = record["snapshot"]
    limits = budget["limits"]
    now = time.time_ns() // 1_000_000
    require(now >= budget["started_at_ms"] + state["elapsed_ms"]
            and now < budget["started_at_ms"] + limits["wall_ms"]
            and state["paused"] is False and state["cancelled"] is False
            and type(state["settled_tokens"]) is int and type(state["settled_cost_micros"]) is int,
            "aggregate budget unavailable")
    require(state["identical_failures"] < limits["identical_failures"]
            and state["no_progress"] < limits["no_progress"]
            and state["verify_nudges"] < limits["verify_nudges"]
            and len(state["started_attempts"]) <= limits["attempts"]
            and len(state["active"]) <= limits["inflight_attempts"]
            and state["settled_tokens"] + sum(v["tokens"] for v in state["active"]) <= limits["tokens"]
            and state["settled_cost_micros"] + sum(v["cost_micros"] for v in state["active"]) <= limits["cost_micros"],
            "aggregate budget exceeded")
    reservation = snapshot.get("reservation")
    require(type(reservation) is str and any(v["attempt_id"] == reservation for v in state["active"])
            and record["subjects"].get(reservation) == dict(task=task, purpose="dispatch",
                run=run, claim=digest(claim), lane=status, assignee=assignee, event=event),
            "missing or stale dispatch reservation")


def parked_review_lane(conn, task):
    db = Path(conn.execute("PRAGMA database_list").fetchone()[2]).resolve()
    card = validate_manifest(protected_json(manifest_path(db)))["cards"][task]
    row = conn.execute("SELECT assignee FROM tasks WHERE id=?", (task,)).fetchone()
    return row is not None and card.get("reviewer") is not None and row[0] == card["reviewer"]


def claim_allowed(conn, task):
    """Native eligibility filter; the transaction trigger rechecks and consumes the receipt."""
    try:
        if not is_sealed(conn):
            return not governed(conn)
        db = Path(conn.execute("PRAGMA database_list").fetchone()[2]).resolve()
        m = validate_manifest(protected_json(manifest_path(db)))
        row = conn.execute("SELECT status,current_run_id,claim_lock,assignee FROM tasks WHERE id=?",
                           (task,)).fetchone()
        require(row is not None, "unknown card")
        claim_evidence(conn, db, m, m["cards"][task], task, *row)
        return True
    except Exception:
        return False


def record_admission(conn, task, run, action, snapshot, receipt_digest):
    payload = json.dumps(dict(action=action, checked_sha=snapshot["checked_sha"], tree_sha=snapshot["tree_sha"],
                              snapshot=digest(snapshot), receipt=receipt_digest), sort_keys=True)
    conn.execute("INSERT INTO task_events(task_id,run_id,kind,payload,created_at) VALUES (?,?,?,?,?)",
                 (task, run, "ace_sdlc_admitted", payload, int(time.time())))


def attach(conn, db):
    """Register a per-connection UDF; unsealed boards retain native behavior."""
    db = Path(db).resolve()
    # Detect accidental loss of the seal on restart (e.g. restored old DB).
    names = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='trigger' AND name GLOB 'ace_sdlc_*'")}
    if names or manifest_path(db).exists() or governed(conn):
        require(names == TRIGGERS, "incomplete board seal")
        m = validate_manifest(protected_json(manifest_path(db)))
        actual = dict(conn.execute("SELECT name,sql FROM sqlite_master WHERE type='trigger' "
                                   "AND name GLOB 'ace_sdlc_*'"))
        require(actual == trigger_sql(m) and graph_digest(conn) == m["graph"], "sealed board drift")

    def admit(seal, task, old, new, run, claim, assignee, next_assignee):
        try:
            m = validate_manifest(protected_json(manifest_path(db)))
            require(digest(m) == seal, "manifest changed")
            card = m["cards"][task]
            impl, reviewer = card["implementer"], card.get("reviewer")
            require(assignee in (impl, reviewer) and assignee is not None, "unknown assignee")
            require(next_assignee in (impl, reviewer) and next_assignee is not None, "unknown next assignee")
            if old == new:
                require(assignee == next_assignee, "assignment changed outside lifecycle")
                return 1
            require(old != "done" and new != "archived", "sealed terminal state")
            if new in ("ready", "running", "review", "done"):
                blocked = conn.execute("SELECT 1 FROM task_links l LEFT JOIN tasks p ON p.id=l.parent_id "
                                       "WHERE l.child_id=? AND (p.id IS NULL OR p.status!='done') LIMIT 1", (task,)).fetchone()
                require(blocked is None, "mandatory predecessor unfinished")
            if new == "running":
                require(old in ("ready", "review") and assignee == next_assignee
                        and assignee == (reviewer if old == "review" else impl), "invalid claim")
                snapshot, receipt_digest = claim_evidence(conn, db, m, card, task, old, run, claim, assignee)
                record_admission(conn, task, run, "claim", snapshot, receipt_digest)
                return 1
            if new == "review" and old == "running" and reviewer and assignee == next_assignee == reviewer:
                # Native reviewer recovery returns to its already admitted lane.
                return 1
            if new == "review" and old in ("blocked", "scheduled", "triage"):
                require(reviewer and assignee == next_assignee == reviewer, "invalid review resume")
                event = conn.execute("SELECT MAX(id) FROM task_events WHERE task_id=? AND (kind IS NULL OR kind NOT IN ('ace_sdlc_evidence','ace_sdlc_budget'))", (task,)).fetchone()[0]
                require(type(event) is int, "missing blocked event")
                snap, receipt_digest = verify_files(conn, db, m, card, task, "resume", run, claim, event)
                record_admission(conn, task, run, "resume", snap, receipt_digest)
                return 1
            if new in ("done", "review"):
                require(old == "running" and type(run) is int and run > 0 and claim, "active claim required")
                active = conn.execute("SELECT 1 FROM task_runs WHERE id=? AND task_id=? AND status='running' "
                                      "AND claim_lock=? AND profile=?", (run, task, claim, assignee)).fetchone()
                require(active is not None, "stale run")
                if new == "review":
                    require(reviewer and assignee == impl and next_assignee == reviewer, "invalid review handoff")
                else:
                    require(assignee == (reviewer or impl) and next_assignee == assignee, "invalid completion role")
                snapshot, receipt_digest = verify_files(conn, db, m, card, task, new, run, claim, None)
                if new == "done":
                    contract = conn.execute("SELECT completion_contract FROM tasks WHERE id=?", (task,)).fetchone()[0]
                    if contract not in (None, "local-only"):
                        row = conn.execute("SELECT payload FROM task_events WHERE task_id=? AND run_id=? "
                                           "AND kind='pr_acceptance' ORDER BY id DESC LIMIT 1", (task, run)).fetchone()
                        require(row is not None, "missing native PR acceptance")
                        pr = json.loads(row[0])
                        require(pr.get("ok") is True and pr.get("head_sha") == snapshot["checked_sha"]
                                and pr.get("pr_url") == contract,
                                "native PR acceptance SHA mismatch")
                record_admission(conn, task, run, new, snapshot, receipt_digest)
                return 1
            require(new in ("todo", "ready", "blocked", "scheduled", "triage"), "unknown transition")
            if new in ("todo", "ready") and old in ("blocked", "scheduled", "triage", "review"):
                event = conn.execute("SELECT MAX(id) FROM task_events WHERE task_id=? AND (kind IS NULL OR kind NOT IN ('ace_sdlc_evidence','ace_sdlc_budget'))", (task,)).fetchone()[0]
                require(type(event) is int, "missing blocked event")
                snap, receipt_digest = verify_files(conn, db, m, card, task, "resume", run, claim, event)
                record_admission(conn, task, run, "resume", snap, receipt_digest)
            if new == "ready":
                require(next_assignee == impl, "wrong implementation lane")
            require(next_assignee == assignee or (old in ("running", "review") and new in ("todo", "ready")
                    and assignee == reviewer and next_assignee == impl), "invalid reassignment")
            return 1
        except Exception:
            # Never include paths, raw receipts or credentials in SQL errors.
            return 0

    conn.create_function("ace_sdlc_admit", 8, admit)


TRIGGERS = {"ace_sdlc_tasks_insert", "ace_sdlc_tasks_delete", "ace_sdlc_task_links_insert",
            "ace_sdlc_task_links_update", "ace_sdlc_task_links_delete", "ace_sdlc_frozen", "ace_sdlc_transition"}


def trigger_sql(m):
    result = {}
    for table, verbs in (("tasks", ("INSERT", "DELETE")), ("task_links", ("INSERT", "UPDATE", "DELETE"))):
        for verb in verbs:
            name = f"ace_sdlc_{table}_{verb.lower()}"
            result[name] = f"CREATE TRIGGER {name} BEFORE {verb} ON {table} BEGIN SELECT RAISE(ABORT,'ACE sealed graph'); END"
    frozen = " OR ".join(f"OLD.{col} IS NOT NEW.{col}" for col in FROZEN)
    result["ace_sdlc_frozen"] = (f"CREATE TRIGGER ace_sdlc_frozen BEFORE UPDATE ON tasks WHEN {frozen} "
                                 "BEGIN SELECT RAISE(ABORT,'ACE sealed policy'); END")
    result["ace_sdlc_transition"] = ("CREATE TRIGGER ace_sdlc_transition BEFORE UPDATE OF status,assignee ON tasks "
        "WHEN OLD.status IS NOT NEW.status OR OLD.assignee IS NOT NEW.assignee "
        "BEGIN SELECT CASE WHEN ace_sdlc_admit('" + digest(m) + "',OLD.id,OLD.status,NEW.status,"
        "OLD.current_run_id,OLD.claim_lock,OLD.assignee,NEW.assignee) != 1 "
        "THEN RAISE(ABORT,'ACE transition denied') END; END")
    return result


def is_sealed(conn):
    return conn.execute("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='ace_sdlc_transition'").fetchone() is not None


def seal_board(conn, db):
    """Trusted owner, quiescent newly projected board; no in-place unseal."""
    db = Path(db).resolve()
    require(not conn.in_transaction, "seal needs its own transaction")
    require(Path(conn.execute("PRAGMA database_list").fetchone()[2]).resolve() == db, "wrong board")
    m = validate_manifest(protected_json(manifest_path(db)))
    conn.execute("BEGIN IMMEDIATE")
    try:
        require(graph_digest(conn) == m["graph"], "graph digest mismatch")
        rows = conn.execute("SELECT id,status,assignee,goal_mode,current_run_id,claim_lock FROM tasks").fetchall()
        require({row[0] for row in rows} == set(m["cards"]), "card manifest mismatch")
        for task, status, assignee, goal, run, claim in rows:
            parent = conn.execute("SELECT 1 FROM task_links WHERE child_id=? LIMIT 1", (task,)).fetchone()
            require(status == ("todo" if parent else "blocked") and assignee == m["cards"][task]["implementer"]
                    and not goal and run is None and claim is None, "board must be new and quiescent")
        require(not conn.execute("SELECT 1 FROM task_links l LEFT JOIN tasks p ON p.id=l.parent_id "
                                 "LEFT JOIN tasks c ON c.id=l.child_id WHERE p.id IS NULL OR c.id IS NULL "
                                 "OR c.status='ready' LIMIT 1").fetchone(), "invalid initial dependency state")
        require(all(kind == "worktree" and type(path) is str and Path(path).is_absolute()
                    and type(branch) is str and branch for kind, path, branch in
                    conn.execute("SELECT workspace_kind,workspace_path,branch_name FROM tasks")),
                "prebind each worktree and branch before sealing")
        require(not conn.execute("SELECT 1 FROM task_runs LIMIT 1").fetchone(), "board has prior runs")
        require(all(contract in (None, "local-only") or re.fullmatch(
                    r"https://github\.com/[^/]+/[^/]+/pull/[1-9][0-9]*", contract)
                    for (contract,) in conn.execute("SELECT completion_contract FROM tasks")),
                "bind exact PR before sealing")
        require(not conn.execute("WITH RECURSIVE reach(a,b) AS (SELECT parent_id,child_id FROM task_links "
                                 "UNION SELECT reach.a,l.child_id FROM reach JOIN task_links l ON reach.b=l.parent_id) "
                                 "SELECT 1 FROM reach WHERE a=b LIMIT 1").fetchone(), "cyclic graph")
        for statement in trigger_sql(m).values():
            conn.execute(statement)
        conn.commit()
    except BaseException:
        conn.rollback()
        raise
    attach(conn, db)


def _atomic_json(path, value):
    # Called by the protected owner/executor, never by model tools or test code.
    raw = json.dumps(value, sort_keys=True, allow_nan=False).encode()
    require(len(raw) <= 1024 * 1024, "oversized evidence")
    directory = path.parent.lstat()
    require(stat.S_ISDIR(directory.st_mode) and directory.st_uid == os.geteuid()
            and not directory.st_mode & 0o077, "unprotected receipt directory")
    fd, name = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(raw)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(name, path)
        dirfd = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            os.fsync(dirfd)
        finally:
            os.close(dirfd)
    finally:
        if os.path.exists(name):
            os.unlink(name)


def publish_evidence(conn, db, task, action, snapshot, receipt):
    """Owner/executor only: publish an already independently verified result.

    This is not a test runner or an attestation of arbitrary submitted JSON.
    The caller must authenticate the executor, source and underlying artifacts.
    Hold the native writer lock during publication/invalidation so completion
    cannot observe an earlier snapshot after an authorized replacement.
    """
    db = Path(db).resolve()
    require(Path(conn.execute("PRAGMA database_list").fetchone()[2]).resolve() == db,
            "wrong board")
    require(is_sealed(conn) and not conn.in_transaction, "sealed board required")
    require(action in ("done", "review", "resume", "claim"), "unknown action")
    conn.execute("BEGIN IMMEDIATE")
    try:
        m = validate_manifest(protected_json(manifest_path(db)))
        card = m["cards"][task]
        row = conn.execute("SELECT status,current_run_id,claim_lock,assignee FROM tasks WHERE id=?", (task,)).fetchone()
        require(row is not None, "unknown task")
        status, run, claim, assignee = row
        event = None
        if action in ("resume", "claim"):
            allowed = ("blocked", "scheduled", "triage", "review") if action == "resume" else ("ready", "review")
            require(status in allowed, "not eligible for control admission")
            if action == "claim":
                require(run is None and claim is None and snapshot.get("lane") == status
                        and snapshot.get("assignee") == assignee
                        and assignee == (card["reviewer"] if status == "review" else card["implementer"]),
                        "invalid claim authorization")
                if status == "review":
                    require_review_head(conn, task, card, "done", snapshot)
            event = conn.execute("SELECT MAX(id) FROM task_events WHERE task_id=? AND (kind IS NULL OR kind NOT IN ('ace_sdlc_evidence','ace_sdlc_budget'))", (task,)).fetchone()[0]
            require(type(event) is int, "missing blocked event")
        else:
            require(status == "running" and type(run) is int and claim, "no active run")
        verify_receipt(m, card, task, action, run, claim, event, snapshot, receipt)
        require_review_head(conn, task, card, action, snapshot)
        # Snapshot first: a crash between replacements leaves a mismatch and denies completion.
        _atomic_json(receipt_path(db, task, action + "-snapshot"), snapshot)
        _atomic_json(receipt_path(db, task, action), receipt)
        payload = json.dumps(dict(action=action, snapshot=digest(snapshot), receipt=digest(receipt)), sort_keys=True)
        conn.execute("INSERT INTO task_events(task_id,run_id,kind,payload,created_at) VALUES (?,?,?,?,?)",
                     (task, run, "ace_sdlc_evidence", payload, int(time.time())))
        conn.commit()
    except BaseException:
        conn.rollback()
        raise


def revoke_evidence(conn, db, task, action):
    """Revoke before changing the trusted source snapshot; no accepted stage is reopened."""
    db = Path(db).resolve()
    require(Path(conn.execute("PRAGMA database_list").fetchone()[2]).resolve() == db,
            "wrong board")
    require(is_sealed(conn) and not conn.in_transaction, "sealed board required")
    require(action in ("done", "review", "resume", "claim"), "unknown action")
    conn.execute("BEGIN IMMEDIATE")
    try:
        row = conn.execute("SELECT status FROM tasks WHERE id=?", (task,)).fetchone()
        require(row is not None and row[0] != "done", "accepted stage requires a new sealed board")
        conn.execute("INSERT INTO task_events(task_id,kind,payload,created_at) VALUES (?,?,?,?)",
                     (task, "ace_sdlc_evidence", json.dumps(dict(action=action, revoked=True)), int(time.time())))
        path = receipt_path(db, task, action + "-snapshot")
        path.unlink(missing_ok=True)
        fd = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
        conn.commit()
    except BaseException:
        conn.rollback()
        raise
