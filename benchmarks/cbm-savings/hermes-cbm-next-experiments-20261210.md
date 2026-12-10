# Follow-up experiment plan: Hermes loop and CBM re-export coverage

Status: proposed research sequence, not a production decision or acceptance claim.
Evidence: [native request replay, pruning and re-export coverage](hermes-loop-and-cbm-reexports-20261210.md), [prior trajectory audit](hermes-retained-trajectory-audit-20261210.md).

## 1. Close the native CBM resolver gap

- Inspect the pinned fork's actual import/export extraction, qualified-name resolver, and sequential/parallel call passes; compare the relevant licensed upstream implementation and tests before writing a patch. Do not invent a separate resolver in ACE.
- Preserve the exact 11-case fixture as a regression oracle. Add negative controls for same-name declarations in different modules, local shadows, ambiguous star exports and cyclic re-exports. Validate the TypeScript fixtures with the native compiler when available.
- Demonstrate the failing and corrected exact directed CALLS sets, not just index status or node counts. Separate explicit tsconfig paths from bare workspace/package exports. Test sequential/parallel parity and applicable index modes, then the existing native regression suites.
- Investigate why unresolved_calls_count is 1 despite seven missing expected edges; report its real semantics. Do not label every absent edge as a known runtime call.
- Merge only reviewed native changes. Re-pin the exact merged binary and build inputs in ACE; preserve all historical manifests and PVCs. Coordinate with other CBM contributors before changing overlapping files.

## 2. Compare native disclosure modes in live paired trials

Use the already supported Tool Search off control and eager-core-manifest mode, not a new bridge. The retained replay suggests a close tradeoff once the unnecessary two search rounds are removed.

- Freeze three separate conditions: six-tool native baseline; all 12 authorized CBM tools directly exposed; all 12 via native deferred disclosure. Baseline remains unchanged across conditions. No removal of original tools or source evidence.
- First run D1 and D2 on the same immutable tRPC revision and exact newest published Runner/CBM source, model/effort, policy and task instructions. Use separate output claims and preregister order/repetitions, including warm/cold cache conditions when measurable without affecting other workloads.
- For deferred, inspect whether the existing manifest's exact names are used without search. If researching a stock skill wording change, evaluate it as its own explicitly versioned treatment, preserve skill semantics and obtain the required review before making a default. Never modify frozen evaluation questions or historical sessions to manufacture a favorable result.
- Collect gross and cached/uncached input, output/reasoning, provider retries/failed requests, logical and physical calls, result bytes, auxiliary usage, latency, and independent blinded source-oracle grades. Keep reported versus physical usage separate; missing usage/quality remains UNKNOWN.
- Advance to D1–D5 repeats only after a working pair and confirmed provider usage route. Decide based on tokens per accepted task, not schema bytes or one favorable run. No 5x claim unless preregistered acceptance is met.

## 3. Long-context native compression

The three retained short sessions did not benefit from ordinary proactive prune in offline replay. Lowering its gates aggressively replaced unique evidence, and native source documents cache-prefix breaks.

- First identify retained long, multi-turn workloads where per-request context (not cumulative usage) exceeds the native trigger.
- Compare unmodified native behavior with an explicit native proactive-prune candidate; hold the normal baseline, model, tools and source fixed. Preserve source evidence and validate recoverability; keep summary-based and deterministic pruning distinct.
- Record pre/post per-request context, cache rewarm, auxiliary summarization usage, repeated retrieval, answer quality and wall time. Include no-op and failure behavior. Do not enable a lower threshold globally from the short replay.

## 4. Concurrency and delegation

- Retain the single OAuth refresh transaction invariant and original Bifrost-only provider route. The previous audit found the existing cluster-wide lease spans the model session, so raising Harbor workers alone is not a demonstrated throughput improvement.
- Independently qualify native same-workspace Hermes child tool inheritance, scope, cancellation and parent/child usage aggregation, including no CBM access in the baseline. Do not use unsupported isolated child workspace routing.
- Treat parallel Harbor trial admission and child delegation as separate experiments. No lease weakening, new credentials route, or Gateway modification in this research track.

## 5. Independent holdouts

After the first correct tRPC A/B results, inspect original CBM evaluation tasks for Django and Linux and the official SWE-QA / RepoProbe sources and licenses. Freeze exact source/task/oracle identities, run a small representative held-out set, independently grade correctness, then expand. No cherry-picking or tuning on the held-out answers.

## Completion gates

Research artifacts, native regression evidence, immutable image/source provenance, matched trials, and independent grades are separate gates. The current report establishes only offline replay and synthetic graph findings. Gateway startup/physical-send metering is a dependency owned by the other worker; do not override it or infer it passed. No runtime change or new provider requests in this PR.
