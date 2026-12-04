# NCBM worker 3 — independent lexical retrieval retirement

Source baseline: `7c04d95fce717a3e641b21e141d5a0b0eca13349`. Owner instruction: implement worker 3 (NCBM-07a–07c) and publish ordinary PRs. Governing [replacement plan](../plans/2026-12-04-native-cbm-integration-replacement.md), acceptance NCBM-A08. This is the first independently removable slice, not cutover acceptance.

## Dependency and source inventory

The merged plan authorizes independent preparation but prohibits destructive removal of the supported projector before NCBM-03 and NCBM-05. At the inspected baseline no worker 1/2 implementation PR was present; #436 (security/recovery), #437 (interim projection), #423 (outline integrity) and #410 (LSP research) were still open. No changes to those branches, shared files, signed receipts or independent provider interfaces. The active runtime at src/bin/ace-runtime.ts:367,459 still builds its structural inventory and composes makeNativeCbmContextProvider. Do not remove its current required dependencies yet.

| Component | Disposition in this slice | Observed consumer or obligation |
|---|---|---|
| src/adapters/local-context-provider.ts, makeLocalContextProvider, LocalContextProviderOptions | DELETE | File identifies itself as test/spike-only, not production composition or public package exports. Observed caller in test/retrieval-memory-routing.contracts.test.ts. Its fallback implements its own lexical rank/selection and cannot be an upstream parity oracle. |
| src/domain/retrieval.ts searchCode, queryTerms, CurrentDigestLookup | DELETE | Local fallback and its dedicated lexical tests; not CBM native search. Remove the exported implementation (package.json is private), not replace it with a wrapper or mock lexical ranker. |
| RankedCandidate, CandidateFreshness, evidenceFromCandidate | KEEP FOR DEPENDENCY | src/adapters/codebase-memory-graph.ts:324–331 returns native-ranked results; src/adapters/native-cbm-context-provider.ts:442 constructs verified evidence; src/application/ports.ts:56 and workspace-sync.ts:76 consume RankedCandidate. Native graph contract and source verification tests own remaining obligations. Revisit at 07a/07b. |
| createCodeIndex, candidate identity and local-code-index.ts | KEEP FOR DEPENDENCY | ace-runtime.ts:367 and structural index tests; active index generation/source manifest remains necessary until native replacement. RVC-01 preserves duplicate identity rejection; RVC-03 retains exact source binding independent of ranking. |
| planNativeCbmSearchMode, keyword heuristics, candidateLimit, searchRows | BLOCKED for final deletion | Active provider calls them. Replacement must come from 03/05; no semantics or new caps introduced here. |
| Native CBM CLI/structural adapter, index sync, context assembly/delivery/transform, old configuration and wire hooks | BLOCKED for final deletion | Actual composition, source checks and 05/06 authorization/attribution migration. Do not delete independent memory/document/LSP or immutable benchmark evidence. |

The retained source-verification obligations have existing native test owners: test/native-cbm-source-verification.contracts.test.ts (exact source and final reread, stale refresh, incomplete coverage), test/native-cbm-zero-hit.contracts.test.ts, test/source-coverage.contracts.test.ts (authoritative manifest and optional/required source outcomes), test/index-state.contracts.test.ts and test/utf8-source-span.contracts.test.ts. No new retrieval algorithm is introduced. Removed lexical behavior assertions are obsolete; the remaining independent merge, memory, route and provider tests stay intact. The new negative architecture case belongs to test/native-runtime-retirement.contracts.test.ts.

## Phase and review evidence

- 07a: PARTIAL; removes independent lexical fallback, not active CBM planner. 07b/07c: BLOCKED pending replacement and evidence handoffs; consumer inventory started. No A08 acceptance claim.
- RED: static source observation at pinned baseline: exported searchCode and local provider file exist, so the proposed negative source oracle is violated. Actual Node test RED not run (no local repository/dependencies).
- BUILD: hosted affected checks required; local DNS cannot resolve github.com and no local checkout is available, so registered local worktree lifecycle, npm run test:affected and npm run verify:pr are NOT RUN here. GitHub Git-object branch based on exact main is the publication mechanism, not attestation of local worktree registration. Search endpoints returned no matches even for verified known symbols, so absence of additional references is not certified by search; inspect exact-head compiler/affected CI and remaining repository references before merge.
- ARCH: removes an obsolete alternate lexical search and provider, retains active composition until authorized handoffs; no replacement abstraction or shared-file changes.
- SEC: existing source authorization, exact read, digest/range checking, provider admission and denied paths unchanged. No model egress, live execution or private benchmark access. Independent security review and native integration remain unverified.
- PLAN: scoped independent retirement only. Complete consumer inventory and negative reachability proof remain required for the rest of 07a–07c. No release/economics status changed.
