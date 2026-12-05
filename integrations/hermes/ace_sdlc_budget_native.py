"""Atomic board-scoped accounting in existing native Kanban task_events.

Protected host only. No scheduler, extra database, provider client or automatic
generation permission. The physical-send caller must reserve BEFORE the actual
attempt and settle from trusted usage; a logical Hermes turn is not that caller.
Unknown usage remains unknown; crash/restart retains active reservations.
"""
from dataclasses import asdict, replace
import json
from pathlib import Path
import time

from .ace_sdlc_binding import digest, require, hex_id
from .ace_sdlc_loop_policy import (Limits, Snapshot, Reservation, LoopCode,
                                   reserve_snapshot, settle_snapshot)

KIND = "ace_sdlc_budget"


def contract(limits, *, started_at_ms):
    require(type(limits) is Limits and type(started_at_ms) is int
            and 0 < started_at_ms, "INVALID_BUDGET_CONTRACT")
    limits.validate()
    return {"limits": asdict(limits), "started_at_ms": started_at_ms}


def _snapshot(raw):
    data = dict(raw)
    data["started_attempts"] = tuple(data["started_attempts"])
    data["active"] = tuple(Reservation(**v) for v in data["active"])
    result = Snapshot(**data)
    result.validate()
    return result


class NativeBudget:
    """One protected owner connection per operation; SQLite serializes writers."""

    def __init__(self, conn, db, guard, *, expected_manifest_digest, clock=None):
        self.conn = conn
        self.db = Path(db)
        self.guard = guard
        self.expected = expected_manifest_digest
        self.clock = clock or (lambda: time.time_ns() // 1_000_000)

    def _transaction(self, operation):
        c = self.conn
        require(not c.in_transaction and hex_id(self.expected)
                and self.db.is_absolute() and self.db.resolve(strict=True) == self.db
                and Path(c.execute("PRAGMA database_list").fetchone()[2]).resolve() == self.db,
                "INVALID_BUDGET_CONNECTION")
        c.execute("BEGIN IMMEDIATE")
        try:
            self.guard.attach(c, self.db)
            require(self.guard.is_sealed(c), "UNSEALED_BUDGET_BOARD")
            m = self.guard.validate_manifest(self.guard.protected_json(self.guard.manifest_path(self.db)))
            require(digest(m) == self.expected and type(m.get("budget")) is dict,
                    "BUDGET_NOT_BOUND_TO_SEAL")
            budget = m["budget"]
            limits = Limits(**budget["limits"])
            limits.validate()
            now = self.clock()
            require(type(now) is int and now >= budget["started_at_ms"], "BUDGET_CLOCK_ROLLBACK")
            anchor = min(m["cards"])
            rows = c.execute("SELECT payload FROM task_events WHERE task_id=? AND kind=? ORDER BY id DESC LIMIT 1",
                             (anchor, KIND)).fetchone()
            if rows is None:
                state = Snapshot(0, 0, 0, ())
                subjects = {}
                prior = None
                # A budgeted graph may not invent zero usage after a run.
                require(not c.execute("SELECT 1 FROM task_runs LIMIT 1").fetchone(),
                        "MISSING_BUDGET_HISTORY")
            else:
                record = json.loads(rows[0])
                require(record["manifest"] == self.expected and record["contract"] == digest(budget),
                        "FOREIGN_BUDGET_RECORD")
                state = _snapshot(record["snapshot"])
                subjects = record["subjects"]
                require(set(subjects) == {v.attempt_id for v in state.active}, "INVALID_BUDGET_SUBJECTS")
                prior = digest(record)
            elapsed = now - budget["started_at_ms"]
            require(elapsed >= state.elapsed_ms, "BUDGET_CLOCK_ROLLBACK")
            state = replace(state, elapsed_ms=elapsed)
            result, next_state, next_subjects, event = operation(m, limits, state, subjects)
            next_state.validate()
            require(set(next_subjects) == {v.attempt_id for v in next_state.active}, "INVALID_BUDGET_SUBJECTS")
            if event is not None:
                record = dict(schema="ace.sdlc.native-budget.v1", manifest=self.expected,
                              contract=digest(budget), previous=prior, event=event,
                              snapshot=asdict(next_state), subjects=next_subjects)
                c.execute("INSERT INTO task_events(task_id,kind,payload,created_at) VALUES (?,?,?,?)",
                          (anchor, KIND, json.dumps(record, sort_keys=True, allow_nan=False), now // 1000))
            c.commit()
            return result
        except BaseException:
            c.rollback()
            raise

    def reserve(self, task, proposal, *, purpose, expected_run=None, expected_claim=None):
        """Atomically reserve a native dispatch or independently identified physical send.

        Dispatch uses a capacity placeholder of one token / zero cost; settle
        only the dispatch overhead with zero after the native attempt ends.
        Provider usage belongs to separate physical-send reservations.
        """
        def operation(m, limits, state, subjects):
            require(task in m["cards"] and purpose in ("dispatch", "physical-send"), "INVALID_BUDGET_SUBJECT")
            row = self.conn.execute("SELECT status,current_run_id,claim_lock,assignee FROM tasks WHERE id=?",
                                    (task,)).fetchone()
            require(row is not None, "UNKNOWN_BUDGET_TASK")
            status, run, claim, assignee = row
            if purpose == "dispatch":
                require(status in ("ready", "review") and run is None and claim is None
                        and expected_run is None and expected_claim is None
                        and proposal.tokens == 1 and proposal.cost_micros == 0,
                        "INVALID_DISPATCH_RESERVATION")
                event = self.guard.latest_event(self.conn, task)
                require(type(event) is int, "MISSING_ACTIVATION_EVENT")
            else:
                require(status == "running" and type(run) is int and run > 0 and claim
                        and run == expected_run and digest(claim) == expected_claim,
                        "STALE_PHYSICAL_SEND_SUBJECT")
                event = None
            subject = dict(task=task, purpose=purpose, run=run, claim=digest(claim),
                           lane=status, assignee=assignee, event=event)
            # A lost publication acknowledgement may retry the exact active
            # dispatch reservation, but never start a second physical send.
            if purpose == "dispatch" and subjects.get(proposal.attempt_id) == subject:
                original = next(v for v in state.active if v.attempt_id == proposal.attempt_id)
                require(original == proposal, "DISPATCH_RESERVATION_CHANGED")
                require(not state.paused and not state.cancelled and state.settled_tokens is not None
                        and state.settled_cost_micros is not None and state.elapsed_ms < limits.wall_ms,
                        "BUDGET_UNAVAILABLE")
                from .ace_sdlc_loop_policy import Decision
                return Decision(LoopCode.RESERVATION_REQUIRED), state, subjects, None
            require(not (purpose == "dispatch" and any(v == subject for v in subjects.values())),
                    "DISPATCH_ALREADY_RESERVED")
            decision, updated = reserve_snapshot(limits, state, proposal)
            if decision.code is not LoopCode.RESERVATION_REQUIRED:
                return decision, state, subjects, None
            return decision, updated, {**subjects, proposal.attempt_id: subject}, {
                "kind": "reserve", "attempt": proposal.attempt_id, "subject": subject}
        return self._transaction(operation)

    def settle(self, attempt_id, *, actual_tokens, actual_cost_micros):
        """Settle once; a lost send must remain reserved or settle as unknown."""
        def operation(m, limits, state, subjects):
            subject = subjects.get(attempt_id)
            require(subject is not None, "UNKNOWN_OR_SETTLED_ATTEMPT")
            if subject["purpose"] == "dispatch":
                require(actual_tokens == 0 and actual_cost_micros == 0,
                        "DISPATCH_IS_NOT_PROVIDER_USAGE")
                row = self.conn.execute("SELECT status,current_run_id,claim_lock FROM tasks WHERE id=?",
                                        (subject["task"],)).fetchone()
                require(row is not None and row[0] != "running", "DISPATCH_STILL_ACTIVE")
                require(self.guard.latest_event(self.conn, subject["task"]) != subject["event"],
                        "DISPATCH_RESERVATION_STILL_ELIGIBLE")
            updated = settle_snapshot(state, attempt_id, actual_tokens=actual_tokens,
                                      actual_cost_micros=actual_cost_micros)
            return updated, updated, {k: v for k, v in subjects.items() if k != attempt_id}, {
                "kind": "settle", "attempt": attempt_id, "tokens": actual_tokens, "cost_micros": actual_cost_micros}
        return self._transaction(operation)

    def control(self, action):
        """Pause/cancel are sticky for this immutable board epoch.

        Re-entry is a separately authorized new epoch, never a counter reset.
        """
        require(action in ("pause", "cancel"), "INVALID_BUDGET_CONTROL")
        def operation(m, limits, state, subjects):
            updated = replace(state, paused=True, cancelled=state.cancelled or action == "cancel")
            return updated, updated, subjects, {"kind": action}
        return self._transaction(operation)

    def read(self):
        return self._transaction(lambda m, limits, state, subjects: (state, state, subjects, None))
