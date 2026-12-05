# Pull-based GitOps CI/CD implementation plan

## Goal and accepted decisions

Add selective ACE and Bifröst image publication and pull-based workload reconciliation for the existing local k3s target. Keep a shared target contract and resolve a registered deployment strategy by target key. CI must not access the cluster. Nix manages host bootstrap and OpenBao; Flux manages Kubernetes workloads. Main remains protected and all source changes enter through PRs.

The owner approved host-level OpenBao with static auto-unseal using a systemd encrypted credential. The host OS is an accepted local trust boundary; no external KMS or TPM is assumed. Normal service start and reconciliation must not prompt for a password. Nix host installation remains a separate bootstrap operation.

## Phases

| ID | Deliverable | Acceptance |
| --- | --- | --- |
| CD-01 | A shared deployment target contract and strategy dispatch keyed by `targetKey`; first strategy is `local-k3s` | The current local topology is represented without duplicated workload definitions; unknown keys fail closed; an unsupported remote target cannot silently use local paths. |
| CD-02 | Nix-managed host OpenBao service with persistent data outside the Nix store and static seal key supplied by systemd credentials | Nix evaluation and service-contract tests pass; the seal credential is not in Git, the Nix store, command arguments, or logs; service start needs no interactive password. |
| CD-03 | Flux bootstrap and GitOps resources for ACE state, FalkorDB, and Bifröst | Existing release identities and retained PVCs are preserved; images are digest-pinned; Flux reconciles from Git and CI has no kubeconfig or cluster credential. |
| CD-04 | Change-aware OCI build and GHCR publication for ACE and Bifröst | A tested input map selects only dependent images; PR selection and contracts do not publish; full OCI validation runs nightly; a merge to `main` publishes only selected images with immutable digest evidence. |
| CD-05 | Automatic digest promotion and guarded image retention | A repository-scoped GitHub App token creates a digest-update PR; the trusted publisher waits for the required PR checks and merges through the normal protected-branch API. The App is limited to this repository and `contents`/`pull_requests` write access. Retention protects every active target digest and is verified in dry-run before deletion is enabled. |
| CD-06 | Architecture and operations documentation | Current/target deployment and trust boundaries, bootstrap, recovery, update and retention procedures match the implemented state and distinguish code checks from live cluster acceptance. |

## Constraints and verification

- Keep the local ephemeral BuildKit installation path for development and preserve its source-clean and digest checks.
- Build input selection must include actual image inputs, including ACE runtime provenance and the Bifröst plugin/compiler identity. Documentation-only changes publish neither image when no image input changes remain unpromoted.
- Keep the k3s Helm controller. Its API group is distinct from Flux; qualify resource names when using `kubectl` because short names may be ambiguous.
- Keep OpenBao unseal key material outside Git and `/nix/store`; persist OpenBao data in the host-managed data directory and retain a tested recovery/backup procedure.
- Use a GitHub App installation token rather than `GITHUB_TOKEN` or a PAT for automated digest PRs: GitHub requires approval for workflows on PRs created with `GITHUB_TOKEN`. The App private key is stored as a GitHub Actions secret; no KMS or cluster credential is added to CI.
- The repository currently has GitHub auto-merge disabled. The publisher therefore merges only after `gh pr checks --required --watch` succeeds; required branch protection remains authoritative and the App has no bypass.
- Use focused selector, Nix, manifest-render, workflow-security, and lifecycle tests, then the bounded PR gate. Live OpenBao initialization and Flux deployment are separate acceptance steps and are not inferred from mocks or static checks.

## Current execution ledger

Implementation started from `8ce244391b7dd3a0b12bf0411022080adfe0f3e6` (`origin/main`, fetched 2026-12-05) and was rebased onto `95463b9e1a8bcc02158e4cb81ed2b1df4dec023a` after PR #443 advanced main. The rebase preserved the newly merged local Responses egress policy alongside the Flux image inputs and ownership guards; PR #458 is mergeable at the rebased head.

