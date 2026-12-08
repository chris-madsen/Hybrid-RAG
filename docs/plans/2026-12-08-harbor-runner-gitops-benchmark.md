# Harbor Runner GitOps and Real Benchmark Plan

## Goal

Run the real Hermes + Bifröst + native Codebase Memory Harbor benchmark from a reproducible, Flux-managed k3s deployment, and report paired task quality and token usage from retained evidence. Publish this plan first as an ordinary PR. Then resume the benchmark and fix failures in focused PRs.

## Authority and current state

- The owner selected Flux deployment after merge. No feature-branch preview or manual local containerd import is an accepted deployment path.
- Baseline `main` at plan authoring: `29d77275a7e2b565af5fe1e1b4cd49ab10b46c72`.
- The current deployment target and release bundle manage ACE, Bifröst, FalkorDB and External Secrets. They do not include a Harbor Runner.
- `ace-gitops-images.yml` publishes ACE and Bifröst. `ace-harbor-kubernetes.yml` builds and imports the candidate Runner only inside its disposable CI k3s acceptance; it does not publish a local-cluster Runner artifact for Flux.
- The local Harbor candidate runbook still describes a direct containerd import. Replace that path with the accepted post-merge GitOps procedure when implementation is complete.
- `pnpm run e2e:local -- --mode benchmark` validates the frozen CBM cohort and grades collected results. It starts a live Harbor run only when an absolute runner is supplied using `--live-runner` or `ACE_E2E_LIVE_RUNNER`; `--benchmark-results` only points the grader at existing results.
- PR #614 contains the Hermes workspace-routing fix. The historical `Minimal PR CI` failure at `751ec27a360258a5058555985578ac28f379931b` was due to an incorrect deployment-impact declaration, which was corrected and CI retriggered. Verify the **current** head and exact-head checks before considering it ready; historical run status is not the latest verdict.
- PR #588 contains a trusted Runner and Flux candidate proposal, but is not merged. Its recorded local live trial reached Bifröst and received HTTP 429 before a model response, terminal tool execution or native CBM call. PR #613 is temporary disposable-CI evidence based on #588; it is not a production deployment trigger.

## Work plan

### BENCH-01 — Establish one trustworthy candidate checkout

- Use one clean Linux checkout/worktree based on the current `origin/main`; preserve the dirty historical checkout and all unclassified legacy worktrees.
- Reconcile the candidate PR heads against current `main`; identify the exact tested source SHA and retain the current exact-head CI results.
- Do not repeat local install/uninstall or rebuild an artifact that already matches the selected source SHA and digest.

**Acceptance:** clean source identity, locked dependencies available once, active local services identified, and no unrelated changes included in the benchmark input.

### BENCH-02 — Execute the live paired benchmark

- First run `pnpm run e2e:local -- --mode benchmark` on the selected clean source to record its current **offline/preflight** verdict. If no authorized Flux-reconciled live Runner is installed, record BENCH-02 live as BLOCKED rather than launching a feature-branch/manual local Runner. After CD-01 through CD-03, pass the installed reviewed Runner as an absolute `ACE_E2E_LIVE_RUNNER`; do not call the grader-only `--benchmark-results` path a live run.
- Run the frozen upstream CBM v0.12.1 D1–D5 cohort with 15 matched pairs. Keep model/provider/reasoning identity and trial order matched; run pairs serially where required by the fixture.
- Preserve raw Harbor results, receipt, run logs, task verification, exact source SHA, Runner/task image digests, Bifröst send evidence and total token usage. Keep provider/auth data out of retained artifacts.
- On failure, identify the failing boundary, add a deterministic regression in the owning existing test, apply the smallest fix, run affected checks, commit and open/update a PR, then rerun the benchmark on the exact new SHA.
- Report accepted-task quality first, then input/output/cached tokens without double counting. Keep judge and infrastructure costs separate and report unknown costs as unknown. Do not claim 5× savings unless the retained paired results support it.

**Acceptance:** all required live evidence checks pass for the same source SHA and all frozen pairs complete, or the report names the exact blocker and records the partial trial without relabeling it PASS.

### CD-01 — Publish the Harbor Runner as an immutable artifact

