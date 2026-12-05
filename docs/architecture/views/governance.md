# V-08 — Evolution and governance

**Governing viewpoint:** VP-08 · **Model kinds:** MK-09, MK-08 · **Concerns:** C-03, C-08, C-09, C-11.

**Identity/version:** V-08 v1.2; ACE-AD-001 v1.2; 2026-11-25. **Perspectives:** SP-02, SP-04. **Aspects:** AS-08, AS-02. **Scope:** the entity portion described below, within the [AD boundary](../architecture-description.md).

## Decision and evolution model

| Authority or artifact | Function |
| --- | --- |
| Explicit owner decision / Accepted ADR | Resolve material architectural choices; later accepted decisions supersede earlier ones explicitly |
| OpenSpec | Observable behavior, acceptance criteria and canonical implementation/acceptance work ledgers |
| TypeSpec | Authoritative versioned interface structure and generated contracts |
| Architecture Description | Organize current and target views, concerns, decisions and correspondences |
| AGENTS and agent SDLC skills | Intent-first risk-based engineering process and change rules |
| Source and retained verification | Evidence of actual implementation and observed behavior, tied to revision and configuration |
| Dated plans, spikes and reviews | Historical evidence, alternatives and work instructions, not competing current architecture |

The accepted approach uses one modular monolith, functional DDD and maintained provider primitives. Material changes to provider selection or security/transport boundaries need the applicable owner decision and G02 review. Native CBM is the owner-selected code retrieval engine; absolute quality, lifecycle and topology acceptance remain open. Independent LSP research is separate. Full unified memory depends on a future active temporal provider and evidence.

## Architecture change procedure

1. Identify the owner-requested SDLC stage and actual source baseline; reuse valid prior artifacts.
2. Identify affected concern/aspect IDs, governing viewpoints and current/target models.
3. For a material design choice, record decision rationale and alternatives in an ADR and observable behavior in OpenSpec; keep existing acceptance status truthful.
4. Update affected views, correspondences and source/verification references in the same reviewable change. Do not create a parallel architecture authority.
5. Review cross-view consistency, unresolved discrepancies and evidence limitations. Run the applicable existing verification scope and report exact results; do not convert documentation alignment to runtime acceptance.

The protected-main policy and scoped checks are governed by the repository engineering rules and actual GitHub settings; this view does not assert or change hosted configuration.

## Supporting sources and evaluation references

[Owner and engineering rules](../../../AGENTS.md), [operational SDLC](../../operations/ai-assisted-sdlc.md), [intent-first entry/resume](../../operations/implementation-entry-resume.md), [architecture design skill](../../../.agents/skills/ace-architecture-design/SKILL.md), [ADR register](../../references/ADR-000-decision-register.md), [detailed traceability](../06-traceability-and-review.md), [conformance assessment](../conformance.md). CR-01, CR-02, CR-07 and CR-09 apply.

## Identified view components

| Component / version | Contents in this view | Governing model kind |
| --- | --- | --- |
| VC-08A v1.2 | Decision and evolution model | MK-09 |
| VC-08B v1.2 | Change/review and evidence rules | MK-08 |

The [versioned catalog](../viewpoints.md) supplies the conventions, construction/analysis methods and interpretation legends. Linked historical source documents are supporting material, not automatically current components. Correspondence methods: CR-01, CR-02, CR-07, CR-09.

## Managed native SDLC target (review candidate, 2026-12-05)

The owner-selected risk-aware route remains the existing governance authority. [OpenSpec 015](../../../openspec/changes/015-hermes-native-sdlc/tasks.md) specifies a developer-side managed Hermes candidate: canonical phase facts feed immutable route and parked native graph bindings, separate code and acceptance milestones, and protected claim/review/transition receipts. The native board owns operational lifecycle, not canonical acceptance; the existing owner/ADR and Bifröst boundaries are unchanged. See [integrated review](../../research/hermes-sdlc-integrated-review-2026-12-05.md). This target is not the merged production architecture; actual owner-run and independent plan/reviewer evidence, OS isolation and separate G02/egress remain unqualified. CR-02, CR-06 and CR-09 are not satisfied as full runtime evidence.

## Known issues

Provider selection and superseded records require ongoing reconciliation. See the [correspondence results and inconsistency register](../correspondences.md). No additional deviation from the governing notation conventions is identified in this documentation review.
