# Native CBM / Hermes follow-up — 2026-12-11 UTC

Research evidence, not a production decision or a new retrieval architecture. Follows [the earlier plan](hermes-cbm-next-experiments-20261210.md). No new provider requests, custom tools, index, resolver, or gateway changes. Preserve all frozen cohorts. ACE main at publication: `93b302c2f7b0beaf420ea30d4cef667bc96cf627` (#830 stopped Harbor via the GitOps queue). Observations below were collected before that stop.

## Direct disclosure: retained real r3 snapshot

Run `cbm-medium-v28-20261211-r3-direct`, runner source `f7fde39cf8e042a077f2fcfe89678a7af9cce901`, runner image SHA256 `225db3da3f201bfe843bbd804b3dfbffae3290c0e2b76fa7b1fe988f8a2bfe8e`, task image SHA256 `a30381f0620ecb612b9969f3413b50f40e2d6b110854b8304a100458418d2a35`. Task source `05ad118fd697c28a596690cb6b071b6d5cb6dbd5`. CBM source `5bfa8b35a187cd32c9c72a8a6e44010a0af06939`, binary SHA256 `bd744e8a44aa4b2ac5fe0ebf369d0582e3461d749f3ddfa4c3447c5a2f4ef76c`, semantic index v28. GPT-6 Luna medium; Tool Search off for both arms. Read existing read-only artifact reader for claim `ace-harbor-output-f8ba07017f2f1555`. Last sampled progress: six completed trials, seven attempted, three complete pairs; this is a snapshot, not the final cohort report. First three completed session/trajectory digests reconciled against progress.

| Task | Baseline reported input + output | CBM reported input + output | CBM / baseline |
|---|---:|---:|---:|
| D1 | 15,951 | 44,958 | 2.82 |
| D2 | 62,268 | 177,316 | 2.85 |
| D3 | 14,657 | 32,633 | 2.23 |
| Total | 92,876 | 254,907 | 2.74 |

D1 baseline: 15,466 input, 485 output, 8,320 cache reads, 3 logical calls, 6 tools. CBM: 44,340 input, 618 output, 19,712 cache reads, 4 logical calls, 6 tools. Both stored system prompts were 10,472 bytes. Stored tool JSON: 10,668 vs 27,427 bytes. Observations: 3,428 vs 8,774 bytes. Baseline six search_files calls; treatment search_graph, search_code, three get_code_snippet, check_index_coverage. Last prompt anchors 5,823 vs 12,626. No compaction. D2 baseline: 6 calls, 22 tools, 43,648 cache reads; treatment: 10 calls, 20 tools, 151,808 cache reads. D3: three calls per arm. These numbers include repeated context as reported by Hermes; not independently accepted task grades or complete physical provider usage. Direct access alone has not established a saving. Do not mix with older cohorts or infer causality from tool-schema size. Deferred r2 retained claim is `ace-harbor-output-9db5e3a50a2857f8`; no existing reader was available, and creation of a differently named read-only reader was denied by admission. No bypass attempted. A matched comparison of r2 and r3 remains pending authorized artifact access.

## Native proactive prune: reproducible synthetic history

Pinned Hermes `NousResearch/hermes-agent@5b147ab036d6d19131bff8d20701b5001eab844a`; compressor and prune source bytes verified against the r3 runner. SHA256 context_compressor.py `065dc9babbcb811a514c32319ed13a6ddaeefbc3964a109f7bb8e4c9260779d1`; context_compressor_prune.py `4f9870b04158f8a46a7e4f7039d3169b3d9ded1d2060f8f4432d19902c68e40f`. Offline direct call to native functions (not upstream pytest). Use temporary profile directories, no database, context length patched to 500000. Reproduction input:

```python
dup = "DUPLICATE_SENTINEL_FACT_701\n" + "".join(
    f"line {i:04d} exact source data\n" for i in range(600))
# 2 initial system/user rows, then 30 assistant read_file calls and corresponding tool results.
# Calls use distinct IDs. Results 0..3 have dup; results 4..29 use:
unique = lambda i: f"UNIQUE_SENTINEL_{i:02d}\n" + "".join(
    f"line {k:04d} source fact {i:02d}\n" for k in range(260))
# Estimate sum(_estimate_msg_budget_tokens(m) for m in rows).
# Exercise ContextCompressor.prune_tool_results_only with the native constructor options below.
```

| Native options | Estimated history tokens | Changed rows | Full duplicate copies retained | Full distinct other results |
|---|---:|---:|---:|---:|
| Default / below trigger (47,000) | 60,743 | 0 | 4 | 26 |
| proactive_prune_tokens=48000 (default min_result_chars=8000) | 43,979 | 4 | 0 | 26 |
| same, proactive_prune_min_result_chars=1000000 | 48,170 | 3 | 1 | 26 |

All original rows remain unchanged; tool call IDs and arguments preserved in result. First changed row index 3. Default and below-trigger calls returned the same history object. Standard pruning first deduplicates three old copies, then summarizes the remaining full old copy: the duplicate marker promises a more recent result that no longer exists in full. High threshold avoids that in this fixture, 20.7% estimated reduction. This is not a generally lossless guarantee (other native passes, images and hash-based deduplication still apply); it rewrites an existing prefix and may hurt provider cache reuse. Do not enable globally. Latest inspected upstream Hermes `7847a8e6cc455bc38641aa83813faa360976690b` retains this pass order. No local Hermes patch or replacement compressor. Candidate next experiment: real retained long-context replay with exact cache, provider, quality and latency accounting; report upstream duplicate marker issue with reproducer.

## Native delegation

Reused existing [schema probe](hermes-tool-search-schema-probe.py) and actual v28 native binary. Register actual 12 approved MCP schemas with deny-only handlers; register alias `codebase-memory-mcp` to `mcp-codebase-memory-mcp`. Native `_resolve_child_toolsets` crossed baseline/treatment × inherit_mcp_toolsets true/false × requested toolsets None, terminal, terminal+alias, terminal+canonical name, terminal+web+alias+delegation. Native `get_tool_definitions(..., skip_tool_search_assembly=True)` and `_tool_search_scoped_names` agreed on all 20 cases. Baseline never receives CBM; treatment inherits 12 when inheritance enabled, even with terminal-only request. Strict inheritance off: requested canonical name without parent's alias does not match; explicit parent alias works. Leaf child lacks delegation and unauthorized tools. No model or tool execution.

Native `_rollup_children_cost` raised synthetic parent cost 1.0 -> 1.25, leaving parent input 100, output 20, cache 40 unchanged. Child result has separate input/output counters; do not score a delegation benchmark by parent usage alone. Need complete child session trees, physical provider usage, independent grading, cancellation, egress and live isolation verification before enabling delegation. OAuth/lease work remains with the gateway agent. Native source files checked against runner: delegate_tool_toolsets.py `c839d14a931c3f1397525014ffab8ce41dfd8c171d16f7edb500bbb4cfbdd343`, delegate_tool_results.py `74f03a6ee71ba71fa32d451ab8bf999cab0789dd38b63dd3f5c467e38bb01109`.

## Native CBM follow-up

CBM #15 merged as `c04e6bdb9b74ff684d86a5615c28043b2b333dc2` after exact merged tree `ddebc143941209f5fb4457f873c2593babe22c02` passed native cli (81 pass) and cli_b (336 pass, one skip), including skill migrations. Native skill encourages direct names/batched tool description instead of redundant discovery; no adapter. r3 uses old v28 and does not qualify this change.

The earlier matrix's unresolved_calls_count=1 is a count of **files** with unresolved call records, not individual call occurrences: `src/mcp/mcp.c:add_skipped_summary` and `src/pipeline/pipeline.c:unresolved_append_row`. Seven missed edges in one importer do not contradict that field. Upstream [#2900](https://github.com/DeusData/codebase-memory-mcp/pull/2900) remains open at `a16096ef47ea543530f3fd47f8532712e40812e5`; do not build a parallel re-export resolver. #16 remains closed.

Current native JS SPAWNS regression reproduced on c04e6bd: destructured require("child_process") followed by spawn("node", ...) lacks expected edge. Temporary diagnostic observed local_callable_unresolved=1 before spawn recognition, no LSP proof, synthetic import row child_process. Diagnostic removed. Do not globally bypass lexical guard: that could fabricate edges for shadowed callbacks. Scope-aware native fix not yet qualified. AMD receiver regressions also remain. Nested TS doc-link regression: old file-level lookup conflicts with occurrence QNs emitted by cbm_js_ts_local_callable_qn; minimal fix in [CBM #19](https://github.com/chris-madsen/codebase-memory-mcp/pull/19), commit `1018a5961e764f84218cb1c1276c284f6b6f60eb`. The patch uses the existing callable identity helper and doc-link lookup, adds exact lexical-occurrence regression checks and v30-to-v31 migration. First sanitizer rebuild timed out during compilation; targeted verification remains required before merge.

## Independent corpora, not yet executed

- [SWE-QA-Bench](https://github.com/peng-weihan/SWE-QA-Bench) at `c13deac7a0d99b0ca2e593e004c4739475785b08` (repository Apache-2.0; check data/source notices before redistribution). Candidate Python repositories per repo_commit.txt: Django `14fc2e97036fc9d7acb55ada4f16f1aa3bdc5ec7`, Flask `85c5d93cbd049c4bd0679c36fd1ddcae8c37b642`. Do not use any question preview already inspected.
- [RepoProbe](https://github.com/Tencent-Hunyuan/RepoProbe) at `5ac4212c5e26f9d0104d16f379cff727d9c35a1e`, repos_info.json blob `285b24286d5244af08b6005df42719d96ec6b36a`. Source metadata includes 50 repositories; latest upstream fixes source pinning. Candidate clean no-submodule snapshots: Dokploy `6e67864204035054822c2e6b69b5185cb1e670ff`, render-markdown.nvim `e3c18ddd27a853f85a6f513a864cf4f2982b9f26`. Check third-party licenses and notices, do not redistribute answers. 
- Native CBM historical docs/BENCHMARK.md v0.3.0 Django 10.5/12 and Linux Intel ethernet subset 387 files, 19,993 nodes, 67,305 edges, up to 5 attempts. No exact source revision given in relevant sections; not a matched agent-token A/B or a reproducible historical holdout. Use pinned fresh Linux corpus if needed, not these scores as acceptance.

Proposed next pilot (not an activated cohort): select two questions per candidate repo by sorted SHA256 of stable source question ID (record IDs before inspecting reference answers); preserve exact dataset source/version, source snapshots, grading checklist and provenance. Exclude prior exposed examples, no claim of unseen model-training data. Freeze matched native baseline and treatment, model/effort, tooling, route, fresh sessions, cache accounting and independent grading; no selective reruns. Score tokens per independently accepted task including failed attempts and all descendant physical calls. Start only when owner authorizes a new benchmark after #830.

## Limits

No new benchmark, provider calls, gateway changes, custom retrieval or deployment. Current snapshots are reported usage, not proof of quality or 5x saving. Full native test suite still has known regressions; no production qualification. Remaining: r2 read access, complete per-send/quality evidence, native scope fixes, actual long-context and delegation E2E, independent pinned corpus trial.
