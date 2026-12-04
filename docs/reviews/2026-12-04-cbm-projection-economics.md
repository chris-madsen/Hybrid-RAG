# CBM integration economics: source audit and corrective candidate

## Observation and limits

The D5-r1 attempt 4 report records 1,218,230 total ACE tokens versus 379,515 baseline (3.21x), and 1,139,424 versus 63,326 uncached prompt tokens (17.99x). Treatment used 18 model responses versus 11, and 23 terminal calls versus 18. D1-r3 attempt 2 reports 35,127 versus 60,873 total tokens, but uncached prompt input differs by only 422 tokens. Both rows remain descriptive, not accepted economics. The private per-request raw artifacts and live cluster are not available in this review environment.

Upstream's [measurement guide](https://github.com/DeusData/codebase-memory-mcp/blob/v0.12.1/docs/MEASURING_SAVINGS.md) compares graph tools against file exploration. The [evaluation plan](https://github.com/DeusData/codebase-memory-mcp/blob/v0.12.1/docs/EVALUATION_PLAN.md) expects different operations for D1–D5 (search, graph traversal, exact snippets, architecture, semantic search). ACE is an automatic additive projector, not that graph-tool agent. The published 120x figure is a distinct five-query observation, not a universal target or reproducible result with the available inputs.

## Static root causes at 8bfa1a3

- Every tool result became the next CBM search query, including full file and grep output, instead of the visible user task.
- Every request added a potentially different developer message at input index zero, disrupting the native transcript prefix and therefore likely reducing cache reuse. Actual provider cache behavior still needs measurement.
- Native Gateway passed Number.MAX_SAFE_INTEGER as the evidence budget; code-only retrieval materialized entire ranked spans because native expansion handles were retired. This could create very large additive contexts. No per-request byte/token attribution is present in the published D5 aggregate.
- The explicit semantic concept in a mixed natural-language/symbol query was overridden by the generic exact-locator rule.
- The default provider calls search_graph and reads ranked source; it does not yet execute the complete upstream D1–D5 graph operation repertoire. This remains a distinct capability gap, not authorization to add a model-facing CBM tool.

## Corrective contract

Preserve the visible task as the retrieval anchor; legacy exact wire-query validation remains body-bound and output-only continuations are bounded. Put the verified evidence at the end of the original input chain; both Go validators must preserve the complete original input prefix and protected provider fields. Keep the native Responses contract, receipt/attempt authorization, privacy, source verification and fail-closed behavior.

Bound additive evidence to 8192 estimated assembly tokens and 32 KiB context UTF-8 bytes (local budget, not model tokenizer/window). For navigation with an advertised native terminal, retain all verified ranked citations, inline at most two short bodies and label other bodies explicitly not delivered. No new tool/handle, no fabricated source bytes. Full/explicit exact source requests and clients without that reader remain lossless or block on budget. Actual terminal availability and matching workspace must be verified by the operator; a schema is not attestation. Respect explicit semantic concepts with the existing native CBM semantic mode; no new ranker or provider.

Record query digest, ingress/projected bytes, context bytes, estimate mode and source-reference count in the existing projection evidence. These are not provider usage. Preserve historical benchmark artifacts; fresh paired trials require verified workspace isolation, matched settings and independent quality, with per-request input/cached/output counters and receipt-correlated byte observations.

## Verification and release

Regression cases cover stable prefixes, task anchor after large tool output, bounded output-only compatibility, oversize denial, native navigation versus inspect/no reader, and explicit semantic concepts. Source audit is static; target symptom has not been reproduced live. Run focused CI and the pinned real CBM suite, then real Hermes/Bifröst paired trials in fresh task environments. Compare accepted quality, calls, input/cached/output tokens, latency and all failures. Do not tune against frozen holdout labels or assert a 5x/120x improvement from byte reduction. No provider egress or live operator changes were performed for this candidate.
