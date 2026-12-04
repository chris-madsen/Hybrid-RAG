# ACE Bifröst provider-boundary connector

**Current architecture:** Hermes uses its subscription-native Responses client and the original upstream Codebase Memory tools for code discovery. Bifröst remains the sole model-generation route. The Go connector and local TypeSpec `ace.context.v3` service provide policy-only admission and final physical-send authorization; they do not retrieve code for a request or modify its body.

For the current decision and readiness, see [ADR-021](../../../docs/references/ADR-021-bifrost-single-gateway-ace-context-service.md), [current architecture](../../../docs/operations/current-architecture.md), the [subscription runbook](../../../docs/operations/gateway-subscription-oauth.md), and the [G11 tracker](../../../openspec/changes/013-gateway-g11-production-acceptance/tasks.md).

## Ownership

- **Hermes** owns subscription OAuth, the native Responses agent loop, tool choice/result handling, compaction, delegation and local execution. It invokes only the original upstream CBM tool surface approved for code discovery; ACE does not expose a generic agent tool service.
- **Codebase Memory** owns code indexing, structural/graph/semantic/BM25 discovery, ranking, pagination and native results. CBM results remain ordinary Hermes tool results.
- **Bifröst** owns HTTP ingress, bearer forwarding, provider route, retries, streaming, provider response and usage accounting. Hermes must use the exact subscription passthrough route; there is no direct-provider or API-key fallback.
- **ACE** receives the original Bifröst-visible native request for workspace, source/data and destination policy. The policy-only admission receipt binds the unchanged body and route. A separate single-use authorization is required for every physical attempt, including retries.

## Request boundary

```text
Hermes native Responses request (including any native CBM tool result)
  -> Bifröst ChatGPT subscription passthrough
  -> Go connector calls ACE context v3 for policy-only admission
  -> Bifröst preserves the original request body and route binding
  -> Bifröst physical-send guard obtains a fresh ACE attempt decision
  -> configured ChatGPT/Codex subscription destination
```

The local `/internal/ace-context/v3/project` path retains its historical operation name; it now returns policy-only admission for the unchanged native request. It is not a model-facing endpoint, CBM query, context-injection API, retrieval receipt or provider delivery receipt. `PREPARED` does not permit a send. Final-attempt authorization must bind the actual serialized body, provider/model/destination, source/data policy and single-use attempt identity. Unknown routes, altered bytes, missing or invalid receipts, policy uncertainty and audit failure fail closed.

Hermes owns its ChatGPT/Codex subscription bearer. ACE neither authenticates nor refreshes that bearer, and the connector must not substitute API-key billing. The supported Hermes subscription destination is the exact native Responses route in the [subscription runbook](../../../docs/operations/gateway-subscription-oauth.md). Bifröst and ACE deployments use their separate process-to-process secret; do not copy provider OAuth into ACE or logs.

## Security and evidence limits

The connector applies source/data policy to the original request, including native CBM tool results where they are present. A policy decision does not certify that CBM, a workspace selector, or Hermes is confined to the intended filesystem paths. `CBM_ALLOWED_ROOT`, a trusted-workspace approval, HMAC binding or shared worktree is not independent path-isolation proof. The native source boundary and integrated evaluation remain open acceptance items.

Local Go/TypeScript tests, mocked provider bytes, a built plugin, and CI lifecycle probes establish only their tested contracts and revisions. They do not prove installed Hermes activation, model-selected CBM calls, real ChatGPT response/streaming, cancellation behavior, accepted task quality or token economics. The integrated review marks the distinct-treatment Harbor gate blocked; no savings or production-readiness claim follows from the migration merge.

See the [integrated review](../../../docs/reviews/2026-12-04-ncbm-integrated-review.md) and [native CBM integration plan](../../../docs/plans/2026-12-04-native-cbm-integration-replacement.md) for tested revisions, retained evidence and remaining gates.