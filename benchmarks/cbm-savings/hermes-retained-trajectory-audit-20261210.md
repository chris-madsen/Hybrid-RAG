---
date: 2026-12-10
repository: chris-madsen/Hybrid-RAG
branch: main
commit: f7fde39cf8e042a077f2fcfe89678a7af9cce901
research_question: "Inspect the latest merged implementation and research remaining agent-loop, caching, tool-discovery, graph-coverage and concurrency overhead."
status: partial
---

# Research: retained Hermes trajectories and native v28 tool-disclosure overhead

## Scope and constraints

Source basis: ACE main f7fde39cf8e042a077f2fcfe89678a7af9cce901 (including #819 and the other worker's #820), CBM main 5bfa8b35a187cd32c9c72a8a6e44010a0af06939. The latest static executable was verified by sha256sum: bd744e8a44aa4b2ac5fe0ebf369d0582e3461d749f3ddfa4c3447c5a2f4ef76c. The old runs retain their own source, binary and OCI identity; this research is not a new live v28 trial.

Read-only Kubernetes artifact readers were already present. No cluster mutation, new model requests, credential access, runtime/configuration change, worktree switch or historical artifact rewrite. Repository files were fetched by exact Git commit via GitHub rather than modifying the shared checkout. ADR-021 (operative native CBM amendment) and AGENTS.md constrain the route, unchanged-body policy and evidence claims.

## Summary

- R-01: retained D1 CBM trial reports 53,103 gross prompt tokens, including 41,088 cache reads; three of six logical model calls concern deferred tool discovery or description.
- R-02: the actual persisted D1 tool catalog already contains the exact names of all twelve CBM tools and native instructions to skip search when the exact name is listed. Both historical searches replay on the latest native binary without a model.
- R-03: an older complete matched D2 pair has 42.76% fewer gross reported tokens in the CBM arm, despite larger tool observations and slower wall-clock time. No independent quality grade or physical provider usage is established.
- R-04: Harbor's serial driver and the cluster-wide OAuth Lease held across model execution are separate concurrency constraints. Delegation is absent from both trial toolsets.
- R-05: cumulative native cache counters exist in retained ATIF/session exports, but the serial progress collector records only reported gross input/output. Per-physical-send totals and exact per-turn attribution remain unknown.

## Entry points and composition

| Entry | Selected implementation | Source |
| --- | --- | --- |
| Frozen cohort | Serial Harbor subprocess per row | infra/k8s/harbor-sandbox/runs/cbm-medium-20261210-fork-latest/run_harbor_cbm_cohort.py:183-229, 360-375 |
| Native disclosure | Eager terminal/file, 12 deferred CBM tools in treatment | scripts/harbor_hermes_codex_oauth.py:1098-1107, 1238-1242 |
| OAuth | Existing dedicated OpenBao transaction and single cluster Lease | scripts/harbor_hermes_codex_oauth.py:792-818, 1244-1270 (line ranges after #820 may shift before the first range); scripts/harbor_openbao_oauth.py:174-225, 260-316 |
| Usage export | Native session counters -> ATIF -> Harbor result -> progress | scripts/harbor_hermes_codex_oauth.py:1276-1295; cohort driver:313-323 |

## R-01. Actual D1: cache accounting, logical turns and observations

**RUN**, 2026-12-10 21:17:47–21:20:42 UTC. Run cbm-medium-20261210-fork-latest, task D1 repetition 1, arm ace_optional. Source ACE 77b903311f51200caf02ff17e64f311b55372cd3, CBM e1ea64750abbcfe3bffb13ab744f140ae9017652, binary db262fac9456b7089399b458054783c5a2c351dcbbfeaba38e6e366fd37913a8, task tRPC 05ad118fd697c28a596690cb6b071b6d5cb6dbd5. Exact pinned manifest is retained under the run directory above. This is not CBM v28 evidence.

Read-only reader artifact-reader-r2187581239629509432, claim ace-harbor-output-1e5bd98c116cf338. Path jobs/cbm-medium-01-d1-r1-cbm/r1__WK4jUCw/agent/. SHA-256 verified against cohort-progress.json:
- trajectory.json: 010b3d798e715ee030120f246b7925040e544da93e65541acf716a7f146c686f
- hermes-session.jsonl: 236a70c915316c3e62dca95e1b21fd0faff3d23f7bb74a2040973375c00ba130

| Counter | Observed |
| --- | ---: |
| Gross prompt (ATIF/Harbor) | 53,103 |
| Uncached input (session) | 12,015 |
| Cache read (session) | 41,088 |
| Cache write (session) | 0 |
| Completion (ATIF/session) | 733 |
| Gross prompt + completion | 53,836 |
| Cache read / gross prompt | 77.374% |
| Logical API calls | 6 |
| Tool calls | 8 |
| Last native usage anchor prompt tokens | 11,327 |
| Stored system prompt UTF-8 bytes | 10,472 |

The source converter explicitly adds uncached input, cache reads and cache writes; they must not be added again to gross prompt. No per-message token_count was present in the 15 retained messages. All 15 were active, none marked compacted; native auxiliary usage byTask was empty. These artifacts show no observed compression in D1, not that compression is absent or never useful.

| ATIF step | Tool calls | Observation content UTF-8 bytes |
| --- | --- | ---: |
| 2 | tool_search, composite query, zero matches | 523 |
| 3 | tool_search, three separate queries | 2,147 |
| 4 | tool_describe, three schemas | 4,302 |
| 5 | tool_call x3, search_graph for exact symbol names | 828 + 838 + 827 |
| 6 | tool_call coverage, terminal source verification | 2,763 + 622 |
| 7 | final answer | 0 |

Discovery/description occupied three of six logical API calls and 6,972 of 12,850 observation content bytes (54.26%). The get_code_snippet schema was retrieved but not invoked. A history-only repeated-byte proxy assuming all tool observations are carried unchanged to each later logical call gives 24,109 discovery bytes out of 32,480 cumulative observation bytes (74.23%). This is arithmetic on retained observations, not captured wire bytes or measured token savings; it excludes system prompt, schemas, message framing, reasoning, user and assistant messages. Actual provider requests may differ.

D1 baseline failed pre-send on gateway startup, so the first pair is incomplete. #820 adds bounded verified pre-send retry; it is not evidence that the underlying exit-75 cause or live rerun is solved. Do not repair or reinterpret the historical cohort. No grade asserted.

## R-02. Latest v28 offline native disclosure replay

**RUN/CODE**, no model calls. Existing benchmark helper benchmarks/cbm-savings/hermes-tool-search-schema-probe.py read from main 7776ddae8a7c854c71c52a8ebbc74db0483eaee0. Executed using the latest verified static v28 binary, isolated temporary profile and installed Hermes source/environment. Compared the SHA-256 of tools/tool_search.py, tools/tool_search_catalog.py, tools/mcp_tool_schema.py and agent/transports/codex.py against the retained D1 Runner source: all four byte-identical. Source filenames and actual hashes:
- tools/tool_search.py: 67b73b46a1a4e7d8aae04f2a171f044c737c7346aa813818a8850166d1a4478c
- tools/tool_search_catalog.py: b5c55ddca837963d572f8d90ef16f501a2e96b98386e91ecba636e45e77cc26c
- tools/mcp_tool_schema.py: 21ab2ef8b122add133af4ef387b32f6e8c6711f6e1b2f6f4744bcb279fa2135b
- agent/transports/codex.py: dd5b7acb4ad905f560c7b9669b26e3f2ff4af2de4fdc22856b1d669b74f844b2

Existing probe command with the pinned Hermes source on PYTHONPATH and the dependency environment described in hermes-tool-search-schema-probe.md. For this replay, the following temporary statements were inserted immediately before the final report print in probe(), without changing repository/runtime files:

```python
from tools.tool_search import dispatch_tool_search
cfg, assembled = assembly(all_defs, "on", "auto", [])
bridge = next(t["function"] for t in assembled.tool_defs
              if t["function"]["name"] == "tool_search")
report["manifest"] = {
    "form": assembled.listing_form,
    "description_bytes": len(bridge["description"].encode()),
    "contains_exact_names": sorted(
        n for n in cbm_names if n in bridge["description"]),
}
queries = [
    ["codebase_memory search_graph check_index_coverage tools"],
    ["search_graph symbol name pattern",
     "check_index_coverage paths symbols",
     "get_code_snippet qualified_name"],
    ["search_graph", "check_index_coverage", "get_code_snippet"],
]
report["replayed_search"] = []
for query in queries:
    raw = dispatch_tool_search(
        {"queries": query}, current_tool_defs=all_defs, config=cfg)
    j = json.loads(raw)
    report["replayed_search"].append({
        "queries": query, "response_bytes": len(raw.encode()),
        "matches": [x.get("matches", []) for x in j.get("results", [])],
    })
```

The first invocation lacked psutil in its isolated environment and failed before probe execution. With the existing pinned psutil/snowballstemmer dependency directory added to PYTHONPATH, exit 0. No new dependencies installed.

| Native projected Responses tools array | Baseline bytes | CBM bytes |
| --- | ---: | ---: |
| Search off | 9,710 | 25,347 |
| Eager core, full manifest | 9,710 | 12,975 |
| Eager core, listing off | 9,710 | 11,608 |

All twelve CBM schemas recover, baseline wire tools remain identical, native scope unwrap permits the treatment and rejects CBM in baseline. Model-facing full catalog description: 1,605 bytes and all twelve exact names. The historical D1 session's actual persisted tool_names JSON also lists all twelve exact names and tells the model to go straight to tool_describe for exact names. Native source tools/tool_search.py:237-319, 345-377 documents the same behavior and the keyword-every-word rule. The current native catalog is not a hypothetical new component.

Replayed original first query: zero hits, 523 bytes. Replayed original second query: respectively 2, 2, 1 matches, 2,147 bytes, including all requested tools. Both response lengths exactly match the retained D1 observations. The third, shorter query group returns respectively 3, 2, 1 matches and 2,095 bytes. The existing native probe already calls dispatch_tool_describe using exact tool names without prior search, validates all descriptions/parameters, and verifies native scope. This proves native capability, not model compliance, physical wire or end-to-end benefit.

## R-03. Earlier complete D2 pair, separately bound

**RUN**, cbm-medium-20261210-d2fork26. Retrieved manifest from ConfigMap ace-harbor-input-cbm-medium-20261210-d2fork26 and output via existing read-only reader artifact-reader-r8042938350675001136 (claim ace-harbor-output-6f9e41d10e597f30). ACE 6b01d9f7c4967d95b36d78ffafe3cbe41588c946, CBM a4cf38964c6e2ed77498578b01be7dd5ee741290, binary eeebf0da87210ac5f5ba4c1b1f0ebd443b5e3d5fa7cee72661a54d52d30e41c8. Runner sha256:acf23a2dd48e205aca9df827969d8552857fe71d6d08c98429a8f3c79464d7cb, task image sha256:346ea7d34f5f614185736442bf2dbeafdfe1391bc6aafeb8d823dca8b531f1be. Model openai-codex/gpt-6-luna medium, same tRPC 05ad118. Manifest predates explicit toolSearchMode/answerSource; observed tool names are direct native MCP (not bridge calls). Native and CBM session/result SHA-256 each matched their retained progress records; no historical files edited. Progress status COMPLETE_REPORTED_ONLY.

| Metric | Baseline | CBM |
| --- | ---: | ---: |
| Gross prompt | 122,552 | 69,461 |
| Cache read | 96,896 | 49,920 |
| Uncached prompt | 25,656 | 19,541 |
| Cache write | 0 | 0 |
| Completion | 1,074 | 1,302 |
| Gross prompt + completion | 123,626 | 70,763 |
| Uncached input + completion | 26,730 | 20,843 |
| Logical model API calls | 14 | 5 |
| Tool calls | 13 | 14 |
| Observation content bytes | 24,399 | 31,355 |
| Trial elapsed seconds | 97.05 | 116.28 |

Gross diagnostic ratio 1.747x (42.76% reduction); uncached input plus completion reduced 22.02%. The lower logical-call count coexists with larger observations and slower total trial time; neither proves causation. No independent semantic grade for this pair, no physical usage, no 5x claim, no claim of v28 performance. Cache reads are not free input; the uncached-plus-output comparison is a separate diagnostic and not a billing estimate.

Reproduction: read cohort-progress.json and use its trialPath entries to read result.json plus agent/hermes-session.jsonl and agent/trajectory.json on the read-only reader. Hash raw bytes before parsing. Check total_prompt_tokens == input_tokens + cache_read_tokens + cache_write_tokens and total_completion_tokens == output_tokens; compute gross totals and sums of UTF-8 observation content bytes. No raw transcript or credential fields are republished.

## R-04. Concurrency and delegation boundaries

**CODE/CONFIG**, current ACE main f7fde39. The serial driver validates n_concurrent_trials == n_attempts == 1, then invokes subprocess.run for each ordered row; cleans the same run-owned /run/ace/hermes profile and task socket before the next row. This is separate from native Hermes delegation. scripts/harbor_hermes_codex_oauth.py:1238-1242 selects terminal,file with CBM MCP only in the treatment; no delegation toolset. Observed D1 and D2 trajectories contain no delegation calls.

Current source enters one OpenBaoOAuthStoreSession before staging the native profile, verifying it and running Hermes; exits only after session export and diagnostics (adapter:1244-1270). scripts/harbor_openbao_oauth.py:190-225 acquires the Lease before staging credentials, :260-316 writes back/cleans and releases on exit. scripts/harbor_oauth_lease.py:45-70 defines default Lease name ace-harbor-oauth-refresh and 600-second acquisition deadline. The new startup retry remains inside that transaction. Consequently, multiple workers sharing this same Lease cannot execute their model sections simultaneously merely by increasing Harbor concurrency; this is source reasoning, not a measured concurrent trial. No credential/Lease change made.

Pinned native Hermes source tools/delegate_tool_toolsets.py:77-123 resolves child tools against the parent's set, strips blocked toolsets and can inherit parent MCP toolsets. The adapter rejects isolated child worktree routing in its current configuration logic. Actual child activation, per-child policy/egress, aggregate tokens and parallel safety not tested.

## R-05. Evidence limits and remaining investigation

**CODE/RUN.** Current cohort inspect_trial reads exact native answer/session and validates identity then retains only gross reported input/output counters; quality and physicalProviderUsage stay UNKNOWN. The D1/D2 Harbor result's n_cache_tokens was null despite nonzero native cache counters. ATIF/session already carry these counters; current progress summary does not distinguish them. Native adapter :1276-1295 explains the cumulative bucket semantics. No exact per-physical-send attribution, actual cache-prefix hashes across turns, retry accounting or full final-wire trace was obtained. No separate tokenizer or speculative per-turn token numbers used. Compression remains native; current adapter disables server compaction and permits an explicit native threshold; no compaction occurred in the three audited sessions. Actual effectiveness on long tasks is not established.

Other tracks remain partial: #819 records v28's live missing renamed barrel re-export despite a direct import being found; no new graph resolver change or independent fixture was run here. Django, Linux Kernel, SWE-QA and RepoProbe have not been independently evaluated in this research slice. Full native test suite, held-out quality, native delegation and physical provider concurrency require separate evidence. #820's gateway incident remains the other worker's scope.

## Tests and evidence matrix

| Observation | Result | Does not prove |
| --- | --- | --- |
| D1 session/trajectory SHA checks and arithmetic | PASS | Complete pair, physical usage |
| Historical D2 session/result SHA checks and arithmetic | PASS | Blind grading, v28 savings |
| Latest v28 native schema/manifest/search replay | PASS, exit 0, no provider calls | Live model compliance, token savings |
| Latest source/lease/delegation inspection | Observed code | Concurrent trial safety |
| New model trials, compression and independent holdouts | NOT-RUN | Any acceptance or release gate |

No new runtime change, no acceptance status change. Research is partial; the 5x hypothesis remains unproven.
