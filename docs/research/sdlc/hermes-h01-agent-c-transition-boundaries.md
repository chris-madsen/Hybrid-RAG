# H01 — protected transition and evidence boundaries (Agent C)

Date: 2026-12-05. Status: **PARTIAL / REVIEWABLE source research; native runtime NOT_RUN; protected completion NOT_CERTIFIED.**

ACE source baseline: [95463b9e1a8bcc02158e4cb81ed2b1df4dec023a](https://github.com/chris-madsen/Hybrid-RAG/tree/95463b9e1a8bcc02158e4cb81ed2b1df4dec023a). Hermes source baseline: [5b147ab036d6d19131bff8d20701b5001eab844a](https://github.com/NousResearch/hermes-agent/tree/5b147ab036d6d19131bff8d20701b5001eab844a), repository-declared v0.22.3 pin. Effective installed runtime revision is unknown in this environment.

## 1. Question and scope

The owner directed execution of [the four-agent plan](../../plans/hermes-sdlc-four-agent-execution-plan.md) as Agent C. This is the C-R contribution to H01, not a second canonical OpenSpec change or H05 implementation phase. Scope: completion and successor release, review/goal/recovery paths, hook failure behavior, trusted evidence, and worker privilege boundaries. Other agents own route classification, board projection, and runtime integration.

Relevant authority: [AGENTS.md](../../../AGENTS.md), [native SDLC roadmap](../../plans/hermes-native-parallel-sdlc.md), [stage entry/resume](../../operations/implementation-entry-resume.md), [security gates](../../operations/security-gates.md). The checked tree has existing OpenSpec changes 011/012 for Skills and SDD preparation respectively; their proposals do not establish an implemented protected native Kanban admission boundary. Canonical requirements and phase selection belong to Agent A's H02 synthesis.

Environment: GitHub connector read at exact revisions; local Python 3.13.5, Git 2.47.3, Node 22.16.0. No local ACE/Hermes checkout or pnpm; Git remote lookup failed with DNS resolution error. No local worktree, installed plugin activation, actual provider traffic, or delegated agents observed. The isolated remote research branch does not alter a local checkout. Local worktree/SDLC preflight and native pytest are NOT_RUN; no exception to implementation preflight is implied.

## 2. Summary of observed current behavior

- Native completion is not an ACE stage-acceptance proof. Its dependency and run guards are useful, but a non-empty summary can suffice for a local-only card; approval out of review can omit even that summary (R-C01).
- A parent in archived state satisfies native dependencies, as does removal of the final incoming edge. The native graph lifecycle therefore needs scrutiny beyond completion alone (R-C02).
- A completion observer fires after commit, successor promotion and workspace cleanup. Failures are swallowed. It cannot veto the transition (R-C03).
- Tool hooks offer a limited blocking seam. Fail-closed configuration is not proof of an explicit successful policy decision: successful empty/unrecognized responses can contribute no directive; direct lifecycle entry points do not require the agent tool hook (R-C04, R-C05).
- Native PR acceptance is a concrete reusable pre-terminal check. It binds required hosted checks to the exact PR head and rechecks the task snapshot inside the write transaction, but local-only completion omits it, and it does not attest all ACE stage evidence (R-C06).

## 3. Source findings

### R-C01 — native completion, review and run identity

CODE: [kanban_db.py:2639–2747](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/hermes_cli/kanban_db.py#L2639-L2747), [tools/kanban_tools.py:725–775](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/tools/kanban_tools.py#L725-L775), [kanban_db.py:3300–3385](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/hermes_cli/kanban_db.py#L3300-L3385).

The worker tool stamps metadata and forwards expected_run_id. The core accepts running, ready, blocked or review to done. A live claim without expected run requires explicit force; when expected run is supplied, the terminal UPDATE compares current_run_id. Parents are checked again in the transaction. Existing created-card and nonempty completion guards reject some invalid handoffs. Review approval is exempt from the nonempty-completion requirement. request_review checks parents and run ownership and writes review status, clearing the execution claim. Neither a handoff summary nor artifact preservation establishes trusted execution of a gate. Review status can create a separately eligible review worker; it is not acceptance of dependent implementation.

Boundary: the core supports manual/operator paths intentionally. No ACE-specific stage/phase/policy/source digest admission is visible in the inspected completion body. Native stale-run fencing is reusable; it does not itself authenticate a hostile process that controls the DB or environment.

### R-C02 — archive and graph mutation are dependency-release paths

CODE: [kanban_db.py:2035–2106](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/hermes_cli/kanban_db.py#L2035-L2106), [archive_task:3792–3837](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/hermes_cli/kanban_db.py#L3792-L3837), [unlink_tasks:1610–1622](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/hermes_cli/kanban_db.py#L1610-L1622), [delete_task:3839–3865](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/hermes_cli/kanban_db.py#L3839-L3865).

recompute_ready promotes todo/eligible blocked cards when all direct parents are done OR archived. _parents_satisfied uses the same predicate. archive_task marks the parent archived, ends its run, promotes children, then cleans its workspace. unlink_tasks removes a dependency and immediately recomputes readiness. delete_task removes relations and recomputes readiness. This is intentional general Kanban behavior, not a claim of an upstream security defect. It conflicts with the ACE requirement that cancellation, archive, deletion or unauthorized plan changes must not satisfy a mandatory stage.

RUN: isolated SQLite predicate fixture, six assertions passed (section 6). No native task execution, filesystem mutation or dispatch was performed by this fixture.

### R-C03 — lifecycle observers are too late to authorize

CODE: [kanban_db.py:153–171](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/hermes_cli/kanban_db.py#L153-L171), [2730–2743](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/hermes_cli/kanban_db.py#L2730-L2743), [plugins_dispatch.py:34–60](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/hermes_cli/plugins_dispatch.py#L34-L60).

Completion writes and commits the terminal state; recompute_ready runs in a separate transaction, then workspace cleanup, then kanban_task_completed. Lifecycle hook invocation explicitly catches errors. Hook failure cannot roll back a committed completion or prevent a concurrent dispatcher claim. The observer remains useful for audit only.

### R-C04 — blocking tool hooks and no-directive outcomes

CODE: [agent/shell_hooks.py:43–45](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/agent/shell_hooks.py#L43-L45), [149–234](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/agent/shell_hooks.py#L149-L234), [550–619](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/agent/shell_hooks.py#L550-L619), [625–683](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/agent/shell_hooks.py#L625-L683), [plugins_dispatch.py:256–295](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/hermes_cli/plugins_dispatch.py#L256-L295).

The shell hook blocking set contains only pre_tool_call. With fail_closed, a spawn error, timeout, nonzero exit without directive or malformed non-object response can return a block. Exit 2 blocks. However, an empty successful stdout, valid empty object or valid object with unrecognized action contributes None. A nonzero exit with a valid modify directive still produces that directive. Default fail_closed is false. At registration, unconsented hooks may be skipped. Plugin dispatch has a fail-closed exception/timeout path for registered pre_tool_call callbacks. pre_verify maps a block with message to continue, not a protected lifecycle veto. These observations concern the parser and registered callbacks, not proof of effective active profile configuration or end-to-end hook admission.

RUN: twelve source-extracted helper fixture assertions passed (section 6), including the permissive no-directive cases. The native hook suite has matching tests for empty successful stdout and no-op JSON; the full suite was not run.

### R-C05 — alternate entry points and process authority

CODE: [CLI complete:895–934](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/hermes_cli/kanban.py#L895-L934), [dashboard status handler:579–616](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/plugins/kanban/dashboard/plugin_api.py#L579-L616), [dashboard direct status:742–800](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/plugins/kanban/dashboard/plugin_api.py#L742-L800), [kanban_db_connect.py:716–777](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/hermes_cli/kanban_db_connect.py#L716-L777), [kanban_db.py:138–151](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/hermes_cli/kanban_db.py#L138-L151), [worker environment:2830–2849](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/hermes_cli/kanban_db_dispatch.py#L2830-L2849).

CLI calls complete_task directly and provides a force option. Dashboard status handlers use complete_task/request_review with force=True; direct status mutation and bulk routes also exist. These paths do not go through the agent's pre_tool_call dispatch. The ordinary worker is given the board DB path, run ID and claim identity; DB connection is read-only for fenced delegated children, not inherently for every dispatcher worker. The upstream delegated-child fence is useful but is not evidence that a worker with host filesystem access cannot write the board using another SQLite connection. Actual user/UID, container mounts, DB sidecars, permissions, credentials, subprocess and network boundary remain unobserved (Agent D dependency).

### R-C06 — existing native PR acceptance seam

CODE: [kanban_pr_acceptance_store.py:8–49](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/hermes_cli/kanban_pr_acceptance_store.py#L8-L49), [kanban_pr_acceptance.py:107–199](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/hermes_cli/kanban_pr_acceptance.py#L107-L199), [complete_task:2672–2683](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/hermes_cli/kanban_db.py#L2672-L2683).

prepare_acceptance reads current run ID, status and completion contract. Missing/local-only contract returns None. For a PR contract, it resolves the exact published PR and required check contexts/app IDs; receipt contains head SHA, results and classification. record_acceptance rechecks the snapshot in the completion transaction before terminal UPDATE. Failed receipt returns False. This is an actual existing acceptance mechanism, not a proposed extension API. It is not a general ACE stage receipt; the inspected snapshot excludes ACE phase/input/policy digests and trusted command execution identity. A prior check on another SHA or branch is not evidence for the current accepted source. Native PR API calls and credential behavior were not executed here.

### R-C07 — goal semantics do not provide hard acceptance

CODE: [tools/kanban_tools.py:454–520](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/tools/kanban_tools.py#L454-L520), [hermes_cli/goals.py:1620–1734](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/hermes_cli/goals.py#L1620-L1734).

The tool-level goal gate deliberately allows handoff when the judge is unavailable, raises, or has a transport failure. A reachable non-done verdict rejects completion/review. The inspected native Kanban goal loop itself does not directly mark done on a judge done verdict: it sends a finalize nudge, then blocks if the worker fails to finalize; it also stops on judge transport failure and blocks on budget exhaustion. Thus the original suspected automatic-done path is not observed in this function at the pin; it must not be presented as a proven bypass. A worker calling completion after a fail-open judge path is the evidenced risk. Other runtime entry points and actual auxiliary routing remain to be qualified.

### R-C08 — recovery and claims reuse the native dependency semantics

CODE: [kanban_db.py:2170–2235](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/hermes_cli/kanban_db.py#L2170-L2235), [3560–3635](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/hermes_cli/kanban_db.py#L3560-L3635), [kanban_db_dispatch.py:2211–2233](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/hermes_cli/kanban_db_dispatch.py#L2211-L2233).

Execution and review claims recheck parents. The dispatcher reclaims stale/orphaned/crashed/timed-out tasks and recomputes readiness. Unblock/reopen paths also derive readiness from native dependency state. Native recovery is not inherently an acceptance decision. The archive/delete/unlink semantics therefore affect recovery as well as ordinary dispatch. Claim/commit races, stale receipt invalidation, review rework and crash/restart behavior are not runtime-certified by source inspection.

## 4. Transition surface inventory

| Surface | Observed mechanism | ACE authority/evidence not yet demonstrated |
| --- | --- | --- |
| Worker completion / request review | Tool guard, run identity, optional goal gate, native transaction | Mandatory stage evidence, independently trusted executor, review separation |
| CLI / dashboard / bulk | Core functions and operator force; direct status paths | Authenticated ACE owner scope; no worker access to privileged mutation |
| Archive / delete / unlink | Native terminal predicate and edge removal | Cancellation distinct from acceptance; protected plan identity |
| Create/link/edit/decompose / board transfer | Native graph/state and board operations | Full authorized projection, immutable stage/edge manifest, no partial graph release |
| Unblock/reopen/changes requested / reclaim | Native lifecycle and dependency recompute | No stale accepted receipt reuse; no unauthorized escalation |
| DB and subprocess | Worker receives DB/run identity; delegate fence in native APIs | OS-enforced denial of arbitrary writes, credentials and alternate tool access |
| Goal and verification | Semantic judge or bounded continuation, optional tool-hook directives | Deterministic mandatory acceptance independent of judge availability |
| PR acceptance | Existing snapshot and hosted check receipt | Stage/attempt/source/policy/command identity; local-only and review paths |

Additional surface closure (all callers and direct SQL writers, board import/repair, plugin host and actual terminal/UID isolation) is open. The table is a source inventory, not an exhaustive runtime proof.

## 5. Existing ACE seams

- [Workspace routing plugin registration](https://github.com/chris-madsen/Hybrid-RAG/blob/95463b9e1a8bcc02158e4cb81ed2b1df4dec023a/integrations/hermes/ace-workspace-routing/__init__.py#L486-L495) verifies source and installs execution binding. [K3s task shell](https://github.com/chris-madsen/Hybrid-RAG/blob/95463b9e1a8bcc02158e4cb81ed2b1df4dec023a/integrations/hermes/k3s-task-shell/__init__.py#L198-L200) registers a terminal environment provider. Those registration bodies do not themselves establish protected Kanban completion.
- Existing Hermes patches target [subagent worktree placement](../../../patches/hermes/0001-flat-native-worktree-placement.patch) and [empty archive recovery](../../../patches/hermes/0002-native-empty-archive-recovery.patch). Their diff headers do not touch the identified core transition files. Actual installed patches remain unverified.
- [sdlc-preflight.mjs](../../../scripts/sdlc-preflight.mjs) describes a read-only diagnostic; it does not grant G02 or certify runtime. [ace-phase-plan-check.mjs](../../../scripts/ace-phase-plan-check.mjs) is an existing structural/freshness checker. [security gates](../../operations/security-gates.md) and required scoped CI remain independent of native card state.
- Accepted ADR-021 and the owner's Responses-only/per-send rules remain independent of SDLC completion. No evidence that this research requires changes to ACE Core, Bifröst, CBM or OAuth.

## 6. Executed observations and existing test inventory

Local commands: Python heredoc with an in-memory SQLite fixture, exit 0; python /tmp/h01_hook_probe.py, exit 0. Both were run in a disposable local environment on 2026-12-05, without repository or provider access. The first copied the exact SQL predicate from _parents_satisfied into a tiny schema. The second copied executable bodies of _evaluate_result, _fail_closed_block, _is_json_object and response parsers from the pinned source into a temporary Python file, with minimal ShellHookSpec/constants/logger scaffolding and synthetic result dictionaries. No actual subprocess hook, plugin registry, full upstream import, worker or native DB schema was run. The temporary file is not a new product module or native runtime evidence.

| Fixture | Observed result |
| --- | --- |
| Parent running, blocked, review | False in each case |
| Parent done, archived | True in each case |
| Last incoming edge removed while parent running | True |
| pre_tool_call fail_closed: spawn error, timeout, nonzero with no directive, malformed JSON, exit 2 | block in all five cases |
| pre_tool_call fail_closed: empty stdout, empty object, unknown action | None in all three cases |
| pre_tool_call fail_closed: nonzero with valid modify directive | modify |
| pre_verify timeout / block with message | None / continue |
| pre_tool_call default fail-open timeout | None |

Totals: 6/6 SQL assertions, 12/12 source-extracted parser assertions. PASS means reproduction of existing semantics, **not** PASS for the proposed security invariant.

Reproduce the SQL observation on a disposable Python process:

```python
import sqlite3

conn = sqlite3.connect(":memory:")
conn.executescript("""
CREATE TABLE tasks(id TEXT PRIMARY KEY, status TEXT);
CREATE TABLE task_links(parent_id TEXT, child_id TEXT);
INSERT INTO tasks VALUES ('p', 'running'), ('c', 'todo');
INSERT INTO task_links VALUES ('p', 'c');
""")
query = ("SELECT 1 FROM task_links l "
         "JOIN tasks p ON p.id = l.parent_id "
         "WHERE l.child_id = ? "
         "AND p.status NOT IN ('done', 'archived') LIMIT 1")
for status, expected in [
    ("running", False), ("blocked", False), ("review", False),
    ("done", True), ("archived", True),
]:
    conn.execute("UPDATE tasks SET status=? WHERE id=?", (status, "p"))
    assert (conn.execute(query, ("c",)).fetchone() is None) is expected
conn.execute("UPDATE tasks SET status='running' WHERE id='p'")
conn.execute("DELETE FROM task_links WHERE parent_id='p' AND child_id='c'")
assert conn.execute(query, ("c",)).fetchone() is None
```

Existing tests to reuse on the actual pinned checkout; names and source inspected, execution NOT_RUN:

| Upstream suite | Relevant oracle |
| --- | --- |
| [test_shell_hooks.py](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/tests/agent/test_shell_hooks.py#L471-L677) | Exit 2, fail-open/closed, timeout, successful empty stdout, valid no-op JSON, nonblocking events |
| [test_kanban_complete_live_claim_guard.py](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/tests/hermes_cli/test_kanban_complete_live_claim_guard.py#L45-L91) | Manual force/live claim, claimless and review cases |
| [test_kanban_lifecycle_hooks.py](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/tests/hermes_cli/test_kanban_lifecycle_hooks.py#L52-L90) | Observer errors do not break a transition |
| [test_kanban_goal_mode.py](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/tests/hermes_cli/test_kanban_goal_mode.py) | Goal mode, judge gate, transport and worker failure |
| [test_kanban_pr_acceptance.py](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/tests/hermes_cli/test_kanban_pr_acceptance.py) | Native PR acceptance |
| [test_kanban_write_guard.py](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/tests/hermes_cli/test_kanban_write_guard.py) | Native delegated-child fencing |

Native test command to qualify in the already provisioned pinned environment (not executed here):

```bash
python -m pytest -q tests/agent/test_shell_hooks.py \
  tests/hermes_cli/test_kanban_complete_live_claim_guard.py \
  tests/hermes_cli/test_kanban_lifecycle_hooks.py \
  tests/hermes_cli/test_kanban_goal_mode.py \
  tests/hermes_cli/test_kanban_pr_acceptance.py \
  tests/hermes_cli/test_kanban_write_guard.py
```

No external model traffic is needed for the isolated fixtures. Inspect test configuration and disable unapproved egress before executing the larger native suite.

## 7. Unresolved research questions for shared H02

These are questions/negative oracles from the existing roadmap, not a selected design or a new phase ledger.

- **C-Q01 (hard boundary):** Is there a maintained pre-transition extension that covers every privileged completion, archive/edge mutation and release path? The inspected observer and agent-hook seams alone do not. Assess actual supported native extension and privilege boundary before choosing an upstream change or deployment arrangement; new material choices require G02. B must reconcile native archived/deleted/removed-parent behavior with the governed graph contract.
- **C-Q02 (authority):** Which principal can mutate board state, approve, force, change policy, or issue trusted receipts? D must verify actual worker UID, host/container mounts including SQLite sidecars, subprocess execution context, credentials and protected policy/test files. Native delegated-child guards do not establish that OS isolation.
- **C-Q03 (freshness):** How are exact plan, phase, run/claim, checked commit/tree, policy/inputs, executor/command, result and artifact identities bound and invalidated? Existing native PR acceptance has a snapshot check but is not full stage attestation.
- **C-Q04 (negative oracle):** Missing/forged/stale/replayed receipt, timeout/empty/unknown directive, failed test, archive/delete/unlink, unauthorized force/unblock/review, concurrent claim/invalidation, judge failure and budget exhaustion must not release a mandatory successor. Test native persisted state and absence of descendant claim, not merely error text. Test authorized rework/recovery and legitimate ordinary native tasks separately.
- **C-Q05 (coverage):** Complete caller/SQL-writer enumeration with Agent B and actual native test execution; no assertion of an exhaustive security boundary until that evidence is retained. The currently inspected source does not establish a general protected pre-transition plugin seam.

## 8. Handoff

Stage: H01 / C-R / T2 Research contribution; canonical change/phase IDs not yet allocated in the inspected baseline. Input: ACE main 95463b9e1a8bcc02158e4cb81ed2b1df4dec023a, pinned Hermes 5b147ab036d6d19131bff8d20701b5001eab844a. No production code, gate definitions, tests, skills, configs, OpenSpec or shared contracts changed. Reviewable scope: this source memo only.

BUILD: local source-extracted fixtures PASS; full native tests and ACE preflight/verify:pr NOT_RUN. ARCH: no new selected design; H02 must reconcile observed native graph semantics. SEC: protected transition NOT_CERTIFIED; observed paths require closure. PLAN: H05 awaits A's canonical current phase, shared contract freeze, actual code prerequisites and resolution of affected material choices. The owner's implementation request is recorded; do not infer new G02 or egress approval. H07/H08 protected rollout remains BLOCKED until H05/H06 are qualified. No live call, merge or production acceptance authorized by this artifact.

Next permitted work: hand these facts to A/B/D for H01 consolidation and H02 synthesis; complete available read-only native evidence, then enter the exact authorized H05 phase once its contract exists. Do not start a parallel competing OpenSpec or a completion-only patch that leaves archive/edge/CLI/DB release reachable.
