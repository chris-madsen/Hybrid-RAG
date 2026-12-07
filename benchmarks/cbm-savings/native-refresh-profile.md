# Native CBM delta/full baseline and regression oracle

Retained evidence: [hosted job 47824204626](https://github.com/chris-madsen/Hybrid-RAG/actions/runs/47824204626), exact benchmark head `6be97f0078bf79e80064299463c1b12b5c518a85`, native CBM v0.12.1 and Hermes `5b147ab036d6d19131bff8d20701b5001eab844a`. The source snapshot is `aced757ddf9e2e5ebc4cdc373217ed94e9a6d601` plus two deterministic fixture files (1314 tracked files). This is host-side native indexing, not live model or Harbor E2E.

| Mutation | Median wall time (ms) | Native route |
| --- | ---: | --- |
| No change | 292.04 | Live semantic manifest no-op |
| Body edit | 890.88 | Closure repair |
| Comment edit | 881.29 | Closure repair |
| Rename | 3274.61 | Full, doc_scope_changed |
| New file | 3254.78 | Full, new_file |
| Delete file | 3269.21 | Full, image_file_deleted |

All six first-repetition warm/cold structural comparisons were equal. The temporary script merely reported comparison differences and did not fail on them; subsequent repetitions were timed but not independently compared. The retained regression fails immediately on structural divergence, checks every repetition, and adds a previously unresolved reference in an unchanged caller plus definition addition/removal. This is a stronger **test**, not an algorithm optimization. The modified fixture has an extra caller file; do not directly compare its timings against the historical fixture.

The native worker reported 5 ms for semantic manifest hashing and 27–28 ms for discovery on unchanged inputs. Those timings are nested/partial, not additive. The 292 ms observed wall time therefore cannot be attributed to file hashing alone. The pinned native index supervisor (`index_supervisor.c`, lines 117–145) fingerprints each spawned process's entire executable before worker admission; [application polling](https://github.com/DeusData/codebase-memory-mcp/blob/v0.12.1/src/daemon/application.c#L59) is 10 ms. Startup fingerprint cost is a hypothesis, not measured by this run. The same build/worker check must be retained. Do not use the test fingerprint override as a performance optimization.

The surface table had 1261 rows and zero populated reference blooms. [The pinned closure planner](https://github.com/DeusData/codebase-memory-mcp/blob/v0.12.1/src/pipeline/pipeline_incremental.c#L3030-L3085) conservatively rejects new names and changes to documentation resolution scope. An upstream change needs an oracle that catches newly resolvable references, not only changed-file nodes; global semantic-edge, document and image behavior must also be preserved. Node/edge identity equality does not prove complete property/vector/query-ranking equivalence. No fallback is removed or pin changed here.

## Reproduction

Use the pinned native CBM binary, a full-history ACE checkout with the frozen source commit present, and run in a disposable unprivileged PID/network namespace. The Python interpreter requires only the standard library:

```bash
sudo unshare --net --pid --fork --mount-proc --kill-child -- \
  runuser -u "$(id -un)" -- \
  python3 -I -B \
  "$PWD/benchmarks/cbm-savings/native-refresh-profile.py" \
  "$ACE_CBM_NATIVE_PROBE_BINARY"
```

The runtime pin and source bytes remain unchanged. The retained algorithm probe uses native CLI on both sides; the original connected-host benchmark is retained separately and its absolute timings are not directly comparable. No new service, tool, provider or index. Timing samples exclude cold-oracle time. The historical JSON preserves the actual run observations separately; the retained structural-only probe subsequently passed on its exact head.

## Newly observed structural divergence

The [connected-host run 47827497891](https://github.com/chris-madsen/Hybrid-RAG/actions/runs/47827497891) tested PR head `3062dee25f5e3fa3bcb9e826efb99e58b8d1b5d7` (1315 tracked files). It passed no-op, body edit, comment edit, rename and definition addition in repetition 0. Definition removal used native closure repair over three files and produced 18,976 nodes on both sides, but 42,283 warm edges versus 42,282 cold edges. The difference was one warm-only `SEMANTICALLY_RELATED` edge; the cold positive-reference oracle confirmed the intended call disappeared. The test failed with exit 1. This is observed graph divergence, not yet proof of its root cause or repeatability. The retained CLI oracle records exact differing edges and independently rebuilds a second cold store on any divergence, to distinguish a stable cold result from cold-build variability. It does not tolerate the mismatch. No runtime change or speedup is claimed.

## Repeated structural-only qualification (PASS)

[Run 47828739720](https://github.com/chris-madsen/Hybrid-RAG/actions/runs/47828739720) used PR head `181d979b4f71c936c4bf10578abb7e3b892bfb5b`, original portable binary digest `77745491f0a9c346d6da23eed4d92b5feaa31a27a883c9faa4fa9f47c8183705`, native CLI and 1315 tracked files. All 24 structural comparisons passed. The earlier connected-host divergence was not reproduced; the two runs use different host transports and runner conditions. No conclusion that the defect is fixed follows. Immutable run records are retained in `native-refresh-repeat-2026-12-07.json`.

## Semantic artifact correctness experiment

Source inspection identifies a stronger potential defect than edge identity churn. Native delta preseed carries only selected properties and no project-wide edges, but the semantic pass tokenizes signatures, documentation and call neighbors. In the pinned upstream `pipeline_delta.c`, the staged patch writes nodes/edges and FTS, not the graph buffer's vectors; `graph_buffer.c` full dump writes vector payloads. The native search implementation reads `node_vectors` and `token_vectors`. Structural equality alone cannot qualify this route.

The optional `--semantic-artifacts` oracle compares vector membership by stable node identity/token, and SHA-256 payloads (including token IDF), rejects orphan node vectors, requires a nonempty independent full-mode baseline, and repeats cold rebuild on divergence. A cold/cold payload mismatch must be reported, not silently treated as a successful delta. The existing structural oracle remains the default.

The experimental guard script applies a minimal source change to upstream commit `a7158ac2f48ca646b4527341b76f930f2aeff87e` with its MIT license retained: preserve the exact no-op, use the existing full fallback for a changed manifest when native semantic passes are enabled. The experiment is correctness-first and expected to regress edit latency. It is not the final incremental optimization. It does not repair previously published stores; any future runtime change would require separate index-version/migration evidence and review. Candidate verification accepts only the digest of the explicitly built research binary inside the existing disposable unprivileged no-egress fixture. The production digest and runtime remain unchanged.

### Released binary RED (observed)

[Run 47830396570, released-baseline job 146667438932](https://github.com/chris-madsen/Hybrid-RAG/actions/runs/47830396570/job/146667438932) used probe head `79cc0affb195d13cbf9bf6150a8e993c020947e4`. The independent full-mode oracle and unchanged warm index agreed exactly on 2,838 node vectors and 3,452 token vectors (membership and payloads). The next operation, changing only a function body, failed at the warm-store left join with `AssertionError: orphan node vector`. No count of orphaned vectors or cold comparison for that edit was emitted by that historical probe. The evidence is preserved in `native-semantic-artifacts-red-2026-12-07.json`.

Upstream's raw writer (`internal/cbm/sqlite_writer.c`, lines 2306–2312) defines `node_vectors.node_id` as a primary key without a foreign-key constraint to nodes. The delta purge (`src/pipeline/pipeline_delta.c`, lines 216–253) deletes changed-file nodes; the staged delta patch (lines 896–975) does not update the vector tables. A new diagnostic revision counts orphan rows, includes a project identity match and compares the remaining vectors against independent cold stores, rather than stopping before reporting them. Any orphan still fails the semantic oracle. This is a confirmed index-integrity defect even though the earlier structural-only repeat passed.

The source-candidate job of the same run uses the earlier exact probe head. Its result must be evaluated separately; the counting revision is not yet a new executed result.

### Source candidate GREEN; diagnostic review

[Run 47830396570, source-candidate job 146667438328](https://github.com/chris-madsen/Hybrid-RAG/actions/runs/47830396570/job/146667438328) at probe head `79cc0affb195d13cbf9bf6150a8e993c020947e4` compiled the conservative native source patch. All eight cases (one repetition each) passed structural and vector-payload equivalence; the unchanged case took the native no-op path, the seven mutations took the explicit full fallback. The candidate binary digest was `89e888e26f639da64ea8d68d1a5332689de601a249d3eca98fe18931137dbfbe`. No-op was 714.70 ms and edits were 3968.62–4481.55 ms. This is a correctness experiment, not a production pin or speedup; timing comparisons across different runner/build conditions are not controlled.

The released count diagnostic [run 47830998229](https://github.com/chris-madsen/Hybrid-RAG/actions/runs/47830998229) encountered a warm/cold divergence during body_edit but failed to start its second cold daemon before logging the primary mismatch. The long confirmation runtime pathname is a plausible cause, not a verified diagnosis. Short independent temporary runtime/cache paths and logging the primary RED before confirmation address this harness weakness. The original verified orphan-vector RED remains valid. No counts are inferred from the aborted diagnostic.
