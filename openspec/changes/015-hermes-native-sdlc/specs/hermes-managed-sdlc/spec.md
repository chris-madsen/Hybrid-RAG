# Spec Delta

## ADDED Requirements

### Requirement: Mandatory risk routes

Managed native SDLC SHALL satisfy the following observable behavior within the authorized scope.

#### Scenario: HSD-001 — Mandatory risk routes
- **WHEN** the protected caller supplies an explicit known risk classification and requests a complete route
- **THEN** the policy selects T0 Inspect/Edit/Verify (R/I/V), T1 R/P/I/V, or T2 R/S/A/P/X/I/V, retaining required verification
- **AND** unknown or lower requested risk cannot silently downgrade the protected risk floor.

### Requirement: Bounded hotfix and risk escalation

Managed native SDLC SHALL satisfy the following observable behavior within the authorized scope.

#### Scenario: HSD-002 — Bounded hotfix and risk escalation
- **WHEN** a hotfix is requested with a known bounded invariant
- **THEN** T0/T1 select P/I/V; material T2 uses full T2 unless a separately approved expedited T2 path preserves all obligations
- **AND** unknown, unbounded, or material risk does not obtain a shortened unsafe route.

### Requirement: Scoped intent and fresh resume

Managed native SDLC SHALL satisfy the following observable behavior within the authorized scope.

#### Scenario: HSD-003 — Scoped intent and fresh resume
- **WHEN** a protected request selects an explicit stage, phase or resumes a previously authorized route
- **THEN** only selected scope can execute; exact fresh prerequisites are reusable and stale owning stages and descendants are reconciled
- **AND** stage-only cannot expand into implementation, stale or foreign evidence cannot grant reuse, and prior completed effects are not replayed.

### Requirement: Separate authority and immutable policy identity

Managed native SDLC SHALL satisfy the following observable behavior within the authorized scope.

#### Scenario: HSD-004 — Separate authority and immutable policy identity
- **WHEN** the adapter receives a protected scope and stage input identities
- **THEN** its immutable manifest binds request, source, policy, selected stages and allowed phase, and reports next-stage requirements without granting transition or egress
- **AND** untrusted scope, absent offline implementation rights or a new unresolved material decision cannot authorize affected action; generic G02 review status does not block otherwise authorized offline work.

### Requirement: Atomic native card projection

Managed native SDLC SHALL satisfy the following observable behavior within the authorized scope.

#### Scenario: HSD-005 — Atomic native card projection
- **WHEN** a canonical OpenSpec phase graph is projected to native Kanban
- **THEN** each stable phase has one acceptance milestone owning its ACs and, when writable scope exists, one distinct code milestone; attempts are separate, all cards and parent edges become visible consistently
- **AND** replay, concurrent publication, changed scope and interrupted publication cannot yield a runnable duplicate or partial graph.

### Requirement: Typed dependencies and write scope

Managed native SDLC SHALL satisfy the following observable behavior within the authorized scope.

#### Scenario: HSD-006 — Typed dependencies and write scope
- **WHEN** independent phases have code, integration/acceptance and conflict/resource constraints
- **THEN** eligible offline code can proceed on stable code contracts while integration remains blocked; overlapping writes serialize
- **AND** missing IDs, cycles, duplicate AC ownership, unauthorized edge changes and stale inputs are denied.

### Requirement: Native dispatch state remains operational

Managed native SDLC SHALL satisfy the following observable behavior within the authorized scope.

#### Scenario: HSD-007 — Native dispatch state remains operational
- **WHEN** a projected card is retried or reconciled
- **THEN** the original logical identity and allowed native state are preserved without duplicate side effects
- **AND** cancellation, archive or deletion does not masquerade as acceptance; native state does not update OpenSpec acceptance automatically.

### Requirement: Protected successor release

Managed native SDLC SHALL satisfy the following observable behavior within the authorized scope.

#### Scenario: HSD-008 — Protected successor release
- **WHEN** a governed stage attempts completion, review or readiness-changing transition
- **THEN** the trusted boundary validates current run/claim, phase, source, policy, scope and required evidence before any mandatory successor can become ready
- **AND** missing, forged, stale, replayed or foreign evidence, failed command or missing decision leaves protected acceptance unchanged and successors unclaimable.

### Requirement: Alternate mutation denial

Managed native SDLC SHALL satisfy the following observable behavior within the authorized scope.

#### Scenario: HSD-009 — Alternate mutation denial
- **WHEN** a worker attempts to change managed status, graph, tests or policy through another surface
- **THEN** privileged mutation remains outside worker authority across tool, CLI, dashboard, DB, filesystem, subprocess and recovery paths
- **AND** force, archive, unlink, direct SQL, hook crash/skip/timeout and automatic or semantic handoff cannot bypass mandatory acceptance.

### Requirement: Trusted gate and review evidence

Managed native SDLC SHALL satisfy the following observable behavior within the authorized scope.

#### Scenario: HSD-010 — Trusted gate and review evidence
- **WHEN** an authorized executor runs a required stage check or review
- **THEN** redacted evidence binds command/result, executor, environment, exact checked commit, input/policy, attempt and artifact identity; required review axes are distinct
- **AND** a worker assertion, synthetic-as-live result, wrong head, changed protected tests or unavailable judge is not PASS.

