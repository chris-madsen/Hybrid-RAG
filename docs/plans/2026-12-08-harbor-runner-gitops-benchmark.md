# Harbor OAuth Isolation and GitOps Acceptance: Remaining Work

## Purpose and authority

This plan describes the remaining acceptance work after the trusted Hermes Runner and Flux integration merged. The accepted architecture remains in ADR-015, ADR-022, and OpenSpec change `017-harbor-oauth-runtime-isolation`; this plan does not introduce a new runtime or alter those decisions. `openspec/changes/017-harbor-oauth-runtime-isolation/tasks.md` remains the only acceptance-status ledger.

## Verified state at planning time

- Repository `main`: `833383b755aaf25174b02f09391901930dd170b5`.
- PR #588 (trusted Hermes Runner and Flux run queue) is merged as `327bd30619f0cf69f15fb39b5fc414fde5db87b0`. PRs #630 and #631 fixed the publisher's Nix and BuildKit setup. The Runner publication workflow and the reviewed Flux run template now exist on `main`.
- OpenSpec acceptance tasks **3.2 and 3.4 remain unchecked**. The earlier trial at `b2e91dc99ac4482e1a5e6218ce91f6a51993913e` reached Bifröst but received HTTP 429 before a model response, terminal call, native CBM invocation, or successful task completion. This is historical evidence; current quota availability is unknown.
- Publisher workflow run [48055297296](https://github.com/chris-madsen/Hybrid-RAG/actions/runs/48055297296), source `337a1d509f04094c409711ea85a4ace2712f87ab`, built and pushed Runner digest `sha256:3af506a8a1cc355c47600c38d0f91e9728ec9651ce6b6b870c925f0d345d205f` and retained an SPDX SBOM, but failed at `Attest the published image digest` with `No credentials found for registry ghcr.io`. Do not promote that digest until registry attestation is verified or a new exact-source artifact is successfully published and attested.
- The local k3s node `zoya` was `Ready`, but the observed `source-controller`, External Secrets pods, Bifröst and other workloads were not healthy. Flux Kustomizations `flux-system` and `ace-local-infrastructure` last applied `main@sha1:337a1d509f04094c409711ea85a4ace2712f87ab`; secrets, apps, and `ace-harbor-benchmark-runs` were not ready because `ace-local-infrastructure` was not ready. The current Kustomization at `main` still has `resources: []` for Harbor runs, so no reviewed Harbor Job has been queued.
- Tracked local deployment state records bundle `0.20.6` active, `0.18.4` stable, and `337a1d509f04094c409711ea85a4ace2712f87ab` as its source. Preserve existing PVCs, benchmark evidence, Nix state, and cluster state while recovering reconciliation.

The cluster and provider observations are snapshots, not claims about their later state. Recheck them at execution time before making changes.

## Remaining work and dependency order

The smallest useful plan is five slices. Slices R1 and R2 can proceed independently. R3 depends on both. R4 depends on R3 and a viable existing subscription quota. R5 follows only a passing R4 smoke.

| Slice | Depends on | Work and acceptance | Forecast |
|---|---|---|---:|
| R1 — Restore local GitOps health | None | Diagnose controller and dependency failures, then reconcile the existing cluster to the current `main` source. All required Flux Kustomizations and dependencies become Ready; source revision reaches the current Git commit; core Runner prerequisites and OpenBao-backed pull Secret are verified. Preserve PVCs and release history. | 0 LOC unless a root-cause code/config repair is demonstrated; any such repair gets a focused PR. |
| R2 — Complete Runner registry attestation | None | Add step-scoped GHCR login to `.github/workflows/ace-harbor-runner-publish.yml`, using the existing `GITHUB_TOKEN` with job-scoped `packages: write`. Extend `test/harbor-gitops.contracts.test.mjs` so it fails unless login precedes registry attestation. Publish from merged `main`, then verify exact digest, source/input manifest, SBOM, and registry provenance. No persistent credential or secret enters Git, task pods, or retained logs. | 15–35 workflow LOC + 10–25 test LOC. |
| R3 — Queue one reviewed GitOps smoke run | R1, R2 | In one ordinary PR, promote the verified immutable Runner digest and add a unique run manifest plus its task input ConfigMap under `infra/k8s/harbor-sandbox/runs/`, following `runs/README.md` and `run-helmrelease.yaml.example`. Pin source commit and task-manifest SHA-256; use synthetic/public fixture data; keep OAuth, OpenBao, registry and Kubernetes credentials out of Git and task pods. Require a retained output PVC. Merge and wait for Flux to reconcile that exact commit. | 25–100 manifest/documentation LOC; no new runtime. |
| R4 — Complete OpenSpec 3.2/3.4 with one controlled live trial | R3; verify current provider quota before the call | On the exact reconciled run, verify Runner and task Pod UIDs and runtime `imageID`s against the reviewed digests; task Pod has workspace-only mounts, no credentials or service-account token, and no outbound network. Exercise a Hermes terminal command through the trusted broker, native CBM discovery, and the existing Bifröst native Responses route. Verify actual final-send admission and `store:false`, task reward/output, Lease release, and redacted retained evidence. If Bifröst returns 429 or another pre-response failure, stop without retry and leave the corresponding acceptance unchecked. | No planned code; evidence only unless a deterministic defect is found. |
| R5 — Run and report the paired CBM benchmark | R4 PASS; quota and budget available | Run the frozen upstream CBM v0.12.1 D1–D5 cohort of 15 matched pairs on the same recorded source/runtime identities. Retain raw results, command, run IDs, source/input SHA-256, Runner/task image digests, Flux revision, task outcomes, and token fields. Report accepted-task quality first, then input/output/cached tokens without double counting; report unknown cost as unknown. Do not claim the 5× hypothesis unless data supports it. | No planned code; benchmark/evidence only unless a defect is found. |

## Executable sequence and gates

### R1 — Diagnose before repairing the cluster

1. Recheck `systemctl status ace-local-k3s.service`, node conditions, pod restarts, recent Kubernetes events, and `kubectl describe`/logs for `source-controller`, `external-secrets`, and the Kustomization dependency `ace-local-infrastructure`.
2. Identify the first failing dependency and its concrete reason. Check source fetch freshness, host service state, storage pressure, and network/DNS only where the observed error points. Do not mask the error by applying manifests imperatively.
3. Make the smallest repair through the existing Nix host configuration or merged Git source as appropriate. Do not reset k3s, delete resources, uninstall Helm releases, rotate OpenBao seal state, or remove PVCs as a speculative recovery step.
4. Verify the Flux Git source reports current `main`, root and infrastructure Kustomizations are Ready, then secrets/apps/Harbor-run queue dependencies become Ready. Verify Bifröst and OpenBao-backed ESO resources before queueing work.

**Stop condition:** if recovery would require deleting stateful data, replacing the k3s data directory, changing OpenBao recovery/seal configuration, or crossing an unapproved trust boundary, stop before that action and record the precise choice needed.

### R2 — Repair and verify publisher attestation

1. Add `docker/login-action@8aa5831fb8d48d8f76594c7ddde61ae58019f550` (the repository's existing v4.8.0 pin) before the attestation step. Use `github.actor` and `${{ secrets.GITHUB_TOKEN }}`; keep the existing job-scoped `packages: write` permission. Scope Docker configuration to the runner job and do not persist or upload it.
2. Extend `test/harbor-gitops.contracts.test.mjs` with a RED assertion that the GHCR login is present before `actions/attest-build-provenance` runs and that no pull-request trigger or long-lived package secret was introduced. Run `pnpm exec node --test test/harbor-gitops.contracts.test.mjs`, then make it GREEN.
3. Run applicable workflow lint/security and focused Harbor contract checks, then submit an ordinary Ready-for-review PR with `Deployment impact: none` and `Major version: unchanged`. Do not deploy from the PR.
4. After merge, inspect the exact main-only publisher run. Verify its image manifest digest equals the emitted `runner-image-inputs.json` digest; verify the retained SPDX SBOM and registry provenance for that digest. Verify GHCR pull access through the existing OpenBao/External Secrets path before promoting it.

**Acceptance:** the exact merged-source artifact is retrievable by digest, has its matching input/source identity, SBOM and verified provenance, and can be pulled by the trusted Runner. A green build or an image push without attestation is insufficient.

### R3 — Queue a single reviewed run

1. Generate a unique `RUN_ID`, `SOURCE_COMMIT`, `TASK_MANIFEST_SHA256`, and `RUNNER_IMAGE_DIGEST`. Include a run-specific input ConfigMap and HelmRelease in the same PR; use the repository's existing template and unique names for release, Job, ConfigMap, and PVC.
2. Keep the queue empty until review and merge. Do not run `ctr import`, imperative Helm, `kubectl run`, or a feature-branch Runner against the owner cluster.
3. Wait for Flux to report the merged source revision and Ready HelmRelease. Compare the created Job's annotations, Pod UIDs and `status.containerStatuses[].imageID` to the reviewed inputs. Confirm the output PVC remains Bound after the Job completes and that the input/output digests are retained with the evidence.

### R4/R5 — Execute only against the exact deployed artifact

1. Before model egress, confirm the cluster, GitOps source SHA, bundle, Runner digest, task manifest digest, and task image digest. Confirm the provider's current quota is viable; the earlier HTTP 429 does not prove current availability.
2. Run one owner-authorized smoke using the existing Hermes subscription OAuth and Bifröst route. Do not add an API key, alternate endpoint, Chat Completions fallback, or automatic quota retry. If the run returns 429, preserve the redacted failure evidence and stop provider attempts.
3. For task 3.2, require observed Runner/task identities and digests, the task security spec, and a successful actual trusted-broker terminal call. For task 3.4, additionally require a successful Hermes answer, native CBM operation/result, verified final Responses egress/admission and `store:false`, Lease cleanup, and a successful task result.
4. Only after the smoke passes, run the 15 matched benchmark pairs. Grade retained results with `pnpm run e2e:local -- --mode benchmark --benchmark-results <collector-directory>`; `--benchmark-results` grades existing output and is not itself a live run. Preserve pair ordering and model/provider/reasoning identity.
5. Update OpenSpec tasks 3.2 and 3.4 only with exact evidence from the source/configuration that ran. Update the Harbor runbook with actual recovery and cleanup commands. Keep historical 429 evidence and new results distinct; never overwrite or relabel prior evidence.

## Evidence required for each accepted stage

For every command or live run retain the exact source SHA, PR/head and CI run ID where applicable, command, Flux revision, deployment bundle, Runner/task digest and runtime image IDs, Harbor Job/PVC identifiers, task result, redacted final-send proof, Lease release, raw artifact paths and checksums, and token fields. Record `NOT_RUN`, `BLOCKED`, or `FAILED` honestly. Mocks, Helm rendering, a successful image build, and a provider receipt alone do not satisfy agent-E2E or benchmark acceptance.

## Scope and delivery constraints

- R1 and R2 are independent; R3 must wait for both. R4 requires a merged and Flux-reconciled run. R5 requires R4 PASS.
- Fix failures in focused ordinary PRs and retest the exact changed head. No automatic merge.
- Preserve existing local data and all PVCs. No KMS, new model route, direct task-pod credentials, or imperative production-style deployment path is added.
- Code fixes require separate BUILD, ARCH, SEC, and PLAN reviews. Provider egress, live task acceptance, and the benchmark remain distinct gates.
