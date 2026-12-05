# ACE — operational AI-assisted SDLC

## Goal and scope

**Active entry:** [intent-first stage selection](implementation-entry-resume.md). An explicit I or V request uses existing accepted inputs; do not restart R/S/A/P/X or fabricate missing G02 approval by default.
This is a **parallel-first, client-independent** development process for the ACE repository. It makes the Research → Design → Plan → Implement method executable through detailed prompts and gates. Full reusable procedures are in [docs/research/sdlc/](../research/sdlc/README.md); use [PROMPTS-ACE.md](../research/sdlc/PROMPTS-ACE.md) as the entrypoint and individual full files, not a five-line substitute.

**Authorities:** explicit owner instructions > Accepted ADR > applicable OpenSpec > root/nested AGENTS.md > current code/tests as present-state evidence > temporary plans. This procedure never weakens security, source provenance, runtime boundaries, PR delivery or production proof requirements.

## Pick route by risk

| Tier | Trigger | Stages | Required evidence |
|---|---|---|---|
| T0 | simple docs/edit, no runtime/API/policy change | inspect → edit → verify/PR | diff check, relevant CI, exact SHA |
| T1 | contained bugfix with accepted behavior | focused research → minimal design/plan → RED/GREEN → four gates | root cause, regression, source/PR evidence |
| T2 | feature, architecture, persistence, egress/auth, externally observable protocol, concurrency/crash | full Research → Design → Plan → owner choice → slices → four gates → cross-phase E2E | acceptance mapping, decisions, provider evidence and owner review |

One line in an authorization guard can be T2. Do not classify by diff size alone.

## Start at the owner-requested stage (including any existing artifact)

Before selecting a stage, read [universal harness-neutral stage entry/resume](implementation-entry-resume.md). **A new harness session is not a new SDLC project.** Select the current owner-requested R/S/A/P/X/I/V stage, reuse verified prior-stage artifacts and enter that stage directly. "Requirements" enters S, "architecture" enters A, "tickets" P, "phase details" X, "implement" I, "review" V, and "continue" resumes whichever stage the actual branch/PR/checkpoint confirms. Do **not** rerun Research, Requirements, Architecture or dual-plan A/B/C synthesis for already fresh outputs. If something is stale or absent, correct *only that owning stage and affected descendants*. Only a **new unresolved material T2 G02 decision** blocks the affected edit. An explicit owner instruction to implement an existing canonical phase permits in-scope offline code without repeating architecture approval; real egress and final acceptance stay separately gated. Full R→X is the fallback for truly new scope or an explicitly requested restart.
## Parallel-first execution and fast track

For authorized end-to-end work the required route is T0 Inspect/Edit/Verify; T1 R/P/I/V (minimal S/A within P); T2 R/S/A/P/X/I/V. Hotfix is Plan/Implement/Verify for bounded fixes, not a new risk tier or waiver of T2 obligations. Fast Plan includes diagnosis, accepted invariant, affected boundaries, AC/regression oracle, minimal dependency-aware chunks and rollback where relevant. Escalate new material risk and preserve G02 and all applicable checks. Explicit stage requests and verified prerequisites keep their existing semantics.

Use a canonical DAG with separate code, integration/acceptance and conflicting-write dependencies. Prefer safe parallel chunks; any freed eligible slot takes the next ready unclaimed chunk rather than waiting for a wave to finish. A fresh worker owns one isolated worktree/phase, and a single integration owner verifies the combined head. Independent BUILD/ARCH/SEC/PLAN reviews may run concurrently on a frozen diff; never label self-review independent. Native Hermes Kanban is the target executor, with protected stage transitions and evidence gates; this is policy, not proof the runtime is implemented. No second scheduler or task/spec ledger. See [roadmap](../plans/hermes-native-parallel-sdlc.md).

## 0. Universal preflight
1. Confirm repository, current branch, base and HEAD SHA.
2. Check dirty worktree; preserve all unrelated files.
3. Read root/nested AGENTS.md.
4. Read relevant accepted ADR/OpenSpec specs and current governing execution plan.
5. Check open PRs/remote branches for work already implemented.
6. Identify input data classification and allowed external resources.
7. Decide T0/T1/T2 and what evidence is required.
8. Confirm current actual code before trusting old unchecked tasks or negative reviews.

### Stop when
An owner decision or denied provider permission is mandatory. Record a blocker; do not silently invent a bypass.

## Automated OpenSpec SDD preparation (planning-only)

