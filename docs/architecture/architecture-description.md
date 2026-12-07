# Architecture Description — ACE-AD-001

| Attribute | Description |
| --- | --- |
| Entity of interest | Adaptive Context Engine (ACE), an agent-neutral hybrid context engineering system |
| Description scope | ACE core, provider adapters, local context RPC, Go Bifröst connector, supported deployment and assurance boundaries |
| Purpose | Explain the architecture, its rationale and the evidence needed to establish safe, correct, effective context delivery |
| Audience | See [stakeholders and concerns](concerns.md) |
| Custodian | Repository maintainer; architecture decisions follow the explicit owner/ADR policy |
| Baseline | Native Hermes/CBM integration and policy-only Bifröst admission in PR #442; target-keyed local-k3s Flux and Nix-managed host OpenBao were activated on local-k3s; exact-artifact local bundle 0.17.3 passed live E2E and was recorded stable in PR #547; clean-host recovery and other deployment targets remain separate |
| Status | Version 1.11, internally assessed architecture description; implementation and acceptance statuses are separate |
| Issuing project | Adaptive Context Engine open-source repository, chris-madsen/Hybrid-RAG |
| Issued / revised | 2026-12-06; v1.0 initial migration; v1.1 normative review/path reconciliation; v1.2 native-only code retrieval; v1.3 local Linux deployment target; v1.4 ACE-to-CBM CLI boundary; v1.5 native Hermes/CBM tool integration and unchanged-body Gateway admission; v1.6 pull-based workload GitOps and host OpenBao; v1.7 private GHCR pull authentication; v1.8 immutable deployment bundles and exact-artifact local E2E model; v1.9 records local-k3s 0.16.2 adoption and first live E2E; v1.10 records bundle 0.17.3 stable with remaining recovery/target limits; v1.11 adds the Flux source-controller memory budget and guarded legacy-source cleanup with live soak still pending |
| Author / review | AI-assisted repository contribution; author-side review; maintainer approval remains the PR decision |
| Configuration | Git-versioned Markdown; view, component and convention versions recorded in the architecture catalog |
| Standard reference | [ISO/IEC/IEEE 42010:2022](https://www.iso.org/standard/74393.html) |

## Context and mission

Hermes uses the original upstream CBM tools, skill and scoped hooks for native code discovery; ACE does not automatically select or inject code into model requests. ACE provides a policy-only admission and per-attempt authorization boundary on the unchanged Bifröst-visible request. Authorized document retrieval and temporal memory remain separate capabilities. The objective is to reduce unnecessary exploration without sacrificing correctness, source access, autonomy or confidentiality; fivefold savings remain an evaluation hypothesis.

ACE is not an agent scheduler, identity provider, billing service, second model gateway or generic model-tool server. Hermes owns subscription authentication, native tools and the CBM interaction. Bifröst owns model ingress, final dispatch, retries, streaming and accounting. The ACE connector invokes a versioned authenticated policy interface, admits the original request unchanged and authorizes each physical send; it does not retrieve or append code.

## Environment and boundaries

Inside the architectural scope: the TypeScript/Effect modular monolith, domain and application ports, selected adapters, internal RPC contract and Go connector. External dependencies include Hermes, Bifröst runtime, ChatGPT/Codex provider, Codebase Memory, independent language servers, Vertex, the selected future Graphiti/FalkorDB path, the workspace and Harbor evaluators. Ownership and trust do not automatically follow process placement: the [context view](views/system-context.md) and [security view](views/security.md) define their relationships.

## Architectural principles

| ID | Principle | Rationale |
| --- | --- | --- |
| AP-01 | One agent-facing gateway and native Responses | Reuse the gateway's existing provider transport; avoid duplicated identity and response semantics |
| AP-02 | Functional DDD and explicit Effect orchestration | Separate invariants from provider IO and resource lifetime |
| AP-03 | Current source bytes are authoritative | Index hits and derived memory cannot prove current exact source |
| AP-04 | Explicit policy, failure and evidence states | Do not promote absent, denied, partial or unverified data to success |
| AP-05 | Reuse maintained providers and evaluate overlap | Avoid parallel infrastructure implementations without measurable need |
| AP-06 | Contract-first public/versioned interfaces | Keep TypeSpec contracts and observable OpenSpec behavior traceable |
| AP-07 | Independent validation before promotion | A code path or local test is not real provider, agent or release acceptance |

## Architecture state

The views distinguish three kinds of statement:

- **Implemented:** supported by the inspected source/configuration, without an implied successful live run.
- **Target / planned:** a selected future capability or unresolved design option; it does not become a working feature by documentation.
- **Evidence:** an observed result tied to its original source/configuration, with separate release and owner decisions.

The current source-level architecture comprises Hermes native CBM tool integration, Bifröst subscription passthrough, internal ACE context-v3 policy admission, and separate Vertex document, archive and evaluation mechanisms. CBM owns code discovery; ACE does not project code into Responses bodies. Live Graphiti-based temporal recall is a target, not an active Gateway feature. Native profile activation, source-path isolation, provider wire, real agent behavior, paired economics and unified production acceptance remain separate gates in the [canonical tracker](../../openspec/changes/013-gateway-g11-production-acceptance/tasks.md). Reliability remediation is separately tracked by [OpenSpec 014](../../openspec/changes/014-ace-audit-reliability-remediation/tasks.md).

## Architecture decisions and change control

The [ADR register](../references/ADR-000-decision-register.md) retains rationale and historical decisions; notably [ADR-019](../references/ADR-019-functional-ddd-typespec-contracts.md), [ADR-020](../references/ADR-020-native-responses-only.md), [ADR-021](../references/ADR-021-bifrost-single-gateway-ace-context-service.md) and [ADR-022](../references/ADR-022-pull-based-gitops-and-host-openbao.md). ADR-021 governs the single-gateway implementation and internal RPC; ADR-022 governs target-keyed workload GitOps and the local host secret authority. Older designs remain historical where superseded.

The [essential decision index](decisions.md) records affected concerns, decisions and rationale with original authority. No separate conforming architecture description framework or language is claimed; the viewpoints are project-specific conventions.

Architecture views are governed by [viewpoints](viewpoints.md) and linked by [correspondence rules](correspondences.md). Changes must respect [AGENTS](../../AGENTS.md), applicable ADR/OpenSpec and the operational SDLC. Standards assessment and outstanding evaluation are recorded in [conformance](conformance.md).
