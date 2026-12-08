# V-06 — Deployment and operations

**Governing viewpoint:** VP-06 v1.2 · **Model kinds:** MK-07 v1.2, MK-08 · **Concerns:** C-06, C-10.

**Identity/version:** V-06 v1.12; ACE-AD-001 v1.12; 2026-12-08. **Perspectives:** SP-02, SP-03, SP-04. **Aspects:** AS-06, AS-04. **Scope:** the entity portion described below, within the [AD boundary](../architecture-description.md).

## Deployment topology and constraints

~~~mermaid
flowchart TD
    subgraph Host["Ubuntu Linux host: Nix and systemd"]
        Bao["OpenBao: host service with static seal credential"]
        BaoAgent["OpenBao Agent: AppRole and workspace/release App keys"]
        ReleaseE2E["Exact-version local GitOps E2E and rollback PR client"]
        Graphiti["Graphiti Core 0.31.2 host Python environment"]
        subgraph Cluster["ACE-managed local k3s; bundled containerd"]
            Flux["Flux pull reconciler"]
            Git["Protected main branch"]
            Service["Bifrost ClusterIP service"]
            B["Pinned Bifrost pod"]
            A["ACE context RPC sidecar"]
            State["ACE state PVC"]
            SQLite["Bifrost SQLite PVC"]
            F["FalkorDB StatefulSet and retained PVC"]
            ESO["External Secrets Operator"]
            PullSecret["ace-ghcr-pull Secret in ace-local"]
            HarborPullSecret["ace-harbor-pull Secret in ace-harbor-trusted"]
            GHCR["GHCR immutable image digests"]
            TrustedRunner["Trusted Harbor Runner Job<br/>Hermes + OpenBao auth on tmpfs"]
            TaskPod["Harbor task Pod<br/>workspace only; no API token"]
        end
        Git --> Flux
        Flux -->|"HelmRelease"| A
        Flux -->|"HelmRelease"| B
        Flux -->|"HelmRelease"| F
        GHCR -->|"authenticated immutable-digest pulls"| A
        GHCR -->|"authenticated immutable-digest pulls"| B
        GHCR -->|"authenticated immutable-digest pull after reviewed promotion"| TrustedRunner
        Flux -->|"infrastructure"| ESO
        Bao -->|"KV v2 over loopback"| ESO
        ESO -->|"Kubernetes Secret"| B
        ESO -->|"registry pull Secret in ace-local"| PullSecret
        ESO -->|"registry pull Secret in trusted namespace"| HarborPullSecret
        PullSecret -->|"imagePullSecrets"| B
        HarborPullSecret -->|"imagePullSecrets"| TrustedRunner
        BaoAgent -->|"KV v2 over loopback"| Bao
        Bao -->|"host-only release App key"| BaoAgent
        BaoAgent -->|"mode-0600 /run credential"| ReleaseE2E
        Bao -->|"Kubernetes auth + KVv2 over host loopback"| TrustedRunner
        TrustedRunner -->|"UID-bound UDS broker; Harbor Kubernetes exec"| TaskPod
        TaskPod -. "deny-all egress; workspace only" .-> TrustedRunner
        Service --> B
        B <-->|"authenticated loopback RPC"| A
        A --> State
        B --> SQLite
        Graphiti -. "future provider; not connected" .-> F
    end
    Hermes["Hermes or local client"] -->|"kubectl port-forward"| Service
    A --> CBM["Local Codebase Memory provider"]
    ReleaseE2E -->|"short-lived repository-scoped token"| GitHub["GitHub App API"]
~~~

The Harbor boundary is split across the trusted Runner and the task Pod. Hermes and its mode-0600 OAuth file run in the Runner memory-backed /run/ace; the Runner authenticates to host OpenBao and is the only process that can read or CAS-write the OAuth record. Task commands are sent through a private Unix socket and Harbor Kubernetes exec API after validating the exact task Pod UID. Task pods receive no OAuth file, OpenBao credential, Hermes profile or service-account token, and their namespace denies egress. This target follows the accepted host-OS trust boundary and is not certified against a privileged host compromise.

The diagram describes the selected Linux deployment target. It is not evidence
that the host or Kubernetes workloads are currently deployed. The Bifrost and
ACE containers share a pod network namespace; ACE context RPC binds to loopback
and is not exposed through a Kubernetes Service. The workspace mount is
read-only. Kubernetes services are ClusterIP only; local clients use
kubectl port-forward.

