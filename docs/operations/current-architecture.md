# ACE current runtime architecture and verification boundary

**Source baseline:** `main@b279090` after PR #424; the native-only cutover (#378) and Harbor runner installation history remain relevant background. Local projection evidence and the previously recorded single-task Hermes loop do not establish paired Harbor economics, provider-wire certification or 5× savings.

## Runtime composition (implemented vs certified)

```text
Hermes native Responses client
      -> Bifröst /chatgpt_passthrough/backend-api/codex/responses + Go ACE plugin
      -> authenticated loopback ACE context RPC (TypeSpec ace.context.v3; no model dispatch)
      -> ACE TypeScript/Effect application
           code       CBM v0.12.1 native index/AST/graph/semantic/BM25 discovery
                      CBM ranked candidates only
                      external LSP: independent research deferred
           documents  authorized Vertex adapter (not part of current code-only projection)
           memory     immutable archive/lifecycle code; Graphiti/FalkorDB target
                      (Gateway-native Graphiti currently NOT CONFIGURED)
      -> original source reread + SHA-256/UTF-8 span + policy/receipt checks
      -> Bifröst physical-send guard -> selected provider (NOT CERTIFIED)
```

**Codebase Memory is the only active structural/code-graph engine.** ACE invokes the pinned v0.12.1 `codebase-memory-mcp cli` operations (`index_repository`, `get_file_outline`, `search_graph`, `trace_path`, `query_graph`, `detect_changes`) as bounded one-shot child processes with JSON input and payload output. ACE opens no session-based transport to CBM and exposes no CBM commands to Hermes. Model context still travels exclusively through Bifröst. No active ast-grep parser or bespoke RepoMap ranking/graph engine remains. The ast-grep CLI remains an *SDLC architecture linter only* through `check:arch` and `test:arch-rules`. CBM also owns native semantic retrieval and SQLite FTS5/BM25. No secondary code index is composed.

**Native code retrieval is the sole code runtime.** WorkspaceSync owns source observations; ACE verifies the manifest and exact cited bytes before delivery. CLI failure, cancellation and deadlines invalidate ACE publication; the graph must be explicitly reindexed before reuse. CBM v0.12.1 can coordinate with an upstream detached daemon and supervised workers. A CLI process exiting does not prove daemon or worker exit, nor cache isolation. Use a dedicated service identity and one canonical cache root; do not share an unverified daemon/cache with unrelated runtimes. Permanent daemon startup belongs to the dedicated native ACE container (or an explicit operator-owned service), not a workspace's CLI client. The client never invokes account-wide daemon control. Shared-cache, scope/ABA, remote topology, absolute quality and scale remain acceptance obligations (#363). `persistence: false` disables the portable repo-local export, not the normal native SQLite cache.