For a request to prepare an OpenSpec specification, follow .agents/skills/ace-sdlc/SKILL.md and its explicit .agents/skills/ace-sdd-prepare/SKILL.md route. This scoped instruction workflow uses the already vendored Matt Pocock skill texts for conditional requirements discovery and synthesis and uses existing openspec-propose / openspec-update-change for canonical artifacts. It does not publish issue-tracker tickets, auto-run external model calls, approve G02, or start openspec-apply-change. An agent must verify actual source and reuse the existing OpenSpec change before creating one. For T0 skip unnecessary spec authoring.

For a prepared T2 change, the structural checker can be invoked as:

    npm run check:sdd-prepare -- --change <change-id> --tier T2 --json

The checker validates Markdown artifact presence and acceptance-ID links, not design semantics. Only actual pinned OpenSpec strict validation and owner review can satisfy their respective gates. Structural success means READY_FOR_G02_REVIEW, never G02 PASS. Tests: npm run test:sdd-prepare. Keep unobserved live Hermes skill invocation marked NOT-RUN.

## Staged skill pipeline and review-overlap PRs

For multi-stage T1/T2 tasks follow [ACE staged SDLC](staged-sdlc-pipeline.md) and the first-party `ace-stage-handoff` router. Separate Requirements from **Architecture** (`ace-architecture-design` integrates the change into existing DDD bounded contexts/immutable ADTs/Effect, applies Event Storming, optional FSM, TypeSpec and Meyer DbC), then `ace-to-tickets` and **`ace-phase-plan`**. Use **stacked PRs** to progress provisional planning while the owner reviews; obtain G02 for a new unresolved material choice before its dependent edit. An explicit owner request to implement an existing canonical phase permits independently scoped offline code without repeating G02, while dependent integration, egress and acceptance remain gated. Full one-pass SDD preparation remains supported when separate stage PRs were not requested.

## 1. Research stage
Full procedure: [research_codebase.md](../research/sdlc/source/commands/research_codebase.md).

- Only describe current implementation.
- Read relevant code and actual composition.
- Trace all affected entrypoints and owner boundaries.
- Record source SHA and path:line.
- Separate test doubles from real providers.
- Record open factual gaps and negative searches honestly.
- Durable research memo is an output; no solution proposal is written here.

**Exit:** source-grounded facts sufficient to decide design; else PARTIAL/BLOCKED.

## Quality gates and verification scope

See the [engineering assessment](../research/sdlc/QUALITY-GATES-ENGINEERING-ASSESSMENT.md), [gate catalog](../research/sdlc/QUALITY-GATES-CATALOG.md), and [detailed adoption plan](../research/sdlc/QUALITY-GATES-IMPLEMENTATION-PLAN.md). The working reviewer checklist is [Quality Gates](../research/sdlc/source/standards/Quality%20Gates.md).

The **G02 Design Consistency** check is required for new material T2 design decisions; an explicit owner instruction to implement existing canonical phase code permits scoped offline implementation without another G02 interview. Provider egress remains gated. For a new T2 design: every acceptance criterion must have an owner, accepted decision, interface/state, implementation phase, deterministic oracle and real-provider oracle if needed. In a local T1 defect use a short criterion→invariant→RED/GREEN mapping; for T0 mark N/A. G02 is a *procedure* now, not a new CI command.

Use existing fast ACE commands, then the four separate review passes from implement_backend.md. If a new automated check is not installed, record **PLANNED / NOT-RUN**, never PASS. The catalog distinguishes current scripts from proposed ast-grep rules, offline Markdown links, secret/workflow scanners, Knip, architecture dependency pilot and nightly tools.

**Five execution layers, not five new mandatory tools:**
1. G00/G01: source identity, factual evidence, scope.
2. G02: review of new material T2 design choices before their dependent implementation, not a blanket veto of owner-directed offline phase code.
3. G03–G05: actual fast inner-loop commands/rules/hooks only if present.
4. G06–G10: scoped PR architecture/security/docs/contract/acceptance gates.
5. G11–G14: applicable real providers, nightly, release provenance and final owner review.

Apply storage-specific checks to the actual persistence contracts; SQL/Ent/Squawk/Schemalens gates are not applicable to non-relational stores. TypeSpec is the accepted wire-contract source under ADR-019; generation checks apply to its maintained artifacts. New architecture rules require tested valid and invalid fixtures, exact rule ID, repair hint and observed CI failure before they are called ACTIVE.

