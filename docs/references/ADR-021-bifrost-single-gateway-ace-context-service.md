# ADR-021 — Bifröst is the sole LLM Gateway; ACE is an internal Context Engine

**Status:** Accepted — explicit owner architecture decision
**Date:** 2026-11-21
**Scope:** Hermes/Codex subscription model requests; ACE+Bifröst integration
**Amends:** ADR-017 implementation details and ADR-020's exact /v1/responses URL restriction; does not restore non-Responses generation.

> **Current owner amendment (2026-12-04).** The 2026-12-04 owner-directed native CBM migration supersedes the older automatic code projection and model-tool prohibition only for original CBM tools in Hermes. Hermes chooses upstream operations; CBM owns discovery, ranking, indexing, continuation and source results. Bifröst is the sole generation route and obtains policy-only admission of the original request bytes, with distinct v2 receipt and independent final physical-send authorization. No automatic ACE code retrieval or additive code injection, generic ACE tool service, alternate provider, or hidden fallback. Preserve independent document/memory contracts and exact-source obligations. Missing source authorization, invalid receipt or policy denial blocks. Workspace trust is explicitly distinguishable from verified path proof and never certifies path isolation. The shared native source boundary and integrated evaluation are not certified. Existing acceptance IDs remain; prior projection-specific evidence does not establish native acceptance.
>
> The original decision and 2026-12-02 CLI amendment below are historical where they conflict with the native cutover. Retain the single subscription route, privacy and physical-send requirements.

## Current amended architecture

The 2026-12-04 owner amendment above is the operative architecture for native code discovery and the Gateway boundary:

1. Hermes invokes the original upstream CBM tools, skill and scoped hooks. Hermes selects operations; CBM owns discovery, ranking, indexing, native result generation and continuation. This is the narrow exception to the former model-tool prohibition; it does not authorize an ACE-owned tool server, retrieval planner, result ranker or second code index.
2. Bifröst remains the only model-generation route and owns subscription forwarding, retries, streaming and provider dispatch. The original Hermes request, including any CBM tool conversation, reaches the provider unchanged.
3. The local `ace.context.v3` `project` operation is policy-only admission despite its historical name. It does not retrieve CBM results, append code or certify source provenance. Its receipt binds the unchanged request and policy outcome; it is not a retrieval or provider-delivery receipt.
4. The connector must preserve the subscription route and obtain fresh single-use ACE authorization for each final physical send, bound to the exact serialized body, provider/model/destination and current data/source policy. Policy failure or uncertainty blocks the send.
5. Workspace trust, HMAC routing, `CBM_ALLOWED_ROOT`, a shared worktree or successful hook execution does not prove path-level isolation. Native source-boundary and integrated evaluation gates remain open.
6. Existing G11 acceptance IDs remain, but projection-specific implementation evidence does not establish native CBM behavior. Use the current OpenSpec acceptance tracker and integrated review for status; no production readiness or fivefold savings follows from the migration merge.

## Historical 2026-11-21 decision and rationale

The following problem statement, original decision details and responsibility table describe the pre-native-CBM automatic projection architecture. Retain them as decision history, not current runtime instructions. In particular, clauses requiring ACE to retrieve/assemble code or add developer evidence are superseded by this amendment. The single Bifröst generation route, subscription-only authentication, exact body protection, data policy and physical-send authorization remain binding.

## Problem

ACE's original local v2 projection API and the Bifröst Go plugin were described as another Gateway. A hard-coded `/v1/responses` requirement in ACE intercepted the API-key-compatible route but rejected Bifröst's already shipped ChatGPT/Codex **subscription OAuth** route. A separate ACE OAuth attestation blocker and SDLC rule then made `ALLOW` unreachable even when the model request was authorized. Duplicating Bifröst's HTTP ingress, OAuth, provider routing, retries, streaming and cost accounting would increase code without improving context quality.

## Owner decision