The direct local lifecycle uses k3s and containerd, with a temporary trusted
BuildKit namespace for native OCI packaging/import. The GitOps lifecycle uses
GHCR and Flux pull reconciliation instead. Neither installs or requires
Docker/Podman on the host. The existing
Docker-based Harbor reference path remains separate, pending supported-runtime
cutover under #408.

## GitOps target and ownership

The [target registry](../../../infra/deployment/deployment-targets.json) selects
`flux-kustomize` by target key; unknown keys fail closed. Only `local-k3s` is
configured. Flux orders infrastructure, OpenBao-backed External Secrets and
ACE workloads. A one-time operator bootstrap installs Flux and adopts the
existing ACE-owned Helm releases after verifying release identities. The
imperative local Helm manager refuses those releases after the Flux ownership
marker is present. Existing PVC retention remains required.

The source-controller memory request/limit and Go heap target are declared in
the local Flux source and applied by host bootstrap so the controller has a
bounded recovery budget from first install onward. During adoption bootstrap applies the memory policy to the generated Flux
export before installation and transfers the full source-controller Deployment
to Flux's server-side field manager. Bootstrap removes the two
known legacy chart GitRepositories only after their OCI replacements are Ready,
all HelmRelease references and object identities pass explicit checks, and a
UID/resourceVersion deletion precondition is captured. Root reconciliation
stays `prune: false`; no unrelated inventory is eligible for cleanup. A 24-hour
live OOM-free observation remains a separate operational acceptance check.

Nix installs OpenBao outside k3s so the secret authority is available before
the workloads it configures. A random static seal key is held as a systemd
host-encrypted credential; ordinary start requires no password. OpenBao data
and credential backups/recovery remain host operations. This is a local host
trust decision, not a claim against privileged host compromise.

ACE and Bifrost image inputs retain their existing publication path. The
candidate Harbor Runner change adds a separate main-only workflow that builds
the pinned OCI payload with Nix/BuildKit, publishes the exact digest to GHCR,
retains an SPDX SBOM and pushes a GitHub provenance attestation. PR builds
cannot publish. A reviewed run manifest pins the published digest. The change
also adds a Flux target for Harbor runs, with an empty queue until a reviewed
request adds a unique Helm release, Job, task manifest and retained output PVC.
The Run Job deadline exceeds the benchmark wrapper's three-hour timeout.
Publication and Flux reconciliation are not yet verified on the live cluster.

The local target authenticates private GHCR pulls with a classic account PAT held
in OpenBao. External Secrets renders separate namespace-scoped pull Secrets for
ACE/Bifrost and the trusted Harbor Runner. CI has no OpenBao or cluster
credential. A digest or run request still enters Git through an ordinary
reviewed PR and Flux reconciles only merged Git state. Publication, digest
promotion, live Flux pull and real Harbor execution remain separate evidence
stages. Weekly registry retention preserves declared active/pending digests and
reachable OCI dependencies.

Each protected promotion records an immutable `major.infra.logic` deployment
bundle containing component image digests/source SHAs, chart revisions, target
configuration hashes, the Nix lock identity, and the pinned k3s/OpenBao/Flux
versions. Local E2E requires that exact active bundle and verifies its live
Flux source, Helm resources, pod references, and containerd repo digests before
and after a provider-free smoke test. PASS advances the stable pointer through
a protected PR. Failure records rejected component source SHAs and requests a
protected rollback to the last stable configuration. The host OpenBao agent
renders the local rollback App key to an owner-only runtime file; ESO and
Kubernetes do not receive that credential. A first candidate failure without
a stable bundle stops without manufacturing a rollback target.

## Owner-directed migration candidate (#408)

The local installer builds and imports ACE and Bifrost. The trusted Harbor
Runner is a separate GHCR artifact and is not installed by the ordinary ACE
release. Flux manages an intentionally empty run queue in ace-harbor-trusted;
a reviewed run manifest adds one digest-pinned upstream app-template Helm
release with unique Job and output PVC identities. The local E2E runner must
submit through reviewed Git state and observe Flux; direct imports or imperative
Helm installs are not the owner-cluster path. A post-merge one-task smoke,
task bundle handoff, live reconciliation and paired benchmark remain open.
See the [candidate runbook](../../operations/harbor-kubernetes-candidate.md)
and [local E2E runbook](../../operations/local-e2e-runner.md). CR-08 is not
satisfied by installation or a green render alone.

## Current implementation and evidence

