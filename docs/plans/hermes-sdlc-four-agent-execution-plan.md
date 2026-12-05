# Hermes-native deterministic SDLC — four-agent execution plan

Date: 2026-12-05. Planning baseline: `main@8ce244391b7dd3a0b12bf0411022080adfe0f3e6`.
Status: proposed execution allocation in response to the owner's request for four parallel engineering agents. No implementation or runtime acceptance is claimed. This is a companion to [the owner-approved roadmap](hermes-native-parallel-sdlc.md), not a new specification, task checkbox ledger, scheduler, or authorization for new material decisions, model egress, or merge.

## 1. Goal and operating contract

Deliver a thin Hermes-side SDLC policy integration that reuses the actual pinned native Kanban dispatcher, task lifecycle, worker lanes, tools, Skills and worktree machinery. All stages of the selected risk-aware route become mandatory; no transition is accepted on an LLM's assertion alone. Retain owner-directed stage entry and scoped offline work, independent verification, source/contract freshness, and the distinction between implementation dependencies and integration/acceptance dependencies.

Four **engineering agents** may work on this change concurrently. This is not a decision to run four production Hermes workers: native managed execution must be qualified at one slot first, then the roadmap's configurable three-slot pilot. During engineering, never exceed four simultaneous assigned agents, including review/research delegates; use a freed slot for the next eligible task. Do not start a recursive team of agents or introduce a second scheduler. A role is a workstream/ownership boundary, not a permanently pinned worker identity.

Non-negotiable rules:
- Read [AGENTS.md](../../AGENTS.md), nested rules, [operational SDLC](../operations/ai-assisted-sdlc.md), [entry/resume](../operations/implementation-entry-resume.md), [staged pipeline](../operations/staged-sdlc-pipeline.md), and the [roadmap](hermes-native-parallel-sdlc.md). Read the complete relevant Skills, not just this summary. Authority order: current explicit owner decision → accepted ADR → applicable OpenSpec → repository/scoped AGENTS.md → current source and tests as evidence → plans and historical notes.
- Use one canonical OpenSpec change: first inspect existing changes 011/012 and related active proposals; extend the correct existing change or create exactly one relevant change after R/S. Canonical tasks.md owns IDs, dependencies, AC mapping and acceptance; phase briefs have no duplicate completion checkboxes. H00–H12 below refer to roadmap work packages, not accepted executable phase IDs.
- This is material T2 work. Preserve R/S/A/P/X/I/V, independent A/B planning and C synthesis, G02 for new material decisions, scoped owner implementation authorization, and separate external egress approval. A planning request is not an implementation request. Agents may do authorized research/planning before G02; do not invent approval. Existing explicitly authorized offline phases do not need repeated G02 interviews.
- Reuse Before Build: no LangGraph, extra agent runner, queue/database/scheduler, generic ACE model tool, second retrieval system, source injection, or model proxy. Use original CBM (v0.12.1), existing Hermes integrations and Bifröst/ACE admission. Hermes owns subscription OAuth, native Responses and execution. All ACE-managed runtime generation including workers, reviewers and supported auxiliary calls must use the authorized native Responses path; the existing owner-authorized engineering harness may bootstrap research and code under its own established scope, without claiming native Hermes runtime acceptance or routing ACE runtime traffic around Bifröst; no Chat Completions, API-key billing, fallback, direct provider, request-body mutation, or silent Vertex/Graphiti enablement. Unknown/denied attempts fail closed.
- Do not change mandatory policy/gates or weaken assertions to make CI pass. No automatic merge. Open ordinary Ready-for-review PRs promptly, even if acceptance remains blocked. Never commit secrets, raw sessions, private source or unredacted provider evidence. No write to main.
- Tool/CLI availability, fixtures and static inspection are not live evidence. If actual pinned runtime, CI, credentials or authorization are unavailable, record NOT_RUN/BLOCKED/NOT_CERTIFIED with the precise reason.

### Baseline facts and overlap

The checked repository documents identify Hermes v0.22.3, upstream SHA `5b147ab036d6d19131bff8d20701b5001eab844a` (see [exact child workspace](../operations/hermes-exact-child-workspace.md)). Verify the effective installed revision, existing patches and installer before making any compatibility claim. Existing seams: `integrations/hermes/ace-workspace-routing/`, `integrations/hermes/k3s-task-shell/`, `patches/hermes/`, `scripts/install-hermes-worktree-routing.py`, `scripts/hermes-task-runtime-probe.py`, `scripts/hermes-sdk-route-smoke.py`, `scripts/git-worktree-lifecycle.mjs`, `scripts/qualify-pnpm-worktrees.sh`, `scripts/sdlc-preflight.mjs`, `scripts/ace-phase-plan-check.mjs`, existing tests and CI. Discover exact test owners and code symbols at R; these paths are research entry points, not orders to rewrite them.

