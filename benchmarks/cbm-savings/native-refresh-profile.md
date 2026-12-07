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

The runtime pin and source bytes remain unchanged. The retained algorithm probe uses native CLI on both sides; the original connected-host benchmark is retained separately and its absolute timings are not directly comparable. No new service, tool, provider or index. Timing samples exclude cold-oracle time. The historical JSON preserves the actual run observations separately; the retained probe remains a failing correctness oracle until qualified on its exact head.

## Newly observed structural divergence

The [connected-host run 47827497891](https://github.com/chris-madsen/Hybrid-RAG/actions/runs/47827497891) tested PR head `3062dee25f5e3fa3bcb9e826efb99e58b8d1b5d7` (1315 tracked files). It passed no-op, body edit, comment edit, rename and definition addition in repetition 0. Definition removal used native closure repair over three files and produced 18,976 nodes on both sides, but 42,283 warm edges versus 42,282 cold edges. The difference was one warm-only `SEMANTICALLY_RELATED` edge; the cold positive-reference oracle confirmed the intended call disappeared. The test failed with exit 1. This is observed graph divergence, not yet proof of its root cause or repeatability. The retained CLI oracle records exact differing edges and independently rebuilds a second cold store on any divergence, to distinguish a stable cold result from cold-build variability. It does not tolerate the mismatch. No runtime change or speedup is claimed.
