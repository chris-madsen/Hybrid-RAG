# Codebase Memory: native Hermes code discovery

**Current integration:** Hermes uses the native Codebase Memory v0.13.0 fork (commit e1ea64750abbcfe3bffb13ab744f140ae9017652) tool server, skill and hooks for code discovery. The Hermes agent selects the operation and arguments; Codebase Memory owns indexing, parsing, graph/semantic/BM25 discovery, ranking, pagination and native results. ACE does not run code retrieval automatically for a model request and does not inject CBM results into a Responses body.

This is a narrow upstream code-discovery exception. It does not create an ACE model-tool server, a second model gateway or an ACE-owned retrieval planner. Bifröst remains the sole model-generation route and applies the unchanged-body admission and physical-send policy described by [ADR-021](../references/ADR-021-bifrost-single-gateway-ace-context-service.md).

## Integration points

- `integrations/hermes/ace-workspace-routing/native_bootstrap.py` verifies the selected native binary and configures the authorized Hermes profile with the original CBM server and skill. The profile's exposed operations are restricted by the bootstrap configuration; administrative indexing and comparison operations require their explicitly configured capability.
- The original upstream skill and hook provide CBM-first guidance in an explicitly activated native profile. `integrations/hermes/ace-workspace-routing/cbm_policy.py` implements experimental pre/post tool policy hooks and safe outcome observation for controlled tests. The shared-host installer does not install or activate that controller. It is not a source authorization boundary or a qualified separate Harbor treatment. Do not infer enforcement from the upstream guidance or diagnostic hook tests.
- `integrations/hermes/ace-workspace-routing/__init__.py` binds the Hermes turn and supported child worktree to the configured project/workspace before routing model requests through Bifröst.
- Codebase Memory keeps ownership of its native index, daemon and worker lifecycle. A CLI process exit does not prove the detached daemon or workers stopped.

The supported model path is:

```text
Hermes chooses a native CBM operation
  -> original upstream CBM server reads the authorized project/index
  -> native result returns as a Hermes tool result
  -> Hermes continues its native Responses loop through Bifröst
  -> ACE policy-only admission preserves the original request bytes
  -> Bifröst obtains fresh authorization for each physical provider send
```

ACE's internal RPC is a local policy boundary. Its historical `project` route name and policy-only receipt must not be described as a CBM query, verified-context receipt or evidence that context was delivered. The ACE CLI/graph contract code and native-CBM provider tests do not create an agent-facing ACE tool route.

## Source and workspace boundaries

The native integration is not certified as a multi-tenant filesystem security boundary. A configured workspace, `CBM_ALLOWED_ROOT`, a signed selector, or a passing hook does not prove that symlinks, nested worktrees, shared daemon state, terminal/execute tools or another host surface cannot expose a different path. Native tool results carry source information chosen and returned by CBM; policy authorization and exact source/path attribution remain independent acceptance obligations. Do not equate an HMAC or trusted-workspace approval with verified path isolation.

CBM uses a local index/cache and may coordinate with a detached daemon. Keep a dedicated service identity and canonical cache root per compatible runtime; qualify the actual daemon, worker, workspace and child-agent lifecycle before relying on shared state. Never add a second index, vector store, embedding worker, custom parser, semantic ranker, result cap or alternative CBM transport to work around an unverified native behavior. Preserve native pagination and surface provider errors honestly.

## Using native discovery efficiently

Keep the native compact tree default and request JSON only for a consumer that requires structured data. Prefer targeted graph, semantic or lexical queries, relevant fields and native pagination; inspect exact source where necessary. A zero-result reply is not proof of absence. Use native coverage and freshness evidence before trusting the index, and exact file reads for unindexed content, configuration, literals and verification. Do not insert compulsory tool calls into every turn.

### Ordered graph freshness after tool effects

In the explicitly activated native workspace-routing integration, the turn retains the exact project returned by its existing native index refresh. Effect-capable native Hermes tools conservatively dirty that turn's graph state (including partial failures). The next graph-dependent query to that explicit project reuses the native incremental refresh and requires the same returned project. The trusted runtime now also checks clean graph reads because completed out-of-band source edits may occur between tool calls. The internal tracked-effect-only mode can reuse a known clean state, but it does not cover external writers. Diagnostics and source reads remain available; a failed refresh must not be presented as a fresh graph. This is a bounded correctness repair, not CBM-first enforcement, a filesystem monitor, an authorization gate, or an atomic snapshot against concurrent untracked writers. See the [native read-after-edit evidence](../reviews/2026-12-07-cbm-bound-read-after-edit.md).

### Warm refresh transport and tracked background work

The existing shared-workspace integration may reuse an already connected, explicitly registered original native index operation rather than launching a new CLI process. It does so only for a matching non-multiplexed local server, exact executable and repository binding, explicit owner-private cache and runtime, matching CBM environment and the same 300-second timeout. No new tool is registered; private managed profiles and unsuitable/unconnected clients retain the original CLI path. A dispatched failure is not retried through another transport. Completed exact native index operations are credited instead of duplicated. A graph result that races with a tracked tool effect is rejected.

Task-owned background processes are observed through the native Hermes ProcessRegistry. While tracked work is active, bound graph reads explicitly defer to exact source or a later retry; after completion, a single native refresh restores the graph. Completed external/untracked writes before a bound graph query are now handled by the same native manifest refresh. The standalone native Harbor arm installs the same task-scoped barrier in its launcher-provided interpreter, refreshing lazily on bound graph queries; turns without graph queries do not incur that maintenance. The disabled arm keeps the original CLI path. The read-only native tool profile is unchanged; maintenance uses the already connected original Hermes handler when the exact storage and tool binding matches, otherwise the existing native CLI before any dispatch. There is no second attempt after an ambiguous native failure. This is a declared change to the native treatment and needs new matched trial evidence; it does not establish production isolation. See the [warm refresh profile and evidence](../reviews/2026-12-07-cbm-warm-refresh-transport.md).

