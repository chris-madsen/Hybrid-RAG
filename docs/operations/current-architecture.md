# ACE current runtime architecture and verification boundary

**Source baseline:** `main@68b0ad3539303126555ad122a944bfbea8b5f7dd` (PR #442, 2026-12-04). The native Hermes/CBM migration is integrated as an implementation candidate. Its source-level integration and local probes do not establish production source isolation, an accepted live Hermes loop, provider-wire certification, or token savings.

## Current runtime paths

```text
Code discovery:
Hermes agent loop <-> original Codebase Memory native tools / skill / hooks <-> CBM local index
       | Hermes selects operations and arguments; CBM owns parsing, discovery, ranking,
       | pagination/continuation, indexing and native results
       +-> tool results return through Hermes' native Responses loop

Model generation and policy:
Hermes native Responses request
  -> Bifröst subscription passthrough + ACE Go plugin
  -> authenticated loopback ACE context RPC v3 (policy-only admission; original body unchanged)
  -> Bifröst per-physical-send authorization and provider dispatch
  -> ChatGPT/Codex subscription destination
```

Bifröst is the sole model-generation route. ACE does not expose a generic model-invoked tool server, run a code query for each model request, or add code to a Responses body. The native CBM tools are the upstream Codebase Memory tool surface selected by Hermes, not ACE retrieval tools. The policy-only `project` RPC name and historical projection receipts do not mean that code was retrieved or injected. A policy receipt is not a retrieval result, source-path proof, or provider-delivery receipt.

## Ownership and limits

- **Hermes** owns the native agent loop, tool choice/result handling, compaction, delegation, local execution and its subscription OAuth state. The repository integration binds turns and supported child worktrees to a registered local workspace and activates the original CBM tools, skill and scoped hooks.
- **Execution boundary:** Bifröst is part of the ACE system, while Hermes owns native agent execution. The target parallel SDLC adapter uses Hermes Kanban outside ACE Core; it is not an implemented scheduler or readiness claim. See [roadmap](../plans/hermes-native-parallel-sdlc.md).
- **Codebase Memory v0.12.1** owns code parsing, index, graph, semantic and lexical/BM25 discovery, ranking and native result continuation. Do not add a duplicate ACE query planner, ranker, tool server, index or context cap. ACE's retained CLI/graph contract artifacts are not an agent-facing retrieval route.
- **Bifröst** owns HTTP ingress, subscription bearer forwarding, provider route, retries, streaming and model dispatch. Its ACE plugin admits the original native request without code mutation and obtains fresh policy authorization for each physical send.
- **ACE TypeScript/Effect and the Go connector** enforce the internal workspace/source and provider/data policy boundary, bind receipts to the unchanged request and each final attempt, and report typed denials. Missing or uncertain authorization fails closed. This local policy boundary is not a second model gateway.
- **Vertex AI RAG** remains opt-in for authorized project documents; it is not part of the current native CBM code-discovery path. **Graphiti/FalkorDB** remains a target for temporal memory; the Gateway runtime does not provide active Graphiti recall.
- **Independent LSP** contracts and adapters remain deferred research; native CBM tool discovery does not claim LSP-backed definitions.

The native CBM tools can return source material to the Hermes agent through its ordinary tool loop. `CBM_ALLOWED_ROOT`, a workspace selector, HMAC binding, a shared worktree, or a passing hook test alone does not prove path-level isolation or prevent every other local read/execute surface from exposing data. The shared native source boundary and integrated evaluation are explicitly not certified. Preserve the source and destination policy, secret checks, exact unchanged-body binding, `store:false`, and per-physical-send guard.

## Readiness

- PR #442 integrated native Hermes/CBM bootstrap, workspace routing, the original CBM tool surface, policy-only unchanged-body admission and migration review corrections. Native activation and actual model-selected calls in the user's profile still require qualification.
- The integrated review records host CI passes for native lifecycle and admission probes at their tested revisions. Exact-head checks and platform/runtime parity must be read from GitHub at the tested SHA; a local receipt or structural gate is not live provider evidence.
- Workspace/session binding and native worktree checks are implementation candidates. They do not prove a trusted workspace is an isolated source boundary. Full CBM scope, child delegation, compaction, failure and actual execution attribution remain open.
- C03-C05 physical-send and source-policy acceptance, C06 streaming/cancellation, C07 live Hermes behavior and C08 distinct-treatment Harbor quality/economics remain separate gates. The current integrated review marks A10 economics BLOCKED because the existing Harbor adapter does not prove distinct baseline/native treatments. No 5x saving or release readiness is claimed.
- Projection-specific historical evidence does not establish native CBM acceptance. Keep original traces, provider acknowledgements, full-trial usage and independent task scores tied to their exact source/configuration SHA.

See the [native CBM integration plan](../plans/2026-12-04-native-cbm-integration-replacement.md), [integrated review](../reviews/2026-12-04-ncbm-integrated-review.md), [G11 tracker](../../openspec/changes/013-gateway-g11-production-acceptance/tasks.md), [readiness matrix](ace-configuration-and-readiness-matrix.md), and [ADR-021](../references/ADR-021-bifrost-single-gateway-ace-context-service.md).