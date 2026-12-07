# Stable CBM versus v0.12.2-rc.1: warm refresh and external edits

Date: 2026-12-07. Decision: retain v0.12.1; no production dependency change. The release candidate [v0.12.2-rc.1](https://github.com/DeusData/codebase-memory-mcp/releases/tag/v0.12.2-rc.1) resolves to `684907509e995892e799b01de2270f029eddf818`. Stable is `a7158ac2f48ca646b4527341b76f930f2aeff87e`. RC release notes report an unrelated Windows test retry; RC is not a production-qualified upgrade.

## Actual warm refresh comparison

[Run 47801079470](https://github.com/chris-madsen/Hybrid-RAG/actions/runs/47801079470), job 146567016215, temporary exact head `c7557104790ee59cc9e44b88b244af0213576299`. Same hosted runner, identical frozen ACE tree `aced757ddf9e2e5ebc4cdc373217ed94e9a6d601` plus two synthetic tracked TypeScript files, 1314 files total, separate private PID/network namespaces and cache/runtime, native full-featured default index mode, three repetitions per edit. Fixed order stable then RC (not randomized). RC Linux portable archive verified against release asset SHA-256 `e5ac01fb32ef5dbf2dbb679b31149fadba12e5af0eaa8ebbe45c5c974f4a3ab3`; actual binary reported 0.12.2-rc.1. Stable executable verified against existing project pin.

| Warm operation | Stable samples ms | Stable median ms | RC samples ms | RC median ms |
| --- | --- | ---: | --- | ---: |
| no-op | 763.01 / 767.46 / 757.75 | 763.01 | 777.03 / 764.97 / 765.54 | 765.54 |
| body | 1511.48 / 1507.85 / 1508.88 | 1508.88 | 1782.40 / 1767.13 / 1765.97 | 1767.13 |
| comment | 1512.89 / 1506.79 / 1509.25 | 1509.25 | 1781.01 / 1766.69 / 1517.36 | 1766.69 |
| rename | 5261.26 / 5258.87 / 5263.00 | 5261.26 | 5521.96 / 5522.84 / 6018.45 | 5522.84 |
| new file | 6543.32 / 5268.70 / 5265.81 | 5268.70 | 5534.61 / 5522.45 / 5522.86 | 5522.86 |
| delete file | 6539.37 / 5260.75 / 5267.38 | 5267.38 | 5518.73 / 5518.59 / 5519.79 | 5518.73 |

All symbol oracles passed. No speed benefit demonstrated by RC; this fixed-order, single-runner sample is not a causal version-regression claim or production SLA. Both use native CLI for this comparison, not the optimized connected route. Upstream [stable closure planner](https://github.com/DeusData/codebase-memory-mcp/blob/a7158ac2f48ca646b4527341b76f930f2aeff87e/src/pipeline/pipeline_incremental.c#L2830-L2898) declines new files because yesterday's graph cannot know who would reference them. [Stable surface checks](https://github.com/DeusData/codebase-memory-mcp/blob/a7158ac2f48ca646b4527341b76f930f2aeff87e/src/pipeline/pipeline_incremental.c#L2990-L3080) conservatively handle new definitions, doc scope and dependent closure. RC retains these conditions (lines 3497, 3711, 3714) and image deletion fallback (3103). An upstream improvement must prove newly resolved references, removed edges, doc/image effects and semantic parity with a fresh full graph. Do not remove these guards from a downstream fork to claim speed.

## Same-size, same-mtime external edit

After warm measurements, independently rename a tracked fixture function to an equal-length name and restore mtime exactly. No dispatcher or explicit refresh before coverage and graph observation.

| Observation | Stable | RC |
| --- | --- | --- |
| Coverage freshness | metadata_match | content_changed |
| content_verified | not supplied | true |
| New symbol visible before explicit refresh | no | no |
| Explicit refresh wall ms | 5263.03 | 5521.75 |
| Exact new symbol present and old absent after refresh | PASS | PASS |

[Stable coverage source](https://github.com/DeusData/codebase-memory-mcp/blob/a7158ac2f48ca646b4527341b76f930f2aeff87e/src/mcp/mcp.c#L6896-L6932) compares only mtime/size. [RC coverage source](https://github.com/DeusData/codebase-memory-mcp/blob/684907509e995892e799b01de2270f029eddf818/src/mcp/mcp.c#L7300-L7389) reads/hash-verifies the tracked path when a recorded SHA-256 is available, otherwise returns metadata-only evidence. RC detects this edit but the graph stays stale until publication. Neither per-path coverage nor a watcher observation proves entire-project read-after-write. Stable already has a content-aware native refresh, so keep the existing boundary rather than a new hash cache or watcher.

## Existing integration and limits

#565 actual native path-selector test [47801397135](https://github.com/chris-madsen/Hybrid-RAG/actions/runs/47801397135) passed for three worktrees; deterministic alias and suffix tests passed. A follow-up native probe checks completed out-of-band edits with restored mtime between two turns in the same bound workspace, using the existing turn-boundary refresh and exact native graph oracles. No claim until the new run passes. Mid-turn untracked writers remain an explicitly unsupported synchronization condition; exact source or an explicitly completed native refresh is needed. Standalone original Harbor B remains unchanged. Model/production isolation/economics acceptance NOT_RUN.
