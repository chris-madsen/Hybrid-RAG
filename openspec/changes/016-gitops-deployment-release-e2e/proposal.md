# Proposal: Versioned GitOps deployment bundles and artifact-bound E2E

## Why

The local k3s cluster currently runs releases installed through the imperative Helm lifecycle. Flux is not installed, and a manual E2E run can observe cached local images rather than the immutable images selected by `main`. Existing publication records per-image digests and source SHAs, but there is no version for the complete target deployment, no stable-release pointer, and no live Flux gate that refuses mismatched images or charts.

## What changes

- Add a custom deployment version `major.infra.logic`, immutable bundle manifests, and an auditable deployment-impact declaration in each PR body.
- Extend change-aware digest promotion to update the bundle version and manifest while preserving independent component builds.
- Add a local E2E preflight/runner that requires an explicit deployment version and verifies Flux, Helm chart revisions, desired image digests, and actual containerd image identities before testing.
- Record passing/failed E2E evidence; keep the last passing bundle stable and create a normal protected rollback PR on failure.
- Provision a read-scoped GitHub App key in OpenBao for local rollback PR creation, then adopt the existing k3s workloads through the current Flux bootstrap.

## Owner decisions

- Deployment versions use `major.infra.logic`; the owner controls the major, automated impact classification increments the other counters, and a major bump resets them.
- Infrastructure and application logic counters both advance when both kinds of deployment inputs change. Documentation/test-only changes do not advance a deployment version.
- A failed version remains recorded and is never reused. Flux returns to the last passing bundle through a protected GitOps PR; a fix receives a new version.
- The local host OpenBao trust boundary and static seal remain accepted. No KMS, CI kubeconfig, direct cluster rollback, or mutable image version tag is introduced.
- The existing repository-scoped GitHub App is used for rollback PRs. Its replacement private key is held by OpenBao and GitHub Actions; the local runner reads it through the host agent and uses a short-lived installation token.

## Non-goals

- Rebuild unchanged components to make their source SHAs equal.
- Treat a CI build or manifest render as live cluster E2E evidence.
- Expose the local k3s API or OpenBao to hosted CI.
- Remove unrelated `bifrost-baseline` or Hermes task-shell resources during Flux adoption.