- Extend the existing pinned Nix/BuildKit Runner build so the exact Harbor, Hermes, CBM and adapter inputs used by the local candidate are built in CI.
- Publish the Runner OCI image to GHCR only from merged `main` source. PR CI may build and inspect it but must not publish or mutate the local cluster.
- Emit immutable digest, source commit, build provenance and SBOM. Keep this experimental benchmark artifact separate from the production ACE deployment bundle so it does not become a required ACE runtime image.
- Configure k3s image-pull access through the existing OpenBao/External Secrets boundary; never put registry credentials in Git or task-pod environment.

**Acceptance:** a merged source SHA produces one verifiable GHCR digest; PR workflows cannot publish it; the local cluster can pull the exact digest using the declared secret path.

### CD-02 — Make Flux the only local deployment path

- Add a separate, opt-in Harbor benchmark GitOps target in the existing local Flux tree, reusing the pinned upstream app-template/Helm job approach. Keep it outside the ACE production release-bundle required workloads.
- Promote the Runner digest through an ordinary checked PR after its source merge. Flux must reconcile the merged digest; no `ctr images import`, `kubectl run`, or imperative Helm install is part of the local runbook.
- Represent each benchmark invocation with a unique run identity and pinned task manifest so Flux creates a new finite Job for that run without replacing prior evidence.
- Keep the Runner, task pods, workspace, Bifröst route and result PVCs within the accepted namespace and network policy boundaries. Grant only the Runner the API access its trusted broker requires; task pods receive workspace files, not OAuth, OpenBao or Kubernetes credentials.
- Make the Helm Job deadline longer than the benchmark runner's current three-hour bound, set serial execution for paired trials, and remove artificial namespace constraints such as a two-pod quota. Derive CPU/memory/PVC quota values from measured node allocatable capacity and the actual Runner/task needs; retain enough capacity for cluster services and one full paired run.
- Preserve result PVCs across Job/Helm cleanup. Define explicit retention separately; do not make a benchmark rerun silently delete prior artifacts.

**Acceptance:** Flux reports the expected source revision and digest; Harbor Job and pod imageIDs match the promoted immutable artifacts; the full Job completes under its deadline; output PVCs remain Bound after uninstall/reconcile.

### CD-03 — Verify GitOps end to end and retire the manual path

- Test workflow selection, image publication gating, digest promotion, Helm rendering, Flux Kustomize rendering, namespace resources, RBAC, network policy and PVC retention with the narrow existing checks.
- After merge and digest promotion, verify Flux reconciliation and Runner readiness in local k3s, then run one small live Harbor smoke before the full paired benchmark.
- Update the Harbor operations runbook and release-target contract with the new ownership boundary and recovery steps. Remove the manual import instructions only after the Flux path passes.
- After confirming Flux uses the published digest, remove only the unused image import and temporary routing Secret created by the interrupted manual attempt. Preserve all PVCs, existing benchmark results, Nix state and k3s data.

**Acceptance:** a fresh run can be reproduced from merged Git state and immutable artifact digests; Flux, not host shell history, explains every active Harbor Kubernetes object.

## Verification commands and evidence

- For source changes: `pnpm run test:affected`, relevant Helm/Flux render checks, workflow lint/security checks, and `pnpm run verify:pr` where the change scope requires it. Do not run full suites after each fix.
- For the live evaluation: `pnpm run e2e:local -- --mode benchmark` with the selected absolute runner (or the equivalent configured `ACE_E2E_LIVE_RUNNER`), then retain and independently grade the resulting collector directory.
- Record command, source SHA, PR/head SHA, workflow run IDs, image digests, Flux source revision, Harbor Job UID, task/verifier outcomes, raw-result paths and checksums, and exact token fields. State which stages were not run.
- Required evidence stages remain separate: build/adapter checks do not imply real-provider, agent-E2E or benchmark acceptance.

## Delivery order and constraints

1. Commit this plan on its feature branch and open an ordinary Ready-for-review PR to `main`.
2. Resume BENCH-01 and the **offline/preflight** portion of BENCH-02 immediately; the command may legitimately report BLOCKED. Start **live** BENCH-02 only after a merged-source, digest-pinned Runner is published and reconciled through Flux (CD-01 through CD-03), followed by an authorized one-task smoke. No feature-branch or manual deployment shortcut.
3. Implement CD-01 through CD-03 in focused reviewable PRs, respecting the existing open PRs and their exact-head checks. Do not merge any PR or deploy feature-branch manifests as part of this plan.
4. Preserve all unrelated files, existing PVC data and legacy worktree state. Do not introduce Docker/Podman or another model endpoint.
