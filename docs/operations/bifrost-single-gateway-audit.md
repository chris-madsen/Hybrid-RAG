# Bifröst single-generation-route and ACE policy-boundary audit

**Source baseline:** `main@68b0ad3539303126555ad122a944bfbea8b5f7dd` after PR #442. This is a source-level ownership audit, not a live provider-wire or native-agent acceptance report. Current authority: [ADR-021](../references/ADR-021-bifrost-single-gateway-ace-context-service.md), [current architecture](current-architecture.md), and the [integrated review](../reviews/2026-12-04-ncbm-integrated-review.md).

## Runtime ownership

| Capability | Current owner | ACE/Bifröst boundary |
|---|---|---|
| Hermes subscription OAuth and native agent loop | Hermes + ChatGPT/Codex | ACE does not validate, refresh or replace the bearer |
| Native code discovery | Original upstream CBM tools, skill and scoped hooks in Hermes | Hermes chooses operations; CBM owns indexing, discovery, ranking and results; ACE has no automatic code query/injection path |
| Native HTTP ingress, Responses dispatch, retries, streaming and accounting | Bifröst | Sole model-generation route; no direct provider, API-key or Chat/Completions fallback |
| Request admission | ACE TypeScript/Effect through the thin Go connector | Authenticated loopback `ace.context.v3` `project` operation admits original request bytes under route/source/data policy; legacy operation name does not mean retrieval or body projection |
| Physical send and retry | Bifröst final-send guard + ACE single-use decision | Fresh authorization against exact final body, provider/model/destination and attempt identity for every physical send |
| Document retrieval and temporal memory | Vertex adapter and Graphiti/FalkorDB target | Separate opt-in/document and not-configured temporal capabilities; neither is combined with native CBM by this path |

## Request boundary

```text
Hermes request, including native CBM tool conversation
  -> Bifröst subscription-native Responses ingress
  -> ACE policy-only unchanged-body admission and receipt
  -> Bifröst per-physical-send guard + fresh ACE attempt decision
  -> exact configured provider route
```

ACE does not generate a second model request, run CBM retrieval for every request, append a developer message or create an ACE model tool. A policy receipt is not a CBM result, verified source provenance, path-isolation proof or provider-delivery receipt. Unknown route, changed body, policy denial, missing receipt or uncertainty blocks dispatch.

## Evidence and open limitations

The integrated review records the native lifecycle/admission probes and exact tested revisions. They do not prove installed Hermes activation, model-selected CBM operations, source/path isolation, final real provider bytes, streaming/cancellation, accepted task quality or token economics. The G11 C08 treatment-activation gate is BLOCKED until Harbor distinguishes baseline and native-CBM treatments. Recheck hosted checks against their exact head SHA before citing them for another revision; no 5x saving or production-readiness claim follows from this audit.