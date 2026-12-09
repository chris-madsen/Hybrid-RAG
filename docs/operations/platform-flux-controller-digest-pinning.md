# Resolving exact Flux controller OCI digests (A-05 / F09)

The pinned Flux CLI exports four controller Deployment images by version tag.
This repository still cannot claim immutable platform images until the real GHCR
manifest-index digests are recorded and the exported YAML is pinned. Do not copy
Docker Hub digests or search results into GHCR refs.

## Verify the exact GHCR index

Run on a trusted networked workstation (read-only, no Kubernetes access):

```bash
node infra/k8s/flux/tools/resolve-controller-digests.mjs > flux-digests-review.json
```

The resolver pins **exactly four** allowed ghcr.io/fluxcd controller tag names,
obtains short-lived anonymous pull tokens, reads each OCI index, independently
SHA-256 hashes the bytes, rejects a differing registry digest, and requires one
linux/amd64 platform manifest. The emitted `pinnedImage` and
`amd64ManifestDigest` are different identity levels; the former is the
multiarchitecture manifest-index reference to use for GitOps.

First review the output against the current
`infra/deployment/platform-runtime.json` (owned by Agent B) and its pinned
Flux CLI version. Have Agent B update the platform-runtime release file in a
separate coordinated PR; Agent A must then pin the actual
`flux install --export` controller Deployments, including the
`source-controller-memory.yaml` overlay, to **those exact references** and
verify the result in disposable k3s before production activation.

Acceptance is only achieved when all four desired references are immutable,
their current owner-host Deployment image refs and runtime imageIDs have been
checked, and a cold-restart rollback in disposable k3s passed.
Without GHCR access or owner-host evidence, A-05 remains **BLOCKED**.

Offline regression: `node --test test/flux-controller-digest-probe.test.mjs`.
No secrets, live kubectl access, image changes or deployments are performed.
