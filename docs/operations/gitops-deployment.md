# Local GitOps deployment and OpenBao operations

This runbook describes the first deployment target, `local-k3s`. The deployment target registry dispatches by key, but no other strategy is configured or certified. See [ADR-022](../references/ADR-022-pull-based-gitops-and-host-openbao.md) and the [deployment view](../architecture/views/deployment.md).

## Responsibilities

- Nix and systemd manage the host OpenBao service and the local host agent.
- The operator performs one-time OpenBao initialization and explicit Flux adoption.
- Flux pulls `main` and reconciles infrastructure, External Secrets, then ACE workloads.
- GitHub Actions builds changed OCI images and publishes only from `main` or a manual dispatch. The digest publisher creates a normal pull request; after required checks pass, it merges through branch protection.
- CI has no Kubernetes or OpenBao credentials. It does not apply manifests to the cluster.

## GitHub setup

Create an installation of a dedicated GitHub App restricted to this repository. Grant only:

| Permission | Access |
| --- | --- |
| Contents | Read and write |
| Pull requests | Read and write |
| Checks | Read |

Create a repository Actions variable named `ACE_CICD_APP_ID` with the numeric ID of the GitHub App, and a repository Actions secret named `ACE_CICD_APP_PRIVATE_KEY` with its PEM private key. The App ID is an identifier, not a credential. The workflow checks both settings before minting the token. Do not put the private key in a repository variable, workflow file, Nix store, or committed secret file. The App must not bypass branch protection. The workflow token is short-lived and scoped to this repository.

Keep `hybrid-rag-ace` and `hybrid-rag-bifrost` GHCR packages private. Flux obtains registry credentials through External Secrets Operator from the local OpenBao KV path `ace/local/ghcr-pull`; the resulting `ace-ghcr-pull` Secret is in namespace `ace-local` and is referenced by the Bifröst pod. Do not copy a GitHub App token or registry token into Git, Actions secrets, or Helm values.

GHCR requires a classic personal access token for package authentication. Create one for the `chris-madsen` account with only the `read:packages` scope and ensure the account has read access to both packages. This is an account-level token: its scope can read every package the account is authorized to access, so the scope is not restricted to this repository. Do not grant `write:packages` or `delete:packages` to the cluster pull credential.

