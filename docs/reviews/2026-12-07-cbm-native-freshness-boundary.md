# Native CBM freshness boundary — source review, 2026-12-07

Scope: Agent C source review and extension of the existing NCBM-00/01 synthetic native probe. ACE baseline `3e1c27047d68cbf1c015f8e21584a3abd3f6ebb1`; CBM v0.12.1 at `a7158ac2f48ca646b4527341b76f930f2aeff87e`; Hermes `5b147ab036d6d19131bff8d20701b5001eab844a`. No runtime or architecture behavior change.

## Source findings

| Native surface | Source evidence | Consequence |
| --- | --- | --- |
| Watcher | [watcher.c:207–215](https://github.com/DeusData/codebase-memory-mcp/blob/a7158ac2f48ca646b4527341b76f930f2aeff87e/src/watcher/watcher.c#L207-L215), [1727–1818](https://github.com/DeusData/codebase-memory-mcp/blob/a7158ac2f48ca646b4527341b76f930f2aeff87e/src/watcher/watcher.c#L1727-L1818) | Poll interval depends on file count. Polling is asynchronous; a watched project does not establish read-after-write freshness. |
| Coverage | [mcp.c:6896–6932](https://github.com/DeusData/codebase-memory-mcp/blob/a7158ac2f48ca646b4527341b76f930f2aeff87e/src/mcp/mcp.c#L6896-L6932), [7200–7235](https://github.com/DeusData/codebase-memory-mcp/blob/a7158ac2f48ca646b4527341b76f930f2aeff87e/src/mcp/mcp.c#L7200-L7235) | Exact-path freshness compares indexed mtime and size with filesystem metadata, not content equality. A metadata match is diagnostic, not proof of graph correctness. |
| Detect changes | [mcp.c:18446–18540](https://github.com/DeusData/codebase-memory-mcp/blob/a7158ac2f48ca646b4527341b76f930f2aeff87e/src/mcp/mcp.c#L18446-L18540), [19412–19435](https://github.com/DeusData/codebase-memory-mcp/blob/a7158ac2f48ca646b4527341b76f930f2aeff87e/src/mcp/mcp.c#L19412-L19435) | Maps Git changes using the current store generation; a successful changed-file response does not itself publish a newer graph. |
| Search/trace | [mcp.c:4774–4807](https://github.com/DeusData/codebase-memory-mcp/blob/a7158ac2f48ca646b4527341b76f930f2aeff87e/src/mcp/mcp.c#L4774-L4807), [20552–20610](https://github.com/DeusData/codebase-memory-mcp/blob/a7158ac2f48ca646b4527341b76f930f2aeff87e/src/mcp/mcp.c#L20552-L20610) | Structural search exposes explicit pagination/truncation fields. Request-scoped read batches do not synchronize the graph against current source bytes. |
| Existing ACE refresh | [native_bootstrap.py](../../integrations/hermes/ace-workspace-routing/native_bootstrap.py), function `refresh_workspace` | Reuse the native incremental CLI refresh and require completed indexed status plus correct project identity. Do not invent a separate watcher or invoke a full rebuild on every model/tool call. |

## Experiment and acceptance limits

The existing probe now observes native exact-path coverage and Git change detection before and after the existing explicit incremental refresh within the same synthetic task, with exact symbol and direct-edge checks on both sides. Structural results with missing, inconsistent, truncated or paged rows are not accepted as absence; an unavailable watcher observation remains unknown. No explicit refresh occurs within the diagnostic window. The native watcher can publish independently during the window, so even immediate success does not establish causality or a synchronization guarantee.

This extends the scheduled/manual native probe rather than adding an expensive per-PR provider gate. The source findings establish that neither diagnostic alone is a safe synchronous freshness barrier. Real execution of the expanded native probe, large-repository cost, simultaneous worker behavior, real model-selected calls, Harbor A/B and final-wire behavior remain NOT_RUN for this change. Do not treat successful fixture CI or a historical watcher observation as new runtime acceptance.

Recommendation: keep the current native turn-boundary refresh. Qualify an explicit supported native synchronization boundary for freshness-sensitive in-task graph reads using real native evidence before modifying agent behavior. No new compulsory refresh on every call, no independent watcher and no default controller changes.
