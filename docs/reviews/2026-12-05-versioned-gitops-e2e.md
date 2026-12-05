# Versioned GitOps deployment and E2E implementation review

**Review point:** implementation branch before hosted CI. **Scope:** OpenSpec 016 and the owner-approved deployment version / local E2E plan. This is an author-side review, not a live-cluster acceptance report.

## BUILD

- PASS: 41 focused Node contract tests cover image selection, version allocation, immutable bundle validation, exact Flux/Helm/containerd snapshots, GitHub App authentication, PR checks and runtime drift.
- PASS: the GHCR credential contracts passed 5/5 under WSL with the pinned Nix-store Node and jq. The OpenBao host-manager lifecycle harness passed in WSL.
- PASS: `corepack pnpm run lint`, `corepack pnpm run test:arch-rules`, `corepack pnpm run check:arch`, strict OpenSpec validation (14/14), YAML parsing of both changed workflows, and `nix-instantiate --parse` on the changed Nix expressions.
- NOT PASSED: `corepack pnpm run verify:pr` reaches `test:affected` and fails in the Windows linked-worktree environment. Existing local-environment tests cannot execute Bash paths through this Windows checkout and policy-audit tests require Linux `O_NOFOLLOW`; no failure in the new focused deployment contracts was observed. Hosted Linux PR checks remain required.
- NOT RUN: Nix derivation build / OpenBao unit bundle build from this linked worktree. WSL Nix cannot resolve the Windows Git worktree metadata. Hosted CI must evaluate and build the exact PR head.

## ARCH

- PASS: target-key strategy dispatch remains `local-k3s` / `flux-kustomize`; host OpenBao stays Nix/systemd managed and Flux owns Kubernetes workloads after explicit adoption.
- PASS: bundle identity is `major.infra.logic`; component images remain independently pinned by immutable digest, and unchanged references carry forward. The GitOps version marker and manifest are generated only by the protected release-promotion PR.
- PASS: E2E requires an explicit active version and checks the GitOps configuration at Flux's observed commit, Helm/chart artifacts, controller images, application pod image references, and containerd repo digests before and after the suite.
- LIMIT: source changes enter `main` before the post-merge promotion PR exists. The E2E runner refuses to credit a bundle while the live Flux configuration differs from its manifest. This PR does not claim that a real target has been adopted or tested.

## SEC

- PASS: the GitHub App private key is stored in host OpenBao and rendered only to the operator-owned mode-0600 `/run` path. The host AppRole reads the key; ESO's policy has no access to it.
- PASS: installation tokens are repository-scoped and request only Contents write, Pull Requests write, and Checks read. Tokens and PEM bytes are not logged or placed in command arguments; the private key is not added to Kubernetes or Git.
- PASS: stable advancement and rollback use ordinary PRs, compare the exact head/base and all required checks, and merge through branch protection. E2E does not write Kubernetes objects directly.
- OPEN: replacement App-key provisioning, OpenBao initialization, private GHCR credential entry and live host/cluster reconciliation require local operator credentials.

## PLAN

- IMPLEMENTED: impact declarations, version counters, versioned manifests, generated promotion, App-key policy/rendering, explicit-version E2E, failure/rejected-source state, protected stable advancement and rollback helper, documentation and architecture updates.
- OPEN: hosted exact-head CI, OpenBao key/registry credential bootstrap, first release promotion, live Flux adoption preserving the existing release/PVC identities, and one passing live exact-version E2E.
- The live E2E acceptance gate remains open until retained evidence is tied to the merged source SHA, active bundle version, Flux revision, chart references and actual containerd identities.