| Phase | Status | Evidence |
| --- | --- | --- |
| CD-01 | IMPLEMENTED | `infra/deployment/deployment-targets.json` dispatches `local-k3s` by key to `flux-kustomize`; unknown target/strategy and unclassified paths fail closed. Selector contract tests are in `test/deployment-plan.contracts.test.mjs`. |
| CD-02 | IMPLEMENTED; HOST ACCEPTANCE OPEN | Nix/systemd OpenBao service, encrypted static seal credential and host AppRole agent are defined; idempotent host manager and one-time auth bootstrap are implemented. Unit and fake-manager tests exist. Host init, credential custody, backups and recovery are not run/verified. |
| CD-03 | IMPLEMENTED; CLUSTER ACCEPTANCE OPEN | Flux resources sequence infrastructure, External Secrets and shared ACE Helm releases; `scripts/bootstrap-flux-local.sh` checks ownership and adopts the ACE local target. Render test passes; real adoption/reconcile is not run. |
| CD-04 | IMPLEMENTED; HOSTED CI PASSED | The main merge `2b9de4265dd360a7396e1e5562065e12c51b5776` selected both images; ACE and pinned Bifröst OCI publication completed successfully with digests. PR selection does not publish; per-image source markers catch up missed builds; stale/partial source is rejected. |
| CD-05 | APP SETUP PASS; DIGEST PROMOTION REPAIR IN PROGRESS | Created the private `ACE Hybrid-RAG GitOps` App under `chris-madsen`, installed only for `Hybrid-RAG`, and configured repository variable `ACE_CICD_APP_ID` plus secret `ACE_CICD_APP_PRIVATE_KEY`. Workflow Run 29 on `603aded2efa1169666a88b2d9499d8ffe0852c5e` selected and published both images, minted the repository-scoped token, and created digest PR #465. Its merge job raced GitHub's check-run publication and exited with `no checks reported`; the PR checks then exposed deployment-contract fixtures that assumed zero digest markers on every base. A focused repair adds stable placeholder fixtures and a bounded first-check wait. Final exact-head CI and a fresh protected digest promotion remain open. Weekly retention code protects active/pending and OCI dependency references; live registry deletion is not exercised. |
| CD-06 | IMPLEMENTED | ADR-022, deployment/security architecture views, runbook, testing strategy and local Nix runbook describe ownership, setup, recovery and acceptance boundaries. |

## Verification ledger

