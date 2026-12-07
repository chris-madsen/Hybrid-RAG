# Native CBM warm refresh: transport and background-work qualification

Date: 2026-12-07. Owner priority: warm refresh latency, not initial indexing. Source snapshot `aced757ddf9e2e5ebc4cdc373217ed94e9a6d601`; pinned original CBM v0.12.1 / `a7158ac2f48ca646b4527341b76f930f2aeff87e` and Hermes `5b147ab036d6d19131bff8d20701b5001eab844a`. No provider egress.

## Same-daemon transport profile

[Run 47796052643](https://github.com/chris-madsen/Hybrid-RAG/actions/runs/47796052643), job 146549948842, exact temporary head `e1e44711201f98894087a45a065e9d2e2263005a`. 1314 tracked files (ACE snapshot plus synthetic symbol and caller), same runner, same live CBM daemon/cache/runtime, ten alternating-order measurements per interface and operation. Both interfaces are original native surfaces; no custom transport. Every no-op was checked against native worker route logs, and the fixture symbol remained present.

| Operation | CLI median (ms) | Already connected Hermes registry median (ms) |
| --- | ---: | ---: |
| index_status | 510.34 | 13.23 |
| index_repository, unchanged manifest | 761.35 | 349.08 |

No-op wall-time reduction 412.27 ms (54.15%, 2.18x). This isolates an interface-level advantage, not all daemon/worker subphase costs. CLI process lifecycle is implicated by the status comparison; the remaining worker wall time is not completely attributed. No claim of production latency or token reduction. Earlier [warm phase profile](https://github.com/chris-madsen/Hybrid-RAG/actions/runs/47785139341) demonstrated real native closure repair for body/comment edits and conservative full rebuild for rename/new/delete. [Worker sweep](https://github.com/chris-madsen/Hybrid-RAG/actions/runs/47785634926) did not establish a causal explicit-worker-setting benefit over auto. Do not remove upstream fallback or semantic work for speed.

## Bound changes

- #563: use pinned native [ProcessRegistry.has_active_processes](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/tools/process_registry.py#L2435-L2453) by raw task owner. Retain dirty during observed tracked work and after completion until a successful native refresh. No separate process monitor or polling service.
- #564: reuse the existing original [registry dispatch](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/tools/registry.py#L946-L977), actual connected server registration and [scope resolution](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/tools/mcp_tool_scope.py#L51-L65). The native handler retains transport, serialization, timeout and reconnect ownership. No new exposure or discovery. Exact local command, root, storage and environment binding plus original registered index tool required; private/multiplexed profiles retain CLI. No fallback after an attempted ambiguous/failed native refresh.

## Actual qualification

| Evidence | Source tested | Result |
| --- | --- | --- |
| [47795938074](https://github.com/chris-madsen/Hybrid-RAG/actions/runs/47795938074) | #563 `fb059a112b0ed2612c957c9d4cfc2858712ed460`; temporary head `64e78e0bac6abe0df4949912292a0c9d39f79ac6` | native_tracked_background_freshness PASS |
| [47796942920](https://github.com/chris-madsen/Hybrid-RAG/actions/runs/47796942920) | #564 `49753588aae3590635e942b2d01f647b789a9795`; temporary head `3098c95684ad060feacd668c1e39486af7743599` | native_connected_refresh_reuse PASS; prior native freshness/reuse/background tests PASS |

Three actual native worktrees, original Hermes/CBM, no model. Each root/child uses the connected route for turn-boundary, ordered edit and completed tracked background refresh; explicit successful index is not duplicated. Actual new and removed symbols checked. Follow-up source changes to the exact architecture-audit allowlist do not modify these exercised runtime bytes.

## Remaining limits

Read-only background processes are conservatively treated as potential writers. External/untracked processes, other task owners sharing a checkout, adversarial concurrent config edits, production Harbor pods, genuine live compaction and final provider wire remain unqualified. Standalone original Harbor B is not silently modified; a separate accepted candidate/arm is required to evaluate changed lifecycle. No independent review, deployment, merge or savings target acceptance.
