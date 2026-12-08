# ADR-022 — Pull-based workload GitOps and host-managed OpenBao

**Status:** Accepted by the project owner on 2026-12-05
**Scope:** deployment target contract, local k3s workload reconciliation, image publication, digest promotion and local secret bootstrap.

The owner amended the registry-pull decision on 2026-12-05 to keep GHCR private and source the local pull credential from host OpenBao, as recorded below.

## Context

ACE currently has a local Ubuntu/WSL+k3s installation path. Workload updates should be driven by Git state and change only when their image inputs change. The same deployment contract must support multiple deployment targets without encoding environment-specific branches throughout the shared workflow. CI must never need cluster credentials.

The operator selected OpenBao for secrets, host-level Nix/systemd management, static auto-unseal within the local host trust boundary, and Flux for Kubernetes workloads. A recurring interactive unseal prompt is unacceptable. The first strategy is the existing local k3s target; no remote target behavior is implied. No KMS is used.

## Decision

1. Define deployment targets in a registry keyed by `targetKey`. Resolve a strategy by its registered key and fail closed for unknown targets or strategies. The initial strategy is `flux-kustomize`, configured for `local-k3s`.
2. Nix installs and manages OpenBao as a host systemd service. Persistent Raft data remains outside `/nix/store`. A randomly generated static seal key is stored as a host-encrypted systemd credential and supplied to OpenBao without an operator password prompt. The host OS is the accepted local trust boundary. This does not claim resistance to a privileged host compromise.
3. Flux pulls the protected `main` branch and reconciles the ordered infrastructure, secrets and workload Kustomizations. Flux, rather than the imperative local Helm installer, owns releases after explicit bootstrap adoption. Existing PVCs and release identities must be preserved.
4. CI selects ACE and Bifröst images from a committed input map. PRs validate image selection and bounded contracts without publication or heavy OCI builds. Nightly full CI builds both OCI images without publication; the implementing agent owns relevant build/E2E evidence. Main builds publish only selected components to GHCR using immutable source-commit/run-attempt tags and image digests. Flux manifests pin those digests; floating tags are not deployment references.
5. A repository-scoped GitHub App installation token creates the digest PR so normal PR checks start. The trusted publisher waits for required checks and merges through the ordinary protected-branch API. The App has only repository Contents and Pull Requests write and Checks read. It has no bypass permission. CI receives no kubeconfig, OpenBao credential or application secret.
6. Image retention protects every digest referenced by deployment targets and keeps recent images. The owner requested active retention: scheduled weekly cleanup keeps the latest three tagged versions, versions younger than 24 hours, declared active and pending promotion digests and their OCI dependency closure; manual dispatch supports inventory and apply. Missing manifest evidence or changing references prevents deletion.
7. Local host bootstrap and cluster adoption remain explicit operator steps. Application CD after adoption is pull-based; host Nix updates are outside application CD.
8. The local target keeps both GHCR packages private. The operator supplies a classic GitHub PAT with `read:packages` for the `chris-madsen` account through hidden local bootstrap input. OpenBao stores it at `ace/local/ghcr-pull`; External Secrets Operator renders a `kubernetes.io/dockerconfigjson` Secret in `ace-local`, and the Bifröst Helm release references it for pod image pulls. CI and Flux configuration contain no PAT. This account token scope can read any package the account is authorized to access; it is not repository-scoped.

