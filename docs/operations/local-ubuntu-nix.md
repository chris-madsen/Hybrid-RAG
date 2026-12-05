# Local Ubuntu and WSL environment managed with Nix

This runbook describes the Linux-only local ACE environment on Ubuntu x86_64,
including Ubuntu under WSL with systemd. The Nix flake and lock file are the
infrastructure-as-code source of truth for the development toolchain, the
ACE-owned k3s service, Helm lifecycle, in-cluster BuildKit image builder, and
local lifecycle manager.

For Flux-based continuous deployment, host-level OpenBao and first-time
adoption of an existing local cluster, use the separate [GitOps deployment
runbook](gitops-deployment.md). Nix still owns host bootstrap; Flux owns
Kubernetes workloads after adoption.

The local install verifies Graphiti Core 0.32.1, deploys FalkorDB with
persistent storage, and installs the pinned upstream Bifrost chart with ACE
context RPC as a loopback sidecar. It also builds and imports the pinned Harbor
Runner OCI image into k3s containerd. The Harbor Kubernetes provider remains an
experimental candidate; `make install-local` does not certify production Harbor
task execution. Graphiti remains NOT_READY in ACE; installation does not enable
extraction, embeddings, reranking, ingestion, or recall.

ACE does not require or install Docker or Podman. Image builds use the
temporary, pinned BuildKit workload in k3s and import OCI manifests directly
into k3s's bundled containerd.

## Prerequisites

- Ubuntu x86_64 with systemd running as the system manager.
- curl, sha256sum, mktemp, timeout and sudo for the first Nix bootstrap.
- Non-interactive sudo for the ACE-owned k3s service, Nix GC roots, and k3s
  OCI image imports. Run Make targets as the unprivileged operator; only the
  immutable Nix manager and k3s image imports are elevated.
- A clean committed Linux checkout with the committed flake.lock. The Bifrost
  submodule must match its gitlink. The image builder rejects a dirty source
  tree so image tags identify committed source.
- Locked npm dependencies installed once with make install before building the
  ACE image.

The local IaC installs no floating host packages through apt and makes no
Docker or Podman socket checks. Authenticate once with `sudo -v` before the
Make target; the lifecycle process refreshes the existing non-interactive sudo
timestamp while long builds and deployments run. It stores no password and
does not change sudoers policy.

## Bootstrap and inspect the pinned environment

From the repository root:

~~~bash
bash scripts/bootstrap-local-nix.sh
/nix/var/nix/profiles/default/bin/nix --version
/nix/var/nix/profiles/default/bin/nix --extra-experimental-features 'nix-command flakes' flake check
/nix/var/nix/profiles/default/bin/nix --extra-experimental-features 'nix-command flakes' build --no-link --print-out-paths .#ace-local-k3s-unit
/nix/var/nix/profiles/default/bin/nix --extra-experimental-features 'nix-command flakes' build --no-link --print-out-paths .#ace-local-environment-manager
~~~

The bootstrap pins Nix 2.36.0 and verifies the official installer SHA-256
before execution. If Nix is already working on PATH or at the standard
multi-user path, the bootstrap exits without downloading or invoking sudo.

The default devShell pins Node.js, Go, Python, uv, Rust, k3s, kubectl, Helm,
shellcheck, and BuildKit. It also exposes the Nix C++ runtime to Python wheels
with native extensions, including NumPy used by Graphiti Core. For local
Bifrost images it supplies a pinned musl C compiler. The subscriber binary is
dynamically linked because Bifröst loads the ACE shared-object plugin at
runtime; the host and plugin share the compiler, CGO mode, module workspace,
build tags, and trim-path options. The Alpine runtime installs the pinned musl
packages needed by the executable and plugin.

The Nix-generated k3s unit sets kubelet `pod-max-pids=256`, the process limit
required by the isolated Harbor Kubernetes task acceptance.

Install the project dependencies once:

~~~bash
/nix/var/nix/profiles/default/bin/nix --extra-experimental-features 'nix-command flakes' develop .#default --command make install
~~~

Install or verify the host-side Python providers independently:

~~~bash
/nix/var/nix/profiles/default/bin/nix --extra-experimental-features 'nix-command flakes' develop .#default --command make install-python-providers
~~~

This optional target creates the locked Python environment at
~/.local/share/ace/local-python and verifies Graphiti Core, the FalkorDB
driver, and reference Harbor CLI tooling. It is separate from
`make install-local`, which does not install or invoke the host Harbor CLI.

