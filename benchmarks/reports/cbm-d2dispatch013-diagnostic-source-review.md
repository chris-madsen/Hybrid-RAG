# D2 retained-pair diagnostic source review — 2026-12-10

Run: cbm-medium-20261210-d2dispatch013. Source: tRPC 05ad118fd697c28a596690cb6b071b6d5cb6dbd5. Oracle v3 SHA-256: b6d46b08ee9a9e9c954234b210171373778c3d5d13c919e3975eb21e9cec9369.

This is a non-blind diagnostic review of retained final ATIF answers, not a new experiment or independent acceptance. Both answers exactly matched the final assistant message in their native Hermes exports. Existing reward artifact_integrity=1 is not semantic quality. The source files below were fetched at the pinned revision and inspected directly.

| Arm | Final answer SHA-256 | Diagnostic grade |
| --- | --- | --- |
| Native | 70dff5a4e38356c626cc7c476d58aa3bcdd58f08b051b52b3e210537d1dee3a1 | PARTIAL |
| CBM | 8cb3ccb1c72fd36c8d68a691f21ae26b0fe3f93944e7eee2e132638bed209f8a | PARTIAL |

Both have the core HTTP distinction, correct re-export distinction and some immediate callee relationships, but neither earns PASS. Native incorrectly asserts that the only implementation call site is the definition and fails to report all five direct/alias invocations; CBM reports three real direct caller symbols but omits both alias calls. CBM also omits callRecursive and lazyRouter.load; Native reports callRecursive but omits the conditional lazy load and TRPCError construction. Both mention proc(opts); CBM places it downstream rather than explicitly listing it as an immediate call. Neither provides complete precise source citations and depth-two traversal. Partial is the diagnostic judgment because both preserve the central call-path distinction; this is not independent blinded grading.

| Source evidence at pinned revision | Native | CBM |
| --- | --- | --- |
| packages/client/src/links/localLink.ts:128, runProcedure (callProcedure) | Missing | Symbol only |
| packages/next/src/app-dir/links/nextCache.ts:77, callProc (callProcedure) | Missing | Symbol only |
| packages/react-query/src/server/ssgProxy.ts:116, query (callProcedure) | Missing | Symbol only |
| packages/server/src/@trpc/server/index.ts:78, callTRPCProcedure alias re-export | Correct, no line | Correct, no line |
| packages/server/src/adapters/ws.ts:617, execute (callTRPCProcedure) | Missing | Missing |
| packages/tanstack-react-query/src/internals/createOptionsProxy.ts:439 (callTRPCProcedure) | Missing | Missing |
| packages/server/src/unstable-core-do-not-import/router.ts:483,486,489-492,501-504,507 | Missing TRPCError and exact lines | TRPCError and first two calls; proc(opts) discussed outside immediate list; no exact lines |
| router.ts:451-465, conditional lazyRouter.load (actual call at 463) | Missing | Missing |
| procedureBuilder.ts:770, callRecursive after proc(opts) | Correct, no line | Missing |
| http/resolveResponse.ts:529-536, direct proc invocation, not callProcedure | Correct, no line | Correct concept, cited 526-534 overlaps but omits final arguments |
| http/resolveResponse.ts:584,900, getErrorShape separate error handling | Correct, no line | Correct, cited |

The second-depth caller evidence is also incomplete. Source examples include localLink.ts:177,247 (runProcedure), nextCache.ts:92-98 (callback and direct invocation), ssgProxy.ts:185-199 (queryFn/infiniteQueryFn). CBM names four second-depth graph results but does not address the alias branches. Do not equate these examples with a proof of exhaustive graph recall.

Verified Git blob hashes of inspected public pinned files:

- router.ts: 9e303c25bc5973e29af9cff32d7b869c2cf323d7
- http/resolveResponse.ts: fe8782ab9b76a157e1c2d87cfd21789eb83d1818
- procedureBuilder.ts: c730a0533e6f8b02dd8040884e3affc15377a0e1
- middleware.ts: 3abc231fd2b73cf87b57061ecb9f034beb7ff761
- localLink.ts: 6a1dc6fbfa60545bf4b94aaf954e78a3fe8ab6b3
- nextCache.ts: 24fc0390e817d4afd6b225a8323c46b632ef304b
- ssgProxy.ts: 26c2ab160e00a79a8c3489c372e8f9150b906c2e
- @trpc/server/index.ts: 9a4660448ea4561a09d7db6be4cafffa5d001c93
- ws.ts: 6133ccefcab7c602761283872d80817011c71e27
- createOptionsProxy.ts: e3b9ce0df7e9c80421defa7705b9fd14f3232f1a

Retained artifact hashes:

| Arm | ATIF SHA-256 | Hermes export SHA-256 |
| --- | --- | --- |
| Native | 0499c92a58b5b8c5d4c120a9b4df083085e87d4ebccafeec1c2509ca4f243a0d | cda1163a900757e68a2f2f92494d2312a0ae21ae497a9f0e2bf5d1cebdcc31d8 |
| CBM | 89bf28a27ac335cbafb57121715e9e6a5286eca397e88e2532ae6008bdd4c498 | 3e5ca7773085deab4585de08438aa43776e1da75e7056ca923f8144cb493ddf6 |

Reported session total tokens Native 64,440; CBM 100,262. Both have zero accepted PASS tasks under this diagnostic assessment. No per-accepted-task savings factor can be calculated. Physical provider usage and independent blinded review remain unverified. Historical raw artifacts and frozen oracle remain unchanged.
