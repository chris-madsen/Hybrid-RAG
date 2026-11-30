# CBM ranking evaluation for upstream #3131

The existing prototype (B) over-promotes exact variable tokens in broad multiword queries. On pinned Zod the query `parse string schema validation` returned ten Variable nodes, replacing all ten callable nodes from A.

Arms: A = upstream d5e39e5a4838bbc6988dae487dbdb75fa914b64f; B = current fork 70e173c63155262c991de4083af243222f49d20d; C = B with only the original full-query name boost; D = C plus the existing ten-point definition tier for token-only exact variable matches. Eligibility, FTS window recovery, count and pagination remain the same for B/C/D. C and D are experimental C changes, not merged or selected. Source diffs and binary hashes are printed in CI.

Dataset: 150 queries across four pinned public repositories. Zod development; Django, Kubernetes and CBM held out from parameter choice. Source evidence is verified at execution, and the graph outline independently checks whether the expected name and label were indexed at the source line. Missing or differently labelled declarations are reported; they do not count as successful retrieval. Broad qrels are partial known-item judgments. Precision lower bound and judged NDCG are not complete relevance measurements; unjudged rows require human review. Five measured requests after warmup, paired on the same runner, not a statistically conclusive performance experiment. Equal score ties across separate indexes are not automatically a rank regression.

Review requirements: reproduce B's broad regression; preserve original E2E on selected candidate including saturated fixture; maintain explicit-label score/total contracts; compare known-item recall and MRR, broad ranking and p50/p95 including saturation on Kubernetes; inspect displaced functions and variables; add native C reproduce-first test and rerun full sanitizer suite/lint on chosen commit before proposing upstream. CI completion is not acceptance. No main-branch edits or upstream PR.

## Follow-up to run 46417214518

The original experiment did not complete: CBM's full repository index on arm A returned `over_memory_budget` (budget 3995 MiB, peak RSS 10421 MiB). This is an upstream safety abort, not a ranking result. The repeat uses a single documented CBM worker and an explicit resource-aware memory cap, retaining at least 3 GiB available headroom. All five arms use the same profile on the unchanged CBM corpus. No qrels, repository revisions, exclusions, or upstream safety guards are changed.

The synthetic original E2E returned 42 for both C and D; C misses both named variables and D misses one in the saturated natural-language query. Neither is acceptable even though the narrow broad-query smoke condition passed. The new E arm tests a single unambiguous exact variable token using the existing name index and the upstream exact-name tier; ambiguous variable tokens retain normal BM25. This is a hypothesis, not a selected production fix. Full-query exact-name behavior, variable eligibility, count, pagination and exhaustive fallback remain unchanged.

On the first three corpora, paired saturated queries showed a latency cost (A vs D p95: Zod 29.73 vs 36.72 ms, Django 140.59 vs 244.79 ms, Kubernetes 552.58 vs 1063.73 ms). These are baseline-saturated query subsets, not independent samples of every possible saturated query. The repeat emits the paired report and separates original E2E from broad smoke screening. A successful CI job is not candidate acceptance.

No upstream PR, release pin, or ACE main changes. E requires independent review and full upstream validation before promotion.
