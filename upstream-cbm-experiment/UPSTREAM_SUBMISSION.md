# Upstream issue and PR preparation — NOT submitted

The connected GitHub integration returned HTTP 403 for upstream issue creation. This repository branch is a private-to-the-workflow experiment in the sense of not being a merge candidate; its contents are public and synthetic. Upstream requires maintainer discussion of intentional default behavior changes and a human DCO certification. Neither is claimed here.

## Proposed tracking issue

**Title:** search_graph: allow explicitly named variables in unlabelled BM25 without flooding results

### What problem does this solve?

An indexed standalone declaration such as `export const nativeScaleRefreshMarker = 913;` in `src/settings.ts` cannot be found by the unlabelled `search_graph` query `Find nativeScaleRefreshMarker in src/settings.ts.` on current upstream main. The graph outline and explicit `label: Variable` lookup locate the declaration; free-text BM25 does not. This makes the native search incomplete for callers that do not know the node kind in advance.

The existing BM25 exclusion is intentional: File/Folder/Project/Variable path matches can crowd definitions out. See upstream #2386 and merged #2423; the latter resolves explicit label filtering, not unlabelled exact-name discovery. We are asking for a narrowly scoped adjustment, not reporting an accidental typo.

### Proposed solution

Allow a Variable in unlabelled BM25 only if its complete, case-sensitive declared name appears among the existing native query tokens; retain other exclusions. Apply the existing exact-name rank tier to that admitted declaration, bind token data rather than interpolating it into SQL, and use the same filter in rank/count. When the candidate window is saturated and the exact name exists, reuse the existing exhaustive FTS path rather than silently dropping the definition. Measure the possible additional cost on broad queries and discuss alternatives before landing.

### Alternatives considered

Explicit label requires knowing the kind; blanket Variable inclusion would remove the crowding safeguard; client-side parsing, index duplication and score fusion are out of scope.

### Confirmations

- [x] Existing related issues and merged changes were searched.
- [x] Reproduction uses synthetic public-shareable source.

## Proposed PR body (after maintainer agreement and human sign-off)

### What does this PR do?

Refs: tracking issue to be created after access is available.

**Problem.** `search_graph` can omit an explicitly named Variable despite a successful index, outline and exact source read. `BM25_UNLABELLED_EXCLUSION` rejects the label unconditionally on unlabelled queries.

**Change.** Reuse the native token list and exact-name rank tier; admit only case-sensitive whole declared Variable names. Share the exclusion predicate in rank/count; preserve explicit-label behavior and other unlabelled noise exclusions. Probe the existing `(project,name)` index for exact variables when the native window saturates and reuse the existing exhaustive path. No new dependency or secondary ranking engine.

**Regression.** Extend the existing native MCP fixture and tests with an exact-name natural-language query, partial and case-negative controls, and a 2,001-function saturated window. The production-binary oracle additionally indexes two Git-backed TypeScript fixtures, verifies both same-named declarations and snippets, exercises stable pagination, and tests a 2,105-function crowd.

**Observed initial prototype validation.** [Exact baseline and initial candidate E2E](https://github.com/chris-madsen/Hybrid-RAG/actions/runs/46387105343) at upstream d5e39e5: baseline 0/4, candidate 4/4 expected variable hits across two corpora, natural and direct queries both checked. Initial candidate binary SHA-256 `074a008ec50b757f3ebe8659c269b8d976ebec8e7ca87fb86f6c25b13a9f4310`; baseline `163eb19b0788a8841cbe8f31a7c11623d4a1473c1bd1ce5ad381366b7cc07f18`. The updated source includes an explicit existing-index selection discovered during SQL-plan review; this version needs its own E2E and C-suite result. Full upstream sanitizer suite, upstream lint and representative corpus performance comparison are not yet certified.

AI assistance: prepared with ChatGPT; human contributor review and responsibility are required.

### Checklist (current evidence, not a submission certification)

- [ ] Every commit is signed off (`git commit -s`) — human DCO certification required.
- [ ] Full tests pass locally (`make -f Makefile.cbm test` / `scripts/test.sh`).
- [ ] Lint passes (`make -f Makefile.cbm lint-ci`).
- [x] New behavior is covered by a production-binary reproduce-first E2E oracle; native C regression cases are prepared, exact updated-head evidence pending.