## Install the local stack

Authenticate with `sudo -v`, then run:

~~~bash
/nix/var/nix/profiles/default/bin/nix --extra-experimental-features 'nix-command flakes' develop .#default --command make install-local
~~~

The install fails closed if sudo is unavailable, the committed Bifrost
submodule is unavailable, or the checkout is dirty. On a valid host it:

1. Reconciles the locked Graphiti Python environment.
2. Builds the exact Nix-generated k3s service and validates its ownership and
   data paths.
3. Starts the ACE-owned k3s service and verifies a Ready node.
4. Creates a temporary trusted BuildKit namespace in k3s, builds the committed
   ACE, Bifrost subscriber, and Harbor Runner images, and imports their exact
   OCI digests into k3s containerd. The namespace and its disposable cache are
   removed after the images are imported.
5. Creates the retained ACE state claim without waiting for binding, installs
   FalkorDB and waits for its readiness, then installs the pinned Bifrost release.
   The ACE state claim is checked after its Bifrost pod consumer exists, so
   WaitForFirstConsumer storage classes do not deadlock installation.
6. Stores the local RPC token with mode 0600 and mounts it as a Kubernetes
   Secret. Provider OAuth credentials are not copied into the cluster.

The Harbor Runner image is preloaded for the experimental Kubernetes candidate.
The separate candidate release and acceptance procedure is in
[`harbor-kubernetes-candidate.md`](harbor-kubernetes-candidate.md); a successful
local stack install is not evidence that Harbor's production task runtime has
been promoted.

Before changing Kubernetes resources, the installer checks the ACE ownership
label ace.local/managed-by=ace-local-environment on each fixed-name Helm
release and the local RPC Secret. It refuses unmarked or differently marked
resources. Before either Helm action, the immutable lifecycle manager
validates the existing root-owned manifest and the exact generated
kubeconfig. Helm and kubectl use a private, digest-checked temporary
snapshot of that file, not an arbitrary operator-selected configuration.
Uninstall validates every release, the Secret, and the host token path
before removing any release.

The local ACE context API listens on loopback inside the Bifrost pod. The
Bifrost service is ClusterIP only; local access uses kubectl port-forward.
The ACE state release also owns an ingress-only NetworkPolicy denying direct
pod-network access to the Bifrost server when the cluster enforces policies.
Node traffic and additive allow policies are not an authentication boundary.
FalkorDB is a local ClusterIP service with a retained data claim. No public
ingress or NodePort is created.

Inspect the local services and workloads:

~~~bash
/nix/var/nix/profiles/default/bin/nix --extra-experimental-features 'nix-command flakes' develop .#default --command kubectl --kubeconfig "$HOME/.config/ace/local-kubeconfig" get nodes
/nix/var/nix/profiles/default/bin/nix --extra-experimental-features 'nix-command flakes' develop .#default --command kubectl --kubeconfig "$HOME/.config/ace/local-kubeconfig" -n ace-local get pods,pvc,services
systemctl --system status ace-local-k3s.service
stat -c '%a %n' "$HOME/.config/ace/local-kubeconfig"
~~~

To reach Bifrost from a local client:

~~~bash
/nix/var/nix/profiles/default/bin/nix --extra-experimental-features 'nix-command flakes' develop .#default --command kubectl --kubeconfig "$HOME/.config/ace/local-kubeconfig" --namespace ace-local port-forward service/bifrost 8080:8080
~~~

## Uninstall and retained data

Run:

~~~bash
/nix/var/nix/profiles/default/bin/nix --extra-experimental-features 'nix-command flakes' develop .#default --command make uninstall-local
~~~

Uninstall removes the Bifrost, FalkorDB, and ACE state Helm releases, deletes
the generated local RPC Secret and token, removes the ACE-owned kubeconfig,
stops and disables the ACE-owned systemd units, and detaches only verified Nix
GC roots. It preserves the Nix store, k3s data under /var/lib/rancher/k3s,
containerd image/data state, the host Python environment, and retained PVCs.
It does not run the upstream k3s uninstall script or delete cluster data.

Repeat install twice, uninstall twice, then install again to check convergence
on Ubuntu. Record the exact source SHA, flake.lock digest, Nix output paths,
service state, node readiness, provider package versions, OCI image digests,
PVC phases, and retained data.
Temporary-root lifecycle tests do not replace this host cycle.