## 2. Design stage
Full procedure: [design_feature.md](../research/sdlc/source/commands/design_feature.md) or [design_bugfix.md](../research/sdlc/source/commands/design_bugfix.md).

- Preserve AS-IS/TO-BE distinction.
- Define preconditions, postconditions, invariants, frame conditions and exceptional behavior.
- Use C4 for changed boundaries/ownership; DFD and sequence for multi-step or cross-trust behavior.
- Cover failure paths, idempotency/retry/cancellation, data egress and state recovery.
- Record design alternatives and decision owner.
- Map acceptance to test oracles.
- Add events/persistence/API documents only when relevant.
- Reuse existing OpenSpec design/ADR rather than duplicating an entire docs tree.
- If a **new unresolved material architecture choice** is necessary for an edit, obtain that decision before the edit; continue independent owner-directed planned offline code.

**Exit:** design with testable behavior and accepted material decisions.

## 3. Plan stage
Use canonical `openspec/changes/<id>/tasks.md` or governing `docs/plans/*.md`. The **default T1/T2 plan router** is [ACE To Tickets](../../.agents/skills/ace-to-tickets/SKILL.md), which reads the full pinned Matt Pocock `to-tickets` and ACE compatibility overlay. The owner-set default is **roughly 1,000 predicted added + deleted handwritten lines per one-context implementation slice, including tests** (flexible band ~700–1,200). It estimates, merges too-small related vertical slices, and splits too-large/risky ones without a routine owner interview about task count or granularity. Risk, actual provider/benchmark execution and trust-boundary review trump LOC; estimate is not a hard gate or proof a task fits the context. Do not modify vendored upstream skill files, publish tracker issues or duplicate OpenSpec. Use qualified native Hermes dispatch for approved parallel chunks, not a second runner. Phase template is [phase-template.md](../research/sdlc/source/templates/phase-template.md).

Each phase describes:
- behavior and acceptance IDs;
- predecessor phases and reusable interfaces;
- new/modified/deleted file paths;
- RED/GREEN test with exact expected outcome;
- negative/error path, provider acceptance and security;
- smallest implementation boundary and reuse of existing libraries;
- build/arch/security/plan gates;
- rollback and an owner decision gate where needed.

**Exit:** the `ace-to-tickets` graph exists **and** `ace-phase-plan` has produced a detailed executable plan per ready chunk (`openspec/changes/<id>/phases/<phase>.md`, linked from the single canonical `tasks.md`). Validate each file with `npm run check:ace-phase-plan -- --change <id> --phase <phase> --json` for structural linkage/fresh input hashes; **then** a reviewer can independently assess each phase's semantic completeness, exact test oracles and cross-phase interfaces. Green structural status is not G02 approval, a command execution, or a real provider test.

**Dual-plan semantic quality:** for material T2 planning, use [ACE Plan Refinement](../../.agents/skills/ace-plan-refinement/SKILL.md) twice: PREPARE after verified R/S to create free-form candidate A in an isolated fresh context on the **same pinned source/requirements** as skills candidate B; SYNTHESIZE after B's `ace-phase-plan` to compare architecture, reused code, DAG, RED/GREEN and AC coverage **by meaning**, selecting justified A/B/HYBRID/THIRD/UNRESOLVED or NO_CHANGE for each decision. Only synthesis C enters the canonical OpenSpec plan. Run A and B in parallel isolated fresh contexts when supported (sequential isolated sessions are valid fallback); no second task tracker or extra stage. Missing isolation is INDEPENDENCE_NOT_ATTESTED, not an independent experiment. Return material changes to owning S/A/P/X stages, refresh stale hashes and retain G02 as a separate human gate. T0 skips dual planning; T1 uses it only where warranted/requested.

## 4. Implement stage
Full procedure: [implement_backend.md](../research/sdlc/source/commands/implement_backend.md). This is a **complete detailed prompt**, not merely a 4-step mnemonic.

- Read the selected current canonical phase and code; the owner's explicit implementation instruction authorizes its planned offline scope without asking to approve the same design again.
- Obtain RED if appropriate; distinguish confirmed repro from hypothesis.
- Implement smallest cohesive slice in TypeScript+Effect or approved boundary.
- Run narrow relevant checks in the edit loop, normally `npm run test:affected`.
- Preserve source identity and trust/security constraints.
- **Gate A BUILD:** actual typecheck/lint/unit/contracts, required provider/test evidence.
- **Gate B ARCH:** ownership, DDD/Effect, real DI, upstream reuse and no shadow paths.
- **Gate C SEC:** input/auth, prompt injection, egress, idempotency, secrets and failure safety.
- **Gate D PLAN:** every accepted requirement maps to changed code and test/proof.
- On FAIL fix current phase, rerun; UNKNOWN is never silently a PASS.
- Self-audits by the same model are not independent reviews.
- Once the coherent slice is ready, run **bounded** `npm run verify:pr` once and push a focused commit/PR per AGENTS.md. The complete deterministic/provider suite runs nightly or via explicit manual `npm run verify:full`, not for every PR or `main` push. Do not mistake an affected-test PASS for full acceptance.