**External LSP:** the independent adapters and FR-03/OpenSpec contract remain. The code-only RPC does not request LSP evidence and the routed facade lacks `documentSymbols`; startup is not proof of semantic validation. Further research is deferred (#364), not a gate for vector retirement.

**Source ownership:** ACE must reread current source bytes and verify source digests and ranges. CBM graph hints alone cannot establish current source facts.

**Data ownership:** Vertex AI RAG is the selected documentation search source, subject to both `ACE_ENABLE_VERTEX=true` and `ACE_CLOUD_DOCS_OPT_IN=true`. The actual native Responses projection requests only code and rejects non-code evidence; enabling the adapter does not establish combined document delivery. Graphiti/FalkorDB is the *selected target* for temporal/project memory, with existing immutable-archive/reconciliation code. **The current Gateway runtime explicitly throws if `ACE_ENABLE_GRAPHITI=true`** (`src/bin/ace-runtime.ts`, before provider initialization): the retired tool-server adapter was removed and no Gateway-native memory provider is configured. Thus Graphiti is NOT_READY, not a working full-unified provider.

## Readiness — code merged is not accepted E2E

- Native Responses with TypeSpec ace.context.v3/Go/TS contracts and offline implementation candidates for OpenSpec 013 C01–C07 are present on the inspected SHA. The canonical [C01–C08 tracker](../../openspec/changes/013-gateway-g11-production-acceptance/tasks.md) distinguishes local implementation, G02 approvals and **real final-wire/Hermes/Harbor acceptance that remains open**. C08 paired agent economics is not a completed production acceptance.
- The full-unified memory path is currently BLOCKED by the rejected `ACE_ENABLE_GRAPHITI=true` configuration; the archive/reconciliation tests do not certify active Gateway-native temporal recall.
- OpenSpec 014 AR01–AR10 describes 22 audit requirements, some implemented in merged PRs; its unchecked tracker is **not proof that all code is absent**, and merged PRs are **not proof that all acceptance criteria passed**. [AR01–AR10 tracker](../../openspec/changes/014-ace-audit-reliability-remediation/tasks.md).
- Dedicated real-CBM CI: `.github/workflows/ace-codebase-memory.yml` installs pinned CBM v0.12.1 and runs `ACE_TEST_REAL_CBM=true npx tsx --test test/codebase-memory-cli.contracts.test.ts test/codebase-memory-graph.contracts.test.ts test/codebase-memory-structural.contracts.test.ts test/cbm-graph-delivery.contracts.test.ts`. It is **not** a provider-wire or actual Hermes coding-task certificate.
- Local deterministic gates: `npm run verify:pr`, `npm run verify:full`, `npm run check:gateway-only`, `npm run check:arch`; `ACE_REAL_PROJECTION_NATIVE_CBM=true npm run test:real-projection` and the native CI scenarios are real local CBM checks, not external model egress.
- Independent benchmarks to run *separately*: upstream Agent Retrieval Bench, ContextBench, CodeGraph Bench, and Harbor with Hermes under the same frozen task/model/source budgets. Use upstream evaluators. Absolute CBM retrieval/scale acceptance is still required; no competing vector benchmark is mandated. No proven 5× reduction is claimed.
- Never enable ordinary generation without applicable C03–C05 physical-send, privacy and route certification. `PREPARED` is not a send permit. External probe approval is narrower than production approval.

## Operator navigation

- [Root README](../../README.md) — entry point and verified source boundaries.
- [CBM provider](codebase-memory-provider.md) — current native integration and tests.
- [Runtime flags/readiness](ace-configuration-and-readiness-matrix.md) — native-only configuration and readiness.
- [Testing strategy](testing-strategy.md) — deterministic vs provider vs independently scored agent tests.
- [ADR-020](../references/ADR-020-native-responses-only.md) — accepted Responses-only boundary.
- [Historical retrieval plans](../plans/README.md) — source decisions, not an alternative active queue.

## Documentation reconciliation policy

Current instructions (`README.md`, `AGENTS.md`, this runbook, operational runtime docs) must describe implemented code. Accepted ADRs are **historical decision records**: annotate a superseding implementation but do not rewrite the original decision. Historical research, old benchmark reports, dated plans and prior change descriptions must retain their source-SHA context; do not claim that their old commands work on current `main`. Reconcile acceptance checkboxes only with actual retained evidence, not a documentation cleanup.



**Dependency ownership:** CBM owns structural parsing and retrieval. The separate vector SDK, index publication mechanism and embedding/reranking workers are retired. External LSP remains available for deferred research. The RepoBench-R adapter uses CBM outlines; immutable historical benchmark identities remain distinct. See [cutover plan](../plans/2026-11-25-native-cbm-cutover-and-legacy-retirement.md).

### Agent and workspace isolation boundary

The pinned Hermes delegation implementation creates a separate child transcript/session and, by default, inherits the parent's provider endpoint. Its optional worktree isolation is not a trusted ACE routing signal. The current connector is explicitly single-workspace; a session header is correlation, not authority to select a filesystem root. For agents operating on the same authorized worktree, the CBM source graph may be shared as derived code data, but projection uses only the individual native Responses body and does not retain agent conversation/context state. Receipt identities include the workspace and session; another session's receipt cannot suppress source bytes. The local publication semaphore protects a workspace index transaction, not agent conversation history. Different worktrees require separately bound ACE runtime/workspace identity, state/cache storage and a correspondingly isolated Gateway endpoint; the present deployment does not automatically route Hermes child worktrees. Never enable automatic cross-worktree routing from a caller-asserted session or workspace header. End-to-end Hermes worktree-to-endpoint binding requires independent trusted integration evidence before enabling that topology. The supported Harbor adapter rejects a truthy `delegation.worktree_isolation` configuration before staging authentication; it does not disable ordinary same-workspace delegation or change an operator's Hermes configuration.
