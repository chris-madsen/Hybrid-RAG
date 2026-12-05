"""Pure evidence contract for independent planning and canonical synthesis.

No candidate launch, file publication, G02 decision, or acceptance is performed.
The trusted publisher must independently verify artifact contents, provenance,
context isolation, and ownership before providing observations to this policy.
"""
from dataclasses import asdict, dataclass
from enum import StrEnum

from .ace_sdlc_binding import digest, hex_id, require, token


class Outcome(StrEnum):
    SINGLE_PLAN_REVIEW = "SINGLE_PLAN_REVIEW"
    INDEPENDENCE_NOT_ATTESTED = "INDEPENDENCE_NOT_ATTESTED"
    STALE = "STALE"
    OWNER_REVIEW_REQUIRED = "OWNER_REVIEW_REQUIRED"
    REVIEWABLE_SYNTHESIS = "REVIEWABLE_SYNTHESIS"


class Role(StrEnum):
    FREE_FORM = "free-form"
    SKILLS_LED = "skills-led"


class Choice(StrEnum):
    A = "A"
    B = "B"
    HYBRID = "HYBRID"
    THIRD = "THIRD"
    UNRESOLVED = "UNRESOLVED"


@dataclass(frozen=True, slots=True)
class NeutralInput:
    source_sha: str
    requirements_digest: str
    bundle_digest: str
    policy_digest: str

    def validate(self):
        require(hex_id(self.source_sha, 40) and all(hex_id(v) for v in
                (self.requirements_digest, self.bundle_digest, self.policy_digest)), "INVALID_NEUTRAL_INPUT")


@dataclass(frozen=True, slots=True)
class Candidate:
    role: Role
    inputs: NeutralInput
    session: str
    workspace: str
    output_digest: str

    def validate(self):
        require(type(self.role) is Role and type(self.inputs) is NeutralInput, "INVALID_CANDIDATE")
        self.inputs.validate()
        require(token(self.session) and token(self.workspace) and hex_id(self.output_digest),
                "INVALID_CANDIDATE_IDENTITY")

    @property
    def digest(self):
        return digest(asdict(self))


@dataclass(frozen=True, slots=True)
class VerifiedIsolation:
    """Reference to actual publisher-verified evidence, never candidate prose."""
    a_digest: str
    b_digest: str
    neutral_digest: str
    observer: str
    artifact_digest: str
    no_cross_access: bool
    fresh_contexts: bool
    outputs_frozen_before_synthesis: bool

    def validate(self):
        require(all(hex_id(v) for v in (self.a_digest, self.b_digest, self.neutral_digest,
                self.artifact_digest)) and token(self.observer), "INVALID_ISOLATION_EVIDENCE")
        require(all(type(v) is bool for v in (self.no_cross_access, self.fresh_contexts,
                self.outputs_frozen_before_synthesis)), "INVALID_ISOLATION_FLAGS")


@dataclass(frozen=True, slots=True)
class Comparison:
    decision_id: str
    acceptance_ids: tuple[str, ...]
    a_evidence_digest: str
    b_evidence_digest: str
    rationale_digest: str
    choice: Choice
    owner_review_required: bool

    def validate(self):
        require(token(self.decision_id) and type(self.choice) is Choice
                and type(self.owner_review_required) is bool, "INVALID_DECISION")
        require(type(self.acceptance_ids) is tuple and self.acceptance_ids
                and all(token(v) for v in self.acceptance_ids)
                and len(set(self.acceptance_ids)) == len(self.acceptance_ids), "INVALID_DECISION_ACS")
        require(all(hex_id(v) for v in (self.a_evidence_digest, self.b_evidence_digest,
                self.rationale_digest)), "MISSING_DECISION_COMPARISON")
        require(self.choice is not Choice.UNRESOLVED or self.owner_review_required,
                "UNRESOLVED_DECISION_NOT_GATED")


