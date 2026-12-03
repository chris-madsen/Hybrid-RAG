# Codebase Memory: native code intelligence for ACE

**Implementation:** native engine selected in PR #316; CBM v0.12.1. ACE now invokes the pinned upstream `cli` mode as a one-shot local process for each operation. It sends JSON arguments to the CLI and parses its payload JSON; ACE does not start a tool server. Native structural integration is tested in CI; a real Hermes/Bifröst task and token savings still require independent, provider-measured acceptance.

See [current runtime ownership and readiness](current-architecture.md). CBM is the default and sole local code retrieval engine in the native cutover. The historical alternate composition is retired; the code-only path does not require external LSP.

## Architecture

- CBM is the ONLY **currently wired native** code-structure/graph engine, not a certified production provider. The adapter invokes `index_repository` with `persistence: false`. Upstream defines this flag as disabling the optional repo-local `.codebase-memory/graph.db.zst` export, **not** the normal local SQLite index. ACE never infers current-source freshness solely from that cache.
  Native operations: index_repository, get_file_outline, search_graph,
  trace_path, query_graph and detect_changes.
- CBM owns native graph, semantic and BM25 discovery (#363). ACE owns current-source verification and policy, not another search index. Evaluate absolute retrieval behavior; no competing vector-provider election is required.
- External LSP exact-symbol contracts and adapters remain; native code-only RPC does not request their evidence. Further research is deferred (#364).
- ACE owns original-source reads, source policy, SHA-256, exact byte spans,
  workspace generation/publication and model-bound context verification.

The homemade RepoMap graph/service/ranker and both ast-grep runtime
providers, the NAPI dependency and the old CLI/NAPI parity tests are
removed. The *ast-grep CLI* executable remains only as the existing
SDLC architectural linter (check:arch and test:arch-rules), not as a
code-intelligence provider. Therefore 123/125 old provider disagreement
is no longer an ACTIVE runtime constraint, not proof of CBM correctness.

## Native data path

1. ACE invokes the six allowlisted Codebase Memory operations through the pinned upstream CLI (`cli <operation>`), with a bounded child-process lifetime and a checked v0.12.1 executable. JSON arguments and payload JSON use the CLI's documented interface. ACE opens no session-based transport to CBM and exposes no CBM operation to Hermes. The CLI may coordinate with CBM's local daemon; ACE does not reverse-engineer daemon IPC.
2. Before every initial or incremental source-build, ACE waits for CBM to index the local root (with `persistence: false`, meaning no optional portable artifact export). Index failure blocks publication; no secondary parser fallback exists. Transport loss invalidates the published graph identity; ACE must reindex explicitly before serving graph hints.
3. CBM get_file_outline provides declaration names and inclusive line spans.
   ACE extracts exact UTF-8 line bytes ONLY from an independently verified
   workspace read; out-of-range native spans fail closed. Declaration-free
   files remain retrievable as bounded raw chunks, not fabricated symbols.
4. In native mode, WorkspaceSync reuses the exact observed snapshot and rebuilds changed structural candidates; CBM owns ranked retrieval. No vector SDK operations or external workers run.
5. Native
   trace_path traverses callers/callees, query_graph resolves graph nodes
   to source paths, and detect_changes examines git-based impact. All graph
   results stay candidate hints, not proof of actual source bytes.
6. ACE reopens each selected source, checks independent SHA-256 and the exact
   candidate byte slice, and enforces current worktree+publication fences.

CBM outlines are line-bound (not exact identifier-column AST spans). This
tradeoff changes retrieval chunking and must be checked on real tasks. A
missing graph edge is not evidence that no dependency exists.

## Local host install

Install pinned upstream native executable for the same account running ACE:

~~~bash
npm install --global codebase-memory-mcp@0.12.1
codebase-memory-mcp --version
# Optional export ACE_CBM_COMMAND=/absolute/path/to/CBM-executable
npm run gateway:http
~~~

The native binary is an explicitly allowed third-party package under
ACE's gateway-only audit. Codebase Memory is an internal application-controlled CLI provider; the ACE-to-CBM path has no agent-facing tool endpoint. No optional tools are registered with Hermes, and Bifröst remains the sole model-bound context delivery mechanism. The CI
installation is pinned to upstream v0.12.1 with the release archive
verified by the upstream installer.

CBM local cache and ignored paths are independent from ACE's LLM egress
filters. Review sensitive source in the local index and cache permissions.
CBM_ALLOWED_ROOT restricts CBM to the ACE root; that is not a shared-host
authorization boundary.

## Verification

~~~bash
npm ci
npm run check
npm run lint
npm run verify:pr
node --import tsx --test test/codebase-memory-cli.contracts.test.ts
ACE_TEST_REAL_CBM=true npx tsx --test \
  test/codebase-memory-graph.contracts.test.ts \
  test/codebase-memory-structural.contracts.test.ts \
  test/cbm-graph-delivery.contracts.test.ts
~~~

The dedicated workflow runs the actual native binary and exercises deterministic CLI version, payload, process-failure, cancellation and timeout contracts first. It checks reindex, symbol outline, trace/Cypher/impact,
local-code-index candidate production, and independently verified source
delivery outside native top-K.

## Required real Hermes acceptance — not yet inferred

Run the repository's existing Harbor/Hermes feedback workflow on a
trusted host with Hermes subscription credentials and the accepted Bifröst + ACE runtime, using native CBM after cutover.
After native cutover, use a nontrivial multi-file coding task with independent verifier, same
task/root SHA, Hermes version, reasoning, tools, cache/compression and
timeouts in native-vs-ACE arms. Record:

- verifier PASS/FAIL, correctness of changes, missing dependencies;
- CBM index freshness and actual graph/trace/impact invocations;
- Bifröst model-bound ACE APPLIED/NO_OP/NOT_USED with request correlation;
- provider-measured input/cached/output tokens, API calls/retries, latency
  and cost, distinguishing unknown fields from measured zero;
- per-successful-task context and model-cost comparison.

A passing CBM tool smoke is NOT a Hermes agent E2E test. Without actual
Hermes OAuth/runtime and provider-bound usage there is no measured token
saving: mark the acceptance BLOCKED, not PASS.

The Python structural and LSP-server-framework dependencies left over from the retired provider path are removed from the direct provider manifest. The ast-grep CLI is development-only; the current RepoBench-R mapping adapter uses CBM outlines and compares the working bytes to the frozen Git source before and after extraction. Do not treat old AST-based benchmark identities as interchangeable with newly mapped CBM candidates. Retirement work: [#363](https://github.com/chris-madsen/Hybrid-RAG/issues/363) (Qdrant/embedding redundancy) and [#364](https://github.com/chris-madsen/Hybrid-RAG/issues/364) (external LSP).

## Native retrieval cutover — first implementation slice

The native context provider reuses the verified source-plan pipeline with CBM's ranked candidates directly. The default and sole code runtime accepts an ACE-local workspace. Unmapped native top-K, provider outage and foreign-workspace candidates fail closed. The external language-server contract remains unchanged: line-only CBM outlines do not prove exact identifier selection columns (#364). Shared-cache and daemon cancellation, scope/ABA, absolute quality/scale and remote topology require acceptance evidence; the remote worktree helper is not supported by this path.

Execution plan: [native CBM cutover and legacy retirement](../plans/2026-11-25-native-cbm-cutover-and-legacy-retirement.md). The dated acceptance reports remain historical evidence; the merge of #366 accepted only the migration slice, not production readiness or completion of #363/#364.

### Explicit symbol lookup

The native adapter supplements semantic search for bounded, explicitly named identifiers with CBM's own read-only graph query (`n.name`), preserving the qualified-symbol-to-source verification pipeline. Explicit file mentions only disambiguate graph-returned candidates. This is not a second lexical index or external LSP. Real scale acceptance remains measured at the final assembled context; secret policy is unchanged.

## Native daemon boundary

The [pinned upstream implementation](https://github.com/DeusData/codebase-memory-mcp/tree/v0.12.1) owns the SQLite cache, detached daemon and indexing workers. ACE supervises each CLI operation, not the entire daemon. Use a dedicated service identity and a canonical cache root; do not assume a one-shot CLI process exiting shuts down detached workers. A workspace client must never issue account-wide `daemon start` or `daemon stop`. The dedicated native ACE container starts the upstream permanent daemon before executing ACE, and container teardown owns that process tree. Outside such an isolated container, use the normal upstream session-managed CLI behavior or an explicitly operator-owned permanent daemon. Closing or cancelling an ACE client only retires that client's subprocesses; it cannot stop another client's daemon. Shared-cache ownership and cancellation must be validated rather than reimplemented or presumed safe.

The isolated container E2E includes an actual upstream `daemon status` identity check, conflicting canonical-cache admission and fixture-owned daemon termination/recovery. The scenario does not kill a daemon outside its disposable fixture and does not establish cross-host, all worker-failure or shared-tenant acceptance. Run it through the dedicated workflow; its observed result, not the presence of the test, determines evidence status.

Exact source snapshots reuse the same descriptor/race verification as direct source reads. Snapshot-only hashing streams large files and bounds concurrent reads within each directory; no Git status, mtime or size shortcut authorizes reused digests. Native structural reuse is invalidated after session/publication loss. This is an implementation-level resource optimization, not a measured latency improvement or an ABA-free snapshot claim.

For the SWE-bench collector, use the original `frozen/task-manifest.json` and absolute local task paths beneath its sibling `tasks/`. The pinned Harbor adapter retains one native package name across repetitions; the collector binds each repeat to its exact local `task_id.path` and package name instead of treating the shared display name as a repeat ID. A relocated or derived runtime overlay needs an explicit frozen binding before collection; this path check alone does not attest task bytes or final-wire evidence.

Native concurrency is exercised with two linked Git worktrees sharing the same account's native coordination boundary. The distinct worktree graphs must expose their own source symbols and one workspace client closing must not stop another. This is a provider contract, not certification of automatic Hermes subagent worktree routing; see [current architecture](current-architecture.md#agent-and-workspace-isolation-boundary).
