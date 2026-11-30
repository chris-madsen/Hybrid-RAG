# CBM upstream submission

Drafts for the upstream issue and PR. Neither has been submitted. GitHub returned HTTP 403 when the integration tried to create the issue. The maintainer has not yet agreed to the proposed change, and the contributor has not signed off under the DCO.

## Issue draft

Title: search_graph: allow explicitly named variables in unlabelled BM25

### What problem does this solve?

An unlabelled `search_graph` query can miss a variable even when the query contains its exact name and the variable is already indexed.

Reproduced on upstream main at [d5e39e5](https://github.com/DeusData/codebase-memory-mcp/commit/d5e39e5a4838bbc6988dae487dbdb75fa914b64f). Create a Git repository containing `src/settings.ts`:

```ts
export const nativeScaleRefreshMarker = 913;
```

Index the repository with `index_repository`. Using the returned project name, compare these calls:

```text
get_file_outline {"project":"<project>","file_path":"src/settings.ts","format":"json"}
search_graph {"project":"<project>","query":"Find nativeScaleRefreshMarker in src/settings.ts.","format":"json","limit":6}
search_graph {"project":"<project>","query":"nativeScaleRefreshMarker","label":"Variable","format":"json","limit":6}
```

The outline and the label-scoped search find the declaration. The unlabelled query omits it. The caller has to know the node's label before searching.

`BM25_UNLABELLED_EXCLUSION` deliberately excludes File, Folder, Variable and Project nodes to keep path matches from crowding out definitions. [#2386](https://github.com/DeusData/codebase-memory-mcp/issues/2386) and [PR #2423](https://github.com/DeusData/codebase-memory-mcp/pull/2423) address label-scoped searches. The unlabelled case remains.

### Proposed solution

Could unlabelled BM25 admit a Variable when its complete, case-sensitive declared name appears in the query's existing token list?

The [prototype](https://github.com/chris-madsen/codebase-memory-mcp/compare/d5e39e5a4838bbc6988dae487dbdb75fa914b64f...873e31503355584cbfc902f20417f379747e327a) keeps the other exclusions and uses the existing exact-name rank boost. The ranked query and count query share the same predicate. Tokens are bound as SQL parameters.

When the 2,000-candidate window is saturated, an indexed lookup for a named variable can trigger the existing exhaustive FTS path. This avoids dropping the declaration outside the window. It may make broad queries more expensive; that trade-off still needs a benchmark and maintainer feedback.

The [E2E comparison](https://github.com/chris-madsen/Hybrid-RAG/actions/runs/46388401070) uses real binaries built from source. Across two synthetic Git repositories, the unmodified binary found none of the four expected variable hits; the patched binary found all four. Direct and natural-language queries were both tested. One fixture includes 2,105 competing functions.

### Alternatives considered

Passing `label: Variable` works when the caller already knows the node kind. Including every variable would undo the existing protection against path noise. Client-side parsing, a second index and score fusion would move search logic out of CBM.

### Confirmations

- [x] Searched existing issues and related changes.
- [x] The reproduction uses synthetic, shareable source code.

Prepared with ChatGPT.

## PR draft

Submit after the maintainer agrees to the change, validation is complete and the human contributor signs off.

Title: fix(search): include explicitly named variables in unlabelled BM25

### What does this PR do?

Fixes #<tracking-issue-number> (replace before submission).

Unlabelled BM25 currently excludes Variable nodes even if their exact declared names appear in the query. This PR admits those exact, case-sensitive names while keeping File, Folder, Project and unrelated Variable nodes out of the results. Explicit label searches are unchanged.

The change uses the existing native tokenizer and exact-name rank boost. Both BM25 statements use the same filter. For saturated candidate windows, a lookup through the existing `(project,name)` index checks whether an explicitly named Variable exists. If it does, the search uses the existing exhaustive FTS path. There are no new dependencies or separate ranking engines.

### Tests

Two regression tests extend `tests/test_mcp.c`:

- `tool_search_graph_bm25_unlabelled_exact_variable`: natural-language exact-name lookup, rank order, partial-name and case-negative checks.
- `tool_search_graph_bm25_exact_variable_saturated_window`: exact-name lookup with 2,001 competing functions, including count and continuation metadata.

The production-binary E2E also verifies source snippets for two same-named variables in separate files, pagination, and a fixture with 2,105 competing functions.

Results from [the updated E2E and MCP suite](https://github.com/chris-madsen/Hybrid-RAG/actions/runs/46388401070), on GitHub Actions Ubuntu runners:

| Check | Baseline | Patched |
| --- | --- | --- |
| Expected variable hits in two corpora | 0/4 | 4/4 |
| Native MCP suite | Not run in this comparison | 441 passed, 4 skipped, 0 failed |

Both new C tests passed. The baseline E2E reached the expected missing-variable failure after its controls passed.

The full sanitizer suite and CI lint for [fork commit 873e315](https://github.com/chris-madsen/codebase-memory-mcp/commit/873e31503355584cbfc902f20417f379747e327a) are tracked in [this run](https://github.com/chris-madsen/Hybrid-RAG/actions/runs/46391599416). Neither was complete when this draft was updated. A representative public-corpus ranking and latency comparison is still outstanding.

### Checklist

- [ ] Every commit is signed off (`git commit -s`); human DCO certification required.
- [ ] Tests pass locally (`make -f Makefile.cbm test` / `scripts/test.sh`).
- [ ] Lint passes (`make -f Makefile.cbm lint-ci`).
- [x] New behavior is covered by a test (reproduce-first E2E and native C regression tests).

Written with the help of ChatGPT. Human review and DCO sign-off are still pending.

## Earlier prototype evidence (internal reference)

The [initial E2E run](https://github.com/chris-madsen/Hybrid-RAG/actions/runs/46387105343) at upstream d5e39e5 also returned 0/4 baseline hits and 4/4 candidate hits across both corpora. Binary SHA-256 values:

- Initial candidate: `074a008ec50b757f3ebe8659c269b8d976ebec8e7ca87fb86f6c25b13a9f4310`
- Baseline: `163eb19b0788a8841cbe8f31a7c11623d4a1473c1bd1ce5ad381366b7cc07f18`

The later candidate explicitly selects the existing name index. Its E2E and native MCP suite passed in run 46388401070. The earlier hashes apply only to the initial builds.