## 5. Final integration / release evidence
- Read all phases and entire PR diff against merge base.
- Check cross-phase errors, DTO/schema, DI and public API consistency.
- Check orphan code and superseded paths were deleted.
- Check retry multiplicity, crash/recovery, authorization and cross-provider fallbacks.
- Run capability-scoped real E2E when claiming it; mocks alone do not suffice.
- Preserve benchmark raw trials and exact provider identities for token/cost claims.
- Bind every evidence claim to the exact commit tested.
- Human owner decides merge and production acceptance independently.

## Context checkpoint
Use [progress-checkpoint.md](../research/sdlc/source/templates/progress-checkpoint.md) at phase boundaries and before compaction. Do not rely on Claude-specific context APIs. Save exact HEAD/PR, plan/phase, accepted decisions, commands and outcomes, blockers, next operation. On resume re-inspect remote state and current source.

## Report and verdict
Accepted statuses: PASS, FAIL, NOT-RUN, UNKNOWN, NOT-APPLICABLE. Distinguish “command not available” from “command passed.”

```markdown
# SDLC evidence: <feature/phase>
Source HEAD:
PR/base:
Tier:
Canonical design / plan:
Research observations (path:line):
Owner decisions:
Files changed:
RED and GREEN:
| Gate | Status | Exact command/paths | Findings |
| BUILD | | | |
| ARCH | | | |
| SEC | | | |
| PLAN | | | |
Real provider E2E:
CI at HEAD:
Risks / test limitations:
Next unblocked phase:
```

## Invocation

Ask any coding agent:

> Follow `docs/operations/ai-assisted-sdlc.md` and the full stage command from `docs/research/sdlc/PROMPTS-ACE.md`. Use dependency-aware isolated workers where qualified, and preserve existing ACE authority, tests, PR discipline and the four detailed quality gates.

## Functional DDD and TypeSpec contract-first (owner-selected, 2026-11-05)

For a material domain change, the Design stage must include **Event Storming** (commands, meaningful domain events, policies, hot spots, bounded contexts and ownership), an immutable state/command/error ADT and pure transition/invariant functions. The **Effect shell** owns I/O, cancellation, authorization at send time, persistence CAS/retries and provider composition. Aggregate ≠ OO class, bounded context ≠ microservice, Event Storming ≠ mandatory Event Sourcing.

For every new or migrated public machine contract, **TypeSpec is the canonical wire-contract source** and OpenSpec owns behavioral acceptance. Use [functional policy](../research/sdlc/ARCHITECTURE-FUNCTIONAL-DDD-TYPESPEC.md), [TypeSpec generated integration coverage](../research/sdlc/TYPESPEC-CODEGEN-COVERAGE.md) and [codegen skill](../../.agents/skills/ace-typespec-codegen/SKILL.md). Gradually generate SDK and server interfaces, runtime validators, mechanical DTO mappers, access metadata, fixtures and docs where selected maintained generators support them. Verify source→generated output clean, mapping exhaustiveness and actual authorization; do not generate business decisions.

**The pinned ACE helper subset is vendored under `.agents/skills/`**; see the [source/vendor record](../research/sdlc/MATT-POCOCK-SKILLS.md) and read the [ACE compatibility overlay](../../.agents/skills/ace-sdlc/references/matt-pocock-compatibility.md) before invocation. These prompts remain optional techniques subordinate to AGENTS/ADR/OpenSpec. Do not bypass parallel execution and isolation rules, create another issue/spec owner, or treat file presence as proof of live agent behavior.

## Dev/test service orchestration decision

Do **not** add `mise daemons` to ACE. For reusable integration services use the existing local **k3s** path and capability-specific namespaces/resources; for deterministic lightweight dependencies use in-process fake servers/ports. Pure domain/ADT/DbC tests run without infrastructure. This keeps one orchestration plane and aligns integration evidence with ACE's deployment target.
