"""Pure Hermes SDLC route policy. No I/O, native mutation or authority issuance.

The protected caller must authenticate scope and verify observations outside the
worker. These immutable values are requirements, not credentials or receipts.
Nothing here activates Hermes, grants egress, or accepts a native transition.
"""
from dataclasses import asdict, dataclass
from enum import StrEnum
from hashlib import sha256
import json
import re


class PolicyError(ValueError):
    """Malformed, inconsistent or unauthorized policy input."""


class Risk(StrEnum):
    T0 = "T0"
    T1 = "T1"
    T2 = "T2"


class Mode(StrEnum):
    STANDARD = "standard"
    HOTFIX = "hotfix"


class Intent(StrEnum):
    FULL = "full"
    STAGE = "stage"
    PHASE = "phase"


class Stage(StrEnum):
    R = "R"
    S = "S"
    A = "A"
    P = "P"
    X = "X"
    I = "I"
    V = "V"


class DecisionCode(StrEnum):
    STAGE_REQUIRED = "STAGE_REQUIRED"
    PREREQUISITE_REQUIRED = "PREREQUISITE_REQUIRED"
    SCOPE_COMPLETE = "SCOPE_COMPLETE"
    STALE_MANIFEST = "STALE_MANIFEST"
    DENIED_SCOPE = "DENIED_SCOPE"
    PHASE_REQUIRED = "PHASE_REQUIRED"
    BLOCKED_G02 = "BLOCKED_G02"
    PAUSED_BUDGET = "PAUSED_BUDGET"


def _require(condition, code):
    if not condition:
        raise PolicyError(code)


def _identity(value):
    return type(value) is str and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}", value) is not None


def _hex(value, size):
    return type(value) is str and len(value) == size and re.fullmatch(r"[0-9a-f]+", value) is not None


def _stages(value):
    return (type(value) is tuple and all(type(s) is Stage for s in value)
            and len(set(value)) == len(value))


def _digest(value):
    return sha256(json.dumps(asdict(value), sort_keys=True, separators=(",", ":"),
                             ensure_ascii=True).encode("ascii")).hexdigest()


@dataclass(frozen=True, slots=True)
class Request:
    request_id: str
    change_id: str
    risk: Risk
    mode: Mode
    intent: Intent
    target: Stage | None = None
    phase_id: str | None = None

    def validate(self):
        _require(_identity(self.request_id) and _identity(self.change_id), "INVALID_REQUEST_IDENTITY")
        _require(type(self.risk) is Risk and type(self.mode) is Mode and type(self.intent) is Intent,
                 "INVALID_ROUTE_INTENT")
        _require(self.phase_id is None or _identity(self.phase_id), "INVALID_PHASE")
        if self.intent is Intent.STAGE:
            _require(type(self.target) is Stage, "STAGE_REQUIRED")
        else:
            _require(self.target is None, "UNEXPECTED_STAGE")
        if self.intent is Intent.PHASE:
            _require(self.phase_id is not None, "PHASE_REQUIRED")

    @property
    def digest(self):
        self.validate()
        return _digest(self)


@dataclass(frozen=True, slots=True)
class Authority:
    """Current protected caller snapshot; not a bearer permit."""
    request_digest: str
    risk_floor: Risk | None
    allowed_stages: tuple[Stage, ...]
    offline_code: bool
    bounded_repair: bool
    known_invariant: bool
    policy_digest: str
    blocked_material_stages: tuple[Stage, ...] = ()

    def validate(self, request):
        _require(self.request_digest == request.digest, "REQUEST_SCOPE_MISMATCH")
        _require(type(self.risk_floor) is Risk, "RISK_UNKNOWN")
        _require(_stages(self.allowed_stages) and _stages(self.blocked_material_stages), "INVALID_STAGE_SCOPE")
        _require(all(type(v) is bool for v in (self.offline_code, self.bounded_repair, self.known_invariant)),
                 "INVALID_AUTHORITY_FLAGS")
        _require(_hex(self.policy_digest, 64), "INVALID_POLICY_DIGEST")


@dataclass(frozen=True, slots=True)
class Selection:
    risk: Risk
    mode: Mode
    route: tuple[Stage, ...]
    selected: tuple[Stage, ...]
    target: Stage
    escalated: bool


