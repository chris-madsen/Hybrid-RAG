# Deployment release bundle and E2E acceptance

## ADDED Requirements

### Requirement: Deployment impact and version are auditable

The deployment pipeline SHALL record a custom `major.infra.logic` version for each complete, deployment-impacting bundle. Each source PR SHALL declare its deployment impact in the PR description, and required CI SHALL verify the declaration against the repository's checked path-classification map. Unknown deployment-impacting paths SHALL fail closed.

#### Scenario: Application logic change

- **WHEN** a merged change affects application logic and its selected image build succeeds
- **THEN** the promoted deployment bundle increments the logic counter and records each selected image digest and its exact source SHA
- **AND** unchanged components retain their prior immutable digest and source SHA

#### Scenario: Infrastructure and application logic change together

- **WHEN** a promoted change affects both deployment infrastructure and application logic
- **THEN** both corresponding counters increment once for the bundle
- **AND** the release manifest records the effective chart revisions, deployment configuration identity, and all image digests

#### Scenario: No deployment impact

- **WHEN** a change affects only documentation/tests or other explicitly non-deployable paths
- **THEN** image publication and deployment-version increments are skipped

#### Scenario: Unclassified path or incorrect PR declaration

- **WHEN** changed paths cannot be classified or the PR declaration disagrees with the classifier
- **THEN** the required PR check fails before merge

### Requirement: Release manifests are immutable artifact locks

The deployment pipeline SHALL retain an immutable manifest for each version, containing the target, version, GitOps configuration identity, source SHA and digest for every deployed image, and the exact revisions/digests of every chart or controller image affecting that target.

#### Scenario: Promotion

- **WHEN** all selected image publications and protected digest checks succeed
- **THEN** the version manifest and active version pointer are promoted together through the protected GitOps PR
- **AND** the active manifests use OCI digests, not the human-readable deployment version as a mutable image tag

#### Scenario: Failed build or stale source

- **WHEN** a selected build fails or `main` advances before exact-head promotion
- **THEN** no candidate bundle is activated and no previously recorded manifest is modified

### Requirement: E2E is bound to the requested deployed bundle

The local E2E entrypoint SHALL require an explicit deployment version and prove the requested bundle is active and ready before executing tests. It SHALL verify Flux's applied Git revision, Helm release/chart revisions, desired image digests, actual pod image references, and containerd image identities; it SHALL recheck deployment identity after the test.

#### Scenario: Exact active bundle

- **WHEN** the requested version has converged and all live image/chart identities match its manifest
- **THEN** the suite runs and its result is bound to the version manifest and observed cluster identity

#### Scenario: Stale or drifting deployment

- **WHEN** Flux is not Ready, an image/chart/runtime identity differs, the requested version is not active, or the deployment changes during the suite
- **THEN** execution is blocked or reported failed without crediting E2E acceptance

### Requirement: Stable promotion and rollback use protected GitOps

The stable version SHALL advance only after an exact-bundle E2E PASS. An E2E failure SHALL preserve the failed bundle and evidence and request a protected rollback to the last stable bundle. Fixes SHALL receive a new version; failed versions SHALL NOT be reused.

#### Scenario: E2E passes

- **WHEN** all selected E2E acceptance checks pass for the active version
- **THEN** a protected PR advances the stable pointer and retains exact test evidence

#### Scenario: E2E fails

- **WHEN** a test fails or its artifact identity becomes unknown
- **THEN** the runner creates a normal protected rollback PR using the repo-scoped App credential from OpenBao
- **AND** Flux is verified to converge to the previous stable bundle before rollback is reported complete
- **AND** the failed version remains in the immutable release history

#### Scenario: First candidate fails before any stable bundle exists

- **WHEN** the first versioned candidate fails E2E and no `stableVersion` exists
- **THEN** the runner does not invent a rollback target or report rollback success
- **AND** it preserves the candidate and evidence and stops for operator recovery

### Requirement: Rejected component sources are not automatically republished

The change-aware publisher SHALL remember the exact source SHA of a component whose bundle failed live E2E. Unrelated later commits SHALL NOT cause that rejected SHA to be rebuilt or redeployed automatically.

#### Scenario: Unrelated source advancement after rollback

- **WHEN** `main` advances without a newer input for a rejected component
- **THEN** that component remains unselected for automatic publication

#### Scenario: Fix or explicit retry supersedes rejection

- **WHEN** the component has a newer image input commit or an owner manually retries publication
- **THEN** the newer artifact can be published as a new deployment version and the old rejection is cleared only after that promotion


### Requirement: Flux source-controller remains within a recoverable memory budget

The local GitOps target SHALL declare a memory request and limit for
`source-controller`, set Go's memory target below the container limit, and apply
the policy during both bootstrap and ongoing Git reconciliation. A one-time
migration SHALL delete only the exact obsolete chart `GitRepository` objects
when their OCI replacements are Ready and no `HelmRelease` references those Git
sources. It SHALL preserve the root Kustomization's `prune: false` behavior.

#### Scenario: Flux controller policy is reconciled

- **WHEN** the local Flux target is rendered or bootstrapped
- **THEN** the source-controller requests 256 MiB and is limited to 2 GiB
- **AND** `GOMEMLIMIT` is 1610612736 bytes
- **AND** CPU settings and workload image pull policies are unchanged

#### Scenario: Legacy chart source cleanup is safe

- **WHEN** all configured OCI chart sources are Ready, no HelmRelease refers to
  either legacy GitRepository, and each target object matches its expected name,
  namespace, Flux ownership labels, and URL
- **THEN** only `GitRepository/flux-system/bifrost-chart` and
  `GitRepository/flux-system/external-secrets-chart` may be deleted
- **AND** cleanup stops without deleting anything if a precondition fails
- **AND** the root Flux Kustomization remains `prune: false`

#### Scenario: Controller reliability is qualified

- **WHEN** the exact deployment is observed for 24 hours after reconciliation
- **THEN** no source-controller OOM termination or restart is observed
- **AND** all target Kustomizations and HelmReleases remain Ready
- **AND** the observation is recorded against the exact source SHA and bundle
  version
