# Flux controller OCI digest pins (Agent A / F09)

Four Flux 2.10.0 image tags in infra/deployment/platform-runtime.json remain the version identity contract (Agent B owns this descriptor). This PR does not edit it.

The four OCI multiarch index SHA-256 digests and linux/amd64 manifest digests in infra/k8s/flux/controller-image-pins.json were checked on 2026-12-09 by fetching GHCR manifest bytes and comparing their locally computed SHA-256 with the Docker-Content-Digest HTTP header.

To refresh, run node infra/k8s/flux/tools/resolve-controller-digests.mjs on an Internet-connected machine, compare both digests per tag with this JSON, and refuse a mismatch.

The local bootstrap first runs flux install --export and source-controller memory tuning. BEFORE applying any controller it now runs scripts/pin-flux-controller-images.mjs, failing closed if any image is missing, duplicated, stale, or pinned to a different index. The root source-controller overlay uses the same pinned index.

## Rollout

**Hold merge during an active Harbor Job or Flux ownership migration**: merging this PR can reconcile the root-managed source-controller Deployment, and the next bootstrap pins the other three. This is a runtime rollout, not a pure code change.

Before/after record Flux GitRepository revision, six child Kustomizations, Deployment images, Pod containerStatuses.imageID (may be architecture-specific digest rather than index), and Harbor Jobs/PVC UIDs. Verify all four controllers Ready after adoption.

Rollback requires reviewed git revert and actual readiness/imageID check. Root Flux prune:false does not garbage collect removed objects. Never modify frozen runs, Secret or PVC to test this patch. Offline tests: test/flux-manifests.sh and test/flux-controller-digest-probe.test.mjs.
