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
- [ ] 4.4 Install and initialize host OpenBao, securely seed required credentials, Flux-adopt the existing k3s releases, verify existing PVC/release identity preservation, then run one live passing E2E for the exact active version.
