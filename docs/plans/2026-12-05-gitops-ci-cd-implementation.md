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
| CD-05 | APP SETUP PASS; PROMOTION E2E VERIFIED; PRIVATE GHCR PULL WIRING IN PR #475; LIVE PULL OPEN | Created the private `ACE Hybrid-RAG GitOps` App under `chris-madsen`, installed only for `Hybrid-RAG`, and configured repository variable `ACE_CICD_APP_ID` plus secret `ACE_CICD_APP_PRIVATE_KEY`. Run 44 on `535f06b380e84c5f3c44878d5f4b94367b20c21f` published both images, opened digest PR #472, waited for all required checks, and merged its exact checked head through branch protection. Run 48 confirmed the digest-only merge did not trigger image rebuilds. Anonymous requests for the resulting ACE and BifrГ¶st manifests returned HTTP 401. The owner selected private packages with a classic `read:packages` PAT in OpenBao; PR #475 implements the ExternalSecret and workload pull-secret wiring. The host credential has not yet been provisioned and live Flux pulls remain unverified. Weekly retention code protects active/pending and OCI dependency references; live registry deletion is not exercised. |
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
| Run44-digest anonymous GHCR pull and live OpenBao/Flux acceptance at `dbe85a57a2bfbb9d50bc65e0987ca2b2df3fe4e0` | Anonymous GHCR reads FAIL (HTTP 401); live host/cluster acceptance NOT RUN | At this earlier commit, the local Flux target had no image pull secret. The host also reported OpenBao inactive/not installed, no `flux-system` namespace, and no non-interactive sudo; private pull wiring is now in PR #475, while host initialization and credential entry remain operator setup gates |

| Hosted workflow Run 44 on `535f06b380e84c5f3c44878d5f4b94367b20c21f` | Selector, ACE/Bifrost builds and publications PASS; token mint, PR #472, delayed-check wait, exact-head verification and protected squash merge PASS | First end-to-end App-driven digest promotion; no Kubernetes or OpenBao credential was used |
| Push Run 48 for digest merge commit `dbe85a57a2bfbb9d50bc65e0987ca2b2df3fe4e0` | Selector PASS; both image builds and promotion job SKIPPED | Confirms digest-only changes do not rebuild or republish images |
| Anonymous GHCR manifest reads for the Run 44 ACE and Bifrost digests | FAIL: HTTP 401 for both | At commit `dbe85a57a2bfbb9d50bc65e0987ca2b2df3fe4e0`, Flux had no registry pull secret; registry authentication is required before Flux can pull these images |
## Independent implementation reviews

| Review | Result | Evidence / limit |
| --- | --- | --- |
| BUILD | IMAGE PUBLISH AND DIGEST PROMOTION PASS; CLUSTER PULL OPEN | Run 44 published both OCI images and merged PR #472 after required checks. Current GHCR manifests return 401 anonymously; Flux pull remains blocked until registry access is resolved. |
| ARCH | PASS for the accepted target | Strategy dispatch is by registered target key; only `local-k3s` is claimed; Flux owns workloads after explicit adoption; Nix owns host OpenBao; no CI cluster credential or local/remote branch behavior was added to the shared contract. |
| SEC | APP TOKEN AND WORKFLOW CHECKS PASS; REGISTRY/HOST GATES OPEN | The App token is repository-scoped with the approved permissions, and workflow security checks passed. GHCR returns 401 anonymously; OpenBao/Flux acceptance and retention deletion remain unqualified. |
| PLAN | AUTOMATED PROMOTION VERIFIED; EXTERNAL GATES OPEN | App setup and exact-head PR checks passed; GHCR access, retention deletion, host OpenBao initialization and local Flux adoption remain open. |

## Follow-up promotion race correction

Runs 29, 35, and 38 confirmed that the publisher could create ordinary digest PRs with a valid repository-scoped App token, but the job queried required checks before GitHub reported them. PR #468 waits up to ten minutes for the full ten-check baseline from the committed branch-protection policy. It retries only the two observed asynchronous registration errors; API errors, malformed check responses, failed/cancelled checks, a moved head, and timeout all fail closed. Hosted checks passed on the exact repair head. Run 44 then exercised the delayed-registration path and completed the protected automatic merge of PR #472. Run 48 confirmed the merged digest update caused no rebuild. Anonymous GHCR manifests return 401; registry authentication is required before Flux can pull them.

## Private GHCR pull credential follow-up

The owner selected private GHCR packages with registry credentials sourced from OpenBao, using a classic PAT owned by `chris-madsen`. GitHub Packages requires a classic PAT with `read:packages`; that account-level scope can read any package the account is authorized to access. PR #475 stores the PAT at `kv/ace/local/ghcr-pull`, lets External Secrets render `ace-ghcr-pull`, and configures the BifrГ¶st pod image pull secret. The bootstrap asks for the PAT through hidden input and uses create-only CAS; it does not persist the token to Git or a host file. Existing bootstraps can add the entry with `--add-ghcr-pull-credential` and a temporary administrative token. The implementation commit `5535901f17fdd8b1539e3eedf6b418b545a97ebb` passed hosted Minimal PR CI, CodeQL, security, docs and architecture workflows. Local Kustomize rendering and shell syntax checks also passed; the Windows bounded gate remained limited by `O_NOFOLLOW` and symlink fixture support. Live image pull and Flux reconciliation remain unverified until the operator initializes and bootstraps the local OpenBao service, enters the PAT securely and adopts Flux.
