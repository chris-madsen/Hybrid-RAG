---
date: 2026-12-05
repository: chris-madsen/Hybrid-RAG
branch: main
commit: 95463b9e1a8bcc02158e4cb81ed2b1df4dec023a
research_question: Agent A H00 and policy-side H01 — current SDLC authority, existing checks and pinned Hermes policy seams
status: partial
---

# Research: Hermes-native SDLC policy and existing enforcement

## 1. Scope and source identity

Owner instruction: start implementing the [four-agent execution plan](../../plans/hermes-sdlc-four-agent-execution-plan.md) as Agent 1 (engineering Agent A). The plan assigns A-R (H00 and policy-side H01) first, with H02 consolidated requirements/design after B/C/D evidence and H03 code after canonical executable phase admission. This is material T2 scope. The direction is authorized; this record is not a new G02 decision, canonical specification, acceptance ledger or authorization for external model calls.

ACE source: main at `95463b9e1a8bcc02158e4cb81ed2b1df4dec023a`, inspected through exact-ref GitHub source/tree APIs. PR #443 is now merged at this SHA, not open as it was when the four-agent plan was authored. No open PR was returned by the repository PR query at initial inspection. This is a point-in-time observation; remote state must be refreshed before a subsequent phase. Pinned upstream Hermes commit: `5b147ab036d6d19131bff8d20701b5001eab844a`, confirmed in ACE's actual routing plugin and independently opened upstream. Installed runtime, effective profile and patches are not attested by that read.

Environment: Git 2.47.3 and Node 22.16.0 available; pnpm unavailable. `git ls-remote https://github.com/chris-madsen/Hybrid-RAG.git refs/heads/main` exited 128 with DNS resolution failure. No local registered checkout, native Hermes profile, CBM runtime or owner-only evidence was available. Remote GitHub branch/PR operations are isolated from main; local worktree lifecycle and preflight cannot be represented as executed. No provider egress, paid run or independent agents launched. Skill instructions are read manually; native Skill invocation NOT_OBSERVED.

Research excludes B's native dispatch qualification, C's completion trust boundary proof, D's source isolation and provider parity, and H02 architecture selection. All source ranges below refer to the recorded commits, not current upstream main.

## 2. Executive findings

- Current ACE policy is already parallel-first; existing Skills describe stage selection, evidence and review but do not by themselves admit or enforce runtime transitions.
- Current preflight, SDD checker, phase checker and stage-trial checker are reusable diagnostics with explicitly bounded semantics. None of their reported review-ready states grants execution authority.
- Hermes at the actual pin has native plugin command registration, project Skill discovery, optional goal contracts, shell gates, configurable auxiliary Judge and bounded verification nudges. Their existence is source evidence, not proof of policy-safe managed execution.
- A concrete upstream caveat: `safe_worker_enabled()` short-circuits plugin hook invocation before the fail-closed callback handling. An absent/disabled/unloaded hook is also different from a loaded hook that raises or times out. This is a required input to C/D feasibility, not a finding that a qualified ACE worker presently bypasses a deployed gate.
- Some maintained prompts and existing planning records still carry superseded broad G02 or one-agent wording. See R-07. No blanket absence of stale language is asserted.
- Existing OpenSpec 011/012 concern Skill governance and planning preparation; neither inspected capability specifies a protected native Kanban execution lifecycle. The choice of extending an existing change versus introducing one distinct runtime-policy capability remains an H02 decision after consolidated research and actual OpenSpec CLI inspection.

## 3. Current authority and stage route matrix (R-01)

