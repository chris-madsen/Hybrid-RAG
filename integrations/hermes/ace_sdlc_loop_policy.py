"""Pure aggregate budget and rework policy for managed Hermes execution.

A protected caller supplies native attempt history, settled usage, reservations
and verified gate/review outcomes. Reserve atomically in that existing boundary
before dispatch or physical send; this module neither records usage nor starts
or accepts work. Unknown accounting is never zero.
"""
from dataclasses import dataclass, replace
from enum import StrEnum
import re

from .ace_sdlc_policy import PolicyError, Stage


class LoopCode(StrEnum):
    RESERVATION_REQUIRED = "RESERVATION_REQUIRED"
    DUPLICATE_ATTEMPT = "DUPLICATE_ATTEMPT"
    PAUSED_BUDGET = "PAUSED_BUDGET"
    PAUSED_UNKNOWN_USAGE = "PAUSED_UNKNOWN_USAGE"
    PAUSED_NO_PROGRESS = "PAUSED_NO_PROGRESS"
    PAUSED = "PAUSED"
    CANCELLED = "CANCELLED"
    VERIFY_REQUIRED = "VERIFY_REQUIRED"
    REVIEW_REQUIRED = "REVIEW_REQUIRED"
    REWORK_REQUIRED = "REWORK_REQUIRED"
    PROTECTED_COMPLETION_REQUIRED = "PROTECTED_COMPLETION_REQUIRED"
    LEARNING_REVIEW_REQUIRED = "LEARNING_REVIEW_REQUIRED"
    LEARNING_WRITE_RECHECK = "LEARNING_WRITE_RECHECK"
    DENIED = "DENIED"


class GateStatus(StrEnum):
    UNKNOWN = "UNKNOWN"
    FAIL = "FAIL"
    PASS = "PASS"


class JudgeVerdict(StrEnum):
    UNAVAILABLE = "UNAVAILABLE"
    CONTINUE = "CONTINUE"
    DONE = "DONE"
    BLOCKED = "BLOCKED"
    WAIT = "WAIT"


class LearningTarget(StrEnum):
    MEMORY = "memory"
    SKILL = "skill"
    POLICY = "policy"
    GATE = "gate"


def require(ok, code):
    if not ok:
        raise PolicyError(code)


def integer(value, minimum=0):
    return type(value) is int and value >= minimum


def identifier(value):
    return type(value) is str and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,127}", value) is not None


def digest(value):
    return type(value) is str and re.fullmatch(r"[0-9a-f]{64}", value) is not None


@dataclass(frozen=True, slots=True)
class Limits:
    wall_ms: int
    tokens: int
    cost_micros: int
    attempts: int
    inflight_attempts: int
    identical_failures: int
    no_progress: int
    verify_nudges: int

    def validate(self):
        require(all(integer(x, 1) for x in (self.wall_ms, self.tokens, self.cost_micros, self.attempts,
                    self.inflight_attempts, self.identical_failures, self.no_progress, self.verify_nudges)),
                "INVALID_LIMITS")
        require(self.inflight_attempts <= self.attempts, "INFLIGHT_EXCEEDS_ATTEMPTS")


@dataclass(frozen=True, slots=True)
class Reservation:
    attempt_id: str
    tokens: int
    cost_micros: int

    def validate(self):
        require(identifier(self.attempt_id) and integer(self.tokens, 1) and integer(self.cost_micros),
                "INVALID_RESERVATION")