Configure the required `main` PR checks using [the repository branch-protection policy](testing-strategy.md#main-branch-protection). Confirm the actual hosted rules after saving them. The digest workflow intentionally waits for required checks and fails without merging when they fail or remain pending.

## Host OpenBao installation and initial initialization

Run from a clean Linux checkout with the locked Nix flake available:

```bash
sudo -v
nix develop .#default --command make install-openbao-host
systemctl status ace-openbao.service
```

The host manager derives the agent's writable ACE configuration directory from the operator's canonical NSS home, rather than assuming `/home/<user>`. A root-owned, instance-specific systemd drop-in permits only that directory in addition to the existing runtime directory. A changed or foreign drop-in is preserved for operator review; a home migration requires explicit operator review. The host manager creates a random static seal credential encrypted with the systemd host key. It is not stored in Git, the Nix store, process arguments, or logs. Routine service restarts decrypt it without asking for an operator password. The trust boundary is the local host OS; a privileged host attacker can access the running service and its credentials.

Initialize OpenBao once with `bao operator init -format=json -recovery-shares=1 -recovery-threshold=1`, redirecting JSON output to an owner-only temporary file under `~/.local/share/ace` with `umask 077`. Store `.recovery_keys_b64[0]` at `/etc/ace/openbao/recovery-key` as `root:root` mode `0600`. Pass `.root_token` from the temporary file to the first bootstrap through `BAO_TOKEN`; the bootstrap revokes it after configuring local auth, then remove the file. If bootstrap fails, keep that file owner-only for recovery and delete it only after successful setup. The bootstrap never writes recovery shares into Git or a Kubernetes Secret.

The OpenBao listener remains bound to `127.0.0.1:8200`. Its legacy unauthenticated root-generation endpoint is enabled only on that loopback listener so a maintenance run can use the host recovery share without restoring or prompting for a root token. Any local process can start or cancel a root-generation attempt; do not expose this listener outside the trusted host.

Static seal configuration removes routine unseal prompts. Recovery shares authorize recovery operations but cannot decrypt the root key if the static seal key is lost. Preserve the static seal key and a tested way to decrypt its host-encrypted credential independently of the original host.

Provide the one-time root token through a hidden prompt to the bootstrap script, not as a command-line argument:

```bash
nix develop .#default --command make bootstrap-openbao-local
```

The bootstrap creates KV v2 entries using create-only CAS or verifies that existing values match the local credentials; mismatches stop for operator recovery rather than silently rotating a live secret. It provisions Kubernetes auth for External Secrets Operator, and a read-only AppRole for the host agent. During the first bootstrap it prompts for the GHCR classic PAT using hidden input, passes it directly via stdin without writing a PAT file, and stores the username and token in OpenBao. The PAT is not placed in process arguments, logs, Git, exported environment, or a temporary host file. The resulting Kubernetes Secret is base64-encoded, not encrypted by base64; restrict RBAC and protect k3s storage/backups. The OpenBao policy grants ESO read access only to the required local entries, including this registry credential. The ClusterSecretStore permits only the `ace-local` namespace; access to Secret and ExternalSecret objects there must be restricted to trusted administrators. The bootstrap revokes the supplied root token on a best-effort basis after setup. Rotate/revoke the initial root token immediately if the bootstrap reports that revocation failed. The operator should retain a separately controlled recovery procedure.

For an already bootstrapped host that predates the registry entry, run `nix develop .#default --command bash scripts/bootstrap-openbao-local.sh --add-ghcr-pull-credential` from the repository. With no `BAO_TOKEN` supplied, the script generates a temporary root token from the host recovery share through the loopback endpoint and revokes it after setup. It prompts only for the PAT using hidden input. This mode creates or verifies the registry entry with create-only CAS, updates the existing ESO read policy and bootstrap marker, and revokes a root-class token after setup. It does not recreate auth roles or restart the host agent. If the registry entry already exists with a different value, the script stops without rotating it. For rotation, use the reviewed administrative recovery procedure: create a replacement read-only PAT, update the existing KV version through an explicit CAS operation using hidden input/stdin, verify ESO Ready and an authenticated pull, then revoke the old PAT. The registry Secret is owned by its ExternalSecret and pruned with it; deleting the KV entry alone does not revoke the token. Never print the Docker config or use it as a build argument.

## Provision the local release GitHub App key

The repository-scoped GitHub App needs its existing Actions variable and secret for hosted release promotion. GitHub does not reveal a previously saved private key. Create a replacement RSA key in the App settings and update repository secret `ACE_CICD_APP_PRIVATE_KEY` with that PEM. Keep the newly downloaded PEM in a private local file. On a host already bootstrapped for GHCR, run:

```bash
nix develop .#default --command bash scripts/bootstrap-openbao-local.sh --add-e2e-app-credential
```

With no `BAO_TOKEN` supplied, this mode generates a temporary root token through the loopback recovery endpoint and revokes it after storing and rendering the key. It prompts for the PEM path only; the private-key contents are not printed.

This mode reads the PEM path (not its contents), validates that it is an RSA private key, stores it at `kv/ace/local/release-github-app` with create-only CAS, updates the host AppRole policy, and renders it to `/run/ace-openbao-agent-$USER/github-app-private-key.pem` with mode 0600. It does not grant ESO access. If replacing a key already stored in OpenBao, update the Actions secret first, then run `--rotate-e2e-app-credential`; verify local App auth and hosted promotion before revoking the old App key. Never paste the PEM or installation token into chat, a command line, or this repository.

## Publish and promote application images

The `ACE GitOps images and digest promotion` workflow uses `infra/release/image-build-inputs.json` to select the affected component. Minimal PR CI validates image selection and deterministic contracts without an OCI build, registry login or push. Nightly full CI builds both OCI images without publication; the implementing agent owns changed-capability build/E2E acceptance. A push to `main` publishes only selected images, each tagged with the exact source commit plus a unique workflow run/attempt suffix and recorded by its GHCR digest. Per-image promoted source markers allow later pushes to catch up a previously failed or superseded build. Documentation-only changes publish neither image when no earlier image changes are pending; a digest-only promotion or rollback does not trigger a new build. Unclassified files stop selection for review.

The image input map follows actual build and runtime boundaries. Ordinary TypeScript implementation changes select ACE only; the versioned Responses wire contract, generated server types, HTTP transport and request-binding contract select both. Bifröst retains its own pinned upstream, connector and Nix build inputs. The shared publication workflow is a build recipe input for both. The three explicitly listed checkout-only scripts (deployment planning, GHCR retention and affected-test selection) are excluded from the ACE Docker context and runtime source manifest, so editing them alone does not publish an image. All other copied scripts and integrations remain ACE inputs. The selector fails closed on unknown paths, and tests enforce the exclusion and provenance alignment. Each promoted image retains its own actual source commit: independent publication does not relabel an older Bifröst build as a newer ACE build.

The workflow updates only the selected digest and corresponding source markers in `infra/k8s/flux/clusters/local-k3s/apps.yaml` after all selected builds succeed, pushes a unique per-run automation branch using the GitHub App token, opens an ordinary PR, waits up to ten minutes for the entire documented required-check baseline to register, then watches required checks to completion. Missing checks, API errors, failures and cancellations block promotion. It refuses to promote if `main` advances after source selection or during checks; it never rebases a stale digest onto newer source. A fresh run catches up outstanding image inputs. It merges the exact checked head with squash through the normal protected-branch API; require up-to-date branches. It has no bypass or direct push to `main`. Inspect failed or stuck promotion PRs instead of manually editing live workloads.

To bootstrap the first GitOps release, dispatch the image workflow from `main` after configuring the App. It publishes both images and promotes both digests. The checked PR must merge before Flux bootstrap can proceed; the bootstrap script refuses zero digests.

The Bifröst OCI builder now uses the isolated pinned `nix/bifrost-build.nix` shell. Nix/systemd edits for host OpenBao are classified as non-image inputs, so they do not rebuild Bifröst; changes to its build shell remain Bifröst image inputs.

## Deployment bundle versions

Each protected release promotion records one immutable `major.infra.logic` bundle containing selected and carried-forward image digests/source SHAs, chart revisions, the GitOps configuration digest, Nix lock identity, and pinned k3s/OpenBao/Flux versions. Human source PRs declare exactly one `Deployment impact` and one `Major version` line; required CI checks both against the changed paths and version policy. Infrastructure increments the middle counter, business logic increments the final counter, and mixed changes increment both. The owner chooses a new major only by changing `infra/deployment/releases/local-k3s/version-policy.json` and declaring that integer; both counters reset to zero. A failed version remains consumed, and fixes receive a higher version.

## Adopt the existing local k3s workloads

Before adoption, ensure OpenBao is initialized, both the private GHCR pull credential and release App key are provisioned, a versioned active bundle is merged, and the ACE-owned local k3s service is running. Bootstrap refuses to adopt without those prerequisites.

Before adoption, ensure OpenBao is initialized and bootstrapped, the Flux digest PR has merged, and the ACE-owned local k3s service is running. Then run:

```bash
nix develop .#default --command make install-gitops-local
```

The bootstrap checks target `local-k3s`, a loopback-only ACE kubeconfig, existing release ownership, OpenBao readiness and non-placeholder image digests. It validates the same explicit external-LLM policy inputs as the imperative Helm installer, defaults to opt-in false and empty allowlists, and stores the escaped local policy in the target ConfigMap. If previously authorized, supply the existing explicit policy again during adoption; no permission is inferred from the previous release. It installs pinned Flux controllers and creates the owner marker, then applies the root Flux sync. The Bifröst and External Secrets charts use published OCI artifacts pinned by immutable digest, with the exact chart version recorded alongside each source. The Bifröst OCI chart was compared with the pinned source chart before adoption; the External Secrets OCI package includes generated CRD templates that are absent from its source checkout. External Secrets uses a RollingUpdate strategy with zero surge and one unavailable replica because its host-networked controller binds host ports on the single local k3s node; Kubernetes terminates the old pod before scheduling its replacement. Its health server binds to loopback, so the host-networked liveness and readiness probes both target `127.0.0.1`. The E2E runner verifies each HelmRelease source name and attempted version against the pinned OCI artifact digest. The secrets Kustomization waits until the GHCR `ExternalSecret` is Ready before the apps Kustomization installs Bifröst, which references `ace-ghcr-pull`. Review the `OCIRepository` sources and the `flux-system`, infrastructure, secrets and apps Kustomizations. Once adopted, do not run the imperative Helm install/uninstall path for those releases; the local lifecycle guard rejects it.


The Flux source-controller requests 256 MiB, has a 2 GiB limit, and sets
`GOMEMLIMIT=1610612736`. During bootstrap, the pinned Flux export is patched
before installation and the full source-controller Deployment is then adopted
by the `kustomize-controller` server-side field manager. This preserves the
pinned image, CPU policy, probes, security context, volumes and other fields.
The root `flux-system` Kustomization continuously reconciles that complete
Deployment.

Bootstrap runs `scripts/cleanup-legacy-flux-chart-gitrepositories.sh` after all
target Kustomizations are Ready. That idempotent migration verifies the OCI chart
sources, checks that no HelmRelease references the old Git sources, validates
the exact legacy objects and ownership labels, and deletes only those two
GitRepository resources with UID/resourceVersion preconditions. The root
Kustomization intentionally remains `prune: false`; do not enable broad pruning
to remove unrelated resources.

Flux and the k3s Helm controller use separate API groups and can coexist. Use fully qualified resource types when inspecting similarly named Helm releases/charts:

```bash
kubectl get helmreleases.helm.toolkit.fluxcd.io -A
kubectl get helmcharts.helm.cattle.io -A
```

## Run E2E against one exact deployment

Run from a clean checkout of protected `main`, enter the pinned Nix shell, and provide sudo credentials once so the runner can inspect containerd:

```bash
sudo -v
nix develop .#default --command bash -ec '
  version="$(jq -er ".activeVersion | select(type == \"string\" and length > 0)" infra/deployment/releases/local-k3s/state.json)"
  make e2e-gitops-local ACE_DEPLOYMENT_VERSION="$version"
'
```

The command reads the active version from the protected checkout rather than assuming that the last passing version is still active. The runner refuses a missing or stale version, checks the active manifest/configuration, Flux source and Kustomizations, HelmReleases/chart artifacts, actual pod `repository@sha256` references and containerd repo digests, then runs only the authenticated in-cluster ACE context health smoke (no model/provider calls). It repeats the artifact/runtime checks after the test. A PASS is recorded with exact source, Flux revision, image IDs/digests, chart revisions and platform versions through a protected PR; only its merge advances `stableVersion`.

New release bundles bind all four Flux controller OCI indexes and linux/amd64 manifests from the reviewed controller pin inventory. The release fingerprint includes that inventory, pinning helper and source-controller memory policy inputs. Runtime acceptance checks the actual Ready Pods and their inspected containerd repository digests, not only the requested Deployment tags. Historical tag-only bundles remain readable as historical evidence, but cannot produce a new exact-runtime PASS.

On E2E failure the runner records the failed version and selected image source SHAs. If a stable bundle exists, is not marked failed, and records the exact Flux controller pins, it restores that bundle's target configuration in a normal protected rollback PR, waits for required checks and verifies Flux convergence. During migration from historical tag-only bundles, do not automatically restore an unpinned controller configuration: record the candidate failure without changing workloads and require operator review until a digest-bound stable bundle has passed. If no eligible stable bundle exists (including a previously stable bundle that itself failed), it records the failure and leaves workloads unchanged. Unavailable privileged inspection or a changed main during E2E is blocked, not evidence that the deployment failed. Never reuse a failed version; fixes receive a higher bundle version.

## Recovery and rollback

- For an E2E failure, use the protected rollback PR created by the exact-version runner. For an operator-directed rollback outside that flow, restore the versioned target configuration and image/source markers together through a normal protected PR, then verify Flux convergence.
- For an unavailable registry, restore the package or credential access and let Flux retry; do not edit the live release as an undocumented substitute.
- Back up OpenBao's host-managed Raft data using a consistent Raft snapshot, together with the static seal key using an approved protected offline backup mechanism. Backing up the systemd encrypted credential alone is insufficient on a replacement host unless its host encryption key can also be recovered. Recovery shares cannot substitute for the static seal key; losing it can make the data permanently inaccessible. The repository does not yet automate or validate that backup or restore. See [OpenBao seal and unseal](https://openbao.org/docs/concepts/seal/).
- Do not remove OpenBao data, seal credential or ACE PVCs as part of ordinary uninstall. Use the host manager's documented uninstall and confirm preservation before changing storage.
- If Flux ownership or release identity is ambiguous, stop before adoption and compare the Helm release metadata with the bootstrap checks. Do not force takeover of a foreign release.

## Image retention

The weekly GHCR retention workflow automatically deletes expired versions of the two dedicated application packages. Keep the newest three tagged versions per package, all versions created or updated within 24 hours, current GitOps digests, pending digest-promotion references, and their reachable OCI children and attestations. Old unreferenced tagged or untagged versions are deleted in parent-before-child order. Manual dispatch defaults to inventory only; set `apply=true` to apply immediately. The workflow uses package write access only for these two packages and aborts on incomplete manifests, changes to the complete remaining package inventory or advancing deployment references. The REST deletion endpoint is not a transaction with Git or the registry; revalidation narrows but cannot eliminate concurrent-write races. Do not manually publish, retag or change deployment references while cleanup is running. GHCR may reject deletion of public versions with more than 5,000 downloads or insufficient package administration rights. No cluster credentials are used. The policy protects declared deployment state and the recent rollback window; deployments outside the registered targets or long-disconnected clusters are not certified by registry retention.

## Acceptance boundary

`bash test/flux-manifests.sh`, selector tests, shell syntax checks and the bounded PR verification establish repository-level contracts only. They do not prove the host service is installed, OpenBao is initialized, recovery works, Flux has adopted the real k3s cluster, persistent data survives restart, or ACE retrieval/provider behavior is ready. Record those operational results against the exact commit when the operator performs them.
