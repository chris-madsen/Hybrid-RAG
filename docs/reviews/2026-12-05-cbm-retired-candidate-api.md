# Native CBM: remove the remaining historical candidate API

Base: `05a32284a8c62c565273cec631d3c05b064d3029`. Owner direction: do not build a parallel CBM implementation.

## Source and consumer evidence

The old local code index, semantic planner, ranker and automatic gateway retrieval have already been retired. The current policy runtime does not instantiate the graph/structural adapters; the existing retirement regression enforces this. At the base above, repository code search for the five removed exports found only their definition, public wildcard re-export and graph contract tests. The package is private. No production caller is present in the inspected repository; external unpublished consumers were not inspected.

Remove the obsolete qualified-symbol-to-ACE-candidate join and the lexical/semantic/Cypher candidate decoders from the product graph API. In particular the BM25 helper negated upstream rank into an ACE candidate score, even though no runtime consumes this score. The real provider contract now reads the native tables directly in test assertions, retaining native ranks unchanged and preserving explicit graph/semantic evidence. The separate real same-name LSP/source test remains intact; no historical benchmark data is deleted.

The remaining graph/CLI and structural adapters are used by `scripts/repobench-r-adapter.ts` and `scripts/real-same-name-lsp-e2e.ts` for explicitly invoked native outline/source conformance. They delegate index/query operations to the pinned upstream binary and verify exact original source bytes. Do not remove these independent consumers or source integrity checks merely because the files contain CBM in their name. They do not form the Hermes retrieval path.

## Verification and limits

The existing retirement test rejects reintroduction of the removed candidate API. Hosted PR verification is required; real provider contract, Hermes/CBM integration, production isolation and economics are separate gates. This change does not add a refresh controller, indexer, model call, new transport or production activation. No live model or Harbor trial requested.

## Follow-up: remove the dormant domain index

The owner requested a deletion-first audit and a clean upstream-native baseline. At the pinned base, code search for createCodeIndex, indexCandidate, invalidatePath, makeCodeCandidate, makeCandidateId, evidenceFromCandidate, RankedCandidate and RetrievalProvider found no production consumer other than the retired graph helper already removed by this PR. Remove the local index, candidate/rank models and constructors, unused provider stub and candidate-to-evidence conversion. Remove the test of the obsolete index and construct evidence directly for the surviving merge/conflict tests. Extend the existing negative retirement test, not a new suite. Preserve SourceRange for RepoBench, CandidateId and IndexFileIdentity for independent semantic-snapshot verification, and mergeEvidence for non-code providers. No change to admission, native CBM lifecycle, LSP, or historical benchmark records. No runtime token-saving claim: these paths were dormant. Clean native A/B remains a separate empirical gate (three-agent plan C4/B0/B4); the experimental discovery controller must not be enabled in the B arm.

## Follow-up: remove the unused semantic source-cache path

Exact symbol searches found `readVerifiedSemanticSnapshot` only in its own definition and its own tests. The function reused whole source texts from a historical candidate-index manifest; the native runtime does not call it. Remove that function, its five private tests and its now-unreferenced `IndexFileIdentity` / `CandidateId` types. Preserve `semanticSnapshotIdentity`, its identity-change test, and the real same-name LSP E2E consumers. This is not a withdrawal of the independent LSP requirement. Existing source-exact verification and security admission paths are unchanged. Historical benchmark evidence and compatibility DTOs are untouched. No runtime benefit is inferred from dormant code removal.
