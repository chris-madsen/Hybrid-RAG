# V-05 — Security and privacy

**Governing viewpoint:** VP-05 · **Model kinds:** MK-06, MK-09 · **Concerns:** C-02, C-04, C-05, C-10.

**Identity/version:** V-05 v1.5; ACE-AD-001 v1.8; 2026-12-05. **Perspectives:** SP-03, SP-04. **Aspects:** AS-05, AS-03. **Scope:** the entity portion described below, within the [AD boundary](../architecture-description.md).

## Trust boundaries and control model

| Asset / boundary | Risk | Control / intended invariant | Failure behavior |
| --- | --- | --- | --- |
| Agent → Bifröst → provider | Credential substitution, unexpected model/destination or replay | Hermes owns subscription authentication; Bifröst forwards original bearer; exact configured provider, model, route and destination | Deny unapproved route or policy; no alternate billing fallback |
| Bifröst → ACE context RPC | Unauthorized local request | Authenticated loopback RPC, high-entropy shared credential, workspace binding | Unauthorized or not-ready; no retrieval on an unauthorized request |
| Hermes/CBM → local source | Cross-workspace reads, stale index or secret-bearing tool results | Original upstream CBM profile and hooks scoped to the intended project; source/data policy and secret checks on Bifröst-visible requests | Deny policy failures; do not claim filesystem path isolation from a project selector, HMAC, `CBM_ALLOWED_ROOT` or shared worktree |
| ACE → external documentation/model context | Disclosure of private or secret data | Data-class-specific egress authorization, approved provider/model/destination, secret guard, store:false for the native subscription path | Policy denial; no silent provider substitution |
| Policy-admitted request → actual provider send | Final-body mutation, replay, unauthorized retry or false retrieval attribution | Policy-only receipt binds the unchanged body; exact physical-attempt binding; consume authorization once; reauthorize each retry | Fail closed; receipt is not a CBM retrieval result or send permit |
| Source/build/release evidence | Secret leakage, compromised workflow or unverifiable artifact | Pinned dependencies/tools, secret scanning, workflow security checks, SBOM/provenance and explicit signature evidence requirements | Report failure or missing evidence; do not claim promotion |
| CI image promotion | CI cluster access, workflow-token PR approval deadlock, mutable image substitution or branch-rule bypass | CI publishes only selected immutable GHCR images; a repository-scoped GitHub App token creates a normal digest PR, waits for required checks and uses the ordinary protected-branch merge API; no kubeconfig or OpenBao secret is available to CI | Fail the promotion and leave the PR open if the App, checks, package publication or merge is unavailable |
| Local secret authority | Cluster compromise taking down or exposing its own secret authority; repeated interactive unseal | OpenBao runs under Nix/systemd on the host, uses a systemd host-encrypted static seal credential and host-local Raft data; External Secrets receives only read-scoped KV access | Host root is within the accepted trust boundary; preserve recovery shares and protected backups, and report missing live recovery evidence |
| Private GHCR image pulls | Registry credential exposure, use for package mutation, or delivery of an untrusted image | A classic PAT with only `read:packages` is stored in host OpenBao; ESO's Kubernetes identity can read only the required KV entry and renders a namespace-local `kubernetes.io/dockerconfigjson` Secret; the Bifröst pod references it; CI has no registry pull credential | Missing/unreadable credential leaves the ExternalSecret not Ready and blocks the apps Kustomization; the PAT owner account may read any package it is authorized to access, so the token is not repository-scoped |
| Harbor Hermes subscription OAuth | Task code reading or exfiltrating a refreshed OAuth chain; concurrent refresh-token invalidation | Host OpenBao KVv2 is the authority; only the trusted digest-pinned Runner uses Kubernetes auth and one namespaced Lease, stages the file on tmpfs, and writes rotations with CAS; Hermes commands use a UID-bound UDS/Kubernetes exec broker; task pods have no OAuth or service-account token and deny-all egress | Lease/token loss terminates Hermes; stale CAS or malformed state fails closed; cleanup revokes the OpenBao token and removes tmpfs auth. Privileged host compromise remains within the accepted local trust boundary |
| Local context RPC token | Token theft or confusion with provider credentials | Generate a high-entropy local token, keep the host file mode 0600, mount it only into the Bifrost/ACE pod, and bind ACE RPC to loopback | Reject unauthorized RPC; do not copy provider OAuth credentials into the cluster |
| Local Kubernetes lifecycle | Same-name resources could be overwritten or removed by accident | Verify the ACE ownership label on all fixed-name Helm releases and the RPC Secret before lifecycle changes; validate uninstall inputs before deleting any release | Fail closed on foreign resources or API errors; preserve the workloads and PVCs |
| Workspace and local database storage | Workspace mutation or accidental memory-data loss | Mount the workspace read-only; use local ClusterIP services and retained PVCs for ACE state, Bifrost SQLite, and FalkorDB | Deny external service exposure; uninstall preserves the PVCs and k3s data |


