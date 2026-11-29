# V-06 — Deployment and operations

**Governing viewpoint:** VP-06 · **Model kinds:** MK-07, MK-08 · **Concerns:** C-06, C-10.

**Identity/version:** V-06 v1.3; ACE-AD-001 v1.3; 2026-11-29. **Perspectives:** SP-02, SP-03, SP-04. **Aspects:** AS-06, AS-04. **Scope:** the entity portion described below, within the [AD boundary](../architecture-description.md).

## Deployment topology and constraints

~~~mermaid
flowchart TD
    subgraph Host["Ubuntu Linux host: pinned Nix toolchain and systemd"]
        Harbor["Harbor CLI"]
        Docker["Existing system Docker Engine"]
        Graphiti["Graphiti Core 0.31.2 host Python environment"]
        subgraph Cluster["ACE-managed local k3s; bundled containerd"]
            Service["Bifrost ClusterIP service"]
            B["Pinned Bifrost pod"]
            A["ACE context RPC sidecar"]
            State["ACE state PVC"]
            SQLite["Bifrost SQLite PVC"]
            F["FalkorDB StatefulSet and retained PVC"]
        end
        Docker -. "build images and import into k3s" .-> Cluster
        Harbor -->|"task containers"| Docker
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

Harbor task containers use the host Docker API. k3s workloads use k3s bundled
containerd. The image builder uses Docker to build ACE/Bifrost images and
imports them into the k3s containerd namespace. The Docker daemon is not a
Kubernetes workload runtime. ACE does not install or configure another Docker
daemon.

## Owner-directed migration candidate (#408)

The supported topology above is retained until acceptance. The target removes the host Docker/Podman runtime requirement: k3s/containerd executes all ACE-managed workloads, Harbor runs as a finite Helm Job and native BuildKit builds OCI images. The shared upstream Helm app-template is reused with separate values and the trusted build namespace is distinct from task workloads. Native application packaging is an explicit candidate, not an accepted replacement. See the [candidate runbook](../../operations/harbor-kubernetes-candidate.md) for executable checks and remaining gates. CR-08 remains unsatisfied pending real deployment and recovery evidence.

## Current implementation and evidence

| Component / concern | Current support | Operational verification still required |
| --- | --- | --- |
| Nix toolchain | Locked flake, pinned Nix bootstrap, generated k3s/Docker units, Helm and the C++ runtime required by Python extension wheels | Exact clean-host tool installation and unit activation |
| Graphiti and Harbor CLI | Graphiti Core 0.31.2/FalkorDB driver and Harbor 0.24.0 installed in the Nix-managed host Python environment; driver import verified | ACE Graphiti provider remains NOT_READY; no ingestion, extraction, retrieval or model-backed E2E |
| ACE/Bifrost k3s release | Pinned Bifrost submodule, custom subscriber image, loopback ACE sidecar, local PVC charts and install/uninstall orchestration implemented | Image build, pod readiness, final provider-wire delivery and real agent E2E |
| FalkorDB | Repository-owned StatefulSet, ClusterIP Service and retained data PVC; chart lint and render verified | Real PVC Bound status, database PING and restart/recovery behavior |
| Harbor task runtime | Harbor CLI is installed; task containers are designed to use the existing system Docker Engine | Existing Docker service/API is absent in the inspected Ubuntu WSL; task execution and local install are NOT-RUN |
| Persistence/uninstall | k3s data, Nix, and chart-owned PVCs are intended to survive uninstall | Real install-twice/uninstall-twice/reinstall cycle and retained-data assertions |

The inspected Ubuntu WSL currently has no Docker package, service, daemon, or
socket at /run/docker.sock. The local install therefore stops at its Docker
preflight before changing system services. This host observation blocks host
acceptance; it does not authorize installing a second daemon or changing the
selected Docker architecture.

## Supporting sources and evaluation references

[Local provider infrastructure](../../../infra/k8s/ace-local/README.md), [Ubuntu Nix runbook](../../operations/local-ubuntu-nix.md), [Dockerfile](../../../Dockerfile.ace), [runtime configuration](../../operations/ace-configuration-and-readiness-matrix.md), [Hermes E2E recovery runbook](../../operations/2026-11-21-hermes-e2e-repair-runbook.md), [archive backup/restore](../../operations/local-memory-backup-restore.md), [supply-chain release evidence](../../operations/supply-chain-release-evidence.md), [ADR-008](../../references/ADR-008-local-kubernetes.md).

The release owner must verify the real deployment and recovery scope; local
manifests or a green build alone are insufficient. CR-04, CR-05 and CR-08 apply.

## Identified view components

| Component / version | Contents in this view | Governing model kind |
| --- | --- | --- |
| VC-06A v1.3 | Deployment topology | MK-07 |
| VC-06B v1.3 | Operational verification matrix | MK-08 |

The [versioned catalog](../viewpoints.md) supplies the conventions, construction
and analysis methods, and interpretation legends. Linked historical source
documents are supporting material, not automatically current components.
Correspondence methods: CR-04, CR-05, CR-08.

## Known issues

Local workload deployment and persistent-volume behavior have not been
accepted on the currently inspected host. Graphiti extraction/recall,
provider-wire, agent and benchmark acceptance remain separate gates. See the
[correspondence results and inconsistency register](../correspondences.md).