| Evidence | Result | Limitation |
| --- | --- | --- |
| `node --test test/deployment-plan.contracts.test.mjs` | PASS (10 cases) | Local deterministic selector/target/digest contract only |
| `node --import tsx --test --test-name-pattern "local and Flux strategies share explicit" test/local-environment.contracts.test.ts` | PASS (1 case) | Does not run local installer or cluster |
| Same targeted local/Flux contract test after rebase onto `95463b9` | PASS (1 case) | Confirms the resolved installer retains both local egress configuration and shared Flux/local image settings |
| `bash test/flux-manifests.sh` | PASS | Kustomize render only; no cluster API mutation |
| `bash test/openbao-host-manager.sh` | PASS | Fake systemd/Nix adapter; host service not activated |
| `corepack pnpm run test:affected` | FAIL in Windows linked worktree | Existing Bifröst/local-environment tests failed because of Bash/CRLF and Windows-to-WSL Git metadata; rerun Linux CI is required |
| `corepack pnpm run verify:pr` | FAIL at `test:affected` in Windows | Strict typecheck and impact-selector self-test passed; affected tests encountered the same Windows Bash/CRLF/Git metadata limitations, so subsequent bounded gates did not run in this command |
| `pnpm run check:arch`, `pnpm run test:arch-rules`, `pnpm run check:reviewable-pr-docs` | PASS | Architecture lint and reviewable Markdown policy; not live architecture acceptance |
| Hosted checks on merged PR #458 | PASS for all exact-head required checks | Focused TypeScript/contracts, workflow security, CodeQL, selector, docs, Bifröst connector/plugin and architecture gates passed; pull-request image publication steps were intentionally skipped |
| Main push GitOps workflow for merge commit `2b9de4265dd360a7396e1e5562065e12c51b5776` | Selector PASS; ACE and Bifröst publication PASS; digest promotion FAIL | GitHub App token creation saw an empty `ACE_CICD_APP_ID` Actions secret. The follow-up fixes the identifier's configuration source; promotion must be re-run after merge |
| `actionlint` and `zizmor --offline` on both new workflows | PASS; no findings | Pinned local tools; exact-head hosted Actions remain pending |
| Hosted `workflow-security` on first exact PR head | FAIL on ShellCheck SC2129/SC2016 in the image workflow; fixed and rerun locally | The affected workflow/security jobs will rerun on the next pushed head |
| Hosted image selector on the same initial PR head | FAIL closed on two new Flux-only manifest paths; both are now classified as non-image inputs and covered by the docs/deployment-only selector case | The selector and downstream jobs will rerun on the next pushed head |
| Hosted Nix devShell on first workflow execution | The standalone Nix profile-generation test passed, but devShell evaluation stopped because Nix ShellCheck rejected command-substitution assignments combined with `readonly` in the OpenBao host manager (SC2155) | The manager now declares and assigns these paths separately; the Nix unit and shell jobs will rerun on the next pushed head |
| Hosted ACE PR image build on the same initial PR head | FAIL: Dockerfile requires the compiled `dist/` tree, but the workflow had only installed locked dependencies | Both ACE PR/main image jobs now run `npm run build` before BuildKit; CI will rerun on the next pushed head |
| GitHub App setup (2026-12-05) | PASS: App ID `6073028`, repository-only installation, required least-privilege permissions, Actions variable, and Actions secret are present | The downloaded PEM copy was removed after GitHub reported the repository secret; the secret value itself is not readable back |
| Hosted workflow Run 29 on `603aded2efa1169666a88b2d9499d8ffe0852c5e` | Image selection and both OCI publications PASS; token creation and digest PR #465 creation PASS; promotion job FAIL before check reporting | `gh pr checks --required --watch` ran before GitHub reported any check-runs; the checks that appeared later found three deployment-plan tests coupled to the placeholder manifest |
| Local digest-promotion regression tests on base and promoted manifests | PASS: 15/15 targeted contract cases on both fixture states | `pnpm exec node --test test/deployment-plan.contracts.test.mjs test/gitops-app-configuration.contracts.test.mjs`; the Windows bounded `verify:pr` stops at unrelated gateway-audit fixtures that require `O_NOFOLLOW` and symlink creation unavailable on this filesystem |
| `actionlint` and `zizmor --offline` for the modified image workflow | PASS; no findings | Pinned Linux binaries from `scripts/install-security-tools.sh`; exact-head hosted checks remain required |
| `test/local-environment.lifecycle.sh`, `test/openbao-host-unit.sh` | NOT RUN successfully | WSL cannot resolve this Windows linked worktree Git metadata; Linux CI jobs are configured |
| `scripts/bootstrap-openbao-local.sh`, `scripts/bootstrap-flux-local.sh` | NOT RUN (live) | These initialize host secrets or mutate the actual local cluster; only syntax/static review is appropriate in this implementation turn |
| GHCR anonymous pull, GitHub App digest PR after variable fix, live OpenBao/Flux acceptance | NOT RUN | The host reports OpenBao unit `not-found`, k3s is active but namespace `flux-system` is absent, and `sudo -n` is unavailable. Initial OpenBao recovery-key custody and GitHub App variable/secret setup require the operator |

## Independent implementation reviews

| Review | Result | Evidence / limit |
| --- | --- | --- |
| BUILD | REVIEW CORRECTIONS; NEW-HEAD CI OPEN | Input paths match actual ACE/Bifröst build contexts; target and digest selectors are tested; rendered Flux resources pin immutable digests; OpenBao host manager and changed workflows have focused checks. Actual OCI publication and live service startup remain unqualified; earlier Linux CI revealed two fixture mismatches and a high-severity filesystem race which have been corrected in the PR. |
| ARCH | PASS for the accepted target | Strategy dispatch is by registered target key; only `local-k3s` is claimed; Flux owns workloads after explicit adoption; Nix owns host OpenBao; no CI cluster credential or local/remote branch behavior was added to the shared contract. |
| SEC | REVIEW CORRECTIONS; QUALIFICATION OPEN | Workflows have least permissions split between PR builds and trusted publication; App token scope, protected merge, secret handling, host trust boundary and active-digest retention are documented; actionlint/zizmor report no findings. Live credential and recovery controls remain unverified. |
| PLAN | PASS with external setup gates | All six accepted phases have implementation or evidence entries; no KMS or live activation was introduced. App installation/secrets, GHCR visibility, exact-head hosted checks and local host/cluster acceptance remain open. |

## Follow-up promotion race correction

Run `47531131127` published both images but failed before check registration; its promotion PR #466 became stale after main advanced. The subsequent ACE-only publication in run `47532433677` was promoted by merged PR #469. The follow-up retains the stronger deployment fixtures and component-aware selector already merged in #465/#467; it waits for the full documented required-check baseline using GitHub CLI JSON status, retries only missing-check registration errors, and preserves protected exact-head/base merge. Hosted checks on the revised head are required; the earlier local validation above does not certify this revision.