| Component / concern | Current support | Operational verification still required |
| --- | --- | --- |
| Flux GitOps target | Target-key dispatch, private GHCR pull wiring and protected bundle promotion are operating on local-k3s. Bundle `0.17.3` was recorded active and stable in PR #547 after exact-artifact live E2E PASS; its [retained result](../../../infra/deployment/releases/local-k3s/e2e-results/0.17.3-passed-1796593316170.json) records bundle source `24caa11a580fe9651cccd8bb2b0d314707b42f32` and Flux revision `063912640adda8d080a913bbe0381a5eb1ab7c97`. The operator reported four Ready Flux Kustomizations, four Ready HelmReleases and existing Bound PVCs with their pre-adoption UIDs. The retained result records per-release OCI digest bindings, but not the PVC inventory or the complete readiness objects. Reported PVC UIDs: `ace-local-state` `79f3dbac-1a5e-476f-a28b-231c67e80a48`, `data-bifrost-0` `813700a6-3fb4-41b7-920c-adbc73f3fed1`, `data-bifrost-baseline-0` `89d770d8-f69b-4ab1-9b18-d00498b4a006`, and `falkordb-data` `d9460397-7492-4e63-8c89-429193eafe99`. | Clean-host recovery/backup-restore and a non-local deployment target |
| Nix and host OpenBao | Locked flake, operator-reported active OpenBao systemd service and initialized/unsealed static-seal Raft storage, AppRole agent and OpenBao-backed External Secrets | Clean-host reproducibility, recovery-key custody, backup/restore and interrupted recovery |
| Nix toolchain | Locked flake, pinned Nix bootstrap, generated k3s unit and native profile, Helm, BuildKit and the Python extension C++ runtime | Exact combined-head clean-host lifecycle and interrupted recovery |
| Graphiti | Locked host Python environment; driver import check; FalkorDB storage | Graphiti provider remains NOT_READY; no extraction/recall or model-backed E2E |
| ACE/Bifröst k3s release | Pinned Bifröst, dynamically linked musl host/plugin, authenticated loopback ACE sidecar, retained state and SQLite PVCs | Native CBM retrieval readiness and live provider-wire/agent E2E |
| FalkorDB | Upstream app-template StatefulSet and retained PVC | Database PING, backup/restore and restart/recovery behavior |
| Harbor task runtime | Trusted Runner build contract, main-only GHCR publisher, OpenBao-backed pull Secret, empty Flux run queue and unique-run manifest template are proposed in PR #588; synthetic Kubernetes build/Oracle checks exist | Merge, exact digest publication/attestation/SBOM, reviewed digest promotion, Flux pull and reconcile, post-merge smoke, task package handoff, full paired benchmark and owner acceptance |
| Persistence/uninstall | Nix, k3s/containerd data and retained claims survive uninstall by design | Exact combined-head host lifecycle and release-specific recovery |

The [local install report in PR #414](https://github.com/chris-madsen/Hybrid-RAG/pull/414) records
three successful installs and two successful uninstalls on local source
`96f4aef91a2ee7800c7679ee3dc30858860b3416`, with three identical retained
PVC identities and the Bifröst plugin active. This is the operator's reported
pre-integration evidence, not an independently repeated acceptance on the
combined Effect/TypeScript head. The RPC transport was healthy but native CBM
index initialization remained NOT_READY. Do not equate pod readiness with
working retrieval or provider egress.

## Supporting sources and evaluation references

[Local provider infrastructure](../../../infra/k8s/ace-local/README.md), [Ubuntu Nix runbook](../../operations/local-ubuntu-nix.md), [Dockerfile](../../../Dockerfile.ace), [runtime configuration](../../operations/ace-configuration-and-readiness-matrix.md), [Hermes E2E recovery runbook](../../operations/2026-11-21-hermes-e2e-repair-runbook.md), [archive backup/restore](../../operations/local-memory-backup-restore.md), [supply-chain release evidence](../../operations/supply-chain-release-evidence.md), [ADR-008](../../references/ADR-008-local-kubernetes.md).

The release owner must verify the real deployment and recovery scope; local
manifests or a green build alone are insufficient. CR-04, CR-05 and CR-08 apply.

## Identified view components

| Component / version | Contents in this view | Governing model kind |
| --- | --- | --- |
| VC-06A v1.7 | Deployment topology and ownership | MK-07 |
| VC-06B v1.7 | Operational verification matrix | MK-08 |

The [versioned catalog](../viewpoints.md) supplies the conventions, construction
and analysis methods, and interpretation legends. Linked historical source
documents are supporting material, not automatically current components.
Correspondence methods: CR-04, CR-05, CR-08.

## Known issues

The reported local install/uninstall and PVC retention cycle predates the
combined migration head; exact-head operational acceptance remains open. Graphiti extraction/recall,
provider-wire, agent and benchmark acceptance remain separate gates. See the
[correspondence results and inconsistency register](../correspondences.md).
