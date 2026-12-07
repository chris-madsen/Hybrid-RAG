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

This extends the scheduled/manual native probe rather than adding an expensive per-PR provider gate. The source findings establish that neither diagnostic alone is a safe synchronous freshness barrier. Large-repository cost, simultaneous writers in a shared trust domain, real model-selected calls, Harbor A/B and final-wire behavior remain NOT_RUN for this change. The following hosted runs exercise the expanded native probe itself, not only the bounded PR gate.

Recommendation: keep the current native turn-boundary refresh. Qualify an explicit supported native synchronization boundary for freshness-sensitive in-task graph reads using real native evidence before modifying agent behavior. No new compulsory refresh on every call, no independent watcher and no default controller changes.

## Hosted native execution — 2026-12-07

Both temporary push runs completed successfully using the exact #558 code at `a100e9437905e8d9c06f6032b1944b44786c94d5`, plus a branch-only CI workflow copied from the existing scheduled native task runtime workflow. No production workflow change, account credentials, live provider calls, or production source view. The second run was initiated before the first push event became visible; both are retained as separate observations.

| Evidence | Run 1 | Run 2 |
| --- | --- | --- |
| Actions run | [47778635111](https://github.com/chris-madsen/Hybrid-RAG/actions/runs/47778635111) | [47778683546](https://github.com/chris-madsen/Hybrid-RAG/actions/runs/47778683546) |
| Exact CI head | `d7445edea52d7cfd498c9299f322667cc38da02a` | `57cb241f5ec1a213e99b9d3c57bda265920e54af` |
| Native job conclusion | success | success |
| Explicit no-op refresh | 725.44 ms | 766.20 ms |
| Rename incremental refresh | 732.88 ms | 771.52 ms |
| All measured refreshes | 725.44–736.72 ms | 557.73–771.52 ms |
| Before refresh: coverage | metadata_changed; read_source_and_reindex | metadata_changed; read_source_and_reindex |
| Before refresh: detect_changes sees fixture edit | true | true |
| Graph before/after diagnostics alone | false / false | false / false |
| Read diagnostics elapsed | 97.68 ms | 102.27 ms |
| After refresh: coverage | metadata_match | metadata_match |
| Graph after refresh, before/after diagnostics | true / true | true / true |
| Watcher immediate graph current | false | false |
| Watcher eventual graph current | true | true |
| Watcher-only observation elapsed | 4965.50 ms | 3934.58 ms |
| Native same-task edit/delete/revert/branch oracles | PASS | PASS |
| Native shared-cache foreign graph | FOREIGN_QUERY_VISIBLE | FOREIGN_QUERY_VISIBLE |
| Same-UID sibling and shared Git objects visible | true / true | true / true |
| Separate frozen source views, both sides | PASS | PASS |
| Foreign cache and project visible in separate views | false / false | false / false |
| Protected board and independent candidate scope | FIXTURE_PASS | FIXTURE_PASS |

The binary reported v0.12.1 and SHA-256 `77745491f0a9c346d6da23eed4d92b5feaa31a27a883c9faa4fa9f47c8183705`; the original installer, native skill/hook and Hermes registry dispatch passed. The two runs independently demonstrate that read diagnostics do not refresh the graph in this fixture, whereas the explicit native incremental operation does. A no-op refresh itself has measurable overhead. The 5-second watcher poll and observed elapsed times are not an SLA and the fixture is not a representative large codebase.

The isolated source-view test uses a private mount, PID and network namespace, separate state directories and synthetic frozen inputs. It does not certify writable production linked worktrees or actual Harbor task pods. Shared storage must not be used as a confidentiality boundary. Provider egress, live compaction and benchmark token economics remain NOT_RUN; no savings or production-security acceptance is claimed.