### External edits and release-candidate qualification

The v0.12.1 coverage result `metadata_match` compares size and mtime only, not bytes. Never use it to skip the existing turn-boundary refresh. Native path/alias selectors that may refer to the bound project receive the same dirty-state synchronization as its exact project ID; no selector rewriting. Both trusted workspace-routing and standalone Harbor request one native incremental refresh before every bound graph-dependent read, including clean reads and reads after a successful explicit index. This checks completed external edits within a turn, even if size and mtime were restored. It adds a native no-op cost for unchanged repeated reads (the controlled connected-path median was 344.47 ms on 1314 files; not an end-to-end agent latency claim). An untracked write racing the refresh or read is not an atomic source snapshot; use exact source when writing concurrently. No new watcher, index, tool or production isolation gate. Native paging continues to use upstream snapshot semantics. The v0.12.2 release candidate has content-based per-path coverage but is not a graph publication barrier. It did not improve warm refresh in the controlled comparison; keep the current stable pin. See [stable versus RC and external edits](../reviews/2026-12-07-cbm-release-candidate-refresh.md).

Use the upstream skill as guidance, not a second query planner. For managed SDLC, select only discovery operations that answer the current question:

| Stage | Useful native discovery when relevant |
| --- | --- |
| R — Research | Architecture overview and targeted structural, semantic or lexical search. |
| S — Requirements | Check relevant coverage, then verify requirements against exact source or authorized documentation. |
| A — Architecture | Schema, query and trace for relevant dependencies and static service or infrastructure relationships. |
| P — Plan | Impact scope and dependencies; validate changed or unindexed files directly. |
| X — Executable phase plans | Reuse immutable source-bound facts where authorized, without sharing independent plan candidates or private reasoning. |
| I — Implement | Exact snippets and outlines, current file reads, and relevant test locations; refresh or verify after edits. |
| V — Verify | Actual diff and tests, impact analysis and comparison of explicitly authorized snapshots. |

Do not treat this table as a mandatory call sequence or add it automatically to every prompt. The native index does not establish exact-source truth, security isolation, or completeness. Comparison requires authorization for both snapshots. Cross-repository indexing, trace ingestion, ADR mutations and project deletion are not ordinary discovery operations. Native embedded language analysis is not proof of external language-server coverage.

Hermes lazy server startup is distinct from native schema deferral through tool search. A cached schema may still be advertised with lazy startup enabled. Measure the actual tools array and additional discovery calls before changing either setting. Keep native result spill, continuation and compaction; do not add another result formatter, token cap or transcript compressor.

The experimental policy may redirect one narrowly classified broad source enumeration per bound turn. A later unqualified fallback is observable, not successful CBM discovery. Only trusted local connection state can establish an outage. Exact reads, tests, edits and nonclassified operations remain available. Do not activate the controller on a shared production profile or use its observations as source authorization. See the [Agent C source and contract review](../reviews/2026-12-05-cbm-agent-c-source-contract-review.md) for the interface and outstanding qualification.

## Documents and memory

Vertex AI RAG remains the separately authorized source for project documents. It is not currently combined with native CBM results in the Hermes flow. Graphiti/FalkorDB remains the selected temporal-memory target; Gateway-native Graphiti recall is not configured. Neither source becomes active just because its adapter or corpus is available.

## Evidence and readiness

PR #442 integrates the native bootstrap, workspace routing, upstream CBM guidance hooks and the policy-only Gateway path as an implementation candidate. Additional CBM-first control remains diagnostic-only and is not activated in the installed shared-host profile. The [integrated review](../reviews/2026-12-04-ncbm-integrated-review.md) records the tested revisions and open gates. Native tool activation and actual model-selected calls, workspace/path isolation, full Hermes continuation and compaction, final provider-wire behavior, and a distinct-treatment Harbor evaluation remain unqualified. A passing CBM contract or lifecycle probe is not a real Hermes task or provider acceptance. PR #485 implements paired native activation and removes the unconditional local OAuth startup block. C08 quality/economics acceptance is still open until actual distinct treatments and quality/usage are observed; it is not a reason to block the first owner-authorized local smoke. No fivefold savings claim is established.

Use the [current architecture](current-architecture.md) and [G11 acceptance tracker](../../openspec/changes/013-gateway-g11-production-acceptance/tasks.md) for present status. Earlier ACE-driven retrieval and additive projection records are historical; their tests and receipts do not certify this native integration.
### Native asynchronous system structure

The upstream `get_architecture(aspects=["system_structure"])` path emits an asynchronous JSON status envelope, not the ordinary compact architecture counters. A pending result is not completed discovery; follow upstream `retry_after_ms` and generation semantics only when that projection is useful. A ready envelope carries the native static projection for the bound project, which may be limited/incomplete. Attempt credit is not proof of completeness. Do not construct a second architecture projection, poll all projects automatically, or force this mode for routine code discovery. Pinned upstream: [architecture job envelope](https://github.com/DeusData/codebase-memory-mcp/blob/a7158ac2f48ca646b4527341b76f930f2aeff87e/src/mcp/architecture_jobs.c#L194-L219), [native projection](https://github.com/DeusData/codebase-memory-mcp/blob/a7158ac2f48ca646b4527341b76f930f2aeff87e/src/store/architecture_projection.c#L1835-L1845).
