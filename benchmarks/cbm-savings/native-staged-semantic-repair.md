# Native staged semantic repair experiment

The released binary reproduced the semantic-artifact defect on [run 47834185199](https://github.com/chris-madsen/Hybrid-RAG/actions/runs/47834185199) at PR #581 head `7b380f3466853ee7a54cb36a9a4fa3c695133c7a`. One ordinary body edit used closure repair; node and edge identity sets matched full indexing, but one orphan vector remained and the new function node lacked its vector. Two independent full indexes matched in structural and vector payload comparisons. Exact records are retained next to this note.

The conservative full fallback already passed 8/8 on run 47830396570. It is not a speed improvement. This second **research-only** candidate preserves closure extraction, moves whole-corpus similarity/semantics after the native staged structural patch, reloads that graph with existing native graph-buffer code, runs existing native passes, and uses the existing raw SQLite writer for encoded vectors and token IDF. It transfers only derived semantic relations and vectors back to the unpublished stage, with stable qualified-name identity and exact row counts. The scratch database is a transient native staging artifact, not a second retrieval index. Doc candidates are handed to the existing native publication path. Any helper failure discards the stage via the existing full fallback.

Source: pinned MIT upstream commit `a7158ac2f48ca646b4527341b76f930f2aeff87e`, original `pipeline_incremental.c` blob `99df053e41a1c6de031fa3cd4f40840361a41f18`. Reuses `cbm_gbuf_load_from_db`, `cbm_pipeline_pass_similarity`, `cbm_pipeline_pass_semantic_edges`, `cbm_gbuf_dump_to_sqlite`, existing staging lifecycle and native publication. Removes proxy similarity/semantic work from the closure route of the experimental binary. No runtime/pin or deployed source changed. This prototype deliberately rehydrates a whole graph and writes one scratch dump; any measured overhead must be evaluated before considering an upstream production contribution. Whole-corpus vectors cannot simply be updated for one changed function: corpus IDF and co-occurrences can alter other vectors.

Qualification: require graph identity, vector membership and payload equality, no orphan vectors, doc candidate row equality, and actual closure route (no full fallback) for body/comment/definition removal; retain existing full fallback on uncertain structural changes. A single observed PASS is insufficient for general production correctness. Need migration evidence for already-corrupted generations, failure/cancellation tests, broader corpus, native ranking checks and comparable timing before any installation. The existing pinned production verifier is unchanged. No model egress.

Status: source experiment authored; build and tests pending.

## First candidate execution: route RED

[Run 47835111563](https://github.com/chris-madsen/Hybrid-RAG/actions/runs/47835111563) built the candidate at `67ca37568af43b474c666e657521c44a3062b031`. No-op passed graph, vector and document candidate checks. Body-only edit returned equivalent artifacts only because native closure repair fell back to full extraction. It failed the required closure route assertion. Wall time 6493.42 ms, cold 4996.20 ms. No speed claim. Worker summaries omitted the actual failing phase; retain diagnostics from native delta errors and staged load/copy checks in the next run. Do not remove the required route assertion. Evidence: native-staged-semantic-route-red-2026-12-07.json.

## Diagnosed failure; remove scratch dump and ATTACH

[Run 47836758142](https://github.com/chris-madsen/Hybrid-RAG/actions/runs/47836758142), exact probe `462d5d76b129a5d66fb5a330a43fae661f4e98e1`: body edit successfully loaded 18,976 nodes and 42,284 edges, created and wrote the scratch database, then SQLite refused ATTACH with "not authorized". This is an intentional upstream authorizer protection against arbitrary file access, not a bug in the protection. Preserve it. Replace the scratch dump/attachment/remapping helper with a single native graph-buffer transaction writing existing staged vector/semantic-edge tables using prepared statements and stable QNs. Match native raw-writer IDF quantization; no alternate engine, scratch index, authorizer changes or new permanent tables. This reduces candidate work and removes the failed mechanism. Native full fallback remains mandatory if any write or identity lookup fails. New candidate build/equivalence evidence pending. 

## Existing generation migration

The released v0.12.1 may leave an orphan vector behind and then report a manifest no-op on unchanged source. For the research candidate, use native `CBM_INDEX_FORMAT_VERSION` 3 -> 4 (native `format_change_reindex`), not a new migration service. The existing oracle's optional `--migration-from-released` first uses the verified released binary to create and corrupt a disposable store through a real body edit, stops that native daemon, then invokes the candidate on the unchanged workspace and requires a format-change full rebuild and exact cold graph/vector/doc equivalence. The following regular no-op must still be a no-op. No manual database corruption, pin bypass or production migration. Source candidate migration execution pending; existing native ADR retention is not separately verified by this fixture.

## Native GREEN (2026-12-07)

- [Direct staged writer, run 47838469126](https://github.com/chris-madsen/Hybrid-RAG/actions/runs/47838469126), exact probe `468b29f375481c47b35064ebf1a3c0a4f941f578`: **24/24** warm/cold comparisons on 1,315 tracked files, three repetitions of eight mutations. All structural identities, node-vector membership and bytes, token-vector bytes and IDF, and 1,062 document candidate rows (baseline) agreed. Body edits, comment edits and definition removal used actual closure repair and semantic rebuild; rename, add definition, new and deleted files used native full fallback. No-op stayed a live-generation no-op.
- [Released-generation migration, run 47839127377](https://github.com/chris-madsen/Hybrid-RAG/actions/runs/47839127377), exact probe `d3f6c4cf907f9e6c05258096f616c8dad134f3d9`: verified released binary produced one orphan via normal body edit. With unchanged source, experimental candidate took native `format_change_reindex` and matched independent cold graph (18,976 nodes, 42,285 edges), all 2,838 node vectors (zero orphans), 3,455 token vectors and 1,062 doc candidates. Following no-op and all eight cases passed. The two candidate binary digests differ between independently built jobs; their exact identities are recorded in evidence. No released binary was replaced.

Paired direct-write native CLI median wall times (milliseconds, same job, same binary and snapshot):

| Scenario | Warm | Independent cold | Median paired cold/warm |
| --- | ---: | ---: | ---: |
| No-op | 750.14 | 5500.37 | 7.33 |
| Body edit | 2495.60 | 5504.74 | 2.20 |
| Comment edit | 2496.37 | 5499.78 | 2.20 |
| Remove definition | 2493.26 | 5499.10 | 2.21 |
| Rename | 5499.98 | 5501.09 | 1.00 |
| Add definition | 5495.12 | 5506.16 | 1.00 |
| New file | 5498.43 | 5507.11 | 1.00 |
| Delete file | 5504.05 | 5500.71 | 1.00 |

This is incremental-vs-full latency, **not** a speedup over the defective released incremental algorithm, and not model-token savings. The new semantic rebuild costs about 1.4 seconds in the paired closure samples. The runtime still pins official v0.12.1. Broader corpus, semantic edge properties, search ranking, fast/moderate modes, cancellation/rollback and ADR retention must be independently qualified before considering a runtime candidate. No actual model call or deployment acceptance.

Evidence: `native-staged-semantic-green-2026-12-07.json` and `native-semantic-migration-green-2026-12-07.json`.

## Follow-up: scored edge equivalence and actual startup profiling

Structural identity and vector equality alone do not prove that native graph traversal weights match. Extend the existing oracle to compare exact canonical JSON payloads for all SIMILAR_TO and SEMANTICALLY_RELATED edges, with nonempty cold evidence and differing examples on RED. Retain all earlier vector, doc-candidate, migration and route assertions. Instrument the existing real supervisor fingerprint call using native profiling macros, without changing its digest, frequency, authorization, process isolation, or test-seam behavior. Record worker fingerprint time separately from the top pass timings. Do not optimize the fingerprint until measured. No new runtime or dependency. Qualification pending.

## Scored edges and startup profile GREEN

[Run 47841965414](https://github.com/chris-madsen/Hybrid-RAG/actions/runs/47841965414), exact probe `1c11e73900b12ca2d149d7f07f1b9725ed4b60fa`, native candidate SHA-256 `fc79032cf809dbe0589d650e9e45e8572b246ec1c51182acca2851ed7a32b6c4`: 24/24 cases matched scored native edge JSON, structural identities, vector payloads and document candidates. Native migration from one released orphan also passed, followed by a live no-op. No-op samples 739.53 / 746.17 / 745.31 ms; worker executable fingerprint 232 / 234 / 332 ms respectively. Median fingerprint 234 ms (31% of median wall time); discovery 37 ms, manifest hash 7 ms. Native timings are nested and not additive. CLI frontend startup and other coordination are not isolated by this worker-only measurement. Preserve exact executable verification and native cohort/worker semantics; compare persistent connected transport before changing identity checks. Evidence: native-scored-edge-profile-green-2026-12-07.json. No token savings or production pin change.

## Follow-up: native ranked retrieval oracle

Database equality is not a sufficient assertion for retrieval behavior: row order, FTS ranking, vector top-k tie-breaking and pagination are observable. The optional existing-probe flag `--ranked-search` compares four actual native search pages (BM25 and semantic, exact current synthetic marker and broader workspace/refresh vocabulary) between the warmed and independent cold native stores. Require positive marker results, nonempty broad pages, native columns, returned cardinality, no output-budget truncation, stable ordered identities/locations/numeric rank or score and pagination metadata. Preserve differing pages on RED; do not silently sort away ordering differences. Reuse the same native binary and existing cold stores; no new retrieval engine, scorer or runtime behavior. Test execution pending. The added comparisons are diagnostic/qualification, not an LLM quality or economics benchmark.
