"""Pure rework and learning policy; native Hermes owns operational limits.
Token usage is native telemetry only, never an admission input.
"""
from dataclasses import dataclass
from enum import StrEnum
import re

from .ace_sdlc_policy import PolicyError, Stage


class LoopCode(StrEnum):
    CONTINUE = "CONTINUE"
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


def digest(value):
    return type(value) is str and re.fullmatch(r"[0-9a-f]{64}", value) is not None


@dataclass(frozen=True, slots=True)
class NativeControl:
    """Observed native stop/pause state, not a second counter or scheduler."""
    paused: bool = False
    cancelled: bool = False
    stalled: bool = False

    def validate(self):
        require(all(type(v) is bool for v in (self.paused, self.cancelled, self.stalled)),
                "INVALID_NATIVE_CONTROL")


@dataclass(frozen=True, slots=True)
class Decision:
    code: LoopCode
    stage: Stage | None = None

    @property
    def grants_transition(self):
        return False

    @property
    def grants_egress(self):
        return False


def evaluate_loop(control: NativeControl, *, stage: Stage, gates: GateStatus,
                  reviews: GateStatus, judge: JudgeVerdict, failed_owner: Stage | None = None) -> Decision:
    """Advisory loop control; only the protected gate may complete a native card."""
    require(type(stage) is Stage and type(gates) is GateStatus and type(reviews) is GateStatus
            and type(judge) is JudgeVerdict, "INVALID_LOOP_SIGNAL")
    failed = gates is GateStatus.FAIL or reviews is GateStatus.FAIL
    require((type(failed_owner) is Stage) if failed else failed_owner is None, "INVALID_REWORK_OWNER")
    require(type(control) is NativeControl, "INVALID_NATIVE_CONTROL")
    control.validate()
    if control.cancelled:
        return Decision(LoopCode.CANCELLED)
    if control.paused:
        return Decision(LoopCode.PAUSED)
    if control.stalled:
        return Decision(LoopCode.PAUSED_NO_PROGRESS)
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