@dataclass(frozen=True, slots=True)
class Synthesis:
    owner_session: str
    a_digest: str
    b_digest: str
    neutral_digest: str
    canonical_digest: str
    comparisons: tuple[Comparison, ...]


@dataclass(frozen=True, slots=True)
class Result:
    outcome: Outcome
    gated_decisions: tuple[str, ...] = ()

    @property
    def grants_transition(self):
        return False

    @property
    def grants_egress(self):
        return False


def assess_synthesis(neutral, a, b, isolation, synthesis, *, expected_canonical_digest,
                     required_acs, trusted_observers, canonical_owner_session):
    """Assess already verified provenance and comparison coverage.

    Canonical digest must originate from checked C artifacts, not either
    candidate. Distinct context names and hashes alone never prove isolation.
    This result is plan review readiness only, not owner approval.
    """
    require(type(neutral) is NeutralInput, "INVALID_NEUTRAL_INPUT")
    neutral.validate()
    require(hex_id(expected_canonical_digest) and token(canonical_owner_session),
            "INVALID_CANONICAL_OWNER")
    require(type(required_acs) is tuple and required_acs and all(token(v) for v in required_acs)
            and len(set(required_acs)) == len(required_acs), "INVALID_REQUIRED_ACS")
    require(type(trusted_observers) is tuple and trusted_observers
            and all(token(v) for v in trusted_observers), "INVALID_OBSERVERS")
    if a is None or b is None:
        return Result(Outcome.SINGLE_PLAN_REVIEW)
    require(type(a) is Candidate and type(b) is Candidate, "INVALID_CANDIDATE")
    a.validate()
    b.validate()
    require(a.role is Role.FREE_FORM and b.role is Role.SKILLS_LED, "WRONG_CANDIDATE_ROLES")
    neutral_digest = digest(asdict(neutral))
    if a.inputs != neutral or b.inputs != neutral:
        return Result(Outcome.STALE)
    if a.session == b.session or a.workspace == b.workspace or isolation is None:
        return Result(Outcome.INDEPENDENCE_NOT_ATTESTED)
    require(type(isolation) is VerifiedIsolation, "INVALID_ISOLATION_EVIDENCE")
    isolation.validate()
    if (isolation.a_digest != a.digest or isolation.b_digest != b.digest
            or isolation.neutral_digest != neutral_digest
            or isolation.observer not in trusted_observers
            or isolation.observer in (a.session, b.session, canonical_owner_session)
            or not all((isolation.no_cross_access, isolation.fresh_contexts,
                        isolation.outputs_frozen_before_synthesis))):
        return Result(Outcome.INDEPENDENCE_NOT_ATTESTED)
    require(type(synthesis) is Synthesis, "MISSING_SYNTHESIS")
    require(synthesis.owner_session == canonical_owner_session
            and canonical_owner_session not in (a.session, b.session), "CANONICAL_OWNER_MISMATCH")
    if (synthesis.a_digest != a.digest or synthesis.b_digest != b.digest
            or synthesis.neutral_digest != neutral_digest
            or synthesis.canonical_digest != expected_canonical_digest):
        return Result(Outcome.STALE)
    require(type(synthesis.comparisons) is tuple and synthesis.comparisons
            and all(type(c) is Comparison for c in synthesis.comparisons), "MISSING_COMPARISON")
    covered, decisions, gated = set(), set(), []
    for c in synthesis.comparisons:
        c.validate()
        require(c.decision_id not in decisions, "DUPLICATE_DECISION")
        decisions.add(c.decision_id)
        require(set(c.acceptance_ids) <= set(required_acs), "UNKNOWN_COMPARISON_AC")
        covered.update(c.acceptance_ids)
        if c.owner_review_required:
            gated.append(c.decision_id)
    require(covered == set(required_acs), "MISSING_COMPARISON_AC")
    if gated:
        return Result(Outcome.OWNER_REVIEW_REQUIRED, tuple(sorted(gated)))
    return Result(Outcome.REVIEWABLE_SYNTHESIS)