Sources: [AGENTS.md@ACE baseline, lines 115–134](https://github.com/chris-madsen/Hybrid-RAG/blob/95463b9e1a8bcc02158e4cb81ed2b1df4dec023a/AGENTS.md#L115-L134); [operational SDLC](../../operations/ai-assisted-sdlc.md), lines 22–27, 73–75, 114–116; [entry/resume](../../operations/implementation-entry-resume.md), universal admission and direct I; [staged pipeline](../../operations/staged-sdlc-pipeline.md); [ace-sdlc](../../../.agents/skills/ace-sdlc/SKILL.md), lines 10–40; [ADR-021](../../references/ADR-021-bifrost-single-gateway-ace-context-service.md), lines 3–17 and current owner amendment.

| Scope | Existing mandatory route / artifact | Existing authority and evidence boundary |
| --- | --- | --- |
| T0 | Inspect → Edit → Verify | bounded change and applicable checks; no mandatory T2 G02 |
| T1 | R → P (minimal S/A) → I → V | focused source facts, invariant/AC/RED-GREEN, scoped plan and reviews |
| T2 | R → S → A → P → X → I → V | source facts, canonical proposal/spec, design, DAG, phase briefs, implementation and integrated acceptance; independent A/B planning and C synthesis for material work |
| Bounded hotfix | Plan → Implement → Verify | diagnosis, known invariant, regression oracle, dependency-aware chunks; no risk downgrade or waiver of applicable gates |
| Explicit stage request | Enter only R/S/A/P/X/I/V requested | fresh required artifacts; no automatic expansion to end-to-end |
| Resume | verified last active stage, branch/PR and scoped input freshness | repair only stale owning artifacts and descendants; no replay of completed effects |
| Existing phase I | current design/specs/tasks/brief, stable source interface and owner instruction | no repeated G02 merely because an earlier acceptance checkbox is open; new material choices block their dependent edits only |
| Live/acceptance | provider/model/data/destination permission, required integration evidence, final checks | separate from offline code permission, PR publication and owner merge |

Stage ownership (source-defined): R produces a fact-only memo; S produces proposal/spec via ace-sdd-prepare and to-spec; A uses ace-architecture-design and the decision crosswalk; P uses ace-to-tickets; X uses ace-phase-plan and applicable refinement; I is one phase via openspec-apply-change and implement_backend; V uses openspec-verify-change and cross-phase review. The handoff skill requires ordinary Ready-for-review stage PRs stacked on exact predecessor HEAD, not automatic merge. The four BUILD/ARCH/SEC/PLAN reviews are distinct evidence perspectives, not GitHub mandatory reviewer count. A worker cannot grant itself G02, egress, acceptance or merge.

## 4. Existing ACE checks and limits (R-02, R-03)

| Entry / source at ACE baseline | Observed code behavior | Not established by it |
| --- | --- | --- |
| `sdlc:preflight`, [scripts/sdlc-preflight.mjs:12–27, 121–167](https://github.com/chris-madsen/Hybrid-RAG/blob/95463b9e1a8bcc02158e4cb81ed2b1df4dec023a/scripts/sdlc-preflight.mjs#L121-L167) | explicit T0/T1/T2 and five diagnostic stages; checks source and paths, I needs task ID/plan and non-default branch; missing optional G02 stays REVIEW_REQUIRED; explicitly invalid G02 path blocks; scripts declared NOT_EXECUTED; exit 2 on BLOCKED | semantic intent, hotfix route, owner permission, runtime stage admission or protected transition |
| `worktree:preflight/start`, scripts/git-worktree-lifecycle.mjs:421–445, 531 | existing worktree/record reconciliation and registered checkout verification | worker isolation across native Kanban processes or trusted claims |
| `check:sdd-prepare`, scripts/sdd-preparation-check.mjs:62–71, 122–155 | checks full planning chain, scenario links and seven-column G02; unresolved explicit decisions block; READY_FOR_G02_REVIEW on structural success | partial R/S approval, actual G02, live Skill invocation |
| `check:ace-phase-plan`, scripts/ace-phase-plan-check.mjs:195–247 | validates AC coverage, design Git blob, sorted spec fingerprint, sections, Meyer fields and concrete test obligations; rejects duplicate phase checkboxes; READY_FOR_PHASE_REVIEW | semantic correctness, executed RED/GREEN, real source permission or trusted completion |
| `check:sdlc-stage-trial`, scripts/ace-sdlc-stage-trial-check.mjs:8, 69–91 | validates trace digest and normalized structural evidence; STRUCTURAL_REVIEW_ONLY; liveHermes NOT_ATTESTED_BY_THIS_CHECK | actual Skill selection or provider/agent E2E |
| `check:sdlc-closure`, scripts/sdlc-closure-audit.mjs:368–374 | structural verdict with providerAgentE2E NOT_RUN_BY_THIS_GATE | runtime stage enforcement, G02 or production acceptance |
| `verify:pr`, package.json:78–100; AGENTS.md:154–156 | bounded local checks and affected tests; hosted scoped CI separately enforced | full/nightly or external acceptance |

Existing regression ownership: test/sdlc-preflight.test.mjs:42–131 (main, missing plan/task, G02 diagnostic, unsafe path, dirty state); test/sdd-preparation-check.test.mjs:39–107 (missing/duplicate AC, malformed crosswalk, symlink/path escape); test/ace-sdlc-pipeline.test.mjs:36–64, 166–231 (route text, phase structure, stale hashes, DAG linkage/cycles); test/ace-plan-refinement.test.mjs:11–78 (same-input independent-plan instruction and synthesis); test/ace-sdlc-stage-trial.test.mjs (structural trace fixture). Tests were inspected, not executed. The existing preflight's stage vocabulary is not the full R/S/A/P/X/I/V state machine, and no new stage state can be inferred from its exit code.

## 5. Pinned Hermes source feasibility (R-04, R-05, R-06)

Upstream source identity in [ACE plugin:26–68](https://github.com/chris-madsen/Hybrid-RAG/blob/95463b9e1a8bcc02158e4cb81ed2b1df4dec023a/integrations/hermes/ace-workspace-routing/__init__.py#L26-L68): verifies exact blobs plus commit or install stamp. Current installer scripts/install-hermes-worktree-routing.py:149–165, 195–231 installs the existing routing plugin, configures delegation worktree isolation and verifies effective endpoint/provider configuration. The inspected plugin wraps native turn and request funnels at lines 403–494; it is not an SDLC route engine. Main and auxiliary route parity in new worker lanes is not established by that source.

| Upstream at exact pin | Source-observed capability | Limitation / open verification |
| --- | --- | --- |
| [hermes_cli/plugins.py:643–671](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/hermes_cli/plugins.py#L643-L671) | PluginContext.register_command accepts handler and argument metadata, rejects built-in name collision | proposed /sdlc is not a built-in ACE command; owner-only command authority and all dispatch surfaces need qualification |
| [agent/skill_utils.py:398–510](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/agent/skill_utils.py#L398-L510), 518–599; [agent/skill_commands.py:516–557](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/agent/skill_commands.py#L516-L557) | unified skill-root precedence trusted project > profile > create dir > external; conflicting names can be refused; slash commands use resolved catalog | each worker root/trust and exact loaded skill digest need evidence; discovery or preload does not prove execution |
| [hermes_cli/config_defaults.py:1462–1497](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/hermes_cli/config_defaults.py#L1462-L1497) | project discovery enabled, trusted dirs empty, auto_load empty, inline shell off, skill write approval off by default | do not trust all clones, allow unreviewed mutation or confuse initial preload with mandatory stage invocation |
| [hermes_cli/goals.py:260–334](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/hermes_cli/goals.py#L260-L334) | optional GoalContract fields outcome, verification, constraints, boundaries, stop_when; inline aliases/parser | contract is semantic text, not protected policy or independent acceptance |
| [hermes_cli/goals.py:374–418](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/hermes_cli/goals.py#L374-L418), 1267–1327 | shell gate scoped to session workspace, fails on timeout/error; gate state has add/remove/clear operations | worker-writable gate list/commands and shell environment are not trusted evidence; a declared non-host workspace is refused |
| [hermes_cli/goals.py:878–946](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/hermes_cli/goals.py#L878-L946), 1044–1063 | auxiliary goal_judge LLM call reads text response; same path generates completion contracts | no proof that pinned auxiliary transport meets ACE native Responses-only policy; no Jev drop-in assumption |
| [hermes_cli/plugins_dispatch.py:256–295](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/hermes_cli/plugins_dispatch.py#L256-L295) | pre_tool_call callback exception/timeout can block; other observer callbacks skip; safe_worker_enabled returns empty results before dispatch (267–268) | cannot infer fail-closed enforcement if hook is missing, disabled, or skipped by safe-worker mode; completion paths require C's independent verification |
| [agent/verify_hooks.py:29–56](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/agent/verify_hooks.py#L29-L56); hermes_cli/plugins.py:2102–2110 | bounded pre_verify continue directive and nudge config | not an unbounded or protected successor admission |
| hermes_cli/config_defaults.py:78–85, 181, 215–221, 811, 1333, 1420, 1497 | max_turns and run_budget_seconds default None; stall_guards true; max_verify_nudges 3; verify_on_stop false; goals.max_turns 20; memory/skill write approval false | effective operator config and aggregate task budget unknown |

The pinned tree also contains native Kanban implementation files (`hermes_cli/kanban_db_dispatch.py`, `kanban_db_graph.py`, `kanban_worker_client.py`, `kanban_workflow.py`, `kanban_swarm.py`, `kanban_pr_acceptance.py`). Their presence is not a capability qualification. Agent B owns the actual dispatch/claim graph; C owns all protected completion paths. No new scheduler or policy mechanism is selected in this Research record.

## 6. OpenSpec ownership and policy drift (R-07)

- [011-pinned-agent-skills](../../../openspec/changes/011-pinned-agent-skills/proposal.md): proposal explicitly labels prior single-agent restriction historical. Current SKILL-003/004 permit qualified native parallel workers and prohibit competing executor/tracker; provenance/discovery and bounded questions remain its capability. Historical tasks preserve evidence.
- [012-automated-sdd-preparation](../../../openspec/changes/012-automated-sdd-preparation/proposal.md): SDD-001–008 govern planning entry, bounded discovery, canonical artifacts, structural checks, idempotency, planning-only boundary and honest readiness. Its proposal, design line 9 and tasks section 1 still use one-agent wording without the explicit supersession marker seen in 011. This is a historical/current wording conflict, not evidence that the SDD capability forbids today's native workers.
- [013-gateway-g11-production-acceptance](../../../openspec/changes/013-gateway-g11-production-acceptance/tasks.md) retains authority for external route/provider/agent/Harbor acceptance. Managed SDLC does not duplicate that acceptance. 014 is the separate reliability/evidence remediation scope.
- `openspec/config.yaml` uses spec-driven schema and explicit owner/ADR/OpenSpec precedence, fresh stage reuse, provisional planning and separate G02/egress. No new Hermes SDLC execution change found in the enumerated existing proposal paths 001–014; actual CLI list/status/instructions are NOT_RUN.
- [ADOPTION-PLAN.md](ADOPTION-PLAN.md):63–64 still calls the one-agent process canonical; [README.md](README.md):5 describes the maintained library as designed for one coding agent. The historical [ACE-SINGLE-AGENT-SDLC.md](ACE-SINGLE-AGENT-SDLC.md) explicitly marks that execution policy superseded. Preserve historical observations rather than rewriting the original experiment.
- [PROMPTS-ACE.md](PROMPTS-ACE.md):129–130 states blanket G02 approval before implementation; operational SDLC line 54 places owner decision before tickets; ace-phase-plan line 29 says actual approved T2 design. These phrases require reading in light of the more specific current owner policy allowing provisional planning and explicitly authorized existing-phase offline edits; they must not be interpreted as global barriers. Existing preflight tests explicitly verify the narrower G02 behavior.

## 7. Existing dataflow, not proposed architecture

Observed instruction flow: owner request → human/active harness reads AGENTS and stage skill → manually invokes diagnostic/phase checks → writes Git artifacts/ordinary PR → reviews and separate owner decisions. The policy path is presently instruction-driven for the inspected entrypoints. No proof in these files of a protected native board transition or automatic application of all selected Skills.

Observed route integration: native Hermes turn → existing workspace-routing binding → native Responses request to Bifröst → internal unchanged-body admission and separate physical-send authorization → approved provider; CBM native tools execute under the harness. Exact pinned wrapper and installer source were observed. Actual runtime worker isolation, native source trust, retries and final wire are not certified by this research.

## 8. Consolidation of peer Research contributions

Subsequent remote inspection found two reviewable peer PRs on the same ACE baseline and upstream pin. They are **unmerged source evidence**, not accepted implementation or independent verification of the full proposed workflow. Their exact artifacts were read without adopting their branches as implementation base.

- B: [PR #449, head ccbc712](https://github.com/chris-madsen/Hybrid-RAG/blob/ccbc712dc6c3e9d34d3b2e0d854d69e40f1ad82c/docs/research/2026-12-05-hermes-kanban-agent-b-h01.md), blob `bba27b289780e9f4d8341cd900a6e22b12ce6907`. Source inventory; native qualification NOT_RUN.
- C: [PR #451, head 254ca5a](https://github.com/chris-madsen/Hybrid-RAG/blob/254ca5a473c690a4601bd00d058a4ac19ddf4572/docs/research/sdlc/hermes-h01-agent-c-transition-boundaries.md), blob `91d16e7669afe06287013a5dfef4d54f49718ad1`. Reports 6/6 in-memory SQLite predicate and 12/12 source-extracted helper assertions. These are isolated reproductions of existing semantics, not an actual native worker, deployed guard or security acceptance. Agent A has not rerun these fixtures.

| Source-confirmed observation | Neutral H02 input (existing roadmap invariant, not a selected mechanism) |
| --- | --- |
| [create_task:1224–1251](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/hermes_cli/kanban_db.py#L1224-L1251) looks up idempotency key before locking, excludes archived cards and documents a concurrent duplicate race. Existing nested write transaction and [atomic swarm](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/hermes_cli/kanban_swarm.py#L106-L160) are concrete reuse candidates. | Stable phase/card identity separate from attempts; concurrent/replayed projection cannot create duplicate cards or release a partially published DAG. Validate actual plan/edge/scope on key reuse. |
| [parents predicate:2099–2120](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/hermes_cli/kanban_db.py#L2099-L2120) regards done and archived as terminal; B/C also identify unlink/delete as release paths. | Mandatory acceptance is not equivalent to terminal/cancelled/archived state or removed edge. Type actual code versus integration/acceptance versus write/resource prerequisites; reject unauthorized graph and status mutations at every release path. |
| [complete_task:2672–2746](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/hermes_cli/kanban_db.py#L2672-L2746) writes done and promotes successors before firing observer; manual/force paths and review without additional evidence exist. | Bind actual stage/attempt/source/policy/evidence to protected transition; negative oracle includes no successor readiness or claim after invalid evidence or unauthorized operator/worker mutation. |
| [native PR receipt:8–49](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/hermes_cli/kanban_pr_acceptance_store.py#L8-L49) rechecks run/status/contract snapshot within transaction and validates receipt for PR contract; local-only skips that check. | Reuse existing native PR acceptance and run fencing where applicable, while distinguishing stage checks, approved intent, exact head and trusted executor evidence. Native PR receipt alone is not general ACE stage acceptance. |
| [tool goal gate:486–516](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/tools/kanban_tools.py#L486-L516) returns without rejection if Judge unavailable, raises or transport fails. B/C report the pinned Kanban goal loop nudges explicit finalization rather than directly setting done. | Judge is advisory; no acceptance or gate override on missing verdict. Do not design around an assumed direct auto-done path in that inspected loop; qualify actual handoff and every alternative transition. |
| [atomic swarm:106–160](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/hermes_cli/kanban_swarm.py#L106-L160) explicitly describes the root as shared blackboard. B reports dispatch capacity refill on next tick, not an immediate event-driven wake. | A/B candidates cannot share results, memory, writable artifacts or accessible Git/board objects; prove actual no-cross-access. Native dynamic refill means a dependency-ready eligible slot is reused on the next bounded native dispatch opportunity, without an artificial batch barrier; measure actual latency and physical process limits. |

C's source inventory also reports CLI/dashboard/force/direct DB paths and shell-hook successful no-directive outcomes. Combine those with the independently observed safe-worker hook short circuit in section 5. There is no source proof in these findings of an existing general protected pre-transition plugin seam. Material selection of the smallest enforceable extension or privilege-separated native arrangement remains for H02/G02; if no enforceable route is available, protected rollout remains blocked. No custom scheduler or second acceptance ledger is implied.

H00 reconciliation is separately reviewable in [PR #452](https://github.com/chris-madsen/Hybrid-RAG/pull/452), head `796d3af41542a014b76772b978529acd7c4c585d`: narrow instruction fixes and explicit historical markers for OpenSpec 012; no accepted scenarios, product code or gate definitions changed. Exact-head hosted `OpenSpec 1.17 strict active validation`, `Focused TypeScript and contracts`, `docs-links`, `reviewable-pr` and scoped architecture/security checks reported success. These checks are not a native runtime or independent review result; H00 docs PR is still unmerged.

Agent D's H01 contribution was not present in the last open-PR query at consolidation time. Effective worker launch/profile, actual source and credential isolation, route parity and exact #443 integration remain missing shared evidence; use D's eventual exact-head contribution rather than inferring it from the historical roadmap. This is the specific remaining R consolidation input, not a blanket requirement to redo A/B/C or await every unrelated PR merge.

## 9. Outstanding evidence requests and handoff

The following are questions to consolidate H01, not selected implementations or additional tasks ledger.

| Owner | Required factual output for H02 |
| --- | --- |
| B | Actual pinned task/edge APIs, readiness/claim lifecycle, projection idempotency and partial-create dispatch behavior; worker lanes/command registration scope; concrete source refs and native offline observations. |
| C | All pre-transition and bypass routes including safe_worker_enabled hook short circuit, unregistered/disabled guard, goal auto-completion, gate mutation, CLI/DB/terminal and stale claim races; actual fail-closed boundary and adversarial oracle. |
| D | Effective pin/patch/profile identity; per-worktree Skill trust and resolved hashes, HOME/session isolation, actual route and auxiliary support through existing plugin, merged #443 scope and remaining G11 gaps; no automatic external permission. |

Neutral common inputs are the owner-approved route/authority matrix in section 3, the exact source identity, current accepted ADR/OpenSpec authority, existing diagnostic limitations and observed upstream seams. No candidate architecture, task count or material decision is selected. H02 requires the consolidated evidence (A/B/C contributions read; D pending), canonical change selection and genuinely independent A/B contexts; a single-context substitute must not be labeled independent. H03 remains BLOCKED_INPUT until the canonical phase and its code prerequisites exist. The current owner's implementation request is recorded, not treated as approval of an unresolved architecture choice.

## 10. Verification / checkpoint

- Source reads and exact-ref/tree identity: OBSERVED. Local Git remote lookup: FAILED (DNS); local preflight/worktree lifecycle, pinned OpenSpec strict, focused test suites, native Hermes and provider/Harbor: NOT_RUN. The original R PR #450 head b1780ac6d8e1e38434b71477f8c008e3d7d596e9 passed applicable hosted documentation/architecture/security checks; code-language jobs skipped as out of scope. The consolidation revision needs its own exact-head hosted checks. No independent review claimed.
- Change/phase: not yet allocated in canonical OpenSpec; roadmap H00/H01 policy evidence only. Stage R / REVIEWABLE partial; A/B/C source contributions consolidated, D and native qualification pending. G02 REVIEW_REQUIRED for new material decisions; no model egress authorized by this task.
- Next: inspect D's exact-ref evidence and current PR/check state; retain the scoped H00 reconciliation in PR #452; then select one relevant OpenSpec change and publish only canonical Requirements at S. Refresh pinned inputs before independent candidates. Do not restart verified R or bypass H02. Use this evidence memo and PR as the checkpoint, not a competing task tracker.