1. **One LLM Gateway: Bifröst.** Hermes targets Bifröst's existing `/chatgpt_passthrough` base endpoint. Bifröst handles ingress and provider dispatch through `POST /chatgpt_passthrough/backend-api/codex/responses`, forwards the existing ChatGPT subscription bearer to the ChatGPT backend, and owns retries, streaming and provider response semantics. No direct Hermes → ACE generation endpoint or independent ACE model proxy exists.
2. **ACE remains a TS/Effect Context Engine.** CBM, Qdrant, LSP, Vertex document retrieval, source identity, verified context assembly and policy run within ACE. ACE returns only a prepared *additive* context projection and an authorization decision for the actual provider attempt. It never calls the LLM provider and never handles subscription token refresh or billing.
3. **Thin Go connector through Bifröst's maintained hooks.** For the native ChatGPT Responses passthrough, the Bifröst post-auth `HTTPTransportPreHook` invokes ACE's local TypeSpec v3 service to add verified context to the same request. The Bifröst `PreLLMHook` checks the request-bound transport identity; Bifröst's existing terminal physical-send guard obtains ACE's source/data/destination policy decision for each actual final send. This is **not** a second LLM gateway or a second provider request.
4. **Reuse before build.** The exact pinned fork `chris-madsen/bifrost@72f03b4b0d4a93b08e9fc0e5ebfe3447248af2a0` already ships `NewChatGPTPassthroughRouter` and the retained subscriber bearer forwarding in `transports/bifrost-http/integrations/passthrough.go`, as well as the physical-send guard in `core/providers/utils/physicalsend.go`. Do not add an OAuth implementation, alternative API-key routing, a new middleware stack or a private Bifröst fork change merely to consume this route. Change Bifröst itself only if tests demonstrate a missing supported hook, and prefer upstream fixes.
5. **Two native Responses ingress paths, one protocol.** Bifröst's OpenAI-compatible `/v1/responses` remains available as a native protocol in generic contexts; the explicit **Hermes subscription-only** route is `/chatgpt_passthrough/backend-api/codex/responses`. The latter has final provider target `https://chatgpt.com/backend-api/codex/responses` and **must never** fall back to `https://api.openai.com/v1/responses` or another provider. Do not add compatibility aliases, Chat Completions or model-invoked ACE tools.
6. **No fabricated coding-host state.** Session headers are correlation data only, not OAuth authorization. A missing session header may receive a per-request `unattested-` correlation identity; it must not claim durable/compacted Hermes conversation history.
7. **Keep the ACE local wire internal, not provider-facing.** `ace.context.v3` is the new versioned, TypeSpec-generated, authenticated Go ↔ TS application boundary. `project` computes context; `authorize-attempt` enforces ACE's verified-source/data-class requirements. The host-and-source-specific health/capabilities endpoints remain local. No `/v1/responses` LLM proxy is implemented inside ACE.
8. **Evidence is separate.** Source inspection, deterministic local HTTPS capture and pinned Go builds establish implementation feasibility, not a live subscriber response. C03–C05 provider-wire evidence, real Hermes multi-turn loop, C06 streaming and paired C08 Harbor evaluation must be measured before production release/economics claims. The previously granted limited C03–C05 provider test permission is not re-requested.

## Responsibilities

| Concern | Owner | ACE responsibility |
|---|---|---|
| ChatGPT sign-in, subscription OAuth refresh | Hermes + ChatGPT | None |
| Native HTTP ingress, subscription passthrough, model dispatch, retries, stream, provider usage | Bifröst | None; reject route changes only against an existing ACE receipt |
| Verify source SHA, retrieve code/docs, select and assemble context | ACE Core | Authoritative |
| Additive native Responses projection | ACE Core via Bifröst hook | Preserve original tool, reasoning, multimodal and opaque input |
| Private-source data permission / exact final attempt integrity | ACE policy inside existing Bifröst physical-send guard | Authoritative for ACE source disclosure |
| Provider 401/403, model errors and provider accounting | Bifröst + provider | Do not replace token, change model or retry via API key |
| Model context windows or cost counters | Provider/Bifröst | Consume measured evidence; do not invent token ceilings |

## Consequences / acceptance

- No additional ACE agent-facing port, LLM reverse proxy, credential validator or provider adapter may be introduced.
- Retain authenticated loopback RPC as a narrow cross-language application seam; its name does not make it a Gateway.
- Negative tests must demonstrate that unsupported routes, model/provider switches, missing ACE binding, altered provider bytes and failed audits **cannot** reach the provider. Positive tests must prove the existing ChatGPT route can run the ACE projector and terminal guard using synthetic local provider bytes.
- Deploy and compare real Hermes without ACE vs Hermes+Bifröst+ACE on the same subscribed model and coding tasks, recording quality, latency and token use separately. Do not claim success from mocks.

See [subscription implementation runbook](../operations/gateway-subscription-oauth.md) and [G11 OpenSpec 013](../../openspec/changes/013-gateway-g11-production-acceptance/).

## Owner amendment — same-day internal RPC rename

The owner explicitly rejects the ambiguous ACE-as-Gateway naming. The former internal v2 wire is superseded by **`ace.context.v3`**, served only over loopback at `/internal/ace-context/v3/*`. This is a **breaking internal connector/engine contract migration**: deploy the matching TypeScript context service and Bifröst Go plugin together; never introduce an agent-facing ACE LLM endpoint, an alias forwarding to the old RPC, or a second provider dispatch path. Check the pinned Bifröst HTTP hooks and physical-send guard after redeployment. A correctly built plugin and local mock do not certify real ChatGPT/Hermes E2E.

## Owner amendment — Codebase Memory CLI transport (2026-12-02)

For ACE code retrieval and the CBM token-savings evaluation, ACE invokes the pinned Codebase Memory 0.12.1 **CLI mode** as a bounded one-shot local process. ACE sends JSON arguments through the CLI interface and accepts its machine-readable payload output; it does not open a long-lived stdio/JSON-RPC session. ACE still chooses and validates each retrieval operation, verifies source bytes itself, and returns context only through the Bifröst hook. No CBM operation is exposed to Hermes, and this amendment adds no public TypeSpec operation or provider route. A CLI process error, timeout, malformed result or version mismatch remains an explicit failure; it is never converted into a successful empty result. The upstream CLI may coordinate with its own local daemon and cache, whose lifecycle remains separately bounded and acceptance-tested.
