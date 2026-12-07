# Bound CBM read-after-edit repair — 2026-12-07

Source: PR #559 at `63b264eebcf171a6ccbcfc954389131d0d98db08`. Native Hermes `5b147ab036d6d19131bff8d20701b5001eab844a`, CBM v0.12.1 / `a7158ac2f48ca646b4527341b76f930f2aeff87e`. Bounded repair to the existing native workspace-routing integration, not a new indexer, authorization layer or policy treatment.

## Exact source seam

Hermes [tool executor](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/agent/tool_executor.py#L687-L762) advances concurrent start order in the authorized dispatch. An early tool execution middleware return could omit this advancement. The [native registry dispatch](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/tools/registry.py#L946-L977) is invoked by [model_tools](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/model_tools.py#L824-L847) after the native policy path. Preserve the native handler and arguments. Reuse the [native effect classifier](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/agent/tool_result_classification.py#L10-L25) instead of inferring shell effects. The [native thread context](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/tools/thread_context.py#L33-L66) propagates the bound turn into native workers.

The repair coalesces potential completed tool effects into one refresh before the next explicit bound graph query. A native classifier can conservatively mark a no-op command dirty. Unscoped/foreign shared-trust queries are not claimed fresh; source reads and coverage diagnostics retain upstream behavior. No claim of atomic snapshot isolation against concurrent or detached writers. The standalone original Harbor B treatment is unchanged.

## Hosted native evidence

| Run | Exact CI head | Result |
| --- | --- | --- |
| [47781436766](https://github.com/chris-madsen/Hybrid-RAG/actions/runs/47781436766) | `44bde1197ff384e66183b91973bcd98676c09016` | native_bound_read_after_edit PASS |
| [47781771385](https://github.com/chris-madsen/Hybrid-RAG/actions/runs/47781771385) | `938693db569784d61038cdee3b9e4753087a84d7` | native_bound_read_after_edit PASS |

The latter run uses the #559 source at `63b264eebcf171a6ccbcfc954389131d0d98db08` with only the temporary branch workflow added. Actual native edit/registry queries passed in the root and two child worktrees after a synthetic session rotation. This is an offline real native fixture, not a model-driven compaction test. All eight bounded PR workflows passed on `63b264eebcf171a6ccbcfc954389131d0d98db08`. The initial architecture audit rejected new literal native-tool references; a narrow exact upstream-name allowance and reuse of the single prefix resolved that without disabling a gate. Shared-cache foreign source visibility remains NOT_CERTIFIED.

## Repository-size cost

[Temporary run 47782029973](https://github.com/chris-madsen/Hybrid-RAG/actions/runs/47782029973), job 146503041986, indexed an actual ACE tree from `f7c7210a5f9a14ce30bc9d2fd624400bbff06710` in a disposable private PID/network namespace, plus one synthetic tracked TypeScript marker. No model egress.

| Observation | Result |
| --- | ---: |
| Tracked files | 1313 |
| Indexed nodes / edges | 18968 / 42296 |
| Initial full index | 9770.70 ms |
| Three unchanged refreshes | 759.32 / 756.51 / 751.94 ms |
| One tracked function rename refresh | 11764.28 ms |
| Following no-op refresh | 2256.25 ms |
| Exact renamed symbol present / old symbol absent | PASS |

This is one actual repository-size measurement, not a statistical latency SLA or a token benchmark. Native default indexing mode is full-featured; the completed operation may reuse or rebuild native state. Do not equate its elapsed time with a guaranteed small incremental delta. The result supports coalescing refreshes rather than adding one to each read or silently changing semantic indexing mode. Further upstream profiling of the slow changed-file path and actual model/task economics remain open.

## Acceptance boundaries

No production k3s/Harbor pod, autonomous model-selected tools, physical Responses wire, genuine compaction, live OAuth or savings ratio were run here. Native same-UID/shared-Git isolation is not solved by this change. Separate frozen namespace probes are recorded in #558. No merge or production acceptance is claimed.
