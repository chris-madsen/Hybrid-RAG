# V-05 — Security and privacy

**Governing viewpoint:** VP-05 · **Model kinds:** MK-06, MK-09 · **Concerns:** C-02, C-04, C-05, C-10.

**Identity/version:** V-05 v1.2; ACE-AD-001 v1.3; 2026-11-29. **Perspectives:** SP-03, SP-04. **Aspects:** AS-05, AS-03. **Scope:** the entity portion described below, within the [AD boundary](../architecture-description.md).

## Trust boundaries and control model

| Asset / boundary | Risk | Control / intended invariant | Failure behavior |
| --- | --- | --- | --- |
| Agent → Bifröst → provider | Credential substitution, unexpected model/destination or replay | Hermes owns subscription authentication; Bifröst forwards original bearer; exact configured provider, model, route and destination | Deny unapproved route or policy; no alternate billing fallback |
| Bifröst → ACE context RPC | Unauthorized local request | Authenticated loopback RPC, high-entropy shared credential, workspace binding | Unauthorized or not-ready; no retrieval on an unauthorized request |
| Workspace → retrieval/index | Escape from root, stale or altered source | Canonical path containment, workspace identity, exact source digest/range and coverage validation | Reject or report explicit stale/partial/not-ready result |
| ACE → external documentation/model context | Disclosure of private or secret data | Data-class-specific egress authorization, approved provider/model/destination, secret guard, store:false for the native subscription path | Policy denial; no silent provider substitution |
| Prepared context → actual provider send | Final-body mutation, replay, unauthorized retry | Signed receipt and exact physical-attempt binding; consume authorization once; reauthorize each retry | Fail closed; no send permit inferred from preparation |
| Source/build/release evidence | Secret leakage, compromised workflow or unverifiable artifact | Pinned dependencies/tools, secret scanning, workflow security checks, SBOM/provenance and explicit signature evidence requirements | Report failure or missing evidence; do not claim promotion |
| Local context RPC token | Token theft or confusion with provider credentials | Generate a high-entropy local token, keep the host file mode 0600, mount it only into the Bifrost/ACE pod, and bind ACE RPC to loopback | Reject unauthorized RPC; do not copy provider OAuth credentials into the cluster |
| Local Kubernetes lifecycle | Same-name resources could be overwritten or removed by accident | Verify the ACE ownership label on all fixed-name Helm releases and the RPC Secret before lifecycle changes; validate uninstall inputs before deleting any release | Fail closed on foreign resources or API errors; preserve the workloads and PVCs |
| Workspace and local database storage | Workspace mutation or accidental memory-data loss | Mount the workspace read-only; use local ClusterIP services and retained PVCs for ACE state, Bifrost SQLite, and FalkorDB | Deny external service exposure; uninstall preserves the PVCs and k3s data |


Local service credentials are not provider OAuth credentials. Provider readiness and permitted egress are distinct decisions. Source data classes and destination permissions are not inherited from the presence of a Vertex corpus or working native code index.

## Controls and evidence

- [ADR-007](../../references/ADR-007-security-failure-policy.md) and [ADR-021](../../references/ADR-021-bifrost-single-gateway-ace-context-service.md) provide decision rationale.
- [Policy model](../../../src/domain/policy.ts), [attempt service](../../../src/application/gateway-attempt-authorization-service.ts), [receipt implementation](../../../src/application/projection-receipt.ts), [data-class tests](../../../test/data-class-policy.contracts.test.ts) and [projection contracts](../../../test/responses-projection-service.contracts.test.ts) describe source/contract controls.
- [Security gates](../../operations/security-gates.md) and [supply-chain evidence](../../operations/supply-chain-release-evidence.md) distinguish actual checks from release requirements.

The listed controls are not a formal threat-model completion or a certification of live provider data handling, regulatory compliance or supply-chain signing. The local RPC token and Kubernetes secret are separate from Hermes provider OAuth; Graphiti Core and FalkorDB installation does not enable private-session inference or memory extraction. External acceptance and attack/failure observations must retain their own evidence. Correspondences CR-03, CR-05, CR-08 and CR-09 apply.

## Identified view components

| Component / version | Contents in this view | Governing model kind |
| --- | --- | --- |
| VC-05A v1.2 | Trust and control matrix | MK-06 |
| VC-05B v1.2 | Control/decision/evidence relationships | MK-09 |

The [versioned catalog](../viewpoints.md) supplies the conventions, construction/analysis methods and interpretation legends. Linked historical source documents are supporting material, not automatically current components. Correspondence methods: CR-03, CR-05, CR-08, CR-09.

## Known issues

Shared local authentication does not establish per-principal tenancy; external security acceptance remains open. See the [correspondence results and inconsistency register](../correspondences.md). No additional deviation from the governing notation conventions is identified in this documentation review.

## Benchmark tool boundaries (2026-11-24)

Task verifier declarations do not authorize credentials or destinations. The authenticated preflight uses only operator-approved environment configuration, rejects mismatched task declarations, unencrypted non-loopback destinations and redirects. Public benchmark downloads require an independent expected digest and bounded HTTPS response before exclusive file creation. The operator owns the acquisition directory; this is not an arbitrary untrusted multi-tenant filesystem service. See [security gates](../../operations/security-gates.md) for the procedure and CodeQL findings. C-04/C-10 and CR-03/CR-08 remain applicable; no external provider or release acceptance is inferred.
