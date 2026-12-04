# Proposal — Gateway-only ACE ownership

> **Current native migration scope (2026-12-04).** The 2026-12-04 owner-directed native CBM migration supersedes the older automatic code projection and model-tool prohibition only for original CBM tools in Hermes. Hermes chooses upstream operations; CBM owns discovery, ranking, indexing, continuation and source results. Bifröst is the sole generation route and obtains policy-only admission of the original request bytes, with distinct v2 receipt and independent final physical-send authorization. No automatic ACE code retrieval or additive code injection, generic ACE tool service, alternate provider, or hidden fallback. Preserve independent document/memory contracts and exact-source obligations. Missing source authorization, invalid receipt or policy denial blocks. Workspace trust is explicitly distinguishable from verified path proof and never certifies path isolation. The shared native source boundary and integrated evaluation are not certified. Existing acceptance IDs remain; prior projection-specific evidence does not establish native acceptance. Historical implementation descriptions, task counts, crosswalks and fingerprints below remain evidence of their original phases; they are not current implementation instructions where superseded. Revalidate dependent phase hashes and G02 before certifying those phases. C08 uses the new plan's matched A/B/C methodology (C only if real control is enabled), all-attempt usage and independent holdouts; no new egress permission follows from this amendment.

**Current status (2026-12-04):** The proposal body below records the earlier automatic ACE projection direction. The owner amendment in this file and [ADR-021](../../../docs/references/ADR-021-bifrost-single-gateway-ace-context-service.md) supersede that design: Hermes invokes original upstream CBM tools; Bifröst is the sole generation route; ACE admission preserves the original body. Keep the ACE-owned tool prohibition, but do not misapply it to the approved upstream CBM tools.

## Historical rationale for the earlier projection proposal

ACE previously accumulated multiple agent-facing delivery experiments: optional ACE-owned model tools, a Hermes-native ACE ContextEngine bridge, and automatic Bifröst projection. The 2026-12-04 amendment retires that code-projection flow while retaining Bifröst as the sole model-generation route and authorizing only the original upstream CBM tools in Hermes for code discovery.

This change records the earlier OpenSpec proposal. The current native-CBM behavior is specified by the amended ownership spec and ADR-021; historical proposal text below is not current runtime behavior.

## Historical proposal scope (superseded by the 2026-12-04 native-CBM amendment)

- Bifröst is the sole agent-facing ACE context-delivery path.
- ACE Core remains TypeScript + Effect and owns retrieval, source verification, policy, memory and context projection.
- A thin pinned Go plugin binds the Bifröst-visible request to a server-minted ACE physical request ID plus normalized caller session correlation, authenticates to the local projection endpoint, and fails closed. Session headers are correlation, not authenticated identity.
- Only native Responses ingress is accepted for local projection. Unsupported generation routes are blocked rather than bypassing ACE.
- Projection may add one verified developer evidence item while preserving all other native request semantics.
- The Gateway route requires an explicit Bifröst `provider/model` identity. ACE authorizes that exact provider against an explicit runtime allowlist and project data policy **before retrieval/injection**; PreLLM rejects any later provider/model drift. Automatic provider selection is not accepted for private source projection.
- The first provider attempt is bound to the projection receipt, normalized model/provider and exact inserted context. Retry/fallback reuse is blocked until per-attempt reauthorization is implemented.
- The plugin does **not** claim visibility into the coding host's durable transcript or compaction state. Basic Gateway delivery may add verified ACE evidence to the exact visible request while preserving that uncertainty; exclusive-context/compaction ownership remains a separate host-attested G11/benchmark claim.
- Provider/agent production acceptance remains a distinct G11 evidence stage.

## Out of scope

- Reintroducing model-selected ACE tools or a native Hermes ACE delivery bridge.
- Claiming hidden provider-held history is visible.
- Claiming Bifröst can attest coding-host durable transcript or compaction state that it never observed.
- Claiming token savings from additive context injection.
- Certifying retry, fallback, streaming, external provider bytes or task economics without their real evidence.