## Troubleshooting

- Systemd is unavailable: verify systemctl --system show succeeds in Ubuntu
  before running the bootstrap or lifecycle target.
- Non-interactive sudo is unavailable: authenticate the approved operator
  account with `sudo -v` before starting the lifecycle target. The lifecycle
  helper refreshes that timestamp during long operations only while its owning
  operator process remains alive; it never stores the password or changes
  sudoers policy. Refresh failures are reported; each privileged command
  still requires non-interactive sudo authorization.
- The checkout is dirty: commit the intended source and ensure the Bifrost
  gitlink matches the pinned upstream revision before building images.
- The BuildKit build fails: inspect the sanitized pod/node diagnostics emitted
  by the builder script. It removes only its invocation-owned namespace and
  does not fall back to Docker or Podman.
- An unrelated service link, kubeconfig, ownership manifest, journal, or GC
  root exists: preserve it and resolve the conflict explicitly. The manager
  fails closed rather than overwriting an unowned resource.
- The recorded k3s version differs from the existing data version: use a
  separately reviewed migration. This lifecycle does not upgrade cluster data
  implicitly.
- A transaction was interrupted: inspect diagnostics, then rerun the same
  lifecycle command. Valid journals are recovered under the serialized lock;
  malformed journals remain a hard failure.

## Evidence boundaries

The temporary-root lifecycle harness verifies the state machine represented
by fake systemd, kubectl, and Helm adapters. Real Nix evaluation and package
installation verify declared inputs, not real cluster readiness. A real host
install and uninstall cycle must verify services, workload pods, PVC binding,
FalkorDB availability, and data retention. These checks do not certify
Graphiti extraction/recall, model egress, provider wire delivery, agent E2E, or
benchmarks.

### Upstream chart reuse

The ACE state and FalkorDB releases now use the same pinned upstream app-template 4.5.0 chart directly. Only values files remain under the local Kubernetes directory. The pinned Bifrost chart is unchanged. For real schema/template verification run `ACE_TEST_HELM_RENDER=1 node --import tsx --test test/local-environment.contracts.test.ts` in the locked shell. This requires access to the pinned public OCI artifact and does not contact a cluster. Retained claims and release names are unchanged; an old deployed StatefulSet with incompatible immutable selectors requires reviewed migration, not automatic force replacement.

The root manager obtains package versions from immutable Nix declarations instead of parsing unit text or running old binaries. Nix verifies registered store objects and registers new GC roots through its native CLI. A prior installation's root-owned manifest is validated independently of the newly selected pin; a k3s version change still requires a reviewed data migration. The existing interrupted-install journal remains in force. The upstream k3s systemd notification contract now bounds service startup to 120 seconds. Real Nix/host activation and garbage-collection testing remain required.

#### Native service generation ownership

The host manager now uses one Nix-native profile for the generated k3s unit at `/nix/var/nix/profiles/ace-local/services`. Use `sudo nix-env --profile /nix/var/nix/profiles/ace-local/services --list-generations` for inspection. Do not manually switch the active profile while ACE services are running: the root-owned transaction also owns systemd activation and kubeconfig identity. Reconcile through the reviewed IaC source. Native profiles retain earlier generations; failed host activation switches to the exact recorded prior generation before restoring the service state. It does not roll back database data or all Helm releases. Uninstall detaches only the dedicated profile after the owned units stop. Existing schema-v1/v2 two-service preview installs must be removed using their reviewed earlier manager before adoption of the new schema (persistent data is retained). No System Manager global profile is used.

The affected local-environment CI job bootstraps the same pinned Nix installer and runs `test/local-environment.native-profile.sh` against two small disposable native store objects. It checks actual generation creation, retained GC-root registration, exact switch, native removal of non-current generations and an unrelated profile remaining unchanged. It neither activates systemd nor executes system-wide garbage collection. Run the same script locally inside the reviewed Nix environment; a PASS does not certify activation of the actual k3s/Helm stack.

Selecting an earlier Nix generation is not sufficient recovery evidence. The manager reuses the bounded local Kubernetes node readiness check after restoring the old service/configuration state. If a previously active service remains unavailable, the recovery journal is retained and the command fails instead of reporting successful rollback. Retry the reviewed installation only after diagnosing the local dependency failure. The check is for host service recovery, not for successful workload or database rollback.
