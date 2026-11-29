# Harbor Kubernetes candidate runbook (#408)

Status: experimental executable candidate. Main Harbor remains 0.24.0 and Docker remains supported until exact k3s acceptance and owner promotion. This candidate uses the existing contributor's Kubernetes backend, not a local reimplementation.

## Install

On the reviewed Ubuntu/k3s host, from the exact ACE branch:

```bash
nix develop .#harbor-kubernetes --command bash scripts/install-harbor-kubernetes-candidate.sh "$HOME/.local/share/ace/harbor-kubernetes-candidate"
```

The parent directory must already exist and the candidate directory must not exist. The separate shell uses the existing Nix lock; the source commit and its Python lock are checked. Do not overwrite the supported local Python environment.

## Real acceptance

Use only a disposable k3s cluster or an explicitly approved separate sandbox cluster, not a cluster with production workloads. Ensure k3s v1.37.2+k3s1, NetworkPolicy enforcement and kubelet podPidsLimit=256. Install the native admission policy using a reviewed admin kubeconfig (create, not overwrite):

```bash
kubectl --kubeconfig "$KUBECONFIG" create -f infra/k8s/harbor-sandbox/candidate-admission.yaml
```

Preload the chosen exact public Ubuntu manifest digest into the node's containerd with the existing k3s CLI. Use the same digest in both reference and treatment. For parity run, the optional Docker reference must also have that image. No private source, OAuth credential, model call, or external provider request is needed. The namespace policy denies task network access; cluster node image downloads are preparation only.

```bash
nix develop .#harbor-kubernetes --command bash test/harbor-kubernetes-acceptance.sh \
  "$HOME/.local/share/ace/harbor-kubernetes-candidate" "$KUBECONFIG" \
  "$IMAGE_DIGEST" "$PWD/artifacts/harbor-kubernetes-acceptance"
```

For parity set ACE_HARBOR_DOCKER_REFERENCE=1 before the command. Only the disposable hosted CI runner stops its Docker daemon, not this script. The job output directory must be new. It retains synthetic trial artifacts, source checksum, pod UID/imageID, and the namespace UID. A scoped service-account token is held outside outputs and removed on exit; the admin credential is never passed to Harbor. The dedicated namespace is created rather than adopted, and cleanup uses the Kubernetes DeleteOptions UID precondition. The native admission policy remains operator-managed. On a hard process kill, use the saved namespace name and UID to recover with the same API precondition; do not delete any existing namespace by name alone.

## Open acceptance

This first slice executes an actual Harbor Oracle and verifier with artifact parity, namespace isolation and no Docker Engine during the Kubernetes-only CI run. CI success is not yet asserted. Force-build and arbitrary Dockerfile/Compose task semantics, isolated non-root/security profiles, exact OCI platform digest vs node image identity, timeout/cancel and hard-kill recovery matrix, version compatibility with the actual Hermes adapter and #323 receipts, local environment acceptance, and the final supported pin/cutover remain open. No production task may use this experimental route until those requirements are resolved. Existing Docker-backed tasks and the local agent's current environment are unchanged.
