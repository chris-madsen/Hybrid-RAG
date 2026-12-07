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

The native worker reported 5 ms for semantic manifest hashing and 27–28 ms for discovery on unchanged inputs. Those timings are nested/partial, not additive. The 292 ms observed wall time therefore cannot be attributed to file hashing alone. [The pinned native supervisor](https://github.com/DeusData/codebase-memory-mcp/blob/v0.12.1/src/mcp/index_supervisor.c#L117-L145) fingerprints each spawned process's entire executable before worker admission; [application polling](https://github.com/DeusData/codebase-memory-mcp/blob/v0.12.1/src/daemon/application.c#L59) is 10 ms. Startup fingerprint cost is a hypothesis, not measured by this run. The same build/worker check must be retained. Do not use the test fingerprint override as a performance optimization.

The surface table had 1261 rows and zero populated reference blooms. [The pinned closure planner](https://github.com/DeusData/codebase-memory-mcp/blob/v0.12.1/src/pipeline/pipeline_incremental.c#L3030-L3085) conservatively rejects new names and changes to documentation resolution scope. An upstream change needs an oracle that catches newly resolvable references, not only changed-file nodes; global semantic-edge, document and image behavior must also be preserved. Node/edge identity equality does not prove complete property/vector/query-ranking equivalence. No fallback is removed or pin changed here.

## Reproduction

Use the existing pinned native Hermes qualification environment (see `.github/workflows/ace-hermes-task-runtime.yml`), a full-history ACE checkout with the frozen source commit present, and run in a disposable unprivileged PID/network namespace:

```bash
sudo unshare --net --pid --fork --mount-proc --kill-child -- \
  runuser -u "$(id -un)" -- \
  "$PWD/.cache/hermes-probe/.venv/bin/python" -I -B \
  "$PWD/benchmarks/cbm-savings/native-refresh-profile.py" \
  "$ACE_CBM_NATIVE_PROBE_BINARY" "$PWD/.cache/hermes-probe"
```

The runtime pin, original installer, native MCP handler, source bytes and cold indexes remain unchanged. No new service, tool, provider or index. Timing samples exclude cold-oracle time. The historical JSON preserves the actual run observations separately; the strengthened probe is not yet a new PASS until run on its exact head.
