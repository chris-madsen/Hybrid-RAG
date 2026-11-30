# Candidate F: explicit identifier evidence

The first E2E screening admitted E, but its Zod known-variable recall@10 was only 19/26 (73.08%) and an adversarial SQL fixture with twelve variables named validation displaced the only relevant parse function. E is rejected.

F is an exact native C candidate in the fork: [5f1cf42](https://github.com/chris-madsen/codebase-memory-mcp/commit/5f1cf424cf8067f821b4090fa462cce20920f5e0). It preserves the exact case-sensitive variable eligibility predicate, original count/pagination and FTS fallback. It distinguishes eligibility from promotion using the existing exact-name rank tiers, not a new coefficient.

- A whole-query exact variable uses the original exact tier unless a same-spelling non-variable definition exists; in that ambiguous direct case it uses the existing lower exact-spelling tier.
- For token-only variable matches the high tier needs explicit backtick quoting, a literal matching source path/basename, or a code-shaped token with one unambiguous variable name in the project.
- Ordinary variable words in broader queries remain eligible at normal BM25. This is a conservative lexical policy, not a universal natural-language intent classifier.
- The basename anchor is derived from the native ASCII token list and materialized once. Qualified paths are checked literally, not as wildcard patterns. More complex basenames and ambiguous symbols remain limitations for review; a caller can use the existing explicit label/file filters when appropriate.

A local synthetic SQLite FTS5 check tested 24 assertions across the earlier and new policy, including original saturation, explicit label score equality, exact pagination, plain-name crowding, filename boundary negatives and the direct ambiguous-name Type case. This is not a CBM native test result. The actual fork commit contains three new native C regression tests and is tested without modifying its source during the ranking matrix.

Acceptance is not inferred from a green CI job. The unchanged 150-query corpus is evaluated against exact upstream A, B and F. The gate rejects indexed named-variable misses and known-item broad/symbol recall or judged NDCG losses. Partial qrels cannot establish full relevance; semantic inspection and performance review remain required. Full upstream ASan+UBSan, lint and format checks run on the identical fork SHA. No production pin changes.

The independent saturation existence probe (experiment P) passed 33 Kubernetes queries, original native E2E and rank-profile/metadata checks. Its paired p95 was 1375.50 vs 1213.89 ms. It is not included in F; preserve that separation for evaluation and future upstream discussion.