def select_route(request: Request, authority: Authority) -> Selection:
    """Select required stages; an explicit scoped intent cannot grow silently."""
    _require(type(request) is Request and type(authority) is Authority, "INVALID_POLICY_INPUT")
    request.validate()
    authority.validate(request)
    risk = max(request.risk, authority.risk_floor, key=lambda r: int(r.value[1:]))
    mode = request.mode
    if mode is Mode.HOTFIX and (risk is Risk.T2 or not authority.bounded_repair or not authority.known_invariant):
        mode = Mode.STANDARD
        risk = Risk.T2
    if mode is Mode.HOTFIX:
        route = (Stage.P, Stage.I, Stage.V)
    elif risk is Risk.T0:
        route = (Stage.R, Stage.I, Stage.V)
    elif risk is Risk.T1:
        route = (Stage.R, Stage.P, Stage.I, Stage.V)
    else:
        route = tuple(Stage)
    target = (request.target if request.intent is Intent.STAGE else
              Stage.I if request.intent is Intent.PHASE else route[-1])
    _require(target in route, "STAGE_OUTSIDE_ROUTE")
    selected = route if request.intent is Intent.FULL else (target,)
    if request.intent is not Intent.FULL:
        _require(target in authority.allowed_stages, "DENIED_STAGE_SCOPE")
    return Selection(risk, mode, route, selected, target, risk is not request.risk or mode is not request.mode)


@dataclass(frozen=True, slots=True)
class StageInput:
    """Exact identity of one stage's current input, not a proof of execution."""
    stage: Stage
    change_id: str
    phase_id: str | None
    source_sha: str
    input_digest: str
    policy_digest: str
    requirement_digest: str

    def validate(self):
        _require(type(self.stage) is Stage and _identity(self.change_id), "INVALID_STAGE_IDENTITY")
        _require(self.phase_id is None or _identity(self.phase_id), "INVALID_PHASE")
        _require(self.stage in (Stage.I, Stage.V) or self.phase_id is None, "UNEXPECTED_PHASE")
        _require(_hex(self.source_sha, 40) and _hex(self.input_digest, 64) and _hex(self.policy_digest, 64)
                 and _hex(self.requirement_digest, 64), "INVALID_STAGE_DIGEST")


@dataclass(frozen=True, slots=True)
class Observation:
    """Already verified evidence reference from the protected caller only.

    The artifact digest identifies evidence; it does not authenticate it. The
    guard must validate the run/claim, trusted executor and result first.
    """
    inputs: StageInput
    artifact_digest: str

    def validate(self):
        _require(type(self.inputs) is StageInput, "INVALID_OBSERVATION_INPUT")
        self.inputs.validate()
        _require(_hex(self.artifact_digest, 64), "INVALID_ARTIFACT_DIGEST")


@dataclass(frozen=True, slots=True)
class StageRequirement:
    stage: Stage
    label: str
    skills: tuple[str, ...]
    evidence: tuple[str, ...]

    @property
    def digest(self):
        return _digest(self)


def stage_requirement(stage: Stage, risk: Risk, mode: Mode) -> StageRequirement:
    _require(type(stage) is Stage and type(risk) is Risk and type(mode) is Mode, "INVALID_REQUIREMENT_SCOPE")
    compressed = risk is Risk.T0 or mode is Mode.HOTFIX
    match stage:
        case Stage.R:
            return StageRequirement(stage, "Inspect" if risk is Risk.T0 else "Research", ("ace-sdlc",),
                                    ("exact-source", "scope"))
        case Stage.S:
            return StageRequirement(stage, "Requirements", ("ace-sdd-prepare",),
                                    ("acceptance-ids", "positive-negative-oracles"))
        case Stage.A:
            return StageRequirement(stage, "Architecture", ("ace-plan-refinement", "ace-architecture-design"),
                                    ("frozen-neutral-input", "candidate-preparation", "reuse",
                                     "decision-crosswalk", "material-G02-status"))
        case Stage.P:
            return StageRequirement(stage, "Fast Plan" if mode is Mode.HOTFIX else "Plan",
                                    ("ace-sdlc",) if compressed else ("ace-to-tickets", "ace-phase-plan") if risk is Risk.T1 else ("ace-to-tickets",),
                                    ("bounded-invariant", "regression-oracle", "dependencies", "write-scope", "rollback") if compressed else
                                    ("acceptance-map", "typed-DAG", "write-scope", "LOC-forecast", "minimal-requirements-design")
                                    if risk is Risk.T1 else ("acceptance-map", "typed-DAG", "write-scope", "LOC-forecast"))
        case Stage.X:
            return StageRequirement(stage, "Executable Plans", ("ace-phase-plan", "ace-plan-refinement"),
                                    ("phase-fingerprint", "phase-structure", "independent-synthesis-status"))
        case Stage.I:
            return StageRequirement(stage, "Edit" if risk is Risk.T0 else "Implement",
                                    ("ace-sdlc",) if compressed else ("openspec-apply-change",),
                                    ("worktree-preflight", "owner-scope", "RED-GREEN", "affected-checks",
                                     "BUILD", "ARCH", "SEC", "PLAN"))
        case Stage.V:
            return StageRequirement(stage, "Verify", ("ace-sdlc",) if compressed else ("openspec-verify-change",),
                                    ("BUILD", "ARCH", "SEC", "PLAN", "verify:pr", "applicable-runtime-evidence"))
    raise PolicyError("UNKNOWN_STAGE")


