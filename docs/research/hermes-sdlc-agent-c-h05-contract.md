# H05 — protected native transition admission contract

Date: 2026-12-05. Status: **provisional owner-directed offline implementation; production activation not certified**.

Input: [four-agent execution plan](../plans/hermes-sdlc-four-agent-execution-plan.md), [H01 Agent C source inventory](sdlc/hermes-h01-agent-c-transition-boundaries.md), ACE main `95463b9e1a8bcc02158e4cb81ed2b1df4dec023a`, Hermes `5b147ab036d6d19131bff8d20701b5001eab844a`. The current owner directed Agent C to implement its own contracts rather than await H02 and to keep the commits in [PR #451](https://github.com/chris-madsen/Hybrid-RAG/pull/451). This is an explicit exception to waiting for the canonical phase split, not a second OpenSpec change or accepted ADR. Agent A remains canonical contract owner; reconcile these provisional interfaces into H02, including the selected security boundary, before promotion.

## 1. Ownership and reuse

The [guard module](../../integrations/hermes/ace-sdlc-guard/ace_sdlc_guard.py) is developer-side integration, not an ACE Core runtime context. Hermes retains its real DB, native dispatcher, claims, run/retry/review lifecycle, graph, and existing PR acceptance. Use a dedicated managed board. The [native patch](../../integrations/hermes/ace-sdlc-guard/native.patch) adds connection-time registration, protected claim admission and lane filtering, suppression of automatic promotion of protected blocked cards, and reviewer-lane recovery. No new queue, scheduler, agent runner, DB, model tool, gateway or retrieval path. Ordinary boards are unchanged.

The exact upstream connection, DB and dispatcher files are pinned by blob in the [explicit installer](../../integrations/hermes/ace-sdlc-guard/install.py); patch contexts match the pinned source. Upstream patch context is MIT-licensed; see [Nous Research license](../../patches/hermes/LICENSE) retained for the upstream Hermes patches. No patch is installed by the normal ACE workspace installer. The current patch is a narrow reviewed-extension candidate because the pinned lifecycle observer is post-commit, and the general plugin/tool hook does not cover every state-changing surface.

## 2. Trust boundary and threat model

| Principal / surface | Required rights and limits |
| --- | --- |
| Owner / trusted projection | Write immutable board manifest, authorize root activation and explicit resume; native projector creates a complete parked graph before sealing |
| Hermes host native process | Read manifest and evidence, execute native transactions; host is trusted and not an arbitrary model-executable shell |
| Trusted evidence publisher | Verify real command logs, artifacts, source commit/tree, applicable permissions and independent reviewer provenance; publish/revoke using the protected API |
| Worker / agent | Work only in its exact authorized isolated workspace; submit normal native lifecycle requests; no write to board, WAL/SHM, manifest, receipts, protected test definitions, policy, installed code, owner sockets or credentials |
| Reviewer | Scoped read-only source/evidence access, independently attested identity, no self-approval |
| Model/Judge/hook output | Untrusted, never receipt or authority |

The guard uses ordinary SQLite persistent triggers plus a Python UDF on trusted native connections. This is **not an OS sandbox**: a process able to rewrite the DB, register arbitrary UDFs, drop triggers, modify the protected filesystem or impersonate the host can defeat it. File checks require trusted host ownership and non-world-writable directory, regular files mode 0600, no symlink leaf, bounded size and unique JSON keys; the deployment must protect ancestor paths, DB sidecars, source and all alternate tool/subprocess/network routes. Native task/run identity is not authentication against a hostile same-UID process.

The native worker client is a receipt client; the assigned profile owner runs the session. Agent D must establish the actual owner-side tool execution boundary, not just receipt-client isolation. The existing read-only K3s source view and CBM tests do not demonstrate mutable-worktree confinement. Local unrestricted terminal or arbitrary in-process code execution is incompatible. Do not enable managed runtime until the exact host/worker boundary, scope, credentials, protected publisher and native E2E are qualified. No new egress or live model authorization follows from this work.

## 3. Provisional manifest and evidence interface

A's canonical OpenSpec and typed DAG remain authoritative. B projects the graph using native APIs, with root cards parked blocked and descendants todo. The manifest is a **derived immutable authorization snapshot**, not a second task ledger. Its `cards` keys are actual native task IDs, mapped from canonical phase IDs. Use one fresh board identity per projection epoch, not a reusable human-readable slug. All tasks, links, gate definitions, policy inputs, worktree paths and branches are frozen before activation. Initial roots are explicitly activated using resume evidence; every attempt separately requires a current protected claim receipt. Native goal mode is off until H09 and the approved Responses route are qualified.

Manifest file: sibling `<board-db>.ace-sdlc.json`, protected by host UID. Receipt directory: sibling `<board-db>.ace-evidence/`, mode 0700. Filenames are SHA-256 of canonical JSON array [task ID, action] plus .json. The source snapshot uses action plus "-snapshot". Canonical digest is SHA-256 of sorted-key compact JSON, ASCII escaped, no NaN.

Manifest fields:

| Field | Contract |
| --- | --- |
| schema | `ace.hermes.sdlc.v1` |
| board | Unique protected board/epoch identity; never reused on re-projection |
| graph | `graph_digest(conn)` of exact frozen native task fields and sorted edges |
| policy, inputs | SHA-256 of authorized policy and canonical plan/input artifact bundle, including stage risk, scope, relevant G02 and explicit owner authority |
| executors | Nonempty allowlist of trusted evidence publishers |
| cards | Native task ID → phase, stage, source_sha (40-hex source baseline), route_digest, requirement_digest, stage_input_digest (64-hex), implementer profile, distinct reviewer profile required for I/V, authorized independent reviewer identities if applicable, and required gate ID → exact command argv |

The canonical adapter must select stage-specific gates and applicable review requirements; it must not omit I/V reviews, mandatory gates, or downgrade risk because a shorter manifest is syntactically valid. The guard checks the protected selected contract; it does not invent requirements or prove semantic adequacy of the canonical plan. Actual independent authorship cannot be inferred from profile names; the protected publisher must independently verify author/reviewer provenance before accepting identities.

Per-action snapshot (done, review, resume, claim): schema, manifest digest, board, task, phase, stage, action, run ID, digest of current claim, event ID for resume/claim (otherwise null), source_sha, policy, inputs, checked_sha, tree_sha. Claim additionally binds lane (ready/review) and assignee; before a new claim there is no run or claim lock yet. Source/tree must be independently resolved by the publisher against an immutable exact Git commit, not a mutable checkout path or agent summary. For changed code the trusted checked SHA may be newer than the frozen input baseline. Revoke before replacing a pending accepted source view; never reuse an old board after a material accepted predecessor changes.

Receipt repeats the snapshot identity fields and adds snapshot digest, trusted executor identity, environment, timestamp, artifact digest and verdict PASS. Done/review additionally includes exact required gate IDs with command argv, integer exit 0 and artifact digest. Done for a review-bound card includes BUILD/ARCH/SEC/PLAN PASS, exact checked SHA, independent allowed reviewer identity and artifact digest for each perspective. Resume/claim instead require explicit owner_authorized=true from the protected publisher, based on existing owner authority, current scope and actual budget reservation. No PASS may originate from worker-supplied JSON. A check exit, log or source digest supplied by an untrusted process is not proof; a trusted publisher must verify it. Local-only native card acceptance still requires these ACE gates; if an exact PR completion contract is configured, native PR acceptance at the same exact PR URL and checked head is also required. Repository-only PR binding is disallowed after seal; an exact PR may be bound before sealing or the canonical local-only contract must require hosted CI as an independently verified gate when applicable.

## 4. Transaction contracts (DbC)

| Operation | Preconditions | Postcondition / failure |
| --- | --- | --- |
| seal_board(conn, db) | Trusted host, new quiescent complete graph, exact graph digest, existing native schema, all task IDs mapped, no prior run, goal mode disabled, exact prebound worktree and branch, acyclic valid links | Atomically install persistent triggers. Unsealed managed tenant on reconnect denies. No in-place unseal or silent re-projection |
| attach(conn, db) | Trusted connection; protected board has all seal triggers, valid manifest and matching graph | Register admission UDF; missing seal/manifest, changed frozen graph or manifest digest refuses connection. Ordinary board unchanged |
| publish_evidence | Trusted executor, exact live run/claim or current resume/claim lifecycle event; verified source/artifacts; same DB and manifest | Native IMMEDIATE writer lock serializes publication with transition. Atomic protected file replacements, then commit a digest-only publication event in existing task_events; failure before commit cannot create accepted publication |
| revoke_evidence | Trusted owner, unaccepted task, exact DB, action | Revoke under native writer lock; delete current source snapshot and commit revocation event. Old receipt no longer admissible |
| done/review | Current running role and active native run/claim, all mandatory parents done, matching fresh committed publication and evidence | Guard executes before terminal UPDATE. Native transaction contains digest-only admission event, no dependent readiness before commit. No receipt, stale/failed receipt, invalid role or missing parent causes SQL abort; failed statement cannot leave a success event |
| archive/delete/unlink/edit | No authorized graph mutation after seal | Persistent triggers deny destructive operations and frozen policy/source fields, including direct native CLI/dashboard mutations; raw SQLite connection without UDF cannot perform protected transition |
| blocked/scheduled/triage/review → ready/todo or blocked reviewer resume | Fresh owner receipt tied to latest non-publication native event and exact source identity | No automatic unblock; denied operation does not move state. Native recovery from a running reviewer to its already authorized review lane remains possible without accepting the task |
| claim/retry/rework | Native CAS, parent status, authorized roles, fresh committed claim receipt | Native dispatcher selects only admitted candidates; trigger rechecks inside claim transaction; new attempt invalidates prior admission. Accepted done is immutable in this board epoch |
| cancel/replan | Owner pauses/drains and retains existing evidence | Block/stop without archive-as-success. New material plan/accepted-source change requires a new sealed projection and explicit reconciliation; no automatic deletion or resume |

Frame conditions: no changes to unrelated ordinary boards, provider routing, model billing, ACE Core or canonical OpenSpec. Admission cannot change required commands, accepted graph or policy. Rejection never changes accepted stage status. SQL triggers intentionally use the database writer lock, not post-event hook assertions. The native `kanban_task_completed` remains audit-only. Native shell hook permissive no-directive behavior is not used as authorization. Goal-mode Judge is not used for protected acceptance; it remains disabled in sealed board. H09 may later qualify bounded goal/verification/retry/learning behavior, never allowing a semantic verdict to override hard gates.

## 5. Activation, verification and evidence

The source integration is explicitly opt-in:

```bash
python test/hermes_sdlc_guard_test.py
python integrations/hermes/ace-sdlc-guard/install.py --source /path/to/disposable-pinned-hermes --check
python integrations/hermes/ace-sdlc-guard/install.py --source /path/to/disposable-pinned-hermes
/path/to/pinned-venv/bin/python test/hermes_sdlc_guard_native_probe.py /path/to/disposable-pinned-hermes
```

The installer validates the pinned checkout and exact three source blobs, checks patch applicability and refuses overwriting an existing guard. It does not configure or start a board. The native probe only executes actual native DB functions against a disposable board with synthetic evidence; it does not execute a real agent, model, provider or prove isolation. CI reuses the existing Hermes native runtime workflow and installed pinned environment, patches a separate disposable Git worktree, and runs native probe without network namespace access.

Historical local evidence (original H05 commit, before review corrections): Python 3.13.5, standard library SQLite; `python -W error::ResourceWarning test/hermes_sdlc_guard_test.py -v` returned exit 0, 15/15 tests PASS against actual SQLite with a minimal schema. Exact verified Git blobs: implementation `d780e08db240978b277e0db16d0432131302d05c`, tests `b47450ae6f0930da26fb3b82d0244b7ca5391245`. Checks include missing/forged/stale/cross-board evidence, wrong SHA/executor, failed check, self-review, archive/delete/unlink/frozen path edits, unsealed board, revocation/replay, partial publication failure and competing write lock, rollback of admission event, valid review+completion, and ordinary board compatibility. Original native patch hunk counts and exact old lines matched the pinned source; follow-up patch was regenerated from exact pinned sources. The native probe source compiled locally, but installed Hermes and Git remote DNS unavailable; actual pinned probe is NOT_RUN locally. Hosted CI must provide separate exact-head evidence. No claim of complete H05, real agent or production readiness from fixtures.

BUILD/ARCH/SEC/PLAN independent reviews are not yet attested. Agent-authored checks are implementation evidence, not independent reviews. No merge or provider call authorized.

## 6. Handoff and remaining gates

- A: reconcile schema and derived manifest with canonical H02 route/permission and AC/gate mapping, policy freshness and independent reviewer identity; assign canonical H05 phases. This code is provisional under the current explicit owner direction.
- B: use a dedicated board and existing atomic parked projection, retain exact native IDs/worktree paths/branch and freeze complete graph before root activation. Avoid opening a managed board through patched native connection between initial projection and seal; use the same trusted connection. No duplicate graph ledger. Typed code vs integration edges must be selected by the canonical contract before sealing.
- D: wire actual protected owner/executor and isolated mutable worktree/UID/backend scope; qualify no access to DB/WAL, manifests, receipts, installed policy, source outside scope, or owner credentials/socket. Bind real test execution/artifact provenance to the publisher. Use existing native Responses-only path; no goal/auxiliary enablement. Integrate exact combined-head native probe and adversarial OS-boundary cases.
- C: review native CI results and H09 bounded recovery/verification/learning, including archive/import/repair, stale claims, role scope and real E2E. Native local-only fixture does not establish exact PR branch-protection behavior, and no direct host isolation proof exists yet.

The selected mechanism is a provisional sealed-board policy on native SQLite, not a claim that upstream Hermes has a general pre-transition plugin API. It deliberately trades in-place graph mutation and automatic unblock for deterministic initial-pilot safety. The canonical plan and integrated runtime can refine this after evidence and review, without bypassing the protected state transition.

## Review correction (2026-12-05)

The seal accepts only parked roots and dependency-held descendants. Each card must bind exact route, stage requirement and stage input digests. Implementation and verification cards require an independent review lane. Completion must match the admitted implementation handoff's checked commit and tree; a new head needs rework and a fresh review handoff. This prevents a different head from satisfying the original review. Actual evidence publication and OS privilege separation remain mandatory; this does not certify worker confinement.

## Follow-up review correction — activation, recovery and drift

A native ready/review row is a dependency-ready candidate, not an authorized execution. Every new native claim (including retry and review) now requires a committed protected `claim` receipt, with current lifecycle event, lane, assignee, null run/claim, exact source and current policy/input identity. The protected publisher evaluates current route authority and budgets before issuing the receipt; this is not a new manual owner confirmation for each attempt. The native dispatcher filters unadmitted candidates before reserving lane capacity and rechecks at native claim CAS; the trigger consumes the receipt atomically. No independent scheduler or duplicate queue is introduced. Claim admission has no run ID yet; the native run is allocated in the same transaction. An admitted claim event invalidates replay even if a fixture does not append native claim events. Review claim and completion must match the admitted handoff commit/tree. Child readiness alone does not grant execution. A parked reviewer resumes the review lane; explicit owner-authorized reopen returns to the implementer. Native exact PR URL as well as head SHA must match. Reconnection compares all trigger definitions, not only names. The pre-seal board must be private and quiescent; existing connections cannot claim an unsealed managed tenant through the patched native claim API.

The extra `claim` action requires the protected publisher integration in H06/H07; B/A/D must supply it only after policy admission and resource reservation. No real publisher or worker privilege isolation is proven by this change. Native offline tests use synthetic authority and are not a production attestation. The earlier test counts above describe their historical tested blobs; current-head CI and evidence are separate.

The follow-up native probe includes lane selection without authorization, explicit review reopen, scheduling and resuming a reviewer, stale completion after retry, and reviewer-requested changes followed by a fresh implementation/review attempt. The SQLite fixture also checks the same-head foreign PR URL and wrong-head exact PR URL. These tests are submitted for hosted execution; no new local native run is claimed.
