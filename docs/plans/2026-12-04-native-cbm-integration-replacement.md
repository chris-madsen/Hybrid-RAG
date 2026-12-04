# Native CBM integration replacement — execution plan

**Date:** 2026-12-04  
**Source baseline:** main at `8bfa1a3a00f49b8e5f20e5d093d15acfeecac2f6` (merge of #435).  
**Stage:** P/X planning; T2 architecture/security change. **Status:** proposed execution plan, implementation NOT STARTED; no provider egress or release approval.  
**Owner direction:** delete the redundant code-retrieval machinery; use original Codebase Memory native tool protocol (Model Context Protocol), upstream skill and hooks with the native Hermes agent loop; add narrowly scoped CBM-first control and Gateway observation, without building another retrieval engine. The owner explicitly rejected fixed 8192 estimated token / 32 KiB context ceilings and custom semantic routing. This supersedes the earlier direction in principle; phase NCBM-00 records the exact normative exception and unresolved security details before dependent runtime edits.  
**Canonical tracking:** this is the single execution sequence for the replacement. Existing OpenSpec 010/013/014 and #363/#364 remain the authority for their still-applicable obligations, not duplicate execution queues. NCBM acceptance IDs below are proposed deltas, not a claim that existing specifications have already been amended. No product edits or actual test executions are part of this planning PR.

## 1. Objective and hard requirements

Restore upstream-native agent-driven exploration. The agent chooses the native operation and its arguments, CBM owns parsing, graph, embeddings, ranking, filtering, result rendering, continuation and indexing. Hermes owns the agent loop, execution, compaction and delegation; Bifröst owns the single provider-facing model route, transport, subscription OAuth passthrough, streaming, retries, security checks and usage. ACE retains only its independently justified responsibilities: workspace/data authorization, actual source provenance, narrow policy enforcement and evidence, plus independent document and temporal-memory capabilities.

Quality is the primary objective. Reduce *unnecessary* exploration, not the information needed for a correct answer or patch. No additional fixed context ceiling, forced top-K, bespoke keyword extractor, stop-word dictionary, semantic classifier, fusion/reranker, duplicate code catalog, homegrown graph or hidden auxiliary LLM call. Do not use a model to police or classify tool calls. No automatic CBM retrieval on each model request. No synthetic tool results or fabricated successful receipts. Keep native exact pagination and all relevant source available.

The agent may inspect source, configs, literals, unindexed data, logs and tests directly when justified. Editing, building, testing and ordinary Git operations remain functional. CBM-first is not CBM-only. Do not measure success by a mandatory number of CBM calls or absence of all grep.

### Scope boundaries

- Preserve native Responses only, Hermes subscription OAuth, exact configured provider/model/destination, explicit store:false, authenticated workspace binding and per-physical-send authorization; never add a direct model path or Chat fallback.
- Do not replace CBM with another product or add a new retrieval runtime. Preserve upstream executable/daemon ownership, one canonical cache per compatible daemon identity, and existing validated worktree/Riftri isolation.
- Preserve Vertex AI RAG and Graphiti/FalkorDB independent contracts and immutable archive; do not claim their active delivery is implemented or delete shared code blindly. Independent exact LSP research #364 remains deferred, not a reason to run a second code engine.
- Keep prior benchmark artifacts immutable. Retire obsolete executables/tests only after mapping their consumer and invariant to a surviving path. Do not revive the retired generic ACE tool server.
- Existing transport/resource safety bounds are not relevance limits; report explicit failure or native continuation. Never truncate a patch, source body or evidence silently. Review any existing provider context-window limitation separately.

## 2. Source-grounded diagnosis

Inspected main runtime and pinned upstream before planning. File:line anchors refer to the baseline above and must be refreshed before implementation.

| Current seam | Observed behavior | Target disposition |
|---|---|---|
| src/domain/retrieval.ts:26–75 | planNativeCbmSearchMode, nativeCbmSemanticStopWords, hasNativeCbmExactLocator, four-keyword limit | Delete semantic-routing logic and its behavior tests once no legitimate consumer remains. |
| src/adapters/native-cbm-context-provider.ts:256–261, 339–419, 460–587, 657–702 | fixed ranked shortlist, source rereads, separate document/history/memory branches, final snapshot fences | Remove automatic code discovery/packing; extract or retain independent source/policy and non-code consumers only where needed. |
| src/bin/ace-runtime.ts:325–392, 459–488, 511–624 | default candidateLimit 6 (1–20), structural inventory, graph/provider initialization, code-dependent projection readiness | Remove code ranking/init coupling from LLM egress; keep workspace registry and policy. |
| src/adapters/codebase-memory-graph.ts:232, 292–305, 322–456 | full native index, wrappers for graph operations, 20-row pages, 500 native-row ceiling, explicit output limits, map to local candidates | Replace agent exploration with upstream-native operations and native continuation; keep only independently used conformance/admin wrappers. |
| src/adapters/local-code-index.ts, src/adapters/codebase-memory-structural.ts | build structural candidates from CBM outlines | Retire runtime duplicate candidate inventory; distinguish independent benchmark/verification consumers from duplicate search. |
| src/adapters/codebase-memory-cli.ts | allowlist of six native CLI operations, bounded subprocess and trace | Native server/client owns discovery/execution; retain operator/admin CLI only if used. Do not make a new protocol dispatcher. |
| src/domain/context-delivery.ts, src/domain/context-assembly.ts, src/application/context-transform-service.ts | receipt suppression, progressive formatting, source bundle assembly, custom budget | Remove from native code path; retain legitimate independent non-code use only after consumer inventory. |
| src/application/responses-projection-service.ts:100–116, 197–222 | query binding, automatic retrieval, developer context injection, signed projection | Remove code injection; retain policy/signing/final-wire admission with honest receipt semantics. |
| integrations/bifrost/ace-connector/plugin/main.go:324–444, 488–554 | extracts query from native input, calls projection service, binds final attempt | Remove query extraction and code projection invocation; retain exact destination/body authorization, native forwarding and audit. |
| src/domain/responses-projection.ts, integrations/bifrost/ace-connector/responses.go | additive developer item and semantic preservation verification | Replace mandatory code insertion contract with unchanged native body admission; preserve strict checks on all original data and allowed non-code paths if independently approved. |
| typespec/context-v3.tsp and generated DTOs | required query and projection/attempt contracts | Explicitly migrate/version affected wire contracts; do not use dummy query/receipt or reinterpret old signed claims. |
| scripts/gateway-only-audit.mjs | lexical ban on retired protocol token except pinned native binary | Replace with precise behavioral boundary checks allowing only explicitly approved native CBM client integration; continue to forbid generic ACE tool endpoint, secondary LLM gateway, unapproved routes. |
| integrations/hermes/ace-workspace-routing, integrations/hermes/k3s-task-shell, scripts/install-hermes-worktree-routing.py | workspace routing and root-only task shell; recent security corrections in #436 | Preserve and qualify isolation. Do not treat root-only frozen benchmark shell as mutable child coding environment. |

Observed D5-r1 report: 11 baseline versus 18 ACE physical responses, 18 versus 23 terminal calls, 379,515 versus 1,218,230 total tokens, 63,326 versus 1,139,424 uncached prompt tokens. Both preliminary PARTIAL. The 17.99x uncached ratio is not total-token or dollar-cost ratio. Query drift and changing leading evidence are concrete source defects; exact causal share is unknown without raw per-call captures and matched reruns. The upstream 120x report is a different five-query observation, not an acceptance target. No tuning on frozen D1–D5 answers.

## 3. Upstream first: reuse, not reimplementation

- CBM v0.12.1, commit `a7158ac2f48ca646b4527341b76f930f2aeff87e`: [README and original agent loop](https://github.com/DeusData/codebase-memory-mcp/blob/v0.12.1/README.md#how-it-works), [native operations](https://github.com/DeusData/codebase-memory-mcp/blob/v0.12.1/README.md), [native Hermes augmentation](https://github.com/DeusData/codebase-memory-mcp/blob/v0.12.1/src/cli/hook_augment.c), [configuration and scope](https://github.com/DeusData/codebase-memory-mcp/blob/v0.12.1/docs/CONFIGURATION.md), [evaluation plan](https://github.com/DeusData/codebase-memory-mcp/blob/v0.12.1/docs/EVALUATION_PLAN.md), [measurement guide](https://github.com/DeusData/codebase-memory-mcp/blob/v0.12.1/docs/MEASURING_SAVINGS.md).
- Hermes pinned `5b147ab036d6d19131bff8d20701b5001eab844a`: [upstream source](https://github.com/NousResearch/hermes-agent/tree/5b147ab036d6d19131bff8d20701b5001eab844a), [hook contracts](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/website/docs/user-guide/features/hooks.md). Its native client discovers server tools, applies native include/exclude filters and invokes them; configuration supports workspaceFolder expansion but its actual session binding must be tested. The native pre_tool_call hook can block; post_tool_call observes outcomes; pre_llm_call is once per turn, not each physical model send; pre/post_api_request and post_compaction provide correlation/usage evidence.
- CBM installer supports Hermes: installs server config, skill, fail-open pre_llm_call context augmentation. The hook source at lines 1480–1543 emits project/tier guidance and tells the agent to call check_index_coverage for each relied-on file, use search_graph, trace_path, get_code_snippet and query_graph/get_architecture, and use direct reads for literal/config/non-code/verification. Reuse that behavior and its actual installed artifacts, do not paste a competing prompt or install two copies. Test installer in a disposable profile first; never overwrite a live global profile or unrelated integrations.
- Native CBM exposes compact tree output, structural/semantic/BM25 modes, native paging/offset/cursors and exact snippets. Tool schemas are the authority; do not convert every result to JSON and reassemble it into large source bundles. Respect native defaults and agent-controlled continuation. Compare actual response format through Hermes; do not force compact rendering if structured data is necessary.
- Native lifecycle: index_repository, list_projects, index_status, delete_project and coverage checks; native queries include search_graph, search_code, trace_path, query_graph, get_graph_schema, compare_graphs, get_code_snippet, get_file_outline, get_architecture and detect_changes; manage_adr and ingest_traces include mutation capability. Expose the *full relevant read/query surface* in scope, not only search_graph. Operator-managed lifecycle and mutating tools must be separately authorized; do not expose delete_project or cross-workspace graph comparison by default. Allow manage_adr read modes only if mode-level enforcement is proven; otherwise keep it operator-only. Document every discovered tool's disposition, including aliases/new tools; no silent feature omission.
- Native CBM coordination daemon can share one account/cache across projects. CBM_ALLOWED_ROOT restricts indexing paths, **not all reads/query project selectors**. It is not a tenant boundary. Native project names, cwd and tool args are not authorization. Prove exact session/project scope; if current native interfaces cannot guarantee it, use supported OS/container isolation rather than implementing a second graph or daemon. Never infer that per-session env changes reconfigure an existing daemon.

## 4. Target architecture and control boundaries

```mermaid
flowchart TD
  U[User] --> H[Hermes native agent loop]
  H --> K[Native pre-tool policy]
  K --> C[CBM native client and server]
  C --> W[Authorized Git worktree]
  C --> H
  K --> T[Native terminal and file tools]
  T --> H
  H --> B[Bifrost sole LLM gateway]
  B --> P[Existing ACE data and final-send authorization]
  P --> B
  B --> L[Configured Responses provider]
  L --> B
  B --> H
  H --> A[Redacted correlated tool evidence]
  B --> A
```

Local code tool calls are not LLM egress. Bifröst must not call CBM, choose operations, classify queries, modify tool arguments/results, or inject a mandatory code block. It sees only the provider-visible part of the transcript, not every local execution, and cannot reliably prevent a command after the model response has already reached Hermes. Use Hermes pre_tool_call to enforce before execution; use the existing final-send hook to enforce security at transmission. Gateway observes model-visible call IDs/names, results and usage, reconciles authenticated host evidence where available, and reports unknown/unattested when it cannot. No transcript ownership claim from request bytes alone.

Independent non-code context stays separately scoped. Do not retire a real document/memory consumer with the code pipeline, and do not silently reintroduce automatic code via a combined provider. Where any authorized non-code projection remains, distinguish it from the CBM-native code path and its receipts.

### CBM-first policy (small, deterministic, not a retrieval planner)

1. Native upstream skill/hook establishes expected workflow. An ordinary chat, auxiliary model call, already-known precise file read, test/build/edit/Git operation or non-code search does not have a blanket CBM prerequisite.
2. On a clearly recognized broad code discovery tool invocation, require a relevant native attempt in the same authenticated session/task/workspace and current exploration scope. The policy may reject the tool once with a concise actionable reason. It never writes a CBM query, chooses BM25/semantic, requires a token threshold, or inserts fabricated tool calls. The agent chooses the native operation.
3. Success, empty result, unsupported scope, incomplete coverage and technical failure are distinct. A qualifying attempt is not any arbitrary call (e.g. list_projects); its actual outcome and scope must be recorded. Successful CBM discovery does not grant blanket permission for unrelated repository-wide scans. New exploration scope may require another attempt; only explicit, observable scope/arguments may be used, not guessed natural-language intent.
4. Direct reads and bounded fallback are permitted for verification, literals/config/non-code, missing coverage, stale/failed retrieval, or necessary further work. Record a typed reason and avoid repeated rejection loops. On ordinary CBM outage, disclose it and allow authorized native tools under the agreed degradation policy; security denial/wrong workspace/secret risk remains fail closed.
5. Native terminal executes arbitrary shell/scripts; string matching is not a sandbox and cannot prove that all grep-like activity is observed. Start with high-confidence native tool names and structured arguments. Unknown commands are logged/unknown, not falsely certified. Do not add a shell parser or command rewrite framework. Strict adversarial anti-bypass would require a separately approved execution sandbox/capability boundary; not in this plan by default.
6. Apply policy per root and per child, not process-global counters. Hook failures must not produce phantom allow or corrupt tool results. Reuse Hermes hook decision semantics and existing local evidence/logging. No new daemon, database, event bus or policy engine by default.

### Domain/contract design and G02 decisions

Existing ownership: Workspace/Source Identity, Security/Policy, Gateway Attempt Authorization, Code Retrieval (delegated to CBM), Benchmark Evidence. No new bounded context/service. Model only meaningful immutable facts in existing domain policy/evidence seams. Proposed conceptual types (not a new wire schema): BoundScope(session, task, workspace, project, revision); NativeAttempt(call ID, operation, scope, outcome, coverage); DiscoveryDecision(ALLOW, REQUIRE_NATIVE_ATTEMPT, DENY_SECURITY, ALLOW_DEGRADED, UNKNOWN_OBSERVED). Pure decision over authenticated evidence and explicit action category; Effect owns I/O/authorization. Reuse Hermes native callbacks and transport types; no redundant state-machine framework.

Event Storming: SessionBound -> NativeToolDiscovered -> ToolCallProposed -> PolicyDecided -> ToolCompleted or ToolRejected -> OutboundAttemptAuthorized/Denied -> ProviderUsageObserved -> TaskJudged. These are logical evidence events, not a new event bus. Consistency boundary is the authenticated task/workspace/turn and call ID; do not infer a durable state from untrusted headers. Retries must not double count; cancellation/compaction/reset invalidate stale scope facts; child scope never inherits another child's access. Source changes invalidate stale evidence; exact source/range verification must not turn into a second retrieval engine.

Meyer contracts: require bound current workspace, allowed tool/project and data policy; ensure actual native result/continuation or honest failure, unchanged model request on code-only route and exact final-send binding; invariant no cross-workspace access, hidden code injection, synthetic success, extra provider call, fixed relevance cap, or secret in telemetry; frame user's worktree, unrelated profiles, independent providers, protected main and immutable reports; exceptional outcomes fail closed on security and expose technical unavailability.

G02 crosswalk: [ADR-021](../references/ADR-021-bifrost-single-gateway-ace-context-service.md) still owns single provider gateway, but its mandatory additive code projection and model-tool prohibition need scoped supersession. [ADR-006](../references/ADR-006-context-integrity.md) protects full exact source and no fixed cap; [ADR-007](../references/ADR-007-security-failure-policy.md) governs technical degradation/security denial. [OpenSpec 010](../../openspec/changes/010-gateway-only-ownership/design.md) and [013 final-wire](../../openspec/changes/013-gateway-g11-production-acceptance/specs/gateway-final-wire/spec.md) require reconciliation of insertion and signed send claims. [013 agent/economics](../../openspec/changes/013-gateway-g11-production-acceptance/specs/gateway-real-agent-and-economics/spec.md) requires actual agent and quality/cost proof. Do not alter historical evidence.

Owner agreed direction in conversation; remaining design questions are implementation-bound, not an invitation to invent alternatives: (a) exact native server/session/project isolation under shared daemon versus separately isolated service identity if native scope is insufficient; (b) mode-level authorization of mutating tools and non-code policy; (c) precise contract and rollout of authenticated unchanged-body admission, plus behavior on technical CBM outage. Phase NCBM-00 must resolve these with upstream evidence and record any material owner choice. No weakened egress gate pending resolution.

## 5. Acceptance matrix and execution DAG

All IDs below are plan-marked OPEN, not observed failures or passing results. Estimates are predicted added + deleted handwritten lines, including tests/docs/config (generated/vendor separately inventoried), not quotas. Each phase delivers a reviewable vertical behavior; split large deletion frontiers after consumer inventory. Offline preparation may overlap where safe; no live egress or production release until dependent gates pass.

| ID | Observable requirement and negative oracle | Owning phase |
|---|---|---|
| NCBM-A01 | Single native CBM exception, one provider Gateway, no generic ACE tool server; old rules reconciled without blanket exemption | 00 |
| NCBM-A02 | Actual Hermes discovers and calls pinned upstream tools, skill and hook loaded once; no fake or duplicate tool | 01 |
| NCBM-A03 | Exact root/child/project identity; foreign project, symlink, nested delegation, cache collision and wrong cwd cannot disclose | 02 |
| NCBM-A04 | All relevant native read/graph operations and native continuation work; no second ranking, fixed shortlist or cap | 03 |
| NCBM-A05 | Native before-execution CBM-first control; justified fallback, failure, independent child and non-code tools work | 04 |
| NCBM-A06 | Code-only provider request is unchanged apart from maintained transport normalization; policy and exact physical-send guard preserved; no automatic code injection | 05 |
| NCBM-A07 | Gateway and Hermes tool/usage evidence correlated, deduplicated and redacted; missing/opaque records UNKNOWN | 06 |
| NCBM-A08 | Redundant retrieval and duplicate index removed from supported runtime and obsolete interfaces/config/tests; independent providers intact | 07a–07c |
| NCBM-A09 | Real native workspace lifecycle and final-wire route, failure/cancellation/stream/compaction/delegation verified | 08 |
| NCBM-A10 | Matched A/B/C Harbor quality-first comparison, all trials and usage/cost honest; no claim based on partial answers | 09 |
| NCBM-A11 | Atomic rollout/rollback, source and architecture docs, no dead alternate route, explicit release approval | 10 |

| Phase | Blocks on | Forecast | Delivery |
|---|---|---:|---|
| NCBM-00 decision and contract | none | 400–800 | scope/ADR/OpenSpec and gate crosswalk |
| NCBM-01 native bootstrap | 00 | 700–1,200 | disposable real Hermes profile and native skill/hook |
| NCBM-02 workspace and lifecycle isolation | 01 | 900–1,200 | root, child, concurrent sessions and scope proof |
| NCBM-03 native capability parity | 02 | 600–1,000 | real operation/continuation conformance |
| NCBM-04 CBM-first policy | 02,03 | 700–1,200 | native pre/post-tool control and fallback |
| NCBM-05 Gateway admission without code injection | 00,02 | 900–1,200 | signed unchanged-body route with negative tests |
| NCBM-06 audit and benchmark attribution | 04,05 | 700–1,200 | correlated provider + native execution measurements |
| NCBM-07a retire semantic planner and ranked provider | 03,05 | 800–1,200 | delete old code query/shortlist path |
| NCBM-07b retire duplicate inventory and code assembly | 07a | 800–1,200 | consumer-safe deletion and independent provider regression |
| NCBM-07c retire old Gateway/config/CI artifacts | 06,07b | 700–1,200 | no obsolete route/configuration or false acceptance |
| NCBM-08 real integration qualification | 04,06,07c | 400–900 + real runs | actual native and provider route evidence |
| NCBM-09 A/B/C experiments | 08 | 600–1,000 + external trials | quality and economics evidence |
| NCBM-10 release/cleanup | 09 | 300–700 | deployment decision, rollback and final review |

No implementation checklist is checked at planning time. The following phase briefs are the executable sequence within this governing plan, not a second tracker. For implementation derive the applicable canonical OpenSpec deltas and hash-bound phase artifacts in NCBM-00; do not manufacture current design/spec fingerprints. All proposed tests/commands are NOT RUN.

## 6. Detailed phase briefs

### NCBM-00 — decision, source inventory, contract reconciliation (A01)

Files: AGENTS.md; existing ADR-021, ADR-006/007 and decision register; OpenSpec 010/013/014; docs/architecture/views/{system-context,runtime,security,information,quality,deployment}.md and correspondences; scripts/gateway-only-audit.mjs and test/gateway-only-audit.test.mjs. Proposed next ADR number only after checking register. Do not rewrite accepted records: record narrow supersession and changed requirement IDs; update active instructions only when approved.

Steps:
1. Refresh main, open PRs and exact pins. Read #436, #437, #423/#410. Preserve security fixes, independent LSP scope and historic evidence. #437 is interim; either extract safe receipt/telemetry changes or supersede it after reviewing diff. Do not merge a now-obsolete code projector merely because checks pass.
2. Build an actual consumer inventory of each removal candidate using git grep/reverse imports/build/test selectors and production composition, including generated DTO, Helm/Nix/installer, Harbor, independent provider and benchmark consumers. Record keep/delete/replace and reason; avoid a new duplicate tracker.
3. Establish native client/skill/hook configuration, license and version from pinned sources. Assess native workspace/project guard and hook argument/outcome availability. Record operational unknowns.
4. Write explicit G02 decision/crosswalk: allow original CBM tools only in bound native Hermes runtime; prohibit generic ACE tool server and second model path. Replace mandatory code insertion with explicit unchanged-body admission while preserving the original security obligations; define migration/rollback.
5. Amend applicable OpenSpec, architecture views and conformance/correspondences; keep current implementation and target separate. Change the audit only as an explicit reviewed policy delta with negative fixtures. No global exclusion of docs, path trees or arbitrary protocol references. Prepare hash-bound phase briefs against current design/specs per repository SDLC.
6. Acceptance: owner-approved scoped decision, no contradictory active requirements; old prohibited facade, unbound server or direct provider path fail the revised architectural checks. G02 unresolved choices block only dependent changes.

RED/GREEN: existing gateway-only audit fixture rejects an unapproved tool route; extend to permit exact approved integration, reject extra server/agent bypass and hidden projector. Run npm run test:gateway-only-audit and npm run check:gateway-only, applicable pinned OpenSpec strict validation and documentation checks. Do not claim G02 from syntax or CI.

### NCBM-01 — native Hermes + upstream CBM bootstrap (A02)

Files: scripts/install-hermes-worktree-routing.py, existing Hermes integration config, pinned Nix/Helm/deployment assets discovered in inventory, test/hermes_worktree_plugin_probe.py, test/hermes_worktree_routing_test.py. Proposed dedicated native-CBM profile qualification test, only if existing owner cannot cover it.

1. Use disposable Hermes home/profile and pinned CBM binary. Inspect upstream install output and preserve exact generated native server entry, skill and pre_llm_call hook. Use documented config/installer with explicit profile selection; never blindly run global installer against operator's home. Verify executable hash/license, no second version or untrusted download.
2. Reuse native Hermes client discovery and native tool filters. No custom RPC or tool schema reimplementation; no model-facing ACE tools. Preserve tool identifiers and arguments as upstream. Record effective loaded configuration, not just written YAML.
3. Run real native client initialize/list/call on disposable repo, inspect actual skill activation and pre_llm_call output. Assert only one owned registration/hook, user-defined entries survive reinstall/uninstall, invalid binary/profile fails visibly. No external LLM call required for this step.
4. Keep target profile inactive for ordinary model egress until 02 and 05. No simultaneous auto-injection and native retrieval treatment.

RED/GREEN: test native discovery absent/misbound at baseline; actual pinned tool list, search and hook result after change. Run owning Python probe with pinned Hermes checkout per its workflow, npm run test:affected and verify:pr. Native binary not a mock. Record command/version/digests.

### NCBM-02 — worktree and session isolation (A03)

Files: integrations/hermes/ace-workspace-routing/__init__.py, integrations/hermes/k3s-task-shell/__init__.py, installer, test/hermes_worktree_routing_test.py, test/hermes_worktree_plugin_probe.py, test/hermes-worktree-binding.contracts.test.ts, scripts/k3s-worktree-real-e2e.mjs. Reuse #436 exact-root proof and existing native delegation, not new allocator.

1. Confirm native CBM server connection, index root, project and skill/hook cwd follow authenticated current task scope. Test whether native client connections/config interpolation are per session or process-global; do not assume workspaceFolder alone isolates a child. Parent/child and sibling worktree contents may intentionally differ.
2. Verify shared daemon exact build/cache constraints and query-time scope. Test explicit foreign project name, list_projects disclosure, path escape, symlink, nested worktree, changed checkout, wrong/reused selector and unknown session. CBM_ALLOWED_ROOT alone does not satisfy this oracle. Exclude unbound administrative operations. If native scope cannot be proven, stop and use an approved supported isolation boundary (e.g. separate service identity/mount namespace), not a custom query server.
3. Preserve original editable worktree and read-only frozen benchmark mount distinctions, no remapping root to a foreign host checkout; verify k3s mount propagation and actual per-child source visibility. No unrelated process shutdown or dirty worktree cleanup.
4. Qualify actual source freshness for modify/rename/delete/untracked data, concurrent index/search and cancellation. Reuse native watcher/index_status/check_index_coverage and explicit refresh where needed. Keep independent source/hash verification at security boundary; no duplicate indexing to manufacture proof.
5. Restore/close only owned sessions; daemon continues for other live sessions. No account-wide daemon stop. Document exact known limitations, including ABA and native indexing gaps.

RED/GREEN: two siblings with deliberately different sentinel definitions; each sees only its own project and paths, foreign query denied, stale/wrong scope rejected before result disclosure. Real binary + actual native Hermes child E2E; existing k3s command npm run test:real-k3s-worktree requires operator environment. Run focused Python/TS tests first. No live model calls without separate permission.

### NCBM-03 — full useful native operation surface (A04)

Files: upstream config installed by 01, test/codebase-memory-graph.contracts.test.ts, test/codebase-memory-cli.contracts.test.ts, test/codebase-memory-structural.contracts.test.ts, new or existing native client conformance fixture; docs/operations/codebase-memory-provider.md target notes.

1. Capture actual native tool discovery schema and compare allowed read/query surface to upstream. Exercise search_graph (structural/BM25/semantic independently), search_code, trace_path (calls and appropriate other supported modes), query_graph/schema, get_code_snippet, file outline, architecture, detect_changes and authorized comparison/coverage/status operations. Use pinned source oracle and exact project. Operator-only capabilities remain documented rather than silently missing.
2. Exercise native continuation beyond first result page and a long exact function/patch exceeding the rejected previous 32 KiB ceiling; request more using upstream pagination/detail, verify exact range/bytes and complete/partial metadata. Do not impose ACE top-K, stop words, max rows or custom compact rendering.
3. Verify model-visible payload through actual Hermes client, no inflated repeated source or duplicate wrapper; native output shape preserved. Test empty, incomplete coverage, malformed result, stale index, cancellation and unavailable operation. Distinguish source fact from graph hint. No fake availability.
4. Record discovered schema/version and per-operation conformance including unsupported/mutating operations. Do not add a new reranker, semantic planner or native operation switch based on user text.

RED/GREEN: baseline automatic projector cannot perform interactive trace/paging and exact native tool calls; target real native calls prove expected known graph edges, citations and lossless pagination. Use ACE_TEST_REAL_CBM=true with maintained affected conformance files and pinned real client test from 01. Local provider success not model E2E.

### NCBM-04 — deterministic CBM-first control in Hermes (A05)

Files: existing Hermes workspace integration; proposed minimal integrations/hermes/ace-cbm-policy plugin only if native configuration cannot express required policy. Use native pre_tool_call/post_tool_call, existing Python probe/test owners, no new agent framework.

1. Start with upstream skill/hook and a passive measurement baseline. Inventory actual terminal/file tool names and structured arguments in the pinned agent. Define only high-confidence broad source-discovery categories; unknown remains explicitly unknown.
2. RED cases: broad search before native attempt; foreign/expired attempt; native list/status call pretending to be discovery; sibling attempt incorrectly reused; technical outage; config/literal/read/test/build/edit falsely blocked. Test real hook invocation and block return delivered to agent before side effect.
3. Reuse native pre_tool_call directive and post_tool_call outcome. Maintain minimal per-task scope facts from trusted local execution; no semantic query rewriting, shell parser, extra LLM, synthetic tool result or fixed call quota. Preserve native skill and original response content. A justified fallback gets typed reason; repeat violations are visible without infinite rejection loops.
4. Test parallel calls, cancellation, reset, compaction, nested delegation, false positives and adversarial shell/script cases. Do not claim arbitrary shell bypass prevention. On security uncertainty deny the unauthorized operation; ordinary technical outage follows agreed safe fallback. Keep direct edits/tests working.
5. Run native Hermes probe on actual callback contract. Compare observed successful native calls with gateway visible history in 06. Provide observe-only and controlled experiment profiles; do not leave redundant production retrieval path.

RED/GREEN: exact named cases above in existing probe or proposed policy test; native tool handler not invoked when blocked, legit commands unchanged, native outcome and fallback reason recorded. pytest/Python probe command must match pinned workflow; npm run verify:pr for changed repository assets. No false guarantee from isolated pure function tests.

### NCBM-05 — Bifröst transport and unchanged-body authorization (A06)

Files: integrations/bifrost/ace-connector/plugin/main.go, responses.go, connector.go, connector_test.go, responses_test.go and plugin tests; src/application/responses-projection-service.ts, gateway-attempt-authorization-service.ts, projection-receipt.ts, gateway-security-contract.ts; src/domain/responses-projection.ts and gateway-attempt-authorization.ts; typespec/context-v3.tsp, generated clients, src/transport/context-rpc-http.ts; test/responses-final-wire.contracts.test.ts, responses-projection-service.contracts.test.ts, responses-projection.contracts.test.ts, responses-stream.contracts.test.ts.

1. Record invariant before edits: query extraction and mandatory code transform currently live in hook. Define explicit authenticated admission for native visible request without code injection; use existing TypeSpec contract/versioning and signing primitives. Preserve exact request/attempt/provider/model/destination/data class/workspace/deadline and body digests, source policy, protected field/opaque JSON number semantics, attempt retries/replays and stream routing. A no-code admission receipt is not a fake retrieval receipt; version claims or migrate explicitly, deny incompatible versions.
2. RED: valid tool-bearing native request must be admitted unchanged without calling code retrieval; no visible user query and auxiliary calls must not trigger CBM; spy confirms zero retrieval calls. Real final-wire capture must retain tool results/reasoning/unknown fields and original order. Test security and later-mutator rejection, cross-workspace receipts, secrets, wrong route/provider/model, store:true, hidden history, replay/expiry and forged host evidence.
3. Remove nativeResponsesQuery, automatic code project call, mandatory evidence insertion and readiness coupling in target path. Retain independent approved non-code capability only if it has a legitimate separate consumer and truthful receipt. Do not use dummy query, empty projection masquerading as retrieval, bypass on outage or direct provider route.
4. Reuse Bifröst existing post-auth ingress and actual terminal send guard, native subscription passthrough; preserve native stream behavior. Prefer no fork changes; prove missing supported seam before modifying pinned Bifröst.
5. Coordinate Go/TS/generated contract deployment; no mixed-version fail-open. Capture mock HTTPS final-wire proof before any live provider route. Retire compatibility at 07c after consumers migrate.

RED/GREEN: run focused existing response/attempt contract tests, go test ./... in integrations/bifrost/ace-connector, pinned plugin build and actual mock upstream final-wire capture. npm run verify:pr. Real provider final-send/stream route qualified separately in 08. Do not equate transport normalization with byte-for-byte unchanged JSON: preserve approved semantic/lexeme fidelity and bind actual physical bytes independently.

### NCBM-06 — audit and attribution (A07)

Files: existing provider/attempt evidence sinks; scripts/collect-feedback-loop.ts, render-feedback-summary.ts, feedback-loop-preflight.ts, harbor_hermes_codex_oauth.py; test/responses-harbor-attribution.contracts.test.ts, hermes-context-evidence.contracts.test.ts, responses-final-wire.contracts.test.ts; benchmarks/cbm-savings/README.md. Reuse existing usage reporting, no observability platform.

1. Record host-native successful/failed/blocked tool calls and policy decisions with session/task/workspace/turn/call ID, native operation and outcome, scope/coverage, fallback category, duration; no raw prompts, source, full command arguments or credentials in ordinary logs. Preserve restricted raw artifacts locally only with explicit operator permission.
2. Gateway observes provider-visible tool call/output linkage, model/route, request/attempt identity, bytes, provider input/cached/output/reasoning subsets, retries and auxiliary calls. Do not mutate request or add a developer policy reminder each round.
3. Reconcile native execution facts versus visible provider history using authenticated correlation, not untrusted session strings or repeated transcript occurrences. Deduplicate by actual call/attempt identity across replays/retries; count blocked calls separately. Missing/compacted/opaque or unobserved evidence stays UNKNOWN. No mandatory invocation on every LLM request; no success claim from discovery/list/status.
4. Update C08 collector so native CBM tool/host evidence plus authorized final-wire replaces obsolete code APPLY receipt as attribution oracle for this route, only after spec migration. Old reports retain original semantics. Keep cash cost unknown where subscription/provider lacks measured cost. Include indexing cost/time and native operations, fallback reasons, actual bytes; no estimate marketed as provider tokens.
5. RED fixtures: repeated transcript tool IDs, two concurrent children, forged/expired/missing receipt, dropped event after compaction, mismatch provider call count, no CBM calls, unknown shell behavior. Verify explicit failure/unknown, never fabricated success or zero.

RED/GREEN: existing Harbor attribution and evidence tests plus focused new table cases; run npm run test:affected and verify:pr, real correlated run in 08/09. Actual audit must cover every physical send, not just successful response.

### NCBM-07a — retire semantic planner and automatic ranked code provider (A08)

Files: src/domain/retrieval.ts, src/adapters/native-cbm-context-provider.ts, src/adapters/codebase-memory-graph.ts, src/bin/ace-runtime.ts, tests/code consumers identified by 00. Delete code branches only after 03/05 vertical replacement exists. No temporary production switch that selects old engine when CBM unavailable.

1. Re-run consumer map; remove planNativeCbmSearchMode, hasNativeCbmExactLocator, nativeCbmSemanticStopWords, nativeCbmSemanticKeywordLimit, auto candidateLimit and their routing tests. Remove automatic searchRows/ranked source shortlist machinery and related private DTOs where no independent consumer. Keep native admin/query conformance or exact source checks if separately required, not a second ranker.
2. Split mixed provider into existing independently owned documentation/history/memory concerns where needed; do not move the same code planner into a new module. Delete imports, ports/config and runtime initialization branches. Preserve source/authorization contracts.
3. RED architecture oracle: instrument target code-only provider route with real native discovery; automatic CBM CLI search count must be zero, no semantic router reachable. Negative tests reject reintroduced old path. Green target route remains usable and CBM operations succeed through native client.
4. Record negative diff, removed symbols, surviving consumers and evidence. If large removal exceeds forecast, split by independent consumer while ensuring retired production path remains unreachable.

### NCBM-07b — retire duplicate structural inventory and code-context assembly (A08)

Files: src/adapters/local-code-index.ts, codebase-memory-structural.ts, src/domain/context-delivery.ts, context-assembly.ts, src/application/context-transform-service.ts and context-assembler.ts; actual imports and tests from 00. Do not delete entire shared files on name alone.

1. Trace runtime and benchmark consumers, distinguish native provider index from ACE candidate catalog, exact source reread/manifest checks, independent LSP and non-code assembly. Delete redundant code inventory/materialization, code-only receipts/dedup/packing and candidate generation paths with no owner.
2. Preserve any exact-byte security verification not supplied by upstream; verification must not rank, reindex or resynthesize graph. Native CBM result continuation stays intact. For independent benchmark mapping, retain only evidence mapping not a production duplicate index.
3. Migrate tests to actual native operation/coverage/byte parity; remove tests that enshrine retired heuristics. Protect large source and generated patches, source race and unauthorized access negative cases; verify documentation, archive and memory contracts unchanged.
4. RED architecture/test oracle: no reachable ACE code candidate inventory or model-bound automatic assembly, no duplicate index startup, exact source still available. Run focused tests and verify:pr; retain source-bound historical data.

### NCBM-07c — retire obsolete wire/config/CI surfaces (A08)

Files: old projection-only DTOs/fixtures, scripts/native-projection-evidence.ts and run-native-retrieval-holdout.ts where tied to retired delivery, Helm/Nix values, scripts/local-helm-environment.sh, runtime docs, scripts/gateway-only-audit.mjs, scripts/bifrost-single-gateway-audit.mjs, .github/workflows/ace-codebase-memory.yml and actual affected workflows. Inventory before deletion.

1. Contract legacy projection path after 05/06 migration; remove unused wire fields/generated code, old startup health requirements, candidate-limit flags, old command wrappers, duplicate installer/config and checks referring to nonexistent active behavior. Keep immutable historical schemas/reports readable if needed without executable compatibility path.
2. Update active architecture gates to prohibit custom code ranking/automatic code injection, generic ACE tool facade or second model route and prove allowed native integration. No audit suppression via blanket regex exclusions. Replace obsolete CI oracle with equivalent or stronger real native tool + isolation + final-wire proof; do not remove security tests to get green.
3. Reconcile docs, capability/readiness flags, benchmark commands, stale imports/dependencies and deployment lifecycle. Explicitly document independent Vertex/Graphiti/LSP status and limitations; do not enable them implicitly. Restore only via operator-controlled version rollback, not a runtime fallback engine.
4. RED/GREEN: build/config rejects retired flags/paths (or explicitly documents harmless migration error); assert no reachable code projector, old candidate ranking and old CLI runtime from production entrypoint. Inspect git diff and dependencies; run verify:pr, scoped dependency/architecture checks and scheduled/manual verify:full once integration stable. Report no deleted independent obligation.

### NCBM-08 — real native integration and G11 route qualification (A09)

Files: existing Hermes/k3s/CBM real-provider workflows and test/hermes-responses-agent-e2e.contracts.test.ts, test/responses-stream.contracts.test.ts, scripts/hermes-task-runtime-probe.py and hermes-sdk-route-smoke.py, scripts/k3s-worktree-real-e2e.mjs; applicable 013 tasks and evidence.

1. Build pinned exact binaries/images and profiles, verify host/k3s deployment with real native server, root and concurrent sibling/nested worktrees, actual cwd/mount/source binding, clean frozen checkout for benchmark, mutable coding worktree for edits. Exercise cold/warm startup, reindex/modify/rename/delete, outage, cancellation/restart, stale project and no cross-scope leak.
2. Run real native operation suite and actual Hermes hook/tool loop (mock upstream can prove execution ordering, not real provider). Preserve long source/patch, native paging, valid fallback, provider retries/stream and tool-result replay. Verify compaction does not invent control history; auxiliary and ordinary non-code requests do not start retrieval.
3. Establish mock HTTPS exact final-wire capture and full security tests before any permitted external egress. Under explicit applicable owner authorization, use disposable public-data C03–C05 probe on exact subscription destination; record actual provider response/stream, attempt-bound receipts and no alternate route. C06–C08 and production remain separately authorized.
4. Use actual network deny/egress probes and per-call source/cwd evidence, not merely configured deny-all. No external calls from CBM itself; prove native tools can run offline. No real credentials in logs or repo.
5. Gate: BUILD/ARCH/SEC/PLAN all evidenced, G11 route-specific outcomes honest; unknown provider/host evidence is BLOCKED/NOT RUN. Do not run costly suite on every edit.

Commands: npm run verify:pr, pinned real CBM suite, npm run test:real-k3s-worktree on qualified host, pinned Hermes workflow probes, relevant actual final-wire test. Verify exact source/runner SHA, command, status and artifacts. No claim from a mock only.

### NCBM-09 — reproducible Harbor A/B/C comparison (A10)

Use existing Harbor runner, frozen manifests, scripts/preflight/collector and upstream [measurement guide](https://github.com/DeusData/codebase-memory-mcp/blob/v0.12.1/docs/MEASURING_SAVINGS.md). Preserve original tRPC corpus `05ad118fd697c28a596690cb6b071b6d5cb6dbd5` and frozen D1–D5 questions/oracle. Prior report remains descriptive.

| Arm | Native Hermes | Upstream CBM client + skill + hooks | Additional CBM-first |
|---|---|---|---|
| A strong baseline | yes | off | observe only |
| B original upstream | yes | on | observe only |
| C controlled | yes | on | on |

All three use the same single Bifröst model route/security/telemetry, subscription model and reasoning, native general tools, permissions, compaction settings, task deadline, resources and independent verifier. The treatment's native tools/skill/hooks and C policy are the declared intentional differences. Do not cripple baseline or selectively disable tools to create a favorable result. Use identical public frozen source in separate clean worktrees/sessions; separate index state per trial and explicit cache/warmup strategy. Provider cache behavior may not be controllable: record actual usage and counterbalanced randomized order, separate cold/warm strata, no false equal-cache claim.

1. Pre-register source/task hashes, model, exact tool/prompt/config digests, seeds/order, repeat count, quality rubric and allowed egress/budget. Proposed initial three repetitions per D1–D5 per arm (45 trials); approve live budget before running. Start with disposable diagnostic D1 and D5, then freeze evaluation protocol; diagnostic results do not count as confirmatory. Include independently chosen nontrivial multi-file coding tasks, long source/patch and worktree/delegation cases; holdouts are not for tuning.
2. Verify actual corpus/index root, clean detached SHA and native coverage in every relevant trial. Independently validate answers/patches and use blinded assessor where applicable; PASS/PARTIAL/FAIL, source citations, test outcomes, timeouts, rejects and failures all retained. No partial answer counts as accepted.
3. Collect provider input (including cached), cached subset, uncached difference, output (reasoning subset), total input+output, model/auxiliary calls/retries, actual native operation counts, terminal discovery and reads, fallback/blocked reasons, wall time, indexing/CPU/storage cost and cash telemetry (unknown if unmeasured). Counts of queued operations are not successes; do not double count replayed history or subset tokens.
4. Report A vs B (native integration effect), B vs C (control effect), A vs C (end-to-end); per-task paired ratios and aggregate with uncertainty/repetitions, quality and failure denominator first. Report accepted-task economics only with acceptance and sufficient source/route evidence; unknown/partial stay diagnostic. No universal 120x or 5x promise. 5x is existing hypothesis; require no material quality regression and owner acceptance before release, not arbitrary token cuts.
5. If B outperforms C, prefer simpler upstream integration and revise/remove control through owner decision; do not add heuristics to game benchmark. If A outperforms both, inspect actual native call outcomes/cache and tool guidance; fix confirmed integration defects and run fresh independent evaluation, not freeze-label tuning.

Use existing npm run freeze:feedback-tasks / freeze:feedback-local / preflight:feedback-loop / collect:feedback-loop / report:feedback-summary with verified arguments from current runner; no claim that current two-arm collector already supports three-arm evidence before 06. Preserve raw local artifacts and redacted report with exact source/build/manifest/receipt IDs.

### NCBM-10 — rollout, rollback and final deletion proof (A11)

1. Review exact main and all related PRs, preserve #436 security/workspace corrections. Coordinate #437 supersession; do not merge stale projector changes on top. Do not resurrect old vector/graph code. Preserve #423/#364 independent obligations where applicable.
2. Operator-controlled atomic upgrade of Hermes profile, native CBM build/cache, ACE contract and Bifröst connector; verify installation, version, root/child and final send before ordinary use. Old profile backups, cache/index preservation, explicit incompatible version failure. No automatic old-engine fallback, force-push, remote branch deletion or destructive worktree cleanup.
3. Rollback is a deliberate operator action to a separately verified previous compatible whole deployment (or disable affected generation), never silent fallback to unauthorized route. Preserve user work and evidence; don't roll back unrelated security fixes.
4. Publish removed-symbol/file/LOC inventory, surviving consumer matrix, architecture and deployment diagrams, current README/runbook/readiness, exact version/CI evidence, live/benchmark limitations. Update existing acceptance trackers only where observed evidence meets criterion.
5. Owner review of quality, security and economics before release. If any gate is unknown or failed, report BLOCKED and exact next dependency, not production-ready.

## 7. Universal implementation and review rules

Every phase: refresh source and dependency state, use registered task/worktree lifecycle (npm run worktree:audit or worktree:preflight, worktree:start, worktree:status); reuse an existing branch/PR for same task. Hosted connector planning does not attest operator's local worktree. Write smallest existing owning RED case, observe specific failure, implement minimum change, GREEN, affected tests, typecheck/lint/architecture, then scoped verify:pr. Four separate BUILD/ARCH/SEC/PLAN reviews. Run full/nightly and real-provider suites outside every edit loop. Ordinary ready-for-review PR to protected main after each slice; no direct main pushes or merge without owner approval. Report exact head/check state, source identity, actual commands, exit codes, blockers and next unblocked phase.

No new framework for the plan, no new tracker or orchestration, no architecture exceptions based on a benchmark alone. Keep tests by obligation, not count. Evidence artifacts belong in existing locations. G02 design consistency, G11 real provider/agent, G12/13 applicable nightly/release and final owner review remain separate.

## 8. Planning evidence and completion limits

Source review and this plan are the deliverables; no implementation, test, live provider, or actual Hermes skill invocation occurred in this planning task. Skill invocation NOT_OBSERVED (read repository guidance); local worktree/cluster and private raw D5 traces unavailable. LOC forecasts provisional. No current production or economic status changed. The plan is intentionally not an automatic release or permission to expose private source. The existing active architecture remains until the scoped normative and implementation cutover is approved and verified.

Begin implementation at NCBM-00 when directed. Do not start by implementing a new semantic router, imposing a token cap, or wiring native tools while leaving automatic ACE code injection enabled.
