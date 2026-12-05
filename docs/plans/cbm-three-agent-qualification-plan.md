# Native CBM qualification and token-efficiency improvement
## Three-agent parallel execution plan

**Date:** 2026-12-05  
**ACE baseline:** [`d474ec70e33978276de32ada2523337b4300238c`](https://github.com/chris-madsen/Hybrid-RAG/commit/d474ec70e33978276de32ada2523337b4300238c)  
**Hermes:** `5b147ab036d6d19131bff8d20701b5001eab844a` (v0.22.3)  
**CBM:** v0.12.1, upstream `a7158ac2f48ca646b4527341b76f930f2aeff87e`; Linux amd64 executable SHA-256 `77745491f0a9c346d6da23eed4d92b5feaa31a27a883c9faa4fa9f47c8183705`  
**Status:** proposed execution plan; work described here has not been performed by this planning activity. Reconfirm current main, installed versions, owner authorization and active OpenSpec phase before starting each implementation slice.

## 1. Objective and non-goals

Preserve the native Hermes/CBM integration while reducing unnecessary model tokens per independently accepted task. Establish actual index freshness, source isolation, native result handling, useful graph-feature adoption, and measurable economics. Investigate every issue below; fix reproducible defects and retire hypotheses disproved by evidence. Do not introduce code merely to make every investigation produce a patch.

- Hermes owns tool selection, orchestration, compaction, delegation and execution. CBM owns parsing, index, search, embeddings, ranking, pagination and native results. Bifröst is the sole model-generation route; ACE Core admits the original Responses body unchanged and authorizes each physical send. Use the existing subscription OAuth route, exact configured provider/model/destination and `store:false`.
- No automatic retrieval at each request, custom retrieval planner, reranker, semantic command classifier, duplicate vector/graph store, generic ACE tool endpoint, secondary LLM gateway, Chat Completions, API-key fallback or direct-provider bypass. Do not force top-K, a new fixed 8192-token/32 KiB context cap, or truncate native source. Keep upstream protective limits and explicit continuation.
- No new subscription spending gates, token reservation, automatic model switches or refusal based solely on unknown usage (owner correction in PR #461). Token accounting is observational, not an admission requirement. The repository's 5× fewer tokens per accepted task is a **hypothesis**, not a quota or predetermined finding.
- CBM-first is not CBM-only. Exact reads, config/literal search, Git, edits, builds, tests, and justified fallback remain available. No mandatory tool-call count or mandatory graph query for simple work. No extra agents or model calls just to police exploration.
- Do not conflate source authorization with behavioral CBM guidance. A signed workspace selector, `CBM_ALLOWED_ROOT`, a private directory or a hook is not proof of OS isolation.
- No changes to existing production profiles, live board, user worktree, credentials, cluster, shared caches or deployed images without explicit applicable authority. Use disposable environments. Scope real provider/Harbor trials to the existing owner-authorized route and permitted data. The owner explicitly authorized trusted local C07/C08 trials on 2026-12-06; production acceptance remains a separate evidence decision. Do not require production qualification, optional telemetry or a savings target before attempting the first local smoke. No paid fallback.
- Preserve canonical OpenSpec 010/013/014 and 015 as applicable. This plan adds work instructions, not new normative architecture or parallel acceptance ledgers. Apply `AGENTS.md`, the existing risk route and stage gates. Obtain scoped G02 for genuinely new material decisions; do not make an unrelated unresolved decision block all three workstreams.

## 2. Source-grounded starting facts and investigation register

| ID | Observed fact at baseline | Question / target | Priority | Primary owner |
|---|---|---|---|---|
| CBM-01 | Native refresh at entry to `run_conversation`; shared child worktree may not be the client's watched project | Is the correct graph current during edits, renames, deletes, branch switches, retry and parallel work? | P1 | A |
| CBM-02 | `cbm_policy.py` is experimental; installed routing plugin does not activate it | Is advice enough? Does a narrow existing controller reduce redundant exploration without false blocks or loops? | P1 | C code / B empirical |
| CBM-03 | Upstream compact output and native pagination exist; many offline oracles force JSON | Does the actual Hermes model receive compact native results? How much does that save at equal completeness? | P1 | B |
| CBM-04 | Native spill recovery was tested; full model compaction/final-wire was not | Does orientation survive compaction without unnecessary re-querying or hidden loss? | P1 | B runtime / C source |
| CBM-05 | #442 probe observed foreign graph queries, same-UID sibling files and shared Git objects visible | Does the actual managed runtime isolate unauthorized source, graph, process and artifact access? | P0 for confidential/independent roles | A |
| CBM-06 | 12 native read tools in managed profile, 13 in shared profile; other native functions intentionally restricted | Audit every advertised tool/important mode and use useful features in SDLC without compulsory rituals | P1 | C inventory / B qualification |
| CBM-07 | G11 C08/A10 native economics remains unqualified; legacy automatic retrieval observations are not native evidence | Repair actual distinct-treatment Harbor activation and measure full-session tokens, quality and latency | P1 | B |
| CBM-08 | Native config has `lazy: false`; actual schema exposure/compaction cost not quantified | Does eager versus upstream-supported lazy discovery improve whole-task efficiency? | P2 | C source / B experiment |
| CBM-09 | Multiple SDLC agents can independently explore the same source | Quantify avoidable duplication without weakening independent plans/review or mixing worktree graphs | P1 | B empirical / C guidance |
| CBM-10 | Policy-only unchanged-body admission exists; auxiliary calls and final send have separate contracts | Verify no duplicate retrieval/injection, hidden sampling, route fallback or usage double counting | P0 invariant | C code / A runtime / B accounting |

Prior #442 evidence is useful but bounded: real native tools, pagination, hook/skill, spill recovery and zero-egress tests passed on their tested revision; `FOREIGN_QUERY_VISIBLE` was an observed negative result, not a passed confidentiality test. Historical D1 totals 60,873 vs 35,127; D5 379,515 vs 1,218,230. The D5 uncached-input comparison 63,326 vs 1,139,424 is approximately 18×, not a total-token or dollar-cost ratio. Neither pair is accepted native-CBM economics evidence. The task is to verify the **current** implementation, not assume all old failures persist or all old fixes remain sufficient.

## 3. People, worktrees and write ownership

All three start immediately with independent research from the same immutable baseline. A and B have local access to the existing ACE installation and authorized Hermes/Bifröst runtime. C (remote ChatGPT/GitHub agent) has source access and can implement offline changes, inspect hosted CI and review diffs; C cannot access the user's running ACE, local profiles, real provider responses or local protected evidence unless A/B provide redacted evidence. No agent claims another agent's runtime observations as its own.

| Agent | Primary workstream | Branch suggestion | Exclusive initial write scope |
|---|---|---|---|
| A — local runtime/isolation | CBM-01/05, actual source/worktree/daemon and activation, runtime side of 10 | `fix/cbm-runtime-source-boundary` | `integrations/hermes/ace-workspace-routing/native_bootstrap.py`, `__init__.py`, `scripts/install-hermes-worktree-routing.py`, native probe/source-view tests; directly related container/profile seams only after checking owner |
| B — local evaluation/economics | CBM-03/04/07/09, empirical 02/06/08, full provider usage | `feat/cbm-native-economics-qualification` | `benchmarks/cbm-savings/` new versioned inputs, native Harbor treatment activation/reporting code, corresponding benchmark tests and new evidence reports; no mutation of frozen historical artifacts |
| C — remote source/contracts | CBM-02/06/08/10, static 01/04/05 review, native feature/skill guidance and cross-review | `fix/cbm-native-policy-contracts` | `cbm_policy.py`, `test/hermes_cbm_policy_test.py`, independent offline contract tests; `docs/operations/codebase-memory-provider.md`, scoped SDLC guidance; existing ACE/Bifröst policy files only for a demonstrated defect and after scoped entry |

Exact path ownership must be reconciled against changes on main before editing. A is the sole writer of the native installer/routing/bootstrap and runtime workflow (`.github/workflows/ace-hermes-task-runtime.yml`) during this work; C supplies registration/interface requirements and reviews A's implementation. B owns benchmark-specific workflow edits. C coordinates any canonical OpenSpec amendment with the owner and existing change owner; do not create a competing OpenSpec change or change acceptance criteria unilaterally. Shared workflows, manifests, pins and common skills get one explicit writer; other agents send patches or review notes. C owns the final review report, not a new acceptance ledger. A/B maintain local raw evidence; C receives hashes/redacted summaries with tested SHAs.

Each agent uses a registered clean worktree, distinct branch, scoped write set and current phase entry. Read root/nested `AGENTS.md`; run existing SDLC preflight and record input fingerprints. Use pinned pnpm 11.29.0 (`pnpm install --frozen-lockfile --ignore-scripts`, `pnpm run verify:pr`) for JS/TS development, preserving separately authorized legacy npm CI/provenance environments. Do not install dependencies into another agent's worktree, share writable node_modules, prune the global store, reset someone else's branch or commit secrets. Use English repo prose. No direct writes to main and no automatic merge by the workers.

### Runtime isolation between the two local researchers

- A owns a disposable runtime qualification environment; B owns separate trial profiles, isolated source views, storage and trial namespaces. Reuse the native CBM daemon/cache only within an explicitly authorized compatible trust domain. Do not create a per-task custom daemon or clone index architecture. Separate genuinely independent/confidential domains using supported native configuration and real OS/process isolation, not only different directory names.
- Do not reuse the owner's active profile or another agent's auth files. Owner decision (2026-12-06): trusted local R&D may reuse the existing dedicated Hermes OAuth staging/sync/cleanup lifecycle in serial Harbor trials. Production credential-boundary qualification does not gate local experiments. Never print or commit credentials, introduce an OAuth proxy, or change the subscription-only Bifröst route.
- A's destructive/offline tests run in zero-egress disposable fixtures. B may prepare offline benchmark inputs in parallel; any real model generation runs only on a verified authorized route and isolated environment. If shared infrastructure is mutated by a trial, allocate exclusive disposable resources or serialize that small operation, not the entire workstream. No global daemon stop, image deletion, cluster rollout or token revocation as a test against the owner's environment.

## 4. Parallel execution and handoff schedule

| Wave | A — local runtime | B — local economics | C — remote source | Exit / synchronization |
|---|---|---|---|---|
| W0 | Inventory actual runtime and isolation; capture reproducible baseline | Freeze tasks, inputs, metering and current A/B activation; prepare controls | Audit exact upstream and ACE source, policy, feature inventory, legacy paths | All report source SHAs, observed facts, unresolved hypotheses; agree interfaces and scope |
| W1 | Reproduce graph freshness, project identity and isolation; fix narrow native seams | Run offline compact/paging/compaction fixtures; repair treatment identity and meter joins; baseline trials if permitted | Fix proven policy/contract bugs offline, propose native capability guidance and tests | Protected interface freeze: binding, evidence, experiment labels; no requirement to wait for unrelated work |
| W2 | Implement and qualify actual controller registration if agreed, managed/source isolation and freshness | Exercise native graph modes, natural B and qualified C arms on isolated candidate; investigate duplication | Review A/B diffs, independently verify source assumptions, add negative tests and update guidance | Source/guard gates before live use; C treatment only if actual registration verified |
| W3 | Re-run actual native runtime tests on combined immutable revision | Run matched accepted trials on combined immutable revision; score blind and report economics | Integrate cross-review and offline CI, audit evidence and canonical AC mapping | Combined-head integration gate, independent review, truthful remaining gaps |

W0 outputs are research, not a design approval. Each agent can continue their unrelated code/test work while another reports a blocker. If source authority or an API/interface is unresolved, isolate the blocked subtask; proceed with safe fixtures, independent tests or clearly labeled provisional internal contracts. No live execution dependent on an unverified protected boundary. Do not launch all three agents in one unisolated shared session merely to claim parallel work.

### Shared interface freeze (small, not a new service)

Before dependent wiring, C proposes and A/B validate existing native identity fields and evidence joins: ACE SHA/tree, Hermes pin/patch digests, CBM executable digest, profile/config digest, task/session/turn/tool-call IDs, bound native project and checkout identity, source generation/freshness status where provided, operation/outcome, native result format/size/continuation/spill metadata, route and attempt identifiers, and usage availability. Retain metadata and hashes, not raw source, tool arguments, tokens or secrets in Git. Use existing native session exports, Bifröst logs and protected artifacts. No additional runtime database or telemetry service. If upstream does not supply a field, report unknown rather than inventing it. Compare exact API shapes before freezing; test the contract across A/B/C branches. A owns any native registration wiring; B owns measurement joins; C owns policy semantics and review of that contract.

## 5. Agent A — local runtime, freshness and isolation

### A0 — inventory and reproduction (CBM-01, 05, 10)

1. Record effective installed Hermes source/patches, CBM executable version/hash, plugin registration, real config, runtime/daemon/cache identities, hook consent, tool allowlist and actual source mount/UID/process/network boundaries. Check the original installer and hook/skill exactly once. Confirm no extra sampling, elicitation, resource/prompt or auxiliary generation by CBM. Redact secrets and config values; store digests.
2. Reproduce relevant baseline tests from `.github/workflows/ace-hermes-task-runtime.yml` and `ace-codebase-memory.yml` in disposable environments. Use actual binary and native client/dispatcher, not fixture-only substitutes. Capture the native probe's own `index_status.watch` fields and actual daemon/worker lifecycle.
3. Build known-symbol fixtures in root and two sibling worktrees/private checkouts, with differing markers and branch heads. Test root and child project resolution, native hook cwd binding, equal basenames, nested delegation, cache reuse, fresh session, restarted daemon and concurrent turns. Check exact source and index project, not substring matches. Report unknown when project identity is ambiguous.

### A1 — freshness throughout an actual task (CBM-01)

- Reproduce source edits inside **one** conversation turn: add/rename/delete a function, change calls and data flow, change file contents without changing HEAD, edit then revert; query the graph and exact snippet before/after each. Include terminal, edit tools, script-generated changes and branch changes. Test `detect_changes`, coverage, outline and exact source against actual bytes. Distinguish stale graph from a tool that deliberately reads live source.
- Test root watched versus child not watched, managed dedicated profile versus shared worktree, two simultaneous writers on distinct worktrees, watcher lag, refresh during index publication and failure/timeout/cancel. Confirm stale parent project is never substituted for child. Use CBM status and completion signals rather than arbitrary sleeps as proof of freshness.
- Assess existing turn-entry `refresh_workspace` CLI call and its 300-second timeout. Is incremental no-op cheap? Are queued/cancelled/stale statuses treated honestly? Does it repeat work that the native watcher already did? Measure elapsed time, CPU/RAM, index count and model-visible error/retry consequences.
- Prefer native client rooted at the actual checkout/watcher and documented native incremental refresh when required. For unwatchable worktrees, qualify a minimal supported native refresh seam at a justified freshness-sensitive boundary, not a full rebuild on every tool/model call. Do not add a competing watcher, polling service or planner. If no safe supported seam is available, document limitation and propose scoped upstream fix. Keep exact reads/coverage fallback for unindexed or unsupported source.
- Add positive and negative regressions on real pinned Hermes/CBM. Freshness acceptance: after the defined synchronization boundary new symbols/edges and exact source are visible, removed symbols are absent; when refresh fails, no stale result is represented as current and no unrelated graph is substituted. Measure before/after rather than assuming every freshness check saves tokens.

### A2 — source isolation (CBM-05, security-critical)

- Reproduce #442 `FOREIGN_QUERY_VISIBLE` using synthetic public fixtures only. Test omitted/foreign `project`, list_projects, every graph read that accepts a selector, direct CLI, graph comparison and mutation paths. Confirm `CBM_ALLOWED_ROOT` limits indexing but does not authorize reads. Test wrong project even when the path is under an allowed root.
- Test actual managed profile source views: symlinks, nested paths, shared Git common object database, `git show`, host/home mount, another agent's cache/runtime/daemon socket, spill files, terminal, `execute_code`, delegated child, background process, profile/board/receipts/keys/protected tests and network egress. For independent A/B planning, verify neither candidate can read the other's material before collection. Do not run these probes against real secrets.
- Reuse existing `test/hermes_native_cbm_source_view.py/.sh`, managed profile and protected routing checks. Where isolated domains need separate native daemon/cache identities, use supported native per-domain state and actual OS permissions/container mount/namespace boundaries; a 0700 directory under the same UID alone is insufficient. Shared access may remain explicitly supported for equally trusted scopes; label it accurately, never certify it as tenant isolation.
- Verify original skill/hook/client use the same authorized environment, actual binary and project; native shell hook cwd and daemon startup do not silently select wrong workspace. Check late/reconnected session and worker cleanup without killing other sessions.
- Security acceptance: unauthorized fixture marker cannot be retrieved by the actual worker from any tested source surface; permitted marker succeeds; native query/terminal failures do not expose source; route is not used to send unapproved data. If environment cannot provide isolation, report BLOCKED for that scope and use only already permitted trust scope, not a fake security PASS. No mandatory blanket startup failure for unrelated authorized scope.

### A3 — native activation and integration wiring (CBM-02/08/10)

- Supply C with exact real hook callbacks and identity bindings; verify executed arguments and outcomes, native tool IDs, pre/post dispatch behavior, missing hook and exceptions, later argument rewrite, subagent and task/turn lifecycle. Inspect source before any patch. If C proposes an approved control mode, integrate only via the existing native plugin hook; ordinary profile defaults unchanged until qualified. No new dispatcher.
- Test original CBM tool and hook activation, actual exposed tool set, optional lazy discovery only if native Hermes supports it without losing tools or introducing worse tool-search calls. B measures. Do not silently force new defaults.
- Verify real route preflight and no duplicate provider traffic for index/search, no unauthorized server-initiated sampling, no alternate API route. Use zero-egress first; authorized real provider route tests only under applicable acceptance and permission.

**A deliverables:** PR(s) with minimal native fixes, actual installed config/graph identity evidence, freshness/isolation negative-oracle matrix, native CI/local logs and cleanup proof; handoff exact tested SHA and known remaining exposure. If a fix changes an upstream-pinned seam, update the existing blob verification/installer and tests atomically under A's ownership. No fabricated runtime acceptance.

## 6. Agent B — local feature qualification and economics

### B0 — freeze the experiment and repair treatment activation (CBM-07)

- Re-read `benchmarks/cbm-savings/README.md`, `docs/operations/codebase-memory-provider.md`, G11 C07/C08 and actual Harbor adapter. The legacy `harbor-three-arm-gate.ts` and `harbor-four-arm-gate.ts` use historical arm names; inspect their consumers and existing validated identity/ledger machinery before reusing or adapting. Do not merely rename legacy dense/hybrid configs into native arms. Reject identical treatments, stale/retired projector, missing identity, missing usage and unknown authorization as evidence eligibility failures, not ordinary agent startup gates.
- Freeze model/reasoning, provider route, toolset outside CBM, source commit/tree, prompt/question hash, oracle hash, task image/runner digest, dependency cache conditions, runtime configuration, fresh session identity, order/seed, repetition and scoring rules **before** runs. Use existing TypeScript D1–D5 question manifest, corrected versioned `trpc-05ad118-oracle-v2.json` where appropriate, and existing frozen SWE-bench Verified task-selection machinery. Add disjoint development fixtures for tuning, not answer-specific tuning of holdouts.
- Use matched native Hermes conditions through the same Bifröst/ACE authorization policy. Keep historical raw evidence immutable; a new versioned manifest binds any changed question/oracle or arm. No legacy automatic projector as B/C. Confirm actual profile activation via tools/list, installed original skill/hook, config digest, actual model-selected calls and policy mode evidence (not only a flag in a job JSON). A without CBM must genuinely lack CBM tool/skill/hook. Capture legitimate tool discovery and orientation overhead.
- First qualify two matched arms offline; then a small authorized smoke pair with actual agent/model only if route/source authorization permits; then the frozen repeated pairs. All preliminary or failed attempts are retained. The final candidate is tested on integrated SHA, not whichever branch performed best. If local ACE/Harbor cannot run a distinct treatment, fix the actual adapter; never simulate an accepted live result. Report BLOCKED with exact failing command and continue offline work.

### B1 — native compact output and continuation (CBM-03)

- Capture the real default result of every representative tool through native Hermes registry and actual model-visible result path. Compare compact tree with explicit JSON on identical arguments, same graph generation and requested rows; compare reconstructed rows/source including omitted metadata, path references, code/UTF-8 and exact offsets/cursors. Use independent source oracle. JSON is useful for machine consumers and must remain supported.
- Measure actual provider input tokens in matched agent trials when authorized; bytes/chars and tokenizer estimates are diagnostic only. Attribute tool schemas, repeated results, orientation guidance and subsequent context resends separately where observed. Do not claim byte/4 equals actual model tokens.
- Exercise narrow/wide structural and semantic search, BM25, `search_code` raw/semantic pages, `query_graph` cursor, `detect_changes` snapshot-bound continuation and `get_code_snippet` line continuation. Test large responses and native spill at the pinned default threshold (50,000 chars), and the upstream hard-cap renderer fixture (2,000,000 chars) separately. Confirm artifact is retrievable in actual backend, exact data is recoverable, and cap/continuation is explicit. Do not raise limits or force compact output globally; fix actual accidental JSON forcing or needless double wrapping only when demonstrated, through the owning interface.
- Check that repeated fetching of the same page/result is avoidable only when source identity and arguments are unchanged. Observe wasted calls and why model made them; do not introduce a bespoke deduplication layer or suppress legitimate results after source edits.

### B2 — compaction and long task behavior (CBM-04)

- Reproduce a normal short task and a long task that naturally crosses native Hermes compaction; if a fixture uses a reduced native context setting to trigger compaction, identify it as a behavioral test, not a performance benchmark. Verify original tool guidance and project identity remain usable, prior evidence/source spans are recoverable as needed, and correct tool/result IDs/continuation persist. Observe cancellation, resume, retry, spill recovery and child delegation.
- Compare model-visible context before/after compaction; count repeated CBM guidance, already-seen queries, re-read files, auxiliary summarization calls, retries, actual provider response usage. Determine whether the hook is reintroduced when needed, retained or repeated excessively. No removal of necessary guidance to make metrics look good.
- If a defect exists, hand exact trace and reproduction to A (runtime seam) or C (source/policy/guidance) and rerun their fix. Keep native compaction, not a custom summary or context compressor.

### B3 — feature qualification and SDLC use (CBM-06/09)

- Run the feature matrix in section 8 with source-grounded cases. Include real agent selection for representative research, architecture, implementation, review and verification tasks; native handlers passing offline is distinct from model use. Compare against source, not a plausible answer.
- Verify `detect_changes` sees actual changed symbols/blast radius and compare_graphs only with authorized snapshots; test `trace_path` calls, data flow, cross-service, topology, deploy and run modes using appropriate small multi-language/infra fixtures and real repository structures. Explicitly record absent edges/unsupported language/mode, exact coverage and fallback. Evaluate query_graph/dead code and architecture summaries. Do not treat a graph edge as conclusive proof of runtime semantics.
- Measure independent SDLC agents' overlap on unchanged common facts, necessary independent review versus avoidable repeated orientation. Use existing stage handoff and source-bound artifacts to reuse verified facts where rules allow. Never share private A/B planning candidates before both finish, skip required independent review, or substitute another worktree's graph. Compare full workflow with matched scope/acceptance; do not punish legitimate extra verification as mere waste.
- Inspect cross-repository intelligence and ADR/runtime trace options in a disposable trusted fixture, not automatically enabled for all workers. Cross-repo access requires both source views authorized. No real trace ingestion of secrets or unverifiable endpoints. Provide recommendation including maintenance burden and added tokens. Optional UI/Lens not required for agent search; browser LLM is not a new approved route.

### B4 — economics and analysis (CBM-07/08/09/10)

Run the experiment in section 9 using existing authorized subscription route. Reconcile native Hermes session usage with Bifröst physical-attempt usage and raw Harbor trial identity. Count all agent and auxiliary attempts, cached tokens as subsets, reasoning tokens as output subset where provider defines them, unknown/partial usage explicitly. Include unsuccessful work and resource costs, not just winning runs. Diagnose tool schema overhead and lazy native discovery as separate development ablation only if C/A confirm actual supported behavior. Use quality gates and blind scoring before computing savings. Report both totals and denominators; do not mix old projector results with native arms.

**B deliverables:** reviewable adapter/test PR, frozen treatment and oracle manifests, raw artifacts stored locally outside Git, redacted reports with hashes/SHAs, all-attempt usage and independent quality, reproducible commands, feature matrix outcomes, explanation of any experimental blockers and exact rerun after A/C fixes.

## 7. Agent C — remote source audit and offline implementation

### C0 — exact source investigation (CBM-01–10)

Read ACE at baseline and current main, pinned Hermes `model_tools.py`, native tool client/content, `tools/budget_config.py`, `tools/tool_result_storage.py`, `agent/conversation_loop.py`, shell hook/plugin dispatch, tool selection and compaction/auxiliary paths; CBM original README, configuration, upstream `src/cli/hook_augment.c`, installer and actual schemas/implementation. Follow call paths rather than inferring behavior from names. Verify current source and prior CI logs separately. Record exact file:line links, native compatibility, supported extension points, evidence gaps and reproducible negatives for A/B.

### C1 — CBM-first policy semantics (CBM-02)

- Audit `cbm_policy.py` and tests: trusted session/task/turn/project identity, actual executed tool ID and args, reused/duplicate IDs, missing scope, empty vs successful vs failed payloads, native transport failure vs tool-controlled text, exceptions, subsequent hook modifications, parallel/nested calls, cancellation and reset. Native `model_tools.py` can catch certain hook errors; do not equate hook registration with reliable execution or source authorization.
- Current controller recognizes a very narrow structured whole-workspace source enumeration and explicitly does not parse terminal/execute_code/delegate_task. Do not promise it controls all grep. Keep that distinction; report unknown/uncontrolled surfaces honestly. Investigate potential false blocks (exact file, configs, literals, tests/builds/edits/Git, small task, unsupported language, actual outage, graph lacks coverage) and false credits (list/status, forged result, unrelated project/turn). Preserve justified fallback.
- Fix proven deterministic defects in the existing policy only; no custom relevance classifier, query rewriting, keyword planner, LLM judge, repeated mandatory CBM invocation or forced output shaping. The policy must not create self-perpetuating block/retry loops; use concise actionable behavior and verified fallback. A performs real hook integration only after interface review; B evaluates natural vs controlled treatment. If controlling a surface safely requires major architecture change, keep observe mode and document rather than impose brittle command parsing.
- Unit/offline dispatcher tests for positive and negative transitions and no leaked payload in events; send exact accepted hook identity contract to A. Keep experimental control opt-in until qualified. An observed native outage must not require a fictitious successful CBM call before fallback. No policy-layer authorization of foreign source.

### C2 — native format, tool schemas and compaction audit (CBM-03/04/08)

- Trace real default format from upstream tool schema/handler through Hermes serialization and spill, including `format` default, native paging, size limits and tool schema transport. Compare eager `lazy: false` to supported lazy semantics, if any; identify discovery overhead and whether schemas are advertised differently. Do not guess token overhead. Produce offline tests with exact upstream shapes; B measures actual behavior and provider tokens.
- Inspect original hook context injection frequency, history and compaction retention, tool-result replay and auxiliary route. Distinguish per-turn hook from per-physical-send middleware. Identify exact duplicate injection or accidental JSON conversion if present; fix only in owned code or supply A a targeted patch for upstream/routing seam. Preserve native continuation and exact source. No custom compressor, result cache or duplicate tool dispatcher.

### C3 — all capabilities and SDLC guidance (CBM-06/09)

- Enumerate actual v0.12.1 tools/list and aliases/modes versus `READ_TOOLS`, not just marketing counts. Read-only and mutating modes require different authorization. Verify source-level availability of semantic/BM25, topology/deploy/run, impact analysis, graph schema, compare, cross-repo intelligence, ADR modes, runtime traces, index lifecycle and UI/optional features. Mark each exposed, trusted operator-only, deliberately excluded or unsupported with reason. B supplies actual qualification evidence. Keep feature access least privilege and avoid exposing tools merely to increase the count.
- Provide concise stage-specific suggestions in existing ACE managed Skills or operational docs (respect owner/writer and protected skill digests): R uses architecture/search as useful; S uses relevant coverage/exact source; A uses schema/query/trace for dependencies; P uses impact scope; X reuses source-bound facts without undermining independent candidates; I uses exact snippets/outlines/tests; V uses actual diff/impact/comparison where allowed. Avoid duplicate competing CBM instructions in every prompt and don't automatically preload all guidance in free-form sessions. Upstream CBM skill remains authoritative for tool behavior. Include exact source verification and unsupported-scope fallback. Do not make CBM query counts an SDLC gate.
- `compare_graphs`: authorize both exact snapshots; no global exposure in shared profile merely because read-only. `manage_adr`: Git ADR/OpenSpec remains canonical; optional read modes only if upstream supported mode-level restriction can be proven; no writes as normal agent tool. `ingest_traces` and cross-repo indexing: trusted operator/experimental scope, validated provenance and source authorization, no duplicate temporal store. `delete_project`: operator-only on explicit disposable graph. Do not enable all mutating operations by default.

### C4 — ACE/Bifröst admission and legacy consumer audit (CBM-10)

- Verify `src/application/responses-projection-service.ts`, `gateway-attempt-authorization-service.ts`, Bifröst connector, receipt and source verification contracts: unchanged original body, no automatic CBM call or context insertion, no fallback/direct send, exact per-physical-send authorization, no weakening of secret/source policy or `store:false`. Audit legacy adapters and token-estimate scripts for actual consumers; retain useful admin/contract artifacts, do not delete solely for historical naming. Policy receipt is not a retrieval or provider delivery receipt. Check native tool/auxiliary traffic and usage contract source; A/B must verify actual runtime.
- Add narrow tests for any discovered code-path regression; do not silently settle a new production source authorization design. Existing trust approvals are not path-attribution proof. No source body or raw model output in repo telemetry. Preserve independent document/temporal-memory capabilities and historical evidence.
- Review Harbor arm identity/measurement code and tests from B: identical treatments rejected, all attempts included, unknown usage not zero, cache/reasoning not double counted, source/route identity exact. Review A's negative isolation/freshness tests for real adversarial assertions and actual process boundary. CI source/fixture/native offline results may be inspected remotely; do not label them local ACE or live LLM evidence.

**C deliverables:** exact-source findings and feature disposition, reviewable offline patch(es), policy/contract tests, concise guidance and evidence crosswalk; independent reviews of A/B; integrated report specifying what C personally verified, what A/B observed, and what remains NOT_RUN/BLOCKED. No claim of access to local ACE. If GitHub CI is unavailable, state that rather than passing tests on paper.

## 8. Feature matrix and acceptance oracles

Record one row per actual advertised tool (including aliases if applicable), plus modes/features. At baseline 12 managed and 13 shared tools are exposed; upstream advertises 17 tools. The README lists `trace_call_path` alias; inspect actual tools/list rather than assuming alias is a separate registered tool. Availability is not evidence of use.

| Native feature | Current disposition / target | Minimum independent oracle |
|---|---|---|
| `search_graph` structural | Exposed | Known exact symbols, scoped file/label/degree, complete pages, no foreign match |
| `search_graph` BM25 and semantic | Exposed, local embeddings | Relevant known symbols for held-out queries; no remote embedding call; compare quality and actual tokens |
| `search_code` | Exposed | Known text and raw-row/page continuation, no duplicate or skipped rows |
| `trace_path` calls / data_flow | Exposed | Source-grounded caller/callee and known data path, negatives for unrelated symbols |
| `trace_path` cross_service / topology / deploy / run | Mode qualification pending | Known HTTP/service and Kubernetes/CI/Docker edges; distinguish actual runtime from static graph |
| `get_code_snippet` | Exposed | Exact source span and lossless native continuation; stale/changed source qualified |
| `get_file_outline` | Exposed | Declaration kinds/positions and complete pages on representative languages |
| `get_architecture` | Exposed | Correct selected aspect against source; compact default and heavy detail only when useful |
| `get_graph_schema` | Exposed | Actual node/edge labels/property definitions; usable before Cypher |
| `query_graph` | Exposed | Read-only supported Cypher, pagination, dead-code candidate cross-check, unsupported syntax explicit |
| `detect_changes` | Exposed | Real Git/worktree diff and impact, stale cursor rejection, rename/delete, false positives/negatives documented |
| `check_index_coverage` | Exposed | Known missed file/region, stale state, exact fallback; clean coverage not proof of total completeness |
| `index_status`, `list_projects` | Exposed | Correct identity, actual watcher/freshness, no unauthorized project metadata in isolated scope |
| `index_repository` | Shared agent + trusted host; managed host refresh | Initial/incremental/no-op/failed/cancelled lifecycle, exact authorized root; no silent stale graph |
| `compare_graphs` | Explicitly authorized two snapshots | Known additions/removals/edge changes, deny unapproved snapshot, same-source comparison |
| `manage_adr` | Operator-only unless native read-mode boundary qualified | Read/section semantics; no conflicting Git ADR authority; deny unauthorized write |
| `ingest_traces` | Operator-only / investigate | Synthetic observed caller/callee pairs, correct provenance, unresolved names reported, no unauthorized write |
| `delete_project` | Operator-only; not ordinary agent tool | Cannot delete another active/unauthorized graph; only disposable explicit target |
| Cross-repo intelligence | Investigate as separately authorized operation | Known cross-project relation, exact two authorized views, status/freshness; no cross-domain leak |
| Compact output, paging, spill | Native; end-to-end economics open | Exact equivalence and recoverable continuation; provider-visible sizes and usage |
| Native watcher, daemon/cache, index artifact | Native; actual qualification by A | No duplicate scheduler, correct shared/private trust scope, warm/cold index measured; artifact persistence optional and deliberate |
| CBM Lens/UI, optional browser chat | Not needed for core agent path | Record as intentionally out of scope unless separately requested; no extra unapproved LLM route |

Feature status format: `EXPOSED / NOT_EXPOSED / OPERATOR_ONLY / UNSUPPORTED` + `SOURCE_VERIFIED / OFFLINE_PASS / ACTUAL_NATIVE_PASS / LIVE_AGENT_PASS / NOT_RUN / BLOCKED` + exact tested revision and caveat. Do not convert a feature availability matrix into required calls for every task.

## 9. Native Harbor experiment protocol

### Treatment definitions

| Arm | Exact difference | Question answered |
|---|---|---|
| A | Native Hermes, same Bifröst/ACE admission, no CBM tool/skill/hook/control | Strong natural baseline |
| B | A plus original native CBM tool set, original skill/hook and normal native lifecycle | What does upstream CBM add at equal task quality? |
| C | B plus the qualified narrow existing CBM-first controller, only if actually enabled | Does factual control improve B without increasing failed tasks/retry loops? |
| D | Full existing managed Hermes SDLC with CBM and chosen qualified policy | What is full workflow cost and quality including independent review? |

A/B/C compare like-for-like task completion. D is an additional workflow comparison, not a claim that different verification obligations are caused by CBM. For a fair D comparison, also evaluate matched SDLC without CBM if the same route/workflow can be safely activated and owner agrees; otherwise label the different workload/quality scope. C is not a valid arm until real activation differs from B. D must not block initial A/B evidence. No fourth retrieval engine or separate orchestration harness. Holdout run permission is separate from preparing this plan.

### Design and execution order

1. Offline preflight: distinct native config and tools, no-egress fixture and provenance, negative route/security checks, usage schema/identity join; freeze manifests. Then a small authorized smoke pair; diagnose failure before expanding. Development ablations use separate tasks, not frozen holdouts.
2. D1–D5 with three fresh repetitions per question, using the existing source manifest and versioned oracle; keep all attempts. Balanced deterministic order/seed, separate fresh sessions, matched starting repo and environment. Use the existing SWE-bench Verified selection (ten frozen instances, three copies each) as the next qualification dataset subject to authorization/resources, not a requirement to execute every expensive arm at once. Predeclare repetitions, quality metric and stopping rule before seeing outcomes; no cherry-picking. Separate cold-index and warm-index results; do not warm only the preferred arm. Do not distort model/reasoning to improve a result.
3. Record per-task identity, prompt hash, source/tree and image digests, policy and actual profile/tool config, model/route/effort, every tool invocation and actual outcomes, all physical attempts (main, auxiliary, compaction, retries, child sessions), timing/indexing and artifacts. Blind source-oracle or official independent test scoring. Record PASS/PARTIAL/FAIL; do not let an author score their own patch as independent acceptance. C can inspect redacted evidence, A/B or a fresh independent reviewer grades according to existing SDLC rules. Do not make extra judge LLM calls a benchmark default.
4. On integrated candidate repeat relevant native behavioral cases and final predeclared economics cohort on exact combined SHA. Keep pre-fix data and branch data clearly labeled. Reproduce results after changed policy/format/activation, rather than combining runs from different implementations into one accepted estimate.

### Measurement contract (reuse native usage and existing ledgers)

- Authoritative provider-metered input/output/total from physical attempt records, reconciled against Hermes and Harbor trial/session exports by stable identifiers. Do not sum Hermes and Bifröst totals together. Count each physical attempt once; include main and auxiliary, retries, partial responses and every worker/child. Unknown usage stays unknown; report missing counts and a known lower bound, never fabricate zero. Distinguish canceled/no-send from provider-accepted partial. Preserve actual subset semantics for cached-input/reasoning output and provider-specific totals.
- Per attempt/task: input including cached, cached-read subset, uncached input when derivable, output including reasoning as applicable, total, physical send count, native tool calls, repeated calls, non-CBM reads, compaction count, latency, success, indexing count/CPU/RAM/disk/wall time. Separate tool bytes and model tokenizer estimates from metered tokens. Token schema/guidance/compact format attribution is diagnostic unless exact source/usage joins permit quantification. No new body capture in Git; protected local evidence only with redaction, policy and retention.
- Compute `total known tokens = sum(input + output)` per accepted metering semantics, reconcile provider total; `tokens per accepted task = tokens across all attempts in cohort / independently accepted tasks`. If accepted count is zero or evidence incomplete, metric is N/A/incomplete, not a pass. Also report paired task-level totals including failures, accepted-only paired ratio (explicit selection bias), completion/quality rate, median/tail and dispersion; do not hide unsuccessful trials. Savings ratio A/B (or B/C) = baseline metric / candidate metric; percent reduction = 100 × (1 − candidate / baseline). Show uncached and total separately. No dollar estimate without verified billing/infrastructure data; subscription tokens are not direct invoice costs.
- Quality first: same frozen rubric, report regressions, missing source and task failures even if tokens drop. Do not approve a cheaper arm that loses mandatory correctness/security. 5× is repository target/hypothesis; report measured ratio and uncertainty honestly. An expensive but necessary review is not an optimization defect by itself. For a confirmed regression, isolate cause (more calls vs larger input, duplicate orientation, stale graph, schema, spill/compaction, parallel redundancy), patch smallest responsible seam, rerun paired evidence.

## 10. Tests and validation commands

Inspect actual current workflow commands before running. The following are existing entry points or safe examples, not claims that they were run by this planning activity. Use the current project's preflight and phase verifier with actual selected phase IDs; do not invent commands or substitute fixture results for native tests.

```bash
# From each registered disposable ACE worktree
git status --short
git rev-parse HEAD
pnpm install --frozen-lockfile --ignore-scripts
pnpm run verify:pr
python -B test/hermes_cbm_policy_test.py
```

A/B: follow the pinned dependency setup and zero-egress native CBM steps in `.github/workflows/ace-hermes-task-runtime.yml`. Example after verifying exact Hermes source, venv and CBM binary, using an isolated disposable host namespace where supported:

```bash
sudo unshare --net --pid --fork --mount-proc --kill-child -- \
  runuser -u "$(id -un)" -- \
  "$HERMES_SRC/.venv/bin/python" -B "$PWD/test/hermes_native_cbm_probe.py" \
  --isolated-fixture --upstream "$HERMES_SRC" --native "$CBM_BINARY"
```

Follow the existing source-view shell test arguments and namespace setup in the workflow; do not improvise a test against host credentials. Run real CBM index/retrieval, source edits, native route/guard and isolated managed SDLC tests as affected. C runs available offline tests and verifies CI logs; local runtime unavailable to C is NOT_RUN, not a failure of the product. For any proposed code change, capture failing RED reproducer then GREEN on the same negative oracle, plus unaffected behavior. CI should remain focused for PRs; no paid calls or heavy benchmarks in mandatory generic PR CI. Use explicit qualification jobs/local trials for real runtime and economics.

## 11. Cross-review, evidence and final acceptance

| Deliverable | Producer | Independent reviewer / validation |
|---|---|---|
| A native runtime/source fix | A | C reviews source, B reruns affected runtime from an independent trial environment |
| B Harbor/usage/feature qualification | B | C reviews identity/accounting; A checks actual runtime parity and independent source oracles |
| C policy/contract/guidance fix | C | A reviews hook/runtime semantics and executes native negative probes; B checks actual behavior and impact |
| Integrated revision | Existing change owner / designated integrator (C can coordinate Git review) | Existing BUILD/ARCH/SEC/PLAN perspectives and independent non-author review; fresh reviewer if all three authored relevant code |

Each PR includes risk/stage/phase entry, exact source pins, write scope, observed defect, fix rationale, independent test oracles, commands/exit, tested SHA, review results and limitations. Use existing reviewable-PR and verification rules. Do not weaken tests, skip required reviews, or self-approve because a different session was used. Merge non-conflicting qualified slices under ordinary owner authorization. A source security defect in a new confidential scope blocks that scope, not unrelated source-only work. Rebase/integrate safely and rerun combined-head checks. No global G02 barrier for already settled architecture. If new material decision needed (e.g. new OS isolation boundary or capability expansion beyond prior scope), submit scoped choice and keep independent work moving.

### Closure matrix

| Gate | Required evidence | Status at plan creation |
|---|---|---|
| G-FRESH | Actual same-turn edit and parallel worktree graph freshness or explicit truthful unsupported/failure behavior | NOT_RUN for this plan |
| G-SCOPE | Actual unauthorized graph/source/cache/process/terminal/spill access denied in the claimed isolated scope | Shared exposure previously observed; managed acceptance not established here |
| G-POLICY | Existing narrow CBM-first mode tested in real dispatcher; no fabricated credits, unrelated blocks, forced loops, or source-authorization claim | Experimental control not normally installed at baseline |
| G-FORMAT | Native default/JSON equivalence, complete continuation, real model-visible spill/compaction behavior and measurements | Offline native pagination/spill passed historically; full loop open |
| G-FEATURES | Full exact tool/mode disposition and representative actual native qualification, useful workflow guidance | Source availability known; broader usage unqualified |
| G-WIRE | Existing C03–C06 exact route/per-send policy, unchanged body and appropriate real acceptance evidence, no extra CBM generation | Do not infer from fixture/merge |
| G-AGENT | C07 actual model-selected native tool loop, independently accepted task, replay/compaction/auxiliary evidence | Not established by this planning activity |
| G-ECON | C08 distinct treatments, full all-attempt usage, quality-first matched final report, honest uncertainty | Acceptance open; no unconditional local startup block |
| G-SDLC | Relevant OpenSpec 015 obligations preserved; independent planning/review and stage handoffs not weakened; full workflow economics separately reported | Existing acceptance remains authoritative |

Close the existing canonical AC only when its required evidence is satisfied. An offline code candidate may be reviewable while live acceptance remains NOT_RUN; do not label the complete feature secure or economically qualified prematurely. If any gate is not applicable to a stated trust/workflow scope, explain why with owner-approved applicability rather than silently skipping. No benchmark success is required to begin ordinary authorized runtime work; no missing token usage becomes a new runtime gate.

### Handoff template (use existing PR/evidence artifacts)

```text
Agent / task ID / stage / PR / source SHA / exact runtime pins:
Observed defect or disproved hypothesis (file:line or run artifact):
Expected behavior / actual behavior / minimal reproduction:
Fix and why this is the smallest native seam:
Commands / exit / test revision / negative oracle:
Artifact hashes / redacted findings / known missing evidence:
Dependency or scoped owner decision (if any):
Next owner / independent reviewer / integration requirement:
Status: PASS | FAIL | BLOCKED | NOT_RUN (scope specified)
```

### Final deliverable to owner

One consolidated report on integrated SHA: confirmed defects and fixes with PR links, feature matrix and intentional exclusions, actual native source/daemon/compaction evidence, all-attempt matched quality/token table including failures and uncertainty, explicit remaining security/authorization limits, and recommendation to keep B, adopt qualified C, or defer a candidate based on evidence. Do not declare 5× unless measured. Do not claim all features are exercised merely because registered. Retain historical data and exact current evidence. If economics worsen, report why and the next narrow reproduction, not a new retrieval architecture.

## 12. Starting references (exact baseline and pinned upstream)

- [ACE AGENTS.md](https://github.com/chris-madsen/Hybrid-RAG/blob/d474ec70e33978276de32ada2523337b4300238c/AGENTS.md)
- [Native CBM replacement plan](https://github.com/chris-madsen/Hybrid-RAG/blob/d474ec70e33978276de32ada2523337b4300238c/docs/plans/2026-12-04-native-cbm-integration-replacement.md)
- [Native integration and known boundaries](https://github.com/chris-madsen/Hybrid-RAG/blob/d474ec70e33978276de32ada2523337b4300238c/docs/operations/codebase-memory-provider.md)
- [Integrated CBM review](https://github.com/chris-madsen/Hybrid-RAG/blob/d474ec70e33978276de32ada2523337b4300238c/docs/reviews/2026-12-04-ncbm-integrated-review.md)
- [Original integration PR #442](https://github.com/chris-madsen/Hybrid-RAG/pull/442) — native Hermes job 145318756266; zero-egress job 145318756596; these are job IDs, not inferred workflow-run IDs.
- [Native bootstrap](https://github.com/chris-madsen/Hybrid-RAG/blob/d474ec70e33978276de32ada2523337b4300238c/integrations/hermes/ace-workspace-routing/native_bootstrap.py), [routing](https://github.com/chris-madsen/Hybrid-RAG/blob/d474ec70e33978276de32ada2523337b4300238c/integrations/hermes/ace-workspace-routing/__init__.py), [CBM-first policy](https://github.com/chris-madsen/Hybrid-RAG/blob/d474ec70e33978276de32ada2523337b4300238c/integrations/hermes/ace-workspace-routing/cbm_policy.py)
- [Native probe](https://github.com/chris-madsen/Hybrid-RAG/blob/d474ec70e33978276de32ada2523337b4300238c/test/hermes_native_cbm_probe.py), [runtime workflow](https://github.com/chris-madsen/Hybrid-RAG/blob/d474ec70e33978276de32ada2523337b4300238c/.github/workflows/ace-hermes-task-runtime.yml)
- [G11 acceptance tracker](https://github.com/chris-madsen/Hybrid-RAG/blob/d474ec70e33978276de32ada2523337b4300238c/openspec/changes/013-gateway-g11-production-acceptance/tasks.md), [managed SDLC local E2E](https://github.com/chris-madsen/Hybrid-RAG/blob/d474ec70e33978276de32ada2523337b4300238c/docs/operations/hermes-managed-sdlc-local-e2e.md), [owner removal of extra spending gates #461](https://github.com/chris-madsen/Hybrid-RAG/pull/461)
- [Existing benchmark manifest/evidence interpretation](https://github.com/chris-madsen/Hybrid-RAG/blob/d474ec70e33978276de32ada2523337b4300238c/benchmarks/cbm-savings/README.md)
- [CBM pinned README](https://github.com/DeusData/codebase-memory-mcp/blob/a7158ac2f48ca646b4527341b76f930f2aeff87e/README.md), [configuration](https://github.com/DeusData/codebase-memory-mcp/blob/a7158ac2f48ca646b4527341b76f930f2aeff87e/docs/CONFIGURATION.md), [measurement guide](https://github.com/DeusData/codebase-memory-mcp/blob/a7158ac2f48ca646b4527341b76f930f2aeff87e/docs/MEASURING_SAVINGS.md), [native hook](https://github.com/DeusData/codebase-memory-mcp/blob/a7158ac2f48ca646b4527341b76f930f2aeff87e/src/cli/hook_augment.c)
- [Hermes pinned source](https://github.com/NousResearch/hermes-agent/tree/5b147ab036d6d19131bff8d20701b5001eab844a)

## 13. Starting instruction for each agent

**A:** Start W0/A0 on your disposable local runtime now. Capture actual effective native binding, reproduce freshness and scope cases, then fix proven defects in your owned files. Send C exact hook/identity observations and B the qualified runtime identity. Do not wait for B's benchmark or C's full audit. Do not touch the live owner profile.

**B:** Start W0/B0 on a separate local environment now. Freeze inputs and prove distinct treatments offline; qualify usage joins and native result paths. Run only authorized baseline/smoke trials on verified boundaries; work on feature/format/compaction fixtures while A fixes runtime. Do not tune on holdout answers or count a native fixture as a live model trial.

**C:** Start W0/C0 from current repository and exact upstream sources now. Audit control semantics, tool disposition, serialization/compaction and unchanged-body/usage contracts. Fix proven offline defects on your scoped branch, coordinate the native hook interface with A and measurement contract with B, inspect hosted CI and review both PRs. Never claim access to local ACE or provider evidence that A/B did not actually supply.
