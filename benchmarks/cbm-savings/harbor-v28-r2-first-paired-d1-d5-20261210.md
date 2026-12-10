---
date: 2026-12-10
repository: chris-madsen/Hybrid-RAG
run: cbm-medium-v28-20261210-r2
status: first-paired-repetition-complete; remaining two repetitions running at capture
evidence: persisted Harbor ATIF + native Hermes session records, no independent grade
---

# Real Harbor CBM v28: first matched D1–D5 repetition

## Provenance and constraints

This report observes the first 10 **completed real, paired** Harbor r2 sessions after the successful per-trial Hermes Gateway teardown in merged PR #826. No model calls were generated for this report, and no archived output or question was modified. Pinned upstream tRPC source: `05ad118fd697c28a596690cb6b071b6d5cb6dbd5`. Runner: `ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:225db3da3f201bfe843bbd804b3dfbffae3290c0e2b76fa7b1fe988f8a2bfe8e`; task: `ghcr.io/chris-madsen/hybrid-rag-cbm-trpc-task@sha256:a30381f0620ecb612b9969f3413b50f40e2d6b110854b8304a100458418d2a35`. Runner ACE source `f7fde39cf8e042a077f2fcfe89678a7af9cce901`, CBM native source `5bfa8b35a187cd32c9c72a8a6e44010a0af06939`, binary SHA-256 `bd744e8a44aa4b2ac5fe0ebf369d0582e3461d749f3ddfa4c3447c5a2f4ef76c`, model `openai-codex/gpt-6-luna`, medium effort, same frozen D1–D5 prompts/preregistration/task image in both arms. Historical r1 stopped before its baseline first pair; r2 is a separate immutable output.

The evidence is in preserved PVC `ace-harbor-output-9db5e3a50a2857f8` in namespace `ace-harbor-trusted`, under `/output/jobs/cbm-medium-01-...-cbm` through `cbm-medium-10-...-native` and `/output/cohort-progress.json`. Read each individual `result.json`, `agent/trajectory.json`, `agent/hermes-session.jsonl`, and the driver's committed integrity hashes. Later r2 trials must **not** be silently merged into this first-repetition slice. All counts below are **reported logical usage**, not physical provider metering or billing.

## Exact paired first-repetition measurements

`CBM` is the native optional CBM treatment; `native` is Hermes with no CBM. Gross = reported input (including cache reads) + reported output. Values are original per-trial integer counts. Lower is preferable if answer quality is equal.

| Task | CBM gross | Native gross | CBM / native | Model API requests CBM / native |
|---|---:|---:|---:|---:|
| D1 | 49,778 | 64,296 | 0.77× | 5 / 8 |
| D2 | 190,223 | 53,587 | 3.55× | 13 / 6 |
| D3 | 89,405 | 20,327 | 4.40× | 10 / 4 |
| D4 | 46,969 | 38,825 | 1.21× | 4 / 4 |
| D5 | 277,200 | 51,908 | 5.34× | 9 / 6 |
| **Total** | **653,575** | **228,943** | **2.85×** | **41 / 28** |

* D1 CBM saves 22.58% gross tokens. D2–D5 CBM consumes respectively 3.55×, 4.40×, 1.21×, 5.34× of native gross. Total CBM exceeds native by **424,632 gross tokens** (185.5% more). This does **not** meet the ≥5× reduction hypothesis.
* Reported **uncached input** (from Hermes native session): CBM **145,654** vs native **78,024**. Reported **cache-read input**: CBM **502,912** vs native **146,944**. All sessions report cache writes 0. CBM uses both more model requests and more uncached input despite D1's smaller gross. **Do not infer USD cost, physical calls, cache tariffs or provider meter** from these fields.
* Reported tool calls CBM **66** vs native **51**; model requests CBM **41** vs native **28**. Native Hermes session's `input_tokens + cache_read_tokens + cache_write_tokens` reconciles with Harbor's `reportedInputTokens` for all 10 cases; `output_tokens` also reconciles.

## Why D2 and D3 were expensive (trajectory observations, not causal experiment)

D2 requires two-hop CALLS verification around `callProcedure`. CBM took **13 model requests / 21 tool calls**, native **6 / 17**. The CBM trajectory contains initial `tool_search` and `tool_describe` model turns, additional repeated `read_file` turns, graph traces/snippets and an 11,675-character `check_index_coverage` response. The actual Hermes session's directly offered tools were the six original helpers plus `tool_search`, `tool_describe` and `tool_call` (9 schemas), not 12 directly offered CBM schemas. Native source verification was still performed. These observations motivate a **separately frozen** direct-disclosure versus deferred-tool skill comparison; they do not prove any future cost reduction.

D3 asks for the exact `getErrorShape` source. Both final answers gave the **same TypeScript function body**, exact path `packages/server/src/unstable-core-do-not-import/error/getErrorShape.ts`, lines 11–29, yet CBM used 89,405 gross tokens to native's 20,327 (10 vs 4 logical model requests). The extra usage did not produce visible improvement on that requested output.

D1's source-verified answer from CBM included all three requested qualified names, declaration kinds and paths; native's answer included kinds and paths but omitted the qualified names. D2 both distinguish `resolveResponse` from a direct `callProcedure` caller and identify real inward helpers. D5 both found `getTRPCErrorFromUnknown` and `getCauseFromUnknown`, and both rejected the nonexistent `getErrorFromUnknown`, with partially different ranked follow-up candidates. These are **manual spot observations only**, not a blinded source-oracle grade; quality remains `UNKNOWN`.

## Next evidence gates

Keep remaining r2 repeats and outputs intact, **do not** edit frozen tasks or overwrite old PVCs. Report all paired repeats including failures and dispersion; do not cherry-pick D1. Separately test native direct schema disclosure versus deferred search using ordinary stock Hermes tools. Assess duplicated source reads, graph completeness/false edges, cache accounting, per-accepted-task gross+uncached input and physical provider cost when available. Resolve the 7/11 unresolved TypeScript re-export matrix in native CBM with positive/negative controls and separate immutable index/image pins. The existing CBM fork PR #14 is a separate graph-correctness fix not present in this r2 binary; never retroactively attribute its effects.

**Acceptance status:** paired first repetition complete, independent quality grade UNKNOWN, physical provider usage UNKNOWN, 5× hypothesis **not supported** in this slice.
