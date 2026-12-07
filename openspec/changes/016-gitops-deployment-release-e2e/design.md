# Design: Versioned GitOps deployment bundles and artifact-bound E2E

## State at initial proposal

`ace-gitops-images` selects image inputs, builds only selected ACE/Bifröst components from exact commits, records immutable digests/source SHAs in the digest PR, and merges only after protected checks. Flux references `main`; Bifröst and app-template charts are pinned. The local k3s node is Ready, but Flux is absent, the OpenBao host unit is not installed, and the active workloads still use locally imported image tags. The ACE container smoke already binds a native bundle to an exact source commit and image digest; the Harbor acceptance checks immutable image references. There is no equivalent live GitOps release check.

## Current operational follow-up (2026-12-07)

Flux and OpenBao have since been adopted on local k3s and bundle `0.17.3` was
qualified as recorded in task 4.4. A later source-controller failure showed
that its default 1 GiB limit and matching `GOMEMLIMIT` were insufficient for
this chart/source workload. Two old chart GitRepositories also remained outside
the root reconciliation inventory because the root Kustomization intentionally
uses `prune: false`. Follow-up requirements and explicit live soak acceptance
are recorded below and in the deployment-release-e2e spec; the initial-proposal
state above is historical.

## Owner-approved model

The domain is an immutable **deployment bundle** identified by a custom `major.infra.logic` value. Each bundle records target key, exact source commit, per-file GitOps configuration hashes, per-component source SHA and OCI digest, every chart source revision/OCI digest, effective platform versions, and the four Flux controller image references. The live E2E result separately records the Flux-observed Git commit and actual controller/containerd image IDs. Image digests remain the executable artifact identity; do not tag deployment images with the custom version.

Classify changed paths through one checked map shared by PR validation and promotion. The PR body declares `Deployment impact: none | infrastructure | business logic | both`; required CI compares it to the path-derived classification. Major changes are explicit in the PR and reset the two automatic counters. If a changed deployable path is unclassified, fail closed. Bot-generated digest PRs populate the same field from the source diff.

Keep immutable version manifests under the local target release registry and separate mutable `active` and `stable` pointers. A version is allocated once per complete promotable change set, after all selected image builds succeed. Unchanged component digests and chart revisions carry forward into the new bundle. A passing E2E run advances `stable`; a failing run appends failure evidence without altering the bundle and records rejected source SHAs so an unrelated push cannot republish the same failed component. If no stable bundle exists yet, the runner stops and preserves the candidate rather than inventing a rollback.

## E2E preflight and rollback

`make e2e-gitops-local ACE_DEPLOYMENT_VERSION=<version>` is an operator/local-agent command, not a hosted CI job. It requires a clean current `main` checkout and mode-0600 kubeconfig, validates the requested manifest against the active release, then checks the Flux-applied config digest, Kustomizations/HelmReleases, chart artifacts, exact `repository@sha256` pod specs, Flux controller identities, and containerd `RepoDigest`/image identities. It runs only the authenticated in-cluster ACE context health smoke (no model/provider calls), records runtime identity before the suite, and rechecks it afterward. Any mismatch or in-test rollout marks the exact bundle failed rather than crediting acceptance.

The host OpenBao agent renders the repo-scoped GitHub App private key to `/run/ace-openbao-agent-$USER/` as a mode-0600 file, using a read-only host AppRole KV path unavailable to ESO. The local runner signs the standard short-lived GitHub App JWT with Node's built-in RSA-SHA256 implementation and calls only the fixed GitHub installation-token/PR endpoints with repository-scoped permissions. It never logs or passes the private key in arguments/environment. On failure it creates a protected rollback PR restoring the deployment configuration snapshot from `stable`; it checks the exact PR head/base, waits for the complete required-check baseline, and verifies Flux converges to the stable bundle. It never writes cluster objects directly. On success it records immutable test evidence and advances the stable pointer through a protected PR.

## Boundaries and recovery

The release registry is selected by `targetKey`; the first entry is `local-k3s` using `flux-kustomize`. The local test runner uses only the ACE-owned mode-0600 kubeconfig and the existing OpenBao host boundary. CI keeps no cluster credential. The only required wire additions are internal deployment metadata/annotations; ACE's public TypeSpec and runtime domain contracts do not change.

OpenBao setup uses the existing Nix/systemd static-seal service. A replacement GitHub App key must be entered securely into both the Actions secret and OpenBao because the current Actions secret cannot be read back. Existing PVCs, release identities, extra pods, GHCR package privacy and recovery data are preserved.

## Contracts and oracles

- **Require:** registered target, explicit deployment version, immutable manifest, healthy/readable OpenBao, exact local kubeconfig, expected Flux/Helm resources, and no ambiguous path/version classification.
- **Ensure:** a credited E2E run proves exact artifact-set equality before and after the test; result records contain no secrets; promotion or rollback changes desired Git state only through a normal protected PR.
- **Invariants/frame:** digests and version manifests are immutable; the stable pointer advances only after E2E PASS; failed versions are not reused; unrelated Helm releases/PVCs and protected branches are untouched.
- **Failures:** missing/unready/stale Flux, unknown or mismatched digest/chart, missing containerd identity, moved deployment, App auth failure, or required-check failure yields BLOCKED/FAILED without reporting acceptance or deleting data.
- **Rollback:** preserve the failed candidate and evidence, restore the last stable target configuration through a checked PR, verify real Flux convergence, and assign the fix a new monotonically higher counter value.

Owner decisions above are the G02 crosswalk for this implementation slice; provider/model egress is not introduced.
