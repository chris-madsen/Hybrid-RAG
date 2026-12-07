# Tasks: GitOps deployment release bundles and E2E

## Phase 1 — Version classification and ledger

- [x] 1.1 Add path-based deployment-impact classification, PR-body validation, `major.infra.logic` counter transitions, immutable manifest parsing, and deterministic contract tests.
- [x] 1.2 Add the PR template fields, durable `AGENTS.md` rule, required CI classifier check, and runbook guidance. Bot-generated promotion PRs declare their operation.

## Phase 2 — Promotion and bundle identity

- [x] 2.1 Extend the change-aware publisher to allocate one bundle per complete impact set, carry unchanged artifact references forward, record image/chart/config/platform identities, and promote only through an exact-head protected PR.
- [x] 2.2 Attach the deployment version to Flux-managed HelmRelease metadata and preserve existing source-commit/digest checks.

## Phase 3 — OpenBao-backed protected rollback

- [x] 3.1 Add an idempotent OpenBao migration for a replacement GitHub App private key, scope the host AppRole read policy, and render the key to an owner-only systemd runtime file without logging or exporting it.
- [x] 3.2 Add the GitHub App auth client and local protected-PR helper for E2E state promotion and stable-config rollback.
- [x] 3.3 Add deterministic tests for App-key policy boundaries, GitHub token/API failures, protected PR head/base/check behavior, and fail-closed state transitions.

## Phase 4 — Artifact-locked local E2E and adoption

- [x] 4.1 Add an explicit-version local E2E runner that checks Flux, Helm/chart revisions, exact image digests, containerd identities, and drift before and after the built-in smoke suite.
- [x] 4.2 Cover positive, stale, not-ready, mismatched-artifact, in-test-drift, and rollback contract scenarios; keep fixture and real-cluster evidence distinct.
- [x] 4.3 Update ADR-022, architecture views/correspondences, runbooks, and implementation evidence plan for the version/rollback contract.
- [x] 4.4 Install and initialize host OpenBao, securely seed required credentials, Flux-adopt the existing k3s releases, verify existing PVC/release identity preservation, then run one live passing E2E for the exact active version. Latest evidence: [stable bundle 0.17.3 live E2E result](../../../infra/deployment/releases/local-k3s/e2e-results/0.17.3-passed-1796593316170.json); protected result PR #547 advanced `stableVersion` to `0.17.3`.

  The operator reported that the existing PVC UIDs matched the pre-adoption inventory and remained Bound during the 0.17.3 observation. The PVC inventory and Helm release history counters are not included in the retained E2E JSON. The reported PVC check used `kubectl get pvc -A -o custom-columns=NS:.metadata.namespace,NAME:.metadata.name,UID:.metadata.uid,STATUS:.status.phase`: `ace-local-state` `79f3dbac-1a5e-476f-a28b-231c67e80a48`, `data-bifrost-0` `813700a6-3fb4-41b7-920c-adbc73f3fed1`, `data-bifrost-baseline-0` `89d770d8-f69b-4ab1-9b18-d00498b4a006`, and `falkordb-data` `d9460397-7492-4e63-8c89-429193eafe99`. The operator-reported release identities at that observation were `ace-local-state.v27`, `falkordb.v25`, `bifrost.v58`, and `external-secrets.v6`.


## Follow-up — Flux source-controller reliability

- [x] 5.1 Add the source-controller memory budget as a full pinned Flux
  Deployment manifest, apply it through bootstrap with the Flux field manager,
  and verify it against the generated Flux export.
- [x] 5.2 Add the preconditioned legacy chart source cleanup and positive/negative
  regression fixtures; keep the root `prune: false` invariant.
- [ ] 5.3 Apply the ownership migration and guarded cleanup to the live local
  cluster; verify Flux, Helm and containerd state after reconciliation.
- [ ] 5.4 Observe the exact merged deployment for 24 hours; record restart count,
  OOM status, controller memory, and readiness of all Flux Kustomizations and
  HelmReleases. Do not mark the live soak complete from manifest tests.