Local service credentials are not provider OAuth credentials. Provider readiness and permitted egress are distinct decisions. Hermes owns its native CBM tool loop; a policy receipt does not prove source provenance or path isolation. Data classes and destination permissions are not inherited from a Vertex corpus, native CBM index or trusted-workspace approval.

## Controls and evidence

- [ADR-007](../../references/ADR-007-security-failure-policy.md) and [ADR-021](../../references/ADR-021-bifrost-single-gateway-ace-context-service.md) provide decision rationale.
- [Policy model](../../../src/domain/policy.ts), [attempt service](../../../src/application/gateway-attempt-authorization-service.ts), [policy-only receipt implementation](../../../src/application/projection-receipt.ts), [data-class tests](../../../test/data-class-policy.contracts.test.ts) and [unchanged-body admission contracts](../../../test/responses-projection-service.contracts.test.ts) describe source/contract controls.
- [Security gates](../../operations/security-gates.md) and [supply-chain evidence](../../operations/supply-chain-release-evidence.md) distinguish actual checks from release requirements.
- [ADR-022](../../references/ADR-022-pull-based-gitops-and-host-openbao.md) and the [GitOps runbook](../../operations/gitops-deployment.md) describe CI permissions, host secret custody and operational boundaries.

The listed controls are not a formal threat-model completion or a certification of live provider data handling, regulatory compliance or supply-chain signing. The local RPC token and Kubernetes secret are separate from Hermes provider OAuth; Graphiti Core and FalkorDB installation does not enable private-session inference or memory extraction. External acceptance and attack/failure observations must retain their own evidence. Correspondences CR-03, CR-05, CR-08 and CR-09 apply.

## Identified view components

| Component / version | Contents in this view | Governing model kind |
| --- | --- | --- |
| VC-05A v1.5 | Trust and control matrix | MK-06 |
| VC-05B v1.5 | Control/decision/evidence relationships | MK-09 |

The [versioned catalog](../viewpoints.md) supplies the conventions, construction/analysis methods and interpretation legends. Linked historical source documents are supporting material, not automatically current components. Correspondence methods: CR-03, CR-05, CR-08, CR-09.

## Known issues

Shared local authentication does not establish per-principal tenancy; external security acceptance remains open. See the [correspondence results and inconsistency register](../correspondences.md). No additional deviation from the governing notation conventions is identified in this documentation review.

## Benchmark tool boundaries (2026-11-24)

Task verifier declarations do not authorize credentials or destinations. The authenticated preflight uses only operator-approved environment configuration, rejects mismatched task declarations, unencrypted non-loopback destinations and redirects. Public benchmark downloads require an independent expected digest and bounded HTTPS response before exclusive file creation. The operator owns the acquisition directory; this is not an arbitrary untrusted multi-tenant filesystem service. See [security gates](../../operations/security-gates.md) for the procedure and CodeQL findings. C-04/C-10 and CR-03/CR-08 remain applicable; no external provider or release acceptance is inferred.

## Managed Hermes board trust boundary (review candidate, 2026-12-05)

The candidate [native guard](../../../integrations/hermes/ace-sdlc-guard/ace_sdlc_guard.py) protects sealed graph mutations and checks current claim/review/transition evidence before protected lifecycle changes. The [parked host composition](../../../integrations/hermes/ace_sdlc_native.py) does not activate workers. A trusted host must independently verify actual executor artifacts and deny model tools access to the board DB/WAL, receipts, installed policy, protected test definitions and credentials. Same-UID directory permissions, registered worktrees and native CBM selectors do not establish confinement. This target does not alter current ADR-021, provider admission or source policy. CR-03/CR-05/CR-08/CR-09 remain subject to actual deployed and wire evidence. See [combined review and limits](../../research/hermes-sdlc-integrated-review-2026-12-05.md).