9. Each promoted local deployment is an immutable `major.infra.logic` bundle. Path classification and the PR description declare whether a change affects infrastructure, business logic, both, or neither. Infrastructure increments the middle counter, business logic increments the final counter, both increment each once, and an owner-directed major increment resets both. The GitHub Actions promotion creates the immutable bundle manifest and active version pointer in the same ordinary protected PR as digest changes. Image digests remain the executable artifact identity; the bundle version is not an image tag.
10. A local GitOps E2E run must name the exact active version. It checks the Flux source revision, target Kustomizations and HelmReleases, chart source/OCI revisions, pod image references, and containerd repo digests before and after the provider-free deployment smoke suite. It records exact runtime evidence and advances `stableVersion` only through a normal protected PR after PASS. Failure records rejected image source SHAs and creates a protected rollback PR to the last stable configuration. If no stable bundle exists, the failed candidate is recorded and workloads are left untouched for operator recovery.
11. The local OpenBao host AppRole may read the release automation App private key only for the local protected E2E PR flow. OpenBao Agent renders it into the operator-owned mode-0600 systemd runtime directory. The key is also configured as a GitHub Actions secret for hosted promotion; it is never committed, rendered into Kubernetes, or made available to External Secrets Operator. Key replacement is an explicit local rotation operation after updating the GitHub Actions secret.
12. For this trusted local host, the legacy unauthenticated root-generation endpoint is enabled only on OpenBao's `127.0.0.1:8200` listener. The 1-of-1 recovery share remains root-owned and mode 0600. This preserves a no-password recovery path after the one-time root token is revoked; any local process can start or cancel a recovery attempt, so this setting must not be used on a remotely reachable listener. Owner-approved 2026-12-06.
14. Harbor subscription OAuth remains in host OpenBao at the dedicated KVv2 record. Only the digest-pinned Harbor Runner in ace-harbor-trusted receives Kubernetes-authenticated, renewable access; a namespaced Lease serializes OAuth refresh, and versioned CAS writes preserve the rotated refresh-token chain. Hermes runs in Runner tmpfs at /run/ace/hermes. Harbor task pods receive workspace data only, use the tokenless ace-harbor-task service account, and have deny-all egress. Hermes task commands use a mode-0600 Unix socket broker bound to the exact Harbor task pod UID. This inherits the accepted local host trust boundary and does not grant CI access to OpenBao or the cluster.

13. The local Flux source-controller memory budget is declarative: request 256
MiB, limit 2 GiB, and set `GOMEMLIMIT` to 1610612736 bytes. Bootstrap applies
the policy to the pinned Flux export before installation and transfers the full
source-controller Deployment to Flux's server-side field manager. The root Flux
Kustomization continuously reconciles the same Deployment. The one-time migration removes only the legacy Bifröst and External Secrets chart
GitRepositories after their OCI replacements are Ready and after checking
all HelmReleases and exact object identities. Deletion uses UID and resource
version preconditions. The root Kustomization remains `prune: false` to avoid
removing unrelated resources.

## Consequences

- Code changes to one image input set do not rebuild or publish the other image. Unknown changed paths fail closed until classified.
- A main image publish can take several minutes to be reconciled because the digest update must pass through an ordinary required-check PR.
- The GitHub App ID variable and private-key secret remain repository setup prerequisites for digest promotion. The ID is not a credential; the private key is never committed. Private GHCR pulls use the separate OpenBao-backed registry credential described in decision 8.
- Static seal material is protected at rest by the host systemd credential mechanism; root or equivalent host compromise remains inside the accepted trust boundary.
- Flux and the k3s Helm controller may coexist because they use different API groups. Operations must qualify resources where short names are ambiguous.
- Declarative manifests and local contract tests do not establish that OpenBao was initialized, Flux adopted the live cluster, data was recovered, or the ACE retrieval/provider path is production-ready.
- A versioned manifest, passing CI, or a successful PR merge does not establish a live deployment E2E result. That result is tied to the exact bundle, Flux revision, chart artifacts, containerd identities, and retained local test record.

## Alternatives considered

- OpenBao inside k3s was rejected for the first local stage because it couples the secret authority lifecycle to the cluster it configures.
- KMS or TPM-backed seal was rejected for the local stage.
- Imperative CI deployment using kubeconfig was rejected in favor of pull reconciliation.
- `GITHUB_TOKEN` digest PRs were rejected because PR workflows created by that token require manual approval in this repository context.
- A PAT was rejected for digest-PR automation in favor of a repository-scoped GitHub App installation token. A classic PAT is used only for the GHCR read path because the registry requires that credential type.
- Public GHCR access was rejected by the owner for the local target; a private classic PAT-backed pull secret is used instead.

## Reconsideration

Revisit this ADR before adding a deployment strategy, changing the trust boundary, changing retention bounds or protected references, moving OpenBao into Kubernetes, granting CI cluster access, or changing the protected-branch merge path.

## Implementation and evidence

The Flux controller memory budget, bootstrap export override, guarded one-time legacy
source cleanup and regression fixtures are implemented in the local target.
Static render and guard tests do not establish that the current live source-
controller remains free of OOM termination after reconciliation. Record the
24-hour observation against the exact merged commit and deployment bundle
before claiming controller reliability.

The target registry, image selector, Flux manifests, Nix OpenBao units, bootstrap scripts and runbook are linked from the [deployment view](../architecture/views/deployment.md) and [GitOps operations runbook](../operations/gitops-deployment.md). CI checks and static manifest rendering are implementation evidence only; live host initialization and cluster reconciliation remain separate acceptance evidence.
