# Bifröst single-gateway contracts and ACE context RPC deployment

> **Design model, not an implementation inventory.** This document reconciles the original logical design with the native CBM cutover and the single Bifröst boundary. Identifiers, proposed events and logical consistency boundaries do not imply that corresponding classes, tables or public operations exist. The [original record](https://github.com/chris-madsen/Hybrid-RAG/blob/d19b8ac04ce3861ee0b477fd5253c684edb5136f/docs/architecture/05-contracts-and-deployment.md) remains in Git history. Current implementation and acceptance are described in [current runtime architecture](../operations/current-architecture.md), the accepted ADRs and applicable OpenSpec.

The active protocol is the TypeSpec-defined internal ace.context.v3 interface; older internal versions and provider-specific designs are historical. The agent-facing route belongs to Bifröst, not ACE. The [current runtime](../operations/current-architecture.md) and [readiness matrix](../operations/ace-configuration-and-readiness-matrix.md) describe actual configuration and limitations.

> **Native CBM architecture (2026-12-04):** Hermes invokes the original upstream CBM tools for code discovery. Bifröst is the sole model-generation route. The ACE context-v3 `project` operation is policy-only admission of the unchanged native request; it does not retrieve or append code. The provider attempt requires a fresh ACE decision for each final physical send. Historical ContextBundle/projection contracts below are not current request behavior where superseded.

## 1. Boundary invariants

1. Bifröst is the sole model-generation endpoint and Native Responses is the active protocol. Hermes may invoke only the original upstream CBM tools for code discovery; ACE exposes no generic model tool, automatic retrieval/injection, second model request or alternative provider protocol.
2. The coding agent owns source changes, Git operations, tests and native CBM tool selection. ACE owns its local state plus the internal source/data-policy and provider-attempt boundary; it does not retrieve code for each model request.
3. Domain types do not import provider DTOs. Exact source paths/ranges are contained within authorized workspace scope.
4. External transfers require explicit data-class/destination permission; a prepared request is not a send authorization.
5. Original source access is lossless where authorized. Relevance-driven excerpts are not replacements for originals.
6. Evidence method, provenance, uncertainty and required coverage remain explicit. A derived summary is not an original.
7. No unsupported capability or missing evidence becomes a success by default.

## 2. Internal Gateway policy-admission surface

| Boundary | Input | Result / control |
|---|---|---|
| Bifröst native subscription ingress | Native Responses, Hermes-owned subscription bearer | Bifröst routes to the exact native subscription target; no stored API-key fallback. |
| GET /internal/ace-context/v3/health | Authenticated local request | Liveness, adapter readiness and certification status; not a live-provider certificate. |
| GET /internal/ace-context/v3/capabilities | Authenticated local request | Supported capability and certification state. |
| POST /internal/ace-context/v3/project | Versioned request/session/workspace/provider/model, exact original body bytes and digest, source/data policy, deadline | Policy-only admission receipt bound to unchanged body, or BLOCK; no query, retrieval or additive context. |
| POST /internal/ace-context/v3/authorize-attempt | Actual attempt identity, route, final body/digest, policy-receipt/body binding, receipt and deadline | Bound allow/deny under current policy; single-use attempt, no fallback on denial. |

The post-auth Go connector uses the local `project` operation for policy-only unchanged-body admission; the terminal Bifröst guard obtains a fresh attempt decision before every physical dispatch. The provider validates the subscription bearer; ACE does not add an OAuth verifier. Hermes performs code discovery through original upstream CBM tools. Ordinary generation remains subject to certification; the owner permits a narrowly bounded disposable C03–C05 probe under exact data/destination policy. That permission is not production approval.

See [TypeSpec source](../../typespec/context-v3.tsp), [policy-admission service](../../src/application/responses-projection-service.ts), [attempt authorization](../../src/application/gateway-attempt-authorization-service.ts) and [subscription runbook](../operations/gateway-subscription-oauth.md).

## 3. Historical ContextBundle concept

The former ACE ContextBundle described a logical package for automatic code projection; it is not the current Gateway admission payload. Native CBM results are returned by the upstream Hermes tool integration. Preserve source identity, data policy and honest uncertainty as separate acceptance obligations; do not infer them from the policy receipt. Use the actual TypeSpec v3 contract for the internal policy boundary and do not invent agent-callable ACE expansion commands.

## 4. Domain ports (logical boundary)

| Responsibility | Actual ownership / constraint |
|---|---|
| Workspace observation and verified read | ACE source containment, manifest and exact bytes |
| Code discovery / structural analysis | Hermes invokes original upstream CBM tools; CBM owns index, graph, outlines, semantic/BM25 and result continuation; no independent vector stack |
| Language semantics | Retained separate LSP contracts/adapters; native CBM tool use does not claim LSP-backed evidence |
| Documentation search | Authorized Vertex corpus adapter; combined delivery target |
| Temporal memory | Immutable archive and future Graphiti/FalkorDB projection |
| Policy | Explicit source and outbound permission, receipt/attempt verification |
| Original artifacts | Exact authorized reads, provenance and lifecycle |
| Evaluation | Frozen task identity, independent grading and usage/attempt evidence |

The actual application port interfaces are in [ports.ts](../../src/application/ports.ts). Logical responsibility names are not additional SDK methods. Functional DDD and Effect own internal policy behavior; TypeSpec owns the versioned policy-admission wire DTOs.

## 5. Error taxonomy and failure policy

These are semantic categories, not an invented list of wire enum values. Use the reason codes emitted by the generated contract and runtime.

| Category | Required behavior |
|---|---|
| Authorization, secret or data-policy denial | Fail closed; safe audit; no alternate external route |
| Required provider unavailable or deadline expired | Typed failure/not ready; no false retrieval or policy-admission success |
| Source digest mismatch or concurrent mutation | Re-observe within bounds or reject stale evidence |
| Unresolved semantic claim | Report unavailable/uncertain; no fabricated definition |
| Derived extraction failure | Preserve original archive; reconcile according to approved policy |
| Missing usage | Unknown telemetry, not zero |
| Large source | Preserve exact authorized access; no silent truncation |

Audit records contain safe identities, outcomes and reason codes rather than raw prompts, source snippets or credentials. Full observability is deferred by ADR-010.

## 6. Synchronous and asynchronous boundaries

At Gateway admission: validate identity/scope, original body, destination and source/data policy; return a policy-only receipt or BLOCK without querying CBM or changing the body. At the final transport: authorize the exact physical attempt, including retry identity and current policy. Neither stage establishes provider response success. Index reconciliation, archive import, derived temporal extraction and evaluation aggregation have independent lifecycle requirements. Do not assume a distributed transaction across Git, CBM, Graphiti and Vertex.

## 7. Deployment topology and constraints

```mermaid
flowchart TB
  AG["Hermes agent loop"] <-->|"Original tools/results"| CBM["Upstream Codebase Memory"]
  AG --> BF["Bifröst + Go connector"]
  subgraph Local["Colocated loopback RPC"]
    BF <-->|"ace.context.v3 policy admission"| ACE["ACE Node.js / Effect policy service"]
  end
  ACE -.-> W["Workspace/source policy"]
  ACE --> A["Local archive"]
  ACE -.-> V["Vertex document delivery target"]
  ACE -.-> G["Graphiti / FalkorDB target"]
  BF -->|"Authorized physical attempt only"| P["Model provider"]
```

Hermes code discovery uses the original CBM tools configured for the authorized local project. ACE policy admission does not query that index. The native integration is not certified as filesystem path isolation; a registered project, CBM root, workspace selector or trusted-workspace approval does not prove that symlinks, nested worktrees, shared daemon state or other local tools cannot expose another path. The retired remote helper remains unsupported; remote host access and shared daemon/cache topology require research and acceptance. A local Docker image and existing Kubernetes dependency manifests do not prove a production k3s deployment. Do not choose an unapproved host mount or split the monolith by domain boundaries. Harbor uses its separately pinned task environment.

## 8. Data classification and external services

| Data | Current policy boundary |
|---|---|
| Private source / uncommitted changes | Local indexing; model-bound disclosure separately requires exact provider/model/destination and data-class authorization. No Vertex source-upload permission is implied. |
| Project documents | Explicit Vertex enablement, cloud-document opt-in and authorized corpus; no implicit authorization for other classes. |
| Private conversation | Original archive under approved retention/access; external model-bound disclosure and extraction are separately controlled. |
| Secrets | Denied external transmission; safe metadata only in diagnostics. |
| Benchmark fixtures | Explicit authorized scope; frozen identities and retained evidence. |

Native code discovery is performed by upstream CBM tools in Hermes; ACE does not project code or query CBM on every request. Do not present authorized Vertex retrieval or archive tooling as already combined with native CBM results.

## 9. Versioning and migrations

Deploy matching generated v3 service/connector artifacts atomically. Bind source, provider versions and build provenance. Native CBM owns its index/cache format; Hermes observes native results, and ACE owns source/data policy and request/attempt authorization. Archive extraction versions cannot rewrite raw originals. Freeze task/model/tool/environment versions for benchmarks. Historical contracts remain in Git without compatibility aliases.

## 10. Technology boundary

TypeScript and Effect implement the functional modular monolith; Go is the Bifröst connector boundary. The native CBM executable owns code indexing and retrieval. Python remains for independent memory/HTTP/evaluation tooling. Language choice does not define a deployment boundary. Additional implementations require demonstrated need and the applicable owner/ADR process.

## 11. Open questions and acceptance

Native retrieval quality, scale, lifecycle, daemon/cache and remote topology remain #363. Independent LSP remains #364. Authorized combined document/temporal delivery, archive recovery and deployment have separate evidence requirements. Native physical provider send, stream/cancellation, real agent and paired economics are governed by [OpenSpec 013](../../openspec/changes/013-gateway-g11-production-acceptance/tasks.md) and #171. Do not treat a local policy admission, mock, provider adapter or green build as native-agent or production acceptance.

## Implementation correction — executable composition and proof

Require the actual selected provider, observed invocation, verified exact source and required coverage; preserve typed failure, request/attempt identity, cancellation, worktree integrity and provider policy. Measure appropriate real provider and agent outcomes, not interface existence. [Fitness contracts](07-architecture-fitness-contracts.md) and applicable OpenSpec determine acceptance.

## 12. Hybrid context contract and evolution

ADR-014 describes the hybrid context objective; the native CBM cutover supersedes separate vector and parser implementations. Working-context hints and already-known evidence identities must be explicitly supported by the applicable contract; do not invent host transcript attestation or implicit editor state. Exact-source access and agent independence remain design principles. Graphiti and Vertex delivery require evidence for their actual integrated route. See [current architecture](../operations/current-architecture.md).
