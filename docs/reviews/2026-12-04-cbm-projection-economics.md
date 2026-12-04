# CBM integration economics: source audit and narrowed corrective candidate

## Observation and limits

D5-r1 attempt 4 reports 1,218,230 total ACE tokens versus 379,515 baseline (3.21x), and 1,139,424 versus 63,326 uncached prompt tokens (17.99x). Treatment used 18 model responses versus 11 and 23 terminal calls versus 18. These are descriptive observations; private per-request raw artifacts and the live cluster are not available in this review environment.

The pinned [CBM design](https://github.com/DeusData/codebase-memory-mcp/blob/v0.12.1/README.md#how-it-works) explicitly puts operation selection in the native tool client/agent. CBM itself provides native graph, ranking, compact output, exact source lookup and continuation. The [evaluation plan](https://github.com/DeusData/codebase-memory-mcp/blob/v0.12.1/docs/EVALUATION_PLAN.md) exercises different native operations rather than one mandatory top-k search. The published 120x figure is a distinct five-query observation, not a universal target.

## Static root causes at 8bfa1a3

- Every tool result became the next CBM search query instead of the visible user task.
- Every request added a potentially different developer message at input index zero, disrupting the native transcript prefix. The provider-cache effect requires live measurement.
- Native code retrieval automatically calls search_graph and materializes ranked spans; the application does not implement the upstream agent-selected graph exploration loop.
- The application-owned planNativeCbmSearchMode uses locator heuristics, a stop-word list and keyword limits. This is not upstream operation selection.
- Bifröst owns the provider transport and policy hook, not semantic ranking. The current projection hook does initiate retrieval on each model request.

## Owner correction (2026-12-04)

Do not add independent semantic routing or fixed context ceilings in ACE to force token reductions. The previous PR candidate's 8192 estimated token/32 KiB context caps, 4096-byte fallback bound, terminal-schema heuristic, source-reference delivery mode and explicit-concept regex have been withdrawn. Preserve full verified context under the pre-existing protocol bounds; do not infer source-reader capability from a tool schema. No production claim is made. Existing main-branch retrieval heuristics are not endorsed as the final architecture.

This narrowed PR retains only the original transcript prefix, visible-user task anchoring for the existing compatibility path, and source-redacted byte telemetry. It does not claim to implement native CBM exploration. Output-only requests retain pre-existing compatibility. The existing required retrieval and policy checks are not weakened. ACE and Bifröst must be deployed together for the suffix-placement invariant.

## Architecture decision still required

The existing AGENTS.md prohibits agent/model-selected CBM tools and assigns operation selection to ACE. That is incompatible with upstream's original agent-selected tool loop unless the owner explicitly revises the earlier decision. The owner now requires upstream-native behavior and a transport-only Bifröst. The preferred proposal is Hermes' existing native tool client connected to the pinned workspace-scoped CBM runtime, with Bifröst remaining the single LLM egress route. Do not invent a second semantic planner, synthetic tool responses or redundant context-injection path. Before implementing, explicitly reconcile the old prohibition, worktree/project binding, source-policy and final-send authorization, and read-only versus mutating native tools. Preserve the existing source isolation and security invariants.

## Verification

Run the focused PR gate on the exact new head. The earlier candidate's results do not certify the narrowed change. Live Hermes/CBM integration and paired token/quality experiments remain NOT RUN here. No benchmark or production approval is implied.

## Follow-up semantic review

The interim task anchor no longer falls back to an older user turn or tool output if the latest user item is blank or image-only. Go and TypeScript also agree on skipping non-string text blocks. Tool-only continuation compatibility applies only when no user item is present. This correction is for the interim branch only; the native-only migration in #441 removes query extraction and injection entirely. Do not reintroduce the compatibility projector into that route.
