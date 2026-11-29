# Local Ubuntu and WSL environment managed with Nix

This runbook describes the Linux-only local ACE environment on Ubuntu x86_64,
including Ubuntu under WSL with systemd. The Nix flake and lock file are the
infrastructure-as-code source of truth for the development toolchain, k3s and
rootless Podman services, Harbor's Podman Compose provider, Helm CLI, and local
lifecycle manager.

The local stack installs Graphiti Core 0.31.2 and Harbor 0.24.0 into a
Nix-managed Python environment. It deploys FalkorDB with persistent storage and
the pinned upstream Bifrost chart with ACE context RPC as a loopback sidecar.
Graphiti remains NOT_READY in ACE; installation does not enable extraction,
embeddings, reranking, ingestion, or recall.

Harbor remains a host CLI. Its task containers use the ACE-managed rootless
Podman service and Harbor's Compose integration. `podman-compose` is a Compose
provider invoked by `podman compose`; it is not another container daemon. k3s
uses its bundled containerd for the ACE, Bifrost, and FalkorDB Kubernetes
workloads. Harbor task containers do not run in k3s because the pinned Harbor
release has no k3s environment provider; that migration is tracked in
[issue #408](https://github.com/chris-madsen/Hybrid-RAG/issues/408).

## Prerequisites

- Ubuntu x86_64 with systemd running as the system manager.
- curl, sha256sum, mktemp, timeout and sudo for the first Nix bootstrap.
- Non-interactive sudo for the ACE-managed systemd units, subordinate UID/GID
  ranges, rootless Podman helpers, and Nix GC roots. The manager never adds the
  operator to the root-equivalent `docker` group or changes a Docker socket.
- A clean committed Linux checkout with the committed flake.lock. The Bifrost
  submodule must match its gitlink. The image builder rejects a dirty source
  tree so image tags identify committed source.
- Locked npm dependencies installed once with make install before building the
  ACE image.

The flake pins Podman, its rootless runtime dependencies, and shadow's
`newuidmap`/`newgidmap`; the manager installs the helpers under an ACE-owned
path and provisions a non-overlapping subordinate UID/GID range when needed.
It does not install Docker or floating host packages through apt. Docker
Desktop data and its Windows disk-image location are outside this Linux IaC;
the ACE lifecycle does not stop Docker Desktop or move its VHDX.

## Bootstrap and inspect the pinned environment

From the repository root:

~~~bash
bash scripts/bootstrap-local-nix.sh
/nix/var/nix/profiles/default/bin/nix --version
/nix/var/nix/profiles/default/bin/nix --extra-experimental-features 'nix-command flakes' flake check
/nix/var/nix/profiles/default/bin/nix --extra-experimental-features 'nix-command flakes' build --no-link --print-out-paths .#ace-local-k3s-unit
/nix/var/nix/profiles/default/bin/nix --extra-experimental-features 'nix-command flakes' build --no-link --print-out-paths .#ace-local-podman-unit
/nix/var/nix/profiles/default/bin/nix --extra-experimental-features 'nix-command flakes' build --no-link --print-out-paths .#ace-podman-cli
/nix/var/nix/profiles/default/bin/nix --extra-experimental-features 'nix-command flakes' build --no-link --print-out-paths .#ace-local-environment-manager
~~~

The bootstrap pins Nix 2.36.0 and verifies the official installer SHA-256
before execution. If Nix is already working on PATH or at the standard
multi-user path, the bootstrap exits without downloading or invoking sudo.

The devShell pins Node.js, Go, Python, uv, Rust, k3s, kubectl, Helm, shellcheck,
Podman, its Compose provider, and an endpoint-restricting Podman CLI wrapper. It
also exposes the Nix C++ runtime to Python wheels
with native extensions, including NumPy used by Graphiti Core. For local Bifrost
images it supplies a pinned musl C compiler; the subscriber binary uses the
static linker flags from the upstream Alpine build, and the ACE Go plugin uses
the same compiler and module workspace. This prevents the Alpine runtime from
depending on the host Nix glibc.

Install the project dependencies once:

~~~bash
/nix/var/nix/profiles/default/bin/nix --extra-experimental-features 'nix-command flakes' develop .#default --command make install
~~~

Install or verify the host-side Python providers independently:

~~~bash
/nix/var/nix/profiles/default/bin/nix --extra-experimental-features 'nix-command flakes' develop .#default --command make install-python-providers
~~~

This creates the locked environment at
~/.local/share/ace/local-python and verifies the Graphiti Core version,
FalkorDB driver import, and Harbor CLI version.

## Install the local stack

Then run:

~~~bash
/nix/var/nix/profiles/default/bin/nix --extra-experimental-features 'nix-command flakes' develop .#default --command make install-local
~~~

The install fails closed if systemd, non-interactive sudo, the committed
Bifrost submodule, or the required source revision is unavailable. On a valid
host it:

1. Reconciles the locked Python provider environment.
2. Builds the exact Nix-generated k3s and rootless Podman units and validates
   their ownership and data paths.
3. Provisions rootless UID mappings and helpers, starts the ACE-owned Podman
   API service and k3s, then verifies both the Podman API and a Ready node.
4. Builds the committed ACE and Bifrost subscriber images with the pinned
   Podman CLI and imports them into k3s containerd.
5. Creates the retained ACE state claim without waiting for binding, installs
   FalkorDB and waits for its readiness, then installs the pinned Bifrost release.
   The ACE state claim is checked after its Bifrost pod consumer exists, so
   WaitForFirstConsumer storage classes do not deadlock installation.
6. Stores the local RPC token with mode 0600 and mounts it as a Kubernetes
   Secret. Provider OAuth credentials are not copied into the cluster.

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
FalkorDB is a local ClusterIP service with a retained data claim. No public
ingress or NodePort is created.

Inspect the local services and workloads:

~~~bash
/nix/var/nix/profiles/default/bin/nix --extra-experimental-features 'nix-command flakes' develop .#default --command kubectl --kubeconfig "$HOME/.config/ace/local-kubeconfig" get nodes
/nix/var/nix/profiles/default/bin/nix --extra-experimental-features 'nix-command flakes' develop .#default --command kubectl --kubeconfig "$HOME/.config/ace/local-kubeconfig" -n ace-local get pods,pvc,services
/nix/var/nix/profiles/default/bin/nix --extra-experimental-features 'nix-command flakes' develop .#default --command podman info
/nix/var/nix/profiles/default/bin/nix --extra-experimental-features 'nix-command flakes' develop .#default --command podman --version
systemctl --system status ace-local-k3s.service "ace-local-podman@$(id -u).service"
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
Podman data under /var/lib/ace-local/podman, unrelated Docker service/data, the
host Python environment, and the retained PVCs. It
does not run the upstream k3s uninstall script or delete cluster data.

Repeat install twice, uninstall twice, then install again to check convergence.
Record the exact source SHA, flake.lock digest, Nix output paths, service state,
node readiness, provider package versions, PVC phases, Podman endpoint, and
retained data.
Temporary-root lifecycle tests do not replace this host cycle.

## Troubleshooting

- Systemd is unavailable: verify systemctl --system show succeeds in Ubuntu
  before running the bootstrap or lifecycle target.
- Non-interactive sudo is unavailable: authenticate/configure the approved
  operator account for the scoped sudo -n calls. The scripts do not prompt in
  the middle of a transaction.
- The ACE Podman API is not ready: inspect
  `systemctl status ace-local-podman@$(id -u).service` and its journal. The
  manager starts this unit before checking the API. Check the user home,
  subordinate UID/GID ranges, and pinned `newuidmap`/`newgidmap` helpers; do not
  point Harbor at Docker Desktop or another Podman endpoint.
- The checkout is dirty: commit the intended source and ensure the Bifrost
  gitlink matches the pinned upstream revision before building images.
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
by fake systemd, kubectl, and Podman adapters. Real Nix evaluation and package
installation verify declared inputs, not real cluster readiness. A real host
install and uninstall cycle must verify services, workload pods, PVC binding,
FalkorDB availability, Podman API continuity, and data retention. None of
these checks certify Graphiti extraction/recall, model egress, provider wire
delivery, agent E2E, or benchmarks.

### Upstream chart reuse

The ACE state and FalkorDB releases now use the same pinned upstream app-template 4.5.0 chart directly. Only values files remain under the local Kubernetes directory. The pinned Bifrost chart is unchanged. For real schema/template verification run `ACE_TEST_HELM_RENDER=1 node --import tsx --test test/local-environment.contracts.test.ts` in the locked shell. This requires access to the pinned public OCI artifact and does not contact a cluster. Retained claims and release names are unchanged; an old deployed StatefulSet with incompatible immutable selectors requires reviewed migration, not automatic force replacement.

The root manager obtains package versions from immutable Nix declarations instead of parsing unit text or running old binaries. Nix verifies registered store objects and registers new GC roots through its native CLI. A prior installation's root-owned manifest is validated independently of the newly selected pin; a k3s version change still requires a reviewed data migration. The existing interrupted-install journal remains in force. The upstream k3s systemd notification contract now bounds service startup to 120 seconds. Real Nix/host activation and garbage-collection testing remain required.

#### Native service generation ownership

The host manager now uses one Nix-native profile for both generated units at `/nix/var/nix/profiles/ace-local/services`. Use `sudo nix-env --profile /nix/var/nix/profiles/ace-local/services --list-generations` for inspection. Do not manually switch the active profile while ACE services are running: the root-owned transaction also owns systemd activation and kubeconfig identity. Reconcile through the reviewed IaC source. Native profiles retain earlier generations; failed host activation switches to the exact recorded prior generation before restoring the service state. It does not roll back database data or all Helm releases. Uninstall detaches only the dedicated profile after the owned units stop. Existing schema-v1 preview installs must be removed using their reviewed earlier manager before adoption of the new schema (persistent data is retained). No System Manager global profile is used.

The affected local-environment CI job bootstraps the same pinned Nix installer and runs `test/local-environment.native-profile.sh` against two small disposable native store objects. It checks actual generation creation, retained GC-root registration, exact switch, native removal of non-current generations and an unrelated profile remaining unchanged. It neither activates systemd nor executes system-wide garbage collection. Run the same script locally inside the reviewed Nix environment; a PASS does not certify activation of the actual k3s/Helm stack.

Selecting an earlier Nix generation is not sufficient recovery evidence. The manager reuses bounded local Kubernetes node and rootless Podman API readiness checks after restoring the old service/configuration state. If a previously active service remains unavailable, the recovery journal is retained and the command fails instead of reporting successful rollback. Retry the reviewed installation only after diagnosing the local dependency failure. The check is for host service recovery, not for successful workload or database rollback.
