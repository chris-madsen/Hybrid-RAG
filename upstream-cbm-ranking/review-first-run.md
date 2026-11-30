# Source-level review of first ranking experiment

Evidence: [run 46417214518](https://github.com/chris-madsen/Hybrid-RAG/actions/runs/46417214518). The original E2E found two of two declarations with B, zero with C and one with D in the saturated natural-language fixture. Neither candidate is acceptable.

## Broad-query inspection

- Zod `parse string schema validation`: D puts four tree-shaking example variables at ranks 1–4. The actual code is a few-line example creating and invoking a string validator, not the parsing engine: [zod3 example](https://github.com/colinhacks/zod/blob/d40c329910436e528d3c26cb1b9179e05abebf05/packages/treeshake/zod3-string.ts#L1-L4), [Valibot example](https://github.com/colinhacks/zod/blob/d40c329910436e528d3c26cb1b9179e05abebf05/packages/treeshake/valibot-string.ts#L1-L4), [Zod example](https://github.com/colinhacks/zod/blob/d40c329910436e528d3c26cb1b9179e05abebf05/packages/treeshake/zod-string.ts#L1-L4), [Mini example](https://github.com/colinhacks/zod/blob/d40c329910436e528d3c26cb1b9179e05abebf05/packages/treeshake/zod-mini-string.ts#L1-L4). D's fifth variable is different: [classic parse](https://github.com/colinhacks/zod/blob/d40c329910436e528d3c26cb1b9179e05abebf05/packages/zod/src/v4/classic/parse.ts#L8-L13) is a real callable export, so treating every Variable as irrelevant would be incorrect. The central [_parse implementation](https://github.com/colinhacks/zod/blob/d40c329910436e528d3c26cb1b9179e05abebf05/packages/zod/src/v4/core/parse.ts#L22-L37) moves from rank 5 in A/C to rank 10 in D.
- Zod `schema`: both C and D lose the known [Schema type](https://github.com/colinhacks/zod/blob/d40c329910436e528d3c26cb1b9179e05abebf05/packages/zod/src/v4/core/json-schema.ts#L1-L7), previously rank 6. This is a separate single-token ambiguity, not resolved merely by removing the token-only boost.
- Django broad queries: C/D restore the known-item metrics of A. Both still miss the three expected validator definitions in `email domain validation`; this is a baseline retrieval limitation, not evidence that the new candidate is better.
- Kubernetes broad queries: C/D recover `ValidateAnnotations` in the top ten while preserving the original controller-expectations ordering. B's broad query maximum was ten variables, C/D zero. These observations are from logged rankings and partial source-anchored qrels, not a fully adjudicated corpus.

## Saturation

A reports a saturated window for 18 Zod, 11 Django and 14 Kubernetes queries. D produces exact totals for 15, 6 and 14 respectively. Paired p95 latency in milliseconds (A → D): 29.73 → 36.72; 140.59 → 244.79; 552.58 → 1063.73. The increased cost is material on large repositories. Compare both exact totals and latency; a capped result is not equivalent to exhaustive retrieval.

## Native regression

The identical C test is injected into pinned upstream A, prototype B and experiment E on this research branch only. A must pass, B must fail specifically because callable definitions were displaced, and E must pass. Test results are separate from E2E acceptance, not a replacement for full upstream tests. The test does not assert an arbitrary maximum number of Variable rows, nor treat callable-typed Variable declarations as irrelevant in production.
