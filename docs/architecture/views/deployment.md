# V-06 — Deployment and operations

**Governing viewpoint:** VP-06 · **Model kinds:** MK-07, MK-08 · **Concerns:** C-06, C-10.

**Identity/version:** V-06 v1.4; ACE-AD-001 v1.3; 2026-11-30. **Perspectives:** SP-02, SP-03, SP-04. **Aspects:** AS-06, AS-04. **Scope:** the entity portion described below, within the [AD boundary](../architecture-description.md).

## Deployment topology and constraints

~~~mermaid
flowchart TD
    subgraph Host["Ubuntu Linux host: pinned Nix toolchain and systemd"]
        Graphiti["Graphiti Core 0.31.2 host Python environment"]
        subgraph Cluster["ACE-managed local k3s; bundled containerd"]
            Service["Bifrost ClusterIP service"]
            B["Pinned Bifrost pod"]
            A["ACE context RPC sidecar"]
            State["ACE state PVC"]
            SQLite["Bifrost SQLite PVC"]
            F["FalkorDB StatefulSet and retained PVC"]
            Images["containerd OCI images"]
            Builder["Disposable trusted rootless BuildKit"]
            Harbor["Harbor Runner Job candidate"]
        end
        Builder -->|"exact OCI imports"| Images
        Images --> A
        Images --> B
        Images -. "preloaded experimental runner" .-> Harbor
        Service --> B
        B <-->|"authenticated loopback RPC"| A
        A --> State
        B --> SQLite
        Graphiti -. "future provider; not connected" .-> F
    end
    Hermes["Hermes or local client"] -->|"kubectl port-forward"| Service
    A --> CBM["Local Codebase Memory provider"]
~~~

The diagram describes the selected Linux deployment target. It is not evidence
that the host or Kubernetes workloads are currently deployed. The Bifrost and
ACE containers share a pod network namespace; ACE context RPC binds to loopback
and is not exposed through a Kubernetes Service. The workspace mount is
read-only. Kubernetes services are ClusterIP only; local clients use
kubectl port-forward.

The implemented local lifecycle uses k3s and containerd, with a temporary trusted
BuildKit namespace for native OCI packaging/import. It does not install or
require Docker/Podman. The trusted builder is not the task sandbox. The existing
Docker-based Harbor reference path remains separate, pending supported-runtime
cutover under #408.

## Owner-directed migration candidate (#408)

The local installer builds and imports ACE, Bifröst and the experimental Harbor
Runner; only ACE state, FalkorDB and Bifröst are deployed by normal installation.
The Harbor Job and task-image registry/build-to-digest handoff, Compose execution,
cancellation and production acceptance remain separately gated. The shared upstream
Helm app-template is reused with separate values. See the [candidate runbook](../../operations/harbor-kubernetes-candidate.md). CR-08 is not satisfied by installation alone.

## Current implementation and evidence

| Component / concern | Current support | Operational verification still required |
| --- | --- | --- |
| Nix toolchain | Locked flake, pinned Nix bootstrap, generated k3s unit and native profile, Helm, BuildKit and the Python extension C++ runtime | Exact combined-head clean-host lifecycle and interrupted recovery |
| Graphiti | Locked host Python environment; driver import check; FalkorDB storage | Graphiti provider remains NOT_READY; no extraction/recall or model-backed E2E |
| ACE/Bifröst k3s release | Pinned Bifröst, dynamically linked musl host/plugin, authenticated loopback ACE sidecar, retained state and SQLite PVCs | Native CBM retrieval readiness and live provider-wire/agent E2E |
| FalkorDB | Upstream app-template StatefulSet and retained PVC | Database PING, backup/restore and restart/recovery behavior |
| Harbor task runtime | Native Runner preloaded; independent synthetic Kubernetes build/Oracle tests | Production task execution, registry/digest handoff and Compose acceptance, #408 |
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
| VC-06A v1.4 | Deployment topology | MK-07 |
| VC-06B v1.4 | Operational verification matrix | MK-08 |

The [versioned catalog](../viewpoints.md) supplies the conventions, construction
and analysis methods, and interpretation legends. Linked historical source
documents are supporting material, not automatically current components.
Correspondence methods: CR-04, CR-05, CR-08.

## Known issues

The reported local install/uninstall and PVC retention cycle predates the
combined migration head; exact-head operational acceptance remains open. Graphiti extraction/recall,
provider-wire, agent and benchmark acceptance remain separate gates. See the
[correspondence results and inconsistency register](../correspondences.md).
