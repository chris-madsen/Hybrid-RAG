# V-04 — Runtime and integration

**Governing viewpoint:** VP-04 · **Model kinds:** MK-05, MK-03 · **Concerns:** C-01, C-02, C-03, C-04, C-05, C-06.

**Identity/version:** V-04 v1.4; ACE-AD-001 v1.5; 2026-12-04. **Perspectives:** SP-01, SP-02, SP-03. **Aspects:** AS-01, AS-04, AS-05. **Scope:** current native Hermes/CBM discovery and Bifröst/ACE policy admission, within the [AD boundary](../architecture-description.md).

## Native code-discovery and model-request sequence

~~~mermaid
sequenceDiagram
    participant H as Hermes
    participant C as Original CBM tools
    participant I as CBM local index/daemon
    participant B as Bifröst + Go connector
    participant A as ACE policy RPC
    participant P as ChatGPT/Codex subscription provider

    H->>C: Select native discovery operation and arguments
    C->>I: Query/index using upstream CBM behavior
    I-->>C: Native results and continuation
    C-->>H: Tool result in Hermes loop
    H->>B: Native Responses request with original tool conversation
    B->>A: Authenticated unchanged-body policy admission
    A-->>B: Policy-only receipt or BLOCK
    B->>A: Fresh authorization for exact physical attempt
    A-->>B: Single-use decision or BLOCK
    B->>P: Same authorized request bytes
    P-->>B: Native response / SSE
    B-->>H: Native response / SSE
~~~

Hermes chooses CBM operations; CBM owns discovery, ranking, indexing, result rendering and continuation. ACE does not query CBM for each model request, and the Gateway path does not add code to the body. The internal `project` operation is policy-only admission despite its historic name. Its receipt is not a retrieval result, source-path proof or provider-delivery receipt. Each physical send and retry requires a fresh ACE decision against the exact final body and configured route.

This view describes current source-level ownership. Actual profile activation/model-selected calls, full source-path isolation, provider wire, SSE cancellation and accepted task outcomes remain separately unqualified. See the [native-CBM integrated review](../../reviews/2026-12-04-ncbm-integrated-review.md).

## Contract and ownership

- Hermes uses the ChatGPT/Codex subscription OAuth it owns and targets Bifröst's `/chatgpt_passthrough/backend-api/codex/responses` route.
- Bifröst owns ingress, bearer forwarding, routing, retries, streaming, provider response and usage accounting.
- ACE `ace.context.v3` remains a loopback-only internal Go↔TypeScript policy boundary. It admits the original body unchanged and authorizes source/data policy and each final physical send; it does not dispatch a model request.
- The native CBM tool surface is an upstream Hermes integration for code discovery, not an ACE-owned model tool. CBM source output is native agent-tool output; an ACE policy receipt does not verify its provenance or establish filesystem isolation.
- Vertex document retrieval and Graphiti/FalkorDB memory remain separate capabilities and are not combined with native CBM results in the current request path.

## Native CBM lifecycle

The Hermes bootstrap verifies and activates the original upstream CBM server, skill and scoped hooks for the selected profile. CBM owns its local index, cache and possible detached daemon/workers. A CLI process exit does not prove that the daemon or workers stopped. Workspace/session routing and shared source-boundary isolation require actual native-agent qualification; `CBM_ALLOWED_ROOT`, a signed selector or trusted-workspace approval is not path-isolation proof.

## Supporting sources and evaluation references

[ADR-021](../../references/ADR-021-bifrost-single-gateway-ace-context-service.md), [native runtime architecture](../../operations/current-architecture.md), [CBM integration](../../operations/codebase-memory-provider.md), [subscription route](../../operations/gateway-subscription-oauth.md), [TypeSpec](../../../typespec/context-v3.tsp), [RPC transport](../../../src/transport/context-rpc-http.ts), [policy admission](../../../src/application/responses-projection-service.ts), [attempt authorization](../../../src/application/gateway-attempt-authorization-service.ts), and [Go connector](../../../integrations/bifrost/ace-connector/README.md).

Acceptance remains in [G11 C01–C08](../../../openspec/changes/013-gateway-g11-production-acceptance/tasks.md). Historical phase descriptions and projection receipts do not certify the native path.

## Identified view components

| Component / version | Contents in this view | Governing model kind |
|---|---|---|
| VC-04A v1.3 | Native tool discovery and unchanged-body Gateway sequence | MK-05 |
| VC-04B v1.3 | Policy admission, denial and physical-attempt lifecycle | MK-03 |
| VC-04C v1.1 | Native CBM index/daemon lifecycle | MK-03 |

The [versioned catalog](../viewpoints.md) supplies construction and analysis conventions. Correspondence methods: CR-01, CR-02, CR-03, CR-05.

## Known issues

Real final-wire, full native CBM execution, source-path isolation, cancellation and agent acceptance remain open. See [correspondence results](../correspondences.md). No additional notation deviation is identified in this documentation review.