When the plan was first written [PR #443](https://github.com/chris-madsen/Hybrid-RAG/pull/443) was open and overlapped local opt-in egress, Hermes Codex route, native CBM source isolation and K3s. Its body reports separate source-view evidence but shared mutable-worktree isolation NOT_CERTIFIED; K3S-10 FAIL at the cited tested SHA; provider/Harbor acceptance is not established. The PR subsequently merged at 95463b9e1a8bcc02158e4cb81ed2b1df4dec023a; treat its findings as reported evidence scoped to the tested revision, not newly reproduced or production-certified evidence. Agent D owns overlap assessment, reads current PR diff/checks/head and coordinates reuse or dependency; no duplicate implementation, no unilateral merge or adoption of unapproved PR code as the implementation baseline. Read-only inspection of its exact head or separately authorized disposable qualification is permitted; keep the evidence and source identity distinct. Also recheck [G11 tracker](../../openspec/changes/013-gateway-g11-production-acceptance/tasks.md), #408 and [readiness matrix](../operations/ace-configuration-and-readiness-matrix.md). Refresh main and open PRs at every handoff.

## 2. Four workstreams

| Agent | Primary responsibility | Initial parallel research | Main implementation after shared contract freeze | Later responsibility |
| --- | --- | --- | --- | --- |
| A — Policy / SDLC | Route policy, Skills, canonical artifacts; single plan/contract owner | H00 SDLC inventory; H01 stage entry, command and goal-contract seams | H03 | H09 bounded loop policy; C synthesis in H10; canonical docs |
| B — Native orchestration | Native Kanban, DAG projection and dispatch | H01 task/edge/claim/lane/dispatcher/recovery capabilities | H04 | H08 parallel dispatch; H10 native A/B execution |
| C — Security / quality gates | Protected transitions and trusted evidence, adversarial tests | H01 completion, review, tool and privilege boundaries | H05 | H09 evidence/rework/independent review; H11 negative acceptance |
| D — Runtime / integration | Worker runtime, Git, CBM, Bifröst, isolation and integration | H01 effective pin/patches, route/CBM/worktrees/PR #443 | H06 | H07 single-slot integration; H08 integration; H11 native E2E and Harbor |

Agent letters identify engineering roles, not candidate names: candidate A = free-form, candidate B = skills-led, candidate C = canonical synthesis. Engineering Agent A owns shared contracts and canonical artifacts; D owns integration. These are responsibilities within four slots, not additional agents. B/C review A, A/D review B, B/D review C, A/C review D where independent. Every implementation phase needs distinct BUILD/ARCH/SEC/PLAN reviews with actual evidence; the final integrated head needs cross-phase reviews again. Allocate the four perspectives across eligible non-authors in fresh contexts, sequentially if necessary; perspectives need not equal four simultaneous reviewers. If all agents contributed to the integrated diff, allocate a genuinely independent read-only reviewer in a freed slot, or obtain owner-authorized independent review; until then record independence/evidence missing, not PASS. A fresh context alone does not turn an author into a non-author. This is engineering evidence, not an additional mandatory GitHub reviewer approval; the owner retains merge.

## 3. Execution DAG and immediate startup

```mermaid
flowchart TD
  START[Refresh main and owner scope] --> RA[A: R policy and SDLC]
  START --> RB[B: R native Kanban]
  START --> RC[C: R completion and threat boundaries]
  START --> RD[D: R runtime and overlap]
  RA --> RS[H00/H01 consolidated R and S]
  RB --> RS
  RC --> RS
  RD --> RS
  RS --> PA[Independent free-form candidate A]
  RS --> PB[Independent skills-led candidate B: A/P/X]
  PA --> SYN[H02 canonical C synthesis and contract freeze]
  PB --> SYN
  SYN --> H03[A: H03 scoped code admission]
  SYN --> H04[B: H04 scoped code admission]
  SYN --> H05[C: H05 scoped code admission]
  SYN --> H06[D: H06 scoped code admission]
  H03 --> H07[H07 one-slot integrated trial]
  H04 --> H07
  H05 --> H07
  H06 --> H07
  H07 --> H08[H08 three-slot dispatch and combined-head integration]
  H05 --> H09[H09 bounded loops and rework]
  H07 --> H09
  H07 --> H10[H10 isolated A/B/C runtime]
  H08 --> H10
  H08 --> H11[H11 integrated verification and Harbor]
  H09 --> H11
  H10 --> H11
  RS -. H01 evidence .-> H12[H12 optional Jev research]
  SYN -. H02 and separate approval .-> H12
```

H00 inventory and H01 research can overlap on frozen baseline: H00's reconciliation must be incorporated before H01 closes. The graph depicts work-package prerequisites for new work and qualification, not a global execution barrier or a substitute for the canonical typed phase DAG. Each H03–H06 admission checks the explicit owner implementation request, its own current phase and actual code prerequisites. A new unresolved material G02 decision blocks only the affected edit; generic REVIEW_REQUIRED, pending PR merge and unchecked acceptance predecessors do not block independently authorized offline code. Dependent integration and acceptance remain blocked until their actual prerequisites pass. H07 requires H03–H06 for integrated qualification, not for preparing independent test code. H09 requires H05/H07, H10 requires H07/H08 and H11 requires H08–H10 for integrated acceptance. H12 requires H01/H02 and separate authorization for external calls; it is optional and cannot block delivery. Within these packages release independently ready slices from the canonical typed frontier; H09/H10 overlap where contracts and write scope permit. For H02 use the existing independent plan-refinement process; for H10 actually implement/qualify that orchestration capability, do not claim H02 document planning proves H10 runtime.

**First four simultaneous assignments:** A-R, B-R, C-R, D-R below. All read from the same exact SHA; no shared mutable checkout. A records verified common facts incrementally and reconciles H00 before closing H01. For independent A/B planning, freeze neutral R/S inputs and accepted constraints (same source, requirements, contract hashes and common evidence for both); allocate fresh isolated slots to B for free-form candidate A and C for skills-led candidate B. Do not reuse their research conversations as candidate contexts. Isolate worktrees, sessions, generated memory and candidate artifacts; candidate outputs are private/disposable, with read access restricted until both finish. A acts as the canonical synthesis role C only after both candidates are delivered; D can independently prepare integration/test-oracle notes from the same frozen inputs without seeing either private output. Preserve candidate hashes and actual isolation evidence; fallback to sequential isolated fresh contexts if parallel isolation is unavailable, or record INDEPENDENCE_NOT_ATTESTED if independence cannot be demonstrated. A publishes only canonical artifacts through the existing stage PR stack, returning changed decisions to owning stages and refreshing affected descendants.

**Dispatch rule for engineering:** when a slot finishes, inspect the canonical dependency frontier and claim the next authorized ready phase with compatible permissions and no write conflict, in a fresh context. Prefer the critical path and unblock dependents first. Do not wait for an entire group if a dependent phase's actual prerequisites are satisfied; do not run a blocked phase merely to keep everyone busy. During research and plan preparation, use the existing owner/coordinator and separate worktrees, not the unimplemented managed SDLC adapter. A maintains the dependency frontier through the canonical plan and existing PR/checkpoint handoffs, with no second tracker. Before assignment, the coordinator grants one exclusive phase claim and path scope; a worker cannot self-assign a conflicting task. Release only after handoff or explicit recovery of an abandoned claim. A coordinator working as an engineering agent counts toward the four slots; do not hide extra review or delegated work. No new task scheduler is needed to bootstrap it.

## 4. Agent A — Policy, Skills and canonical contracts

**Read now:** AGENTS.md; operational/staged SDLC and entry/resume; `.agents/skills/ace-sdlc/SKILL.md`, `ace-sdd-prepare`, `ace-architecture-design`, `ace-to-tickets`, `ace-phase-plan`, `ace-plan-refinement`, `ace-stage-handoff`; applicable OpenSpec, ADRs and preflight scripts/tests.

### A-R (H00 / H01, start now)
1. Inventory required stage artifacts, gate commands, review and permission boundaries. Check actual parallel-first changes; identify only active stale single-agent prohibitions, not historical records.
2. Build route matrix and trace each rule to source SHA/path/line. List gaps between instructions, deterministic checks and genuinely protected state. Inspect current stage-only and resume semantics.
3. Identify native slash command/goal/skill-loading seams from B's pinned-source evidence; distinguish proposed commands from existing APIs. Inventory upstream Skill vendor constraints and test hooks.
4. Send B/C/D required route invariants and integration questions; prepare neutral requirements input, not implementation.

Deliverable: reviewable R evidence and route/authority matrix; shared assumptions explicitly tagged. No new code yet.

### A-S/A/P/X (H02, after consolidated R)
Own one OpenSpec proposal/spec/design/tasks/phase set, stage PR stack, AC and negative-oracle crosswalk, and shared contract. Follow independent A/B/C as described above; compare material decisions, not number of pages. Reconcile conflicting candidates and request G02 only for new material decisions. Capture route/phase/attempt identity, exact input digests, allowed stages, permission and evidence binding, typed dependencies and ownership. Specify ACs, negative oracles, applicable architecture views/correspondences, state/transition invariants and permission matrix; freeze common interfaces, not every implementation decision. Maintain stage-specific PRs and allow provisional planning to overlap review; do not create placeholder artifacts to simulate acceptance. Agree actual module/file names and interfaces with B/C/D before splitting H03–H06. Use the existing phase template and roughly 700–1,200 changed handwritten LOC including tests for ordinary slices; subdivide at verified seams, not artificial fixed counts.

### A-I (H03, once authorized)
Implement the smallest Hermes-side policy route/intent adapter and stage Skill registry; reuse existing preflight/entry logic. Suggested logical ownership (physical files to freeze in H02): route selection, scope/resume and immutable stage manifest. Do not implement board scheduling or trusted evidence issuance. T0 Inspect/Edit/Verify; T1 R/P/I/V with minimal S/A in P; T2 R/S/A/P/X/I/V; Hotfix Plan/Implement/Verify only with bounded invariant and applicable risk gates. Unknown or new material risk must escalate, not silently downgrade. Plan-only remains plan-only; existing phase offline authority and egress remain distinct. Any proposed /sdlc command uses verified extension APIs.

RED/GREEN: route/risk matrix; explicit single-stage/phase; no implicit full restart; stale owning stage and affected descendants only; valid prerequisite reuse with exact hashes; hotfix escalation on security/provider/architecture boundary; unauthorized implement, approve, resume or egress denied; native stop not PASS; no duplicate side effects on resume. Include exact command and expected observable result in each phase brief.

### A follow-on (H09/H10)
Define bounded goal/verification/retry/learning policy using existing native config; coordinate with C for hard enforcement and B for per-card lifecycle. Use per-card goals only if supported, never a global scheduler. Reuse native Hermes operational controls and native token reporting; do not create aggregate spending or attempt budgets, reservations, settlements or new provider admission gates. Verify exact supported settings rather than treating roadmap examples as defaults; bound fan-out, fail closed on missing permission, pause/escalate repeated no-progress via native controls. Protect cancellation/steer and approved learning writes. Separate semantic Judge from independent reviewer. Ensure approved learning cannot mutate mandatory policy. Own canonical C synthesis and stale-plan refresh; update current-vs-target docs only from actual verified evidence.

## 5. Agent B — Native Kanban and DAG

**Read now:** upstream Hermes at the effective pinned SHA; native Kanban storage, dispatcher, profile/worker lanes, task tool/CLI APIs, dependency/claim/retry/recovery, goal cards, plugin registration, existing worktree patches; ACE phase-plan/checker and Git lifecycle. Public upstream docs are leads; do not assume main's features exist on v0.22.3.

### B-R (H01, start now)
1. Produce exact-source capability matrix: supported/unsupported/unknown; file/symbol/line, command/API, test and limitations for task/edge creation, ready/claim atomicity, profile lanes, same-lane concurrency, priority, retry/recovery, cancel, goal-card auto-complete and review/rework.
2. Use pinned runtime offline fixtures where available. Characterize readiness vs dependency completion, crash windows, stale claims, graph mutation and native worktree allocation.
3. Prove or disprove the proposed dynamic refill behavior without relying on generic worker-stealing claims. If native facility is missing, report smallest supported extension/upstream fix; do not write a competing scheduler.
4. Hand C all transition entry points, D workspace/worker launch details and A supported API surface.

### B-I (H04, once authorized)
Own canonical-plan → native-board projection and reconciliation only. Map stable change/phase/milestone identity to one native card within an immutable protected board epoch; split code from acceptance when their dependencies differ, retaining one canonical phase brief and AC owner and distinguish its individual attempt/claim epochs; do not create another card per retry. Retain the native ID mapping across resume; reject lost/replaced graphs instead of silently recreating them. A deliberate material replan requires a newly authorized board epoch, not automatic repair. Type code prerequisite, integration/acceptance and conflicting-write/resource relationships; only release code on genuine source prerequisites, and hold dependent integration/acceptance separately. Reconcile native card creation and edge publication so partially projected work cannot be dispatched before its protected plan/scope/dependency checks hold. Validate missing IDs, cycles, duplicate AC ownership, stale inputs, invalid refs and conflicting parallel writes. Use only native supported ready/claim/link/lane/dispatch primitives. No extra task ledger or generic auto-decomposition for governed tasks. Reject unauthorized card or edge changes; plan correction goes to A with affected hashes. Ensure idempotent partial projection/restart without duplicate cards/edges or external side effects. Keep task completion under C's protected admission.

RED/GREEN: cycle/missing edge/missing AC, duplicate keys, overlap, stale contract, partial creation interrupted at each native mutation, replay, unknown card, stale attempt, blocked predecessor, independent offline child ready on stable contract while integration remains blocked. Show exact native operational state, not just adapter doubles.

### B follow-on (H08 / H10)
After H07, qualify three eligible slots: start independent cards simultaneously, complete one via deterministic barrier while another is still running, observe next ready card claimed before unrelated completion. The pinned dispatcher spawns receipt clients; actual execution is inside the assigned local profile owner. Controlled subprocess fixtures establish native dispatcher behavior only; runtime acceptance requires overlap of actual owner-side sessions, exact profile/worktree compatibility, and release of physical execution capacity, not merely receipt-client PIDs. Test role/resource restrictions, cancel, crash, lost claim, recovery, duplicate dispatch, no eligible work, critical-path priority where supported. No sleeps as proof of concurrency. Provide native trace and timestamps/events. Pair with D on integration and C on gates. H10 qualify independent A/B card graph, same frozen inputs, no shared candidate visibility, the synthesis role (Agent A in this allocation) alone writes canonical artifacts; fallback to sequential isolation if native parallel isolation cannot be guaranteed.

## 6. Agent C — Protected transitions, evidence and independent review

**Read now:** existing Hermes hooks and completion APIs at pin, native CLI/dashboard/storage access, goal/verification paths; ACE admission and security policies; existing gate scripts, test fixtures and architecture rules. Coordinate with B and D; C owns the enforcement contract, not transport changes.

### C-R (H01, start now)
1. Enumerate every transition that makes a successor ready: kanban_complete, review/changes/block/unblock, CLI/dashboard/SQLite, automatic goal-card completion and any dispatcher recovery path. Distinguish blocking pre-hooks from audit-only observers and their failure/timeout behavior.
2. Threat model worker authority: tool/terminal/subprocess, filesystem/DB, protected policy/test modification, stale claims, forged receipts, direct network, credential misuse, bypass through automatic completion. Trace privileges outside worker authority; a writable board DB is not a security boundary.
3. Determine whether upstream provides a protected pre-transition seam; if not, report fail-closed deployment blocker, smallest reviewed boundary fix or upstream change, and owner G02 needs. No post-event-only enforcement or fake security claims.

### C-I (H05, once authorized)
Own protected gate/evidence admission and completion guard. Bind to task/phase/attempt, exact checked SHA, input/policy digest, trusted executor identity, command/exit, environment, timestamp and artifact digest. Record redacted evidence in existing approved mechanism, not a new acceptance ledger. Check evidence before native state transition and successor release, binding the decision to the current claim/attempt and input hashes in the protected transition to avoid check/use races. A stale claim or policy/HEAD change invalidates admission before publication; test concurrent claim/completion and invalidation. Protect worker write scope and policy/gate definitions. Deny missing/forged/stale/replayed/unknown evidence, hook timeout/failure and unauthorized transition. If no enforceable seam exists, stop autonomous rollout at H05; do not silently replace it with advisory hooks.

Stage acceptance evidence: R exact-source facts; S AC and negative oracles; A reuse/ADR and applicable G02 status (provisional design allowed, not permission for new material edits); P DAG and scope; X phase check/synthesis; I RED/GREEN, affected checks and four distinct phase reviews; V cross-phase BUILD/ARCH/SEC/PLAN and combined-head verify:pr plus distinct real E2E where applicable. Apply compressed evidence to T0/hotfix without removing applicable risk gates. Separate REVIEWABLE/PROVISIONAL planning, verified scoped code and accepted integration/release; never equate a Kanban done card or a published PR with owner acceptance. Structural preflight never approves G02 or actual execution.

RED/GREEN: attempt direct skip I/V, fabricated PASS, stale SHA after rebase, missing/altered tests, failed command, hook crash/timeout, CLI/DB/subprocess/alternate tool mutation, goal auto-done, unauthorized unblock/approve, duplicate/stale claim, cross-worker evidence. Assert denied successor readiness and unchanged protected state, not only an error message. Tests use disposable offline fixtures, no real secrets or unauthorized network.

### C follow-on (H09 / H11)
Test native verify-on-stop and bounded nudges/retries (if present); repeated identical failure, pause/cancel, reviewer rejection and targeted rework never convert to PASS. Protect learning writes. Review actual diff, tests and trusted receipts in fresh read-only context; no LLM Judge can override deterministic gates. Build adversarial acceptance matrix and challenge D's integrated evidence. Jev only optional separately authorized, source-redacted H12 shadow study; measure false acceptance first, abstention and calibration; no control promotion.

## 7. Agent D — Runtime, workspace, Bifröst and integration

**Read now:** existing Hermes plugin/installer, exact child workspace doc, native CBM guide, current architecture, ADR-021, Bifröst connector and per-send admission, task-runtime probe, G11/Harbor/readiness, pinned worktree and pnpm helpers; PR #443 and exact checks.

### D-R (H01, start now)
1. Verify effective Hermes/CBM pin, patches, runtime profile loading, worktree registry, child identity and upstream worker launch environment. Inspect existing Python routing/CBM/pnpm tests and native probes.
2. Trace how main/worker/reviewer/auxiliary model requests resolve the exact Bifröst `/chatgpt_passthrough/backend-api/codex` base, native Responses, subscription OAuth and per-physical-send authorization including retries. No OAuth copies or new validator. Identify actual auxiliary support, not assumptions.
3. Inspect source boundary and cache safety across simultaneous worktrees, HOME/session, secrets, process/resource namespace, CBM allowlisted root and Git object access. Check PR #443 overlap and open G11 gaps; map reusable components/blocked items.
4. Prepare reproducible offline runtime fixtures and separate live operator acceptance protocol with exact authorization prerequisites; no live provider call in this planning/research request.

### D-I (H06, once authorized)
Own worker profile/worktree/CBM/gateway integration and installer/config changes only where reuse cannot satisfy contract. Reuse native registered worktrees, pinned pnpm store, exact task identity, existing routing and scope hooks; never share writable node_modules, credentials, HOME/session or mutable unqualified index. Keep Bifröst single gateway, unchanged request body, provider/model/destination/data policy, store:false and retry authorization. If auxiliary Judge is incompatible with approved Responses, leave disabled. Any ACE Core/gateway contract change requires scoped plan and G02, not ad hoc expansion.

RED/GREEN: exact sibling/parent worktree binding, forbidden path/Git object read, index/cache cross-contamination, stale workspace identity, wrong endpoint/model, direct egress, Chat translation, fallback, denied retry, store:false, secret leakage and missing profile; prove main/worker/reviewer/allowed auxiliary parity. Reuse existing Python/native probes, separate actual runtime tests from fixture tests and provider-wire acceptance. Do not certify shared mutable-worktree isolation on a single-worktree fixture.

### D follow-on (H07/H08/H11)
Own integration branch and exact sibling head reconciliation. H07: one native slot, full authorized T2 and bounded hotfix route, stage-only/resume, crash recovery, protected gates and evidence before successors. Qualify actual pinned native dispatcher/tool/plugin execution offline using controlled deterministic fixtures without provider traffic; a recorded or scripted model is not real skill selection or live agent behavior. Demonstrate actual Skill discovery/invocation and real model-driven continuation separately when the owner authorizes the exact Responses route and data. Until that separate evidence exists, label live Skills/agent-loop acceptance NOT_RUN or BLOCKED. H08 with B: three-slot dynamic dispatch, same-file conflict serialization, integration of exact sibling commits, final combined SHA, review refresh after rebase. H11: independent four-perspective reviews, affected tests and bounded verify:pr; separately authorized real Hermes/Bifröst/CBM E2E and matched Harbor. Do not silently run live provider tasks or full benchmarks. Report unknown or blocked readiness honestly.

## 8. Shared handoff, write ownership and PR mechanics

Before implementation A publishes one contract freeze with exact Git/spec/design/phase hashes, AC owners, typed DAG and allowed paths for every phase. File names for new adapter modules are intentionally not prescribed before research. A alone edits shared contract, canonical OpenSpec and common policy; B owns board adapter; C owns gate/evidence guard; D owns runtime wiring and integration. Shared plugin registration, package scripts, installer, CI and common fixtures have one explicitly named writer per file agreed at freeze (D by default for integration wiring, A for policy/plan, C for gate definitions); other agents submit proposed diffs or test requirements, not concurrent edits. If two packages need the same file, serialize that mutation or separate it through an approved interface. No shared writable checkout.

Per-agent handoff in existing phase PR/checkpoint (not a new task tracker):
```text
role / roadmap reference / canonical change + phase / authorized stage
base SHA / head SHA / PR URL + target / contract + policy digest
scope + writable files / AC IDs + typed dependency edges
actual commands + exit + tested SHA + environment + evidence references
status: READY_FOR_REVIEW | BLOCKED | NOT_RUN | verified result (with evidence)
findings by BUILD/ARCH/SEC/PLAN / known limitations / required owner decision
next eligible phase / dependent integrations blocked / safe handoff
```

Start each branch by reading current main and overlap, use existing worktree preflight/start and task IDs, never overwrite unrelated user work. R/S/A/P/X PRs stack on preceding stage branch; a canonical T2 plan is synthesized before splitting implementation. Independent implementation phase branches use the same approved contract head or exact required predecessor head, never old main if it omits the contract. D records the actual parent and integrated head, opens a normal reviewable integration PR, and preserves review evidence; re-run impacted gates after rebase/conflict resolution. All PRs use the ordinary Ready-for-review state. Do not merge automatically. If this companion plan PR is still open, it is guidance only, not a mandatory stack parent or acceptance grant.

## 9. Qualification and concrete checks

The commands below are present in package.json at the planning baseline; verify the current runner, dependency install and arguments at each phase. Invoke the bounded PR gate with pnpm as required by AGENTS.md, and preserve documented npm-only boundaries. Existing scripts internally invoke npm; follow the repository's pinned pnpm and documented npm-only boundaries; do not rewrite scripts simply to standardize command spelling. Commands are examples of invocations to record, not results from this plan.

```bash
pnpm run sdlc:preflight -- --tier T2 --stage research --json
pnpm run worktree:preflight -- --task-id <stage-or-phase-id> --json
pnpm run check:sdd-prepare -- --change <canonical-change> --tier T2 --json
pnpm run check:ace-phase-plan -- --change <canonical-change> --phase <phase-id> --json
pnpm run test:sdlc-preflight
pnpm run test:ace-sdlc-pipeline
pnpm run test:ace-plan-refinement
pnpm run test:sdlc-stage-trial
pnpm run test:sdd-prepare
pnpm run test:cbm-native-contracts
pnpm run test:affected
pnpm run verify:pr
```

Use stage-specific preflight arguments for implementation, including task ID, canonical plan and G02 crosswalk where available. Use the repository's exact native/Go/Python integration test commands discovered at R; add new focused negative tests to affected-test/CI coverage. A green check:sdd-prepare or check:ace-phase-plan is structural/freshness evidence, not stage authority. verify:full is scheduled/manual qualification, not an automatic per-worker command. Build/architecture/security/plan reviews inspect actual source/diff and test outputs; combined-head checks cannot be replaced by individual green branches.

| Gate | Owner | Required observed proof | Hard stop |
| --- | --- | --- | --- |
| R/S/A/P/X contract | A, non-author reviewers | exact source, canonical AC/DAG/briefs, A/B isolation, C synthesis, applicable G02 | unresolved material decision blocks affected work |
| Transition safety | C, B cross-check | bypass/forged evidence denied before successor readiness, fail closed | no autonomous managed rollout if incomplete |
| Route/workspace isolation | D, C cross-check | native worker identity, scope, permitted Responses parity, no alternate route | no autonomous rollout or external call if incomplete |
| H07 | D, A/C reviews | one actual pinned native slot with offline deterministic stage/transition/crash/resume evidence; live Skills/agent behavior separately gated | no parallel rollout |
| H08 | B/D, C review | actual overlap, dynamic refill before unrelated completion, dependency blocking, combined head | no concurrency promotion |
| H09/H10 | A/B/C | bounded rework, genuine independent reviews, A/B isolation and canonical C | no final acceptance of affected capability |
| H11 | D/C, independent reviews | integrated exact-head tests and separate approved live E2E/Harbor evidence | no production claim, merge remains owner decision |

Harbor: compare skills-only, enforced serial and enforced parallel on frozen representative T0/T1/hotfix/T2 tasks; match model, effort, environment, cache, tools and permissions; blind/independent acceptance oracle, distinct treatments and input hashes. Record accepted-task correctness and false acceptance, total tokens including failed/reworked attempts, billed usage, wall-clock, critical path, ready-slot idle time, conflicts, retries and overhead. Unknown telemetry is not zero. No 5x saving assertion; parallelism is a wall-clock optimization hypothesis. Missing frozen artifacts/egress remains BLOCKED, never substituted with synthetic success.

Rollback: disable managed profile/plugin, pause/drain native cards safely, retain board/worktrees/evidence, restore prior authorized manual route. Never delete or auto-resume work. Jev H12 is nonblocking, optional, separately approved; no Chat-compatible endpoint or Decisions API workaround.

## 10. Copy-ready kickoff instructions for four agents

Give each agent the shared contract in sections 1–3, handoff format in section 8 and its own section. For a new task with no fresh reusable artifacts, all four start at Research only on the same verified main baseline. On restart or an explicit stage/phase request, resume the verified scoped stage instead of restarting R. Do not launch implementation from these messages alone.

**Agent A:** "Own H00 and policy-side H01. Read section 4 and all canonical SDLC Skills. Inventory stage/permission/evidence rules and existing OpenSpec changes, prepare neutral R/S input and identify reuse. Coordinate one canonical plan and contract freeze after B/C/D evidence. Do not implement H03 until the actual phase and owner authorization permit it. Publish normal R/S/A/P/X PRs according to stack policy; report unknowns and material G02 choices."

**Agent B:** "Own native Kanban H01 and later H04/H08/H10 as authorized. Read section 5. Inspect effective pinned Hermes source and tests; prove native task graph, claim, lanes, dispatcher, recovery, goal-card semantics, and dynamic refill capabilities offline. Send exact supported/unsupported seams to A/C/D. Do not implement a scheduler or assume upstream main APIs. Start research now; after shared freeze claim the first authorized board phase."

**Agent C:** "Own security/gate H01 and later H05/H09 as authorized. Read section 6. Enumerate all pre-transition and bypass routes, test actual native hook semantics offline, design evidence binding outside worker authority and report hard blockers. No advisory-only enforcement, weakened tests, or fake PASS. Start research now; after freeze claim only authorized gate phase. Review actual non-author diffs independently."

**Agent D:** "Own runtime H01 and later H06/H07/H08/H11 as authorized. Read section 7. Inspect actual pin, plugins, CBM, native Responses/Bifröst and PR #443 overlap; verify worktree and credential boundaries with offline probes. No live model egress or duplicated gateway/retrieval work. Start research now; after freeze claim authorized runtime phase and integrate exact sibling heads. Record provider/Harbor readiness separately."

When any agent finishes, it posts its evidence and dependency status, then takes an eligible authorized task or provides an independent review within its scope; it does not invent a new task or mutate another agent's owned files. Use fresh contexts per assignment. Keep total simultaneous engineering workers at four. If owner approval, an upstream capability, environment or external authorization is missing, work on unrelated authorized ready tasks; if none exist, stop and report.

## 11. Definition of completion

Completion is not four agents saying done, a merged planning document, green structural fixtures, or a judge verdict. The canonical OpenSpec AC and exact-head evidence must show risk-aware mandatory routes, protected stage transitions, safe native dispatch and dynamic refill, isolated workers, unchanged approved Responses route, independent review, honest rework/rollback and separate provider/Harbor status. No required check is silently skipped. Offline implementation/qualification can be reported separately from blocked live acceptance; do not report the complete runtime capability as accepted. Owner decides merge and production release, with required scoped hosted CI preserved.

This document changes work allocation only. Chosen allocation, suggested module ownership, and kickoff ordering are planning proposals; implementation paths and exact native capability claims require H01/H02 evidence. No test or live Hermes run was executed in preparing this document.