@dataclass(frozen=True, slots=True)
class Snapshot:
    elapsed_ms: int
    settled_tokens: int | None
    settled_cost_micros: int | None
    started_attempts: tuple[str, ...]
    active: tuple[Reservation, ...] = ()
    identical_failures: int = 0
    no_progress: int = 0
    verify_nudges: int = 0
    paused: bool = False
    cancelled: bool = False

    def validate(self):
        require(all(integer(x) for x in (self.elapsed_ms, self.identical_failures, self.no_progress,
                                        self.verify_nudges)), "INVALID_COUNTERS")
        require(all(x is None or integer(x) for x in (self.settled_tokens, self.settled_cost_micros)),
                "INVALID_USAGE")
        require(type(self.paused) is bool and type(self.cancelled) is bool, "INVALID_CONTROL_STATE")
        require(type(self.started_attempts) is tuple and all(identifier(x) for x in self.started_attempts)
                and len(set(self.started_attempts)) == len(self.started_attempts), "INVALID_ATTEMPT_HISTORY")
        require(type(self.active) is tuple and all(type(x) is Reservation for x in self.active),
                "INVALID_ACTIVE_RESERVATIONS")
        for item in self.active:
            item.validate()
        ids = tuple(x.attempt_id for x in self.active)
        require(len(set(ids)) == len(ids) and set(ids) <= set(self.started_attempts), "INVALID_ACTIVE_ATTEMPTS")


@dataclass(frozen=True, slots=True)
class Decision:
    code: LoopCode
    stage: Stage | None = None
    remaining_tokens: int | None = None
    remaining_cost_micros: int | None = None

    @property
    def grants_transition(self):
        return False

    @property
    def grants_egress(self):
        return False


def _status(limits, snapshot):
    require(type(limits) is Limits and type(snapshot) is Snapshot, "INVALID_BUDGET_SNAPSHOT")
    limits.validate()
    snapshot.validate()
    if snapshot.cancelled:
        return Decision(LoopCode.CANCELLED)
    if snapshot.paused:
        return Decision(LoopCode.PAUSED)
    if snapshot.settled_tokens is None or snapshot.settled_cost_micros is None:
        return Decision(LoopCode.PAUSED_UNKNOWN_USAGE)
    used_tokens = snapshot.settled_tokens + sum(x.tokens for x in snapshot.active)
    used_cost = snapshot.settled_cost_micros + sum(x.cost_micros for x in snapshot.active)
    if (snapshot.elapsed_ms >= limits.wall_ms or used_tokens >= limits.tokens or used_cost >= limits.cost_micros
            or len(snapshot.started_attempts) >= limits.attempts):
        return Decision(LoopCode.PAUSED_BUDGET)
    if (snapshot.identical_failures >= limits.identical_failures or snapshot.no_progress >= limits.no_progress
            or snapshot.verify_nudges >= limits.verify_nudges):
        return Decision(LoopCode.PAUSED_NO_PROGRESS)
    return Decision(LoopCode.RESERVATION_REQUIRED, remaining_tokens=limits.tokens - used_tokens,
                    remaining_cost_micros=limits.cost_micros - used_cost)


def reserve_attempt(limits: Limits, snapshot: Snapshot, proposed: Reservation) -> Decision:
    """Check aggregate settled + reserved usage; the caller must atomically reserve."""
    require(type(proposed) is Reservation, "INVALID_PROPOSED_RESERVATION")
    proposed.validate()
    status = _status(limits, snapshot)
    if status.code is not LoopCode.RESERVATION_REQUIRED:
        return status
    if proposed.attempt_id in snapshot.started_attempts:
        return Decision(LoopCode.DUPLICATE_ATTEMPT)
    if (len(snapshot.active) >= limits.inflight_attempts or proposed.tokens > status.remaining_tokens
            or proposed.cost_micros > status.remaining_cost_micros):
        return Decision(LoopCode.PAUSED_BUDGET)
    return Decision(LoopCode.RESERVATION_REQUIRED, remaining_tokens=status.remaining_tokens - proposed.tokens,
                    remaining_cost_micros=status.remaining_cost_micros - proposed.cost_micros)


def reserve_snapshot(limits: Limits, snapshot: Snapshot, proposed: Reservation):
    """Pure next snapshot. Commit under the existing protected writer/CAS.

    The caller must compare the actual current snapshot, reserve before the
    corresponding effect, and persist the result atomically. No I/O or permit.
    """
    decision = reserve_attempt(limits, snapshot, proposed)
    if decision.code is not LoopCode.RESERVATION_REQUIRED:
        return decision, snapshot
    updated = replace(snapshot, started_attempts=(*snapshot.started_attempts, proposed.attempt_id),
                      active=(*snapshot.active, proposed))
    updated.validate()
    return decision, updated