@dataclass(frozen=True, slots=True)
class RouteManifest:
    request: Request
    authority: Authority
    risk: Risk
    mode: Mode
    route: tuple[Stage, ...]
    selected: tuple[Stage, ...]
    inputs: tuple[StageInput, ...]
    requirements: tuple[StageRequirement, ...]
    escalated: bool

    @property
    def digest(self):
        return _digest(self)

    @property
    def grants_transition(self):
        return False

    @property
    def grants_egress(self):
        return False


def _validate_inputs(request, authority, required, inputs, risk, mode):
    _require(type(inputs) is tuple and all(type(i) is StageInput for i in inputs), "INVALID_INPUTS")
    _require(tuple(i.stage for i in inputs) == required, "MISSING_DUPLICATE_OR_UNORDERED_INPUT")
    for i in inputs:
        i.validate()
        phase = request.phase_id if i.stage in (Stage.I, Stage.V) else None
        _require(i.change_id == request.change_id and i.phase_id == phase, "INPUT_SCOPE_MISMATCH")
        _require(i.policy_digest == authority.policy_digest, "INPUT_POLICY_MISMATCH")
        _require(i.requirement_digest == stage_requirement(i.stage, risk, mode).digest,
                 "INPUT_REQUIREMENT_MISMATCH")


def build_manifest(request: Request, authority: Authority, inputs: tuple[StageInput, ...]) -> RouteManifest:
    """Freeze scope, selected route and exact input identities for review."""
    selected = select_route(request, authority)
    required = selected.route[:selected.route.index(selected.target) + 1]
    _validate_inputs(request, authority, required, inputs, selected.risk, selected.mode)
    return RouteManifest(request, authority, selected.risk, selected.mode, selected.route,
                         selected.selected, inputs,
                         tuple(stage_requirement(s, selected.risk, selected.mode) for s in required), selected.escalated)


@dataclass(frozen=True, slots=True)
class Decision:
    code: DecisionCode
    stage: Stage | None = None
    reused: tuple[Stage, ...] = ()
    invalidated: tuple[Stage, ...] = ()

    @property
    def grants_transition(self):
        return False

    @property
    def grants_egress(self):
        return False


def next_stage(manifest: RouteManifest, current_inputs: tuple[StageInput, ...],
               observations: tuple[Observation, ...], *, current_authority: Authority,
               budget_exhausted: bool = False) -> Decision:
    """Return the earliest missing stage, not permission to execute it.

    Caller must reauthenticate current_authority and verify observations before
    each use. Reissue a manifest when input/authority changes; preserve only the
    contiguous verified prefix. No effect is executed or replayed here.
    """
    _require(type(manifest) is RouteManifest and type(current_authority) is Authority, "INVALID_MANIFEST")
    _require(manifest == build_manifest(manifest.request, manifest.authority, manifest.inputs), "ALTERED_MANIFEST")
    _require(type(budget_exhausted) is bool, "INVALID_BUDGET_STATUS")
    if budget_exhausted:
        return Decision(DecisionCode.PAUSED_BUDGET)
    if current_authority != manifest.authority:
        return Decision(DecisionCode.STALE_MANIFEST)
    required = tuple(i.stage for i in manifest.inputs)
    _validate_inputs(manifest.request, current_authority, required, current_inputs, manifest.risk, manifest.mode)
    if current_inputs != manifest.inputs:
        offset = next(n for n, (old, new) in enumerate(zip(manifest.inputs, current_inputs)) if old != new)
        return Decision(DecisionCode.STALE_MANIFEST, required[offset], invalidated=required[offset:])
    _require(type(observations) is tuple and all(type(o) is Observation for o in observations), "INVALID_OBSERVATIONS")
    by_stage = {}
    for o in observations:
        o.validate()
        s = o.inputs.stage
        _require(s in required and s not in by_stage, "DUPLICATE_OR_OUT_OF_SCOPE_OBSERVATION")
        by_stage[s] = o
    reused = []
    for n, expected in enumerate(current_inputs):
        stage = expected.stage
        observed = by_stage.get(stage)
        if observed is not None and observed.inputs == expected:
            reused.append(stage)
            continue
        suffix = required[n:]
        if stage not in manifest.selected:
            code = DecisionCode.PREREQUISITE_REQUIRED
        elif stage not in current_authority.allowed_stages or (stage is Stage.I and not current_authority.offline_code):
            code = DecisionCode.DENIED_SCOPE
        elif stage in current_authority.blocked_material_stages:
            code = DecisionCode.BLOCKED_G02
        elif stage is Stage.I and manifest.risk is not Risk.T0 and manifest.request.phase_id is None:
            code = DecisionCode.PHASE_REQUIRED
        else:
            code = DecisionCode.STAGE_REQUIRED
        return Decision(code, stage, tuple(reused), suffix)
    return Decision(DecisionCode.SCOPE_COMPLETE, reused=tuple(reused))
