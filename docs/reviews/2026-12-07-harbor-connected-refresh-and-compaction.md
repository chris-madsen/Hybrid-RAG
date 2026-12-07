# Harbor connected refresh and native compression qualification

Owner scope: trusted functional local R&D. Production isolation is not a deliverable; preserve only functional task/worktree correctness and the accepted Bifröst Responses route. No new isolation gate.

## Connected maintenance

Integrated #574 at `2c6f4b0c255df62f8d0e959b9a4b2c9f033e99bf`. Native qualification [47820423670](https://github.com/chris-madsen/Hybrid-RAG/actions/runs/47820423670) passed. The host-only index operation uses the original connected Hermes handler without exposing index_repository to the model.

Controlled [transport profile 47821191798](https://github.com/chris-madsen/Hybrid-RAG/actions/runs/47821191798), job 146635828542, temporary head c5cf9a12f0054c50189126da60e308c4be931b0b: same daemon, cache, source snapshot aced757ddf9e2e5ebc4cdc373217ed94e9a6d601 plus two fixture files, 1314 tracked files; ten alternating measurements per interface.

| Operation | CLI median (ms) | Harbor connected median (ms) |
| --- | ---: | ---: |
| index_status | 509.47 | 12.82 |
| Unchanged incremental index | 758.00 | 344.47 |

No-op latency reduction 54.56%, 2.20x speedup. All 11 host-only refreshes actually used the connected handler, with no model exposure of index_repository; native worker logs confirmed no-op. No claim about changed-file delta speedup or model token savings.

## Compression and durable reopen

[Native probe 47821881012](https://github.com/chris-madsen/Hybrid-RAG/actions/runs/47821881012), job 146638188561, temporary head `4b856345553f44645863d751867eb2182e196664`: original Hermes 5b147ab036d6d19131bff8d20701b5001eab844a and CBM v0.12.1, real ContextCompressor, compression publication and SQLite session DB. The probe forces a rotation with a fixture summary response, verifies parent linkage, persisted summary and latest user request, graph after rotation and reopened agent. The original turn body is replaced by a synthetic test body. Both native compression publication and graph after rotation/reopen PASS. Existing root/child and read-after-edit regressions PASS. 

This is a lifecycle regression, not live model-selected compaction, provider egress, Harbor pod execution, or matched economics. Provider-native server-side compaction is not enabled by this test. Production isolation is outside current scope; cross-task source correctness is still functional work. External/untracked writes within a turn and upstream delta repair remain open.