def settle_snapshot(snapshot: Snapshot, attempt_id: str, *, actual_tokens: int | None,
                    actual_cost_micros: int | None) -> Snapshot:
    """Replace one reservation with observed usage, even after cancellation.

    An unknown outcome stays unknown; an overrun pauses subsequent work.
    Do not release an active reservation merely because a worker disappeared:
    the protected caller must reconcile actual usage or explicitly record it
    as unknown. Replays cannot charge or release a second time.
    """
    require(type(snapshot) is Snapshot and identifier(attempt_id), "INVALID_SETTLEMENT")
    snapshot.validate()
    require(all(v is None or integer(v) for v in (actual_tokens, actual_cost_micros)),
            "INVALID_SETTLEMENT_USAGE")
    reserved = next((v for v in snapshot.active if v.attempt_id == attempt_id), None)
    require(reserved is not None, "UNKNOWN_OR_SETTLED_ATTEMPT")
    tokens = (None if snapshot.settled_tokens is None or actual_tokens is None
              else snapshot.settled_tokens + actual_tokens)
    cost = (None if snapshot.settled_cost_micros is None or actual_cost_micros is None
            else snapshot.settled_cost_micros + actual_cost_micros)
    overrun = ((actual_tokens is not None and actual_tokens > reserved.tokens) or
               (actual_cost_micros is not None and actual_cost_micros > reserved.cost_micros))
    updated = replace(snapshot, settled_tokens=tokens, settled_cost_micros=cost,
                      active=tuple(v for v in snapshot.active if v.attempt_id != attempt_id),
                      paused=snapshot.paused or overrun)
    updated.validate()
    return updated


def evaluate_loop(limits: Limits, snapshot: Snapshot, *, stage: Stage, gates: GateStatus,
                  reviews: GateStatus, judge: JudgeVerdict, failed_owner: Stage | None = None) -> Decision:
    """Advisory loop control; only the protected gate may complete a native card."""
    require(type(stage) is Stage and type(gates) is GateStatus and type(reviews) is GateStatus
            and type(judge) is JudgeVerdict, "INVALID_LOOP_SIGNAL")
    failed = gates is GateStatus.FAIL or reviews is GateStatus.FAIL
    require((type(failed_owner) is Stage) if failed else failed_owner is None, "INVALID_REWORK_OWNER")
    status = _status(limits, snapshot)
    if status.code is not LoopCode.RESERVATION_REQUIRED:
        return status
    if failed:
        return Decision(LoopCode.REWORK_REQUIRED, failed_owner)
    if judge in (JudgeVerdict.BLOCKED, JudgeVerdict.WAIT):
        return Decision(LoopCode.PAUSED, stage)
    if gates is not GateStatus.PASS:
        return Decision(LoopCode.VERIFY_REQUIRED, stage)
    if reviews is not GateStatus.PASS:
        return Decision(LoopCode.REVIEW_REQUIRED, stage)
    return Decision(LoopCode.PROTECTED_COMPLETION_REQUIRED, stage)


def learning_policy(*, target: LearningTarget, proposal_digest: str, approved_digest: str | None,
                    affects_protected_policy: bool) -> Decision:
    """Protected classification and exact owner approval are inputs, not inferred."""
    require(type(target) is LearningTarget and digest(proposal_digest)
            and (approved_digest is None or digest(approved_digest)) and type(affects_protected_policy) is bool,
            "INVALID_LEARNING_INPUT")
    if affects_protected_policy or target in (LearningTarget.POLICY, LearningTarget.GATE):
        return Decision(LoopCode.DENIED)
    if approved_digest != proposal_digest:
        return Decision(LoopCode.LEARNING_REVIEW_REQUIRED)
    return Decision(LoopCode.LEARNING_WRITE_RECHECK)