### Requirement: Exact owner-executed worker binding

Managed native SDLC SHALL satisfy the following observable behavior within the authorized scope.

#### Scenario: HSD-011 — Exact owner-executed worker binding
- **WHEN** native Kanban launches an authorized worker
- **THEN** actual executing profile owner, task, run, claim, session, registered worktree branch and source identity match the protected assignment
- **AND** wrong branch, fallback checkout, stale claim, sibling or parent scope and receipt-client-only identity cannot satisfy binding.

### Requirement: Workspace and CBM isolation

Managed native SDLC SHALL satisfy the following observable behavior within the authorized scope.

#### Scenario: HSD-012 — Workspace and CBM isolation
- **WHEN** multiple authorized worker contexts use native CBM and Git
- **THEN** source, writable worktree, session/HOME, Git objects, credential access and mutable index/cache are isolated as required by scope
- **AND** foreign reads or writes, cache cross-contamination and unqualified shared mutable worktrees are denied.

### Requirement: Authorized generation route parity

Managed native SDLC SHALL satisfy the following observable behavior within the authorized scope.

#### Scenario: HSD-013 — Authorized generation route parity
- **WHEN** a managed main, worker, reviewer or supported auxiliary call attempts generation
- **THEN** only the authorized native Responses subscription route through Bifröst and existing unchanged-body/per-physical-send admission is used
- **AND** wrong endpoint, model, provider, data class, store flag, retry authorization, direct egress and fallback fail closed; unqualified auxiliary remains disabled.

### Requirement: Single-slot qualification

Managed native SDLC SHALL satisfy the following observable behavior within the authorized scope.

#### Scenario: HSD-014 — Single-slot qualification
- **WHEN** the integrated native runtime is exercised offline with one eligible slot
- **THEN** T2, hotfix, scoped resume, crash/recovery and required stage handoffs are observed using the actual pinned native APIs with deterministic fixtures
- **AND** unrequested stage, invalid receipt or stale recovery cannot advance; fixtures are not reported as live model skill invocation.

### Requirement: Native parallel refill

Managed native SDLC SHALL satisfy the following observable behavior within the authorized scope.

#### Scenario: HSD-015 — Native parallel refill
- **WHEN** three configurable eligible slots execute independent authorized cards
- **THEN** actual overlap is observed and a freed slot claims the next eligible card before an unrelated running card finishes
- **AND** duplicate claim, ineligible role, dependency/write conflict and physical resource overrun are denied; no artificial batch barrier.

### Requirement: Bounded goal and rework

Managed native SDLC SHALL satisfy the following observable behavior within the authorized scope.

#### Scenario: HSD-016 — Bounded goal and rework
- **WHEN** goal, retry, verification or reviewer rework runs under native Hermes loop and operator controls
- **THEN** native stall/retry controls and operator pause or cancel lead to continuation, pause or stop; failed criteria return to their owning scope; existing Hermes token usage is informational only
- **AND** absent usage telemetry neither blocks work nor implies zero usage; judge DONE or missing judge cannot replace required verification.

### Requirement: Protected learning and control

Managed native SDLC SHALL satisfy the following observable behavior within the authorized scope.

#### Scenario: HSD-017 — Protected learning and control
- **WHEN** a worker proposes learning or an operator requests pause/cancel/steer
- **THEN** control is owner-scoped, bounded and auditable; learning writes require review and cannot modify mandatory policy
- **AND** unauthorized mutation, restart of completed effects or reactivation after cancellation is denied.

### Requirement: Independent planning and synthesis

Managed native SDLC SHALL satisfy the following observable behavior within the authorized scope.

#### Scenario: HSD-018 — Independent planning and synthesis
- **WHEN** material T2 planning uses two qualified fresh isolated contexts on identical frozen inputs
- **THEN** A and B remain private until both finish and only canonical synthesis C owns design/tasks/phase changes
- **AND** shared blackboard, cross-access, same-context alternatives or missing isolation are not independent; affected stale descendants are refreshed.

### Requirement: Integrated acceptance evidence

Managed native SDLC SHALL satisfy the following observable behavior within the authorized scope.

#### Scenario: HSD-019 — Integrated acceptance evidence
- **WHEN** the combined branch is reviewed for release eligibility
- **THEN** applicable BUILD/ARCH/SEC/PLAN and bounded verify:pr run against exact combined head, native safety/isolation evidence remains distinct from structural checks
- **AND** missing, stale, failing or simulated-as-live evidence is not acceptance; merge stays with owner.

### Requirement: Matched Harbor evaluation

Managed native SDLC SHALL satisfy the following observable behavior within the authorized scope.

#### Scenario: HSD-020 — Matched Harbor evaluation
- **WHEN** owner-authorized paired evaluation compares skills-only, enforced serial and enforced parallel
- **THEN** frozen tasks/model/effort/permissions and distinct treatments support independent correctness and false acceptance plus total tokens, billed usage, elapsed time, retries and overhead
- **AND** unmatched arms, missing telemetry or unauthorized egress cannot establish savings, quality or release.

