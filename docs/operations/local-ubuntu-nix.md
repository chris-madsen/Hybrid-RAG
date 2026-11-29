# Local Ubuntu/WSL environment with Nix

This runbook provisions the repository's pinned development toolchain and ACE-owned local k3s integration on Ubuntu x86_64, including Ubuntu under WSL with a running systemd system manager. Docker commands use the host's existing Docker Engine through `/run/docker.sock`.

The IaC source of truth is `flake.nix`, `flake.lock`, and the Nix expressions in `nix/local-environment.nix`. The bootstrap installs Nix only when a working Nix command is absent. The `make install-local` and `make uninstall-local` targets reconcile only the declared ACE units; they do not install host packages through apt or modify the project dependency lockfiles.

The local lifecycle entrypoint stages only the locked flake files into a private directory under the Ubuntu filesystem before entering the Nix development shell. This supports repositories opened from Windows-mounted WSL paths, including Git worktrees whose `.git` pointer contains a Windows path; the source worktree remains unchanged.

The temporary-root lifecycle harness exercises reconciliation, rollback, conflict handling and idempotence without modifying host services. It does not establish that Nix evaluates, that real units start, or that the host lifecycle is idempotent. Record those results separately against the exact commit and lock used.

## Prerequisites

- Ubuntu x86_64 with systemd running as the system manager. In WSL, verify systemd is enabled and restart the distribution after changing WSL configuration.
- `curl`, `sha256sum`, `mktemp`, `timeout`, and `sudo` available on the host for the first Nix bootstrap.
- A working system Docker Engine at `/run/docker.sock`. The Docker wrapper uses non-interactive sudo to access its root-owned socket without changing socket permissions or adding the operator to the `docker` group.
- Non-interactive `sudo -n` access for the operator. The lifecycle manager runs as root only to reconcile ACE-owned systemd links, GC roots and protected metadata.
- A clean repository checkout with the committed `flake.lock`.

The bootstrap fails closed when the host is not Ubuntu x86_64, systemd is unavailable, a required host command is missing, or non-interactive sudo is unavailable. Supply missing host prerequisites through the approved Ubuntu image/provisioning process; the bootstrap does not install floating apt packages.

## Bootstrap and inspect the pinned environment

From the repository root:

```bash
bash scripts/bootstrap-local-nix.sh
nix --version
nix --extra-experimental-features 'nix-command flakes' flake check
nix --extra-experimental-features 'nix-command flakes' build --no-link --print-out-paths .#ace-local-k3s-unit
nix --extra-experimental-features 'nix-command flakes' build --no-link --print-out-paths .#ace-local-docker-unit
nix --extra-experimental-features 'nix-command flakes' build --no-link --print-out-paths .#ace-local-environment-manager
```

The bootstrap pins Nix 2.36.0 and verifies the installer SHA-256 before execution. If Nix is already working on `PATH` or at its standard multi-user path, the bootstrap exits without downloading or invoking sudo.

Before the first service installation, review the exact `flake.lock` and the rendered k3s and Docker API readiness unit files at the output paths above. Confirm that k3s uses the declared cluster data path and that the Docker unit runs only the pinned Docker CLI against `/run/docker.sock`; it must not launch `dockerd` or configure Docker storage. The privileged manager accepts only the exact unit paths and content hashes produced by this flake.

To inspect the development shell and install the project's locked npm dependencies once:

```bash
nix --extra-experimental-features 'nix-command flakes' develop .#default --command node --version
nix --extra-experimental-features 'nix-command flakes' develop .#default --command make install
```

`make install` installs project dependencies. `make install-local` does not run `npm ci` and does not replace npm, Go, Cargo or uv project lockfiles.

## Install local services

The Docker wrapper defaults to the existing system Docker endpoint at `unix:///run/docker.sock`. Check access through the locked shell before installation:

```bash
nix --extra-experimental-features 'nix-command flakes' develop .#default --command docker info
nix --extra-experimental-features 'nix-command flakes' develop .#default --command make install-local
```

The endpoint can be stated explicitly for clarity, but only the system socket is supported by this IaC:

```bash
ACE_LOCAL_DOCKER_ENDPOINT=unix:///run/docker.sock \
  nix --extra-experimental-features 'nix-command flakes' develop .#default --command make install-local
```

Remote Docker contexts, alternate endpoints, mismatched `DOCKER_HOST` values and `DOCKER_CONTEXT` are rejected. The ACE-owned `ace-local-docker.service` is a oneshot API readiness check with a dependency on the host's `docker.service`; it does not start a second Docker daemon, change the system Docker unit, or create a Docker data root. The wrapper does not change socket permissions or add the operator to the root-equivalent `docker` group.

`make install-local` builds the two locked unit outputs, validates ownership and existing resources, registers exact Nix GC roots, and starts the ACE k3s and Docker API readiness units. Readiness requires a Ready local k3s node and a responding host Docker API. The generated operator kubeconfig is written only to `~/.config/ace/local-kubeconfig` with mode `0600`.

Run operator commands inside the locked shell so Docker endpoint policy and tool versions remain in effect:

```bash
nix --extra-experimental-features 'nix-command flakes' develop .#default --command \
  kubectl --kubeconfig "$HOME/.config/ace/local-kubeconfig" get nodes
nix --extra-experimental-features 'nix-command flakes' develop .#default --command docker info
systemctl --system status ace-local-k3s.service ace-local-docker.service docker.service
stat -c '%a %n' "$HOME/.config/ace/local-kubeconfig"
```

### Docker and Kubernetes runtimes

The host Docker Engine serves repository commands such as `docker build`, `docker run` and Harbor's Docker environment. k3s uses its own bundled containerd for Kubernetes workloads and does not provide the Docker Engine API. The two runtimes are therefore intentionally distinct for different clients, while ACE avoids installing a second Docker daemon.

The earlier 2026-11-29 lifecycle run used an ACE-managed dockerd and found it connected to the host's `/run/containerd/containerd.sock`; its separate Docker data root did not prove isolation. That implementation has been replaced with the existing system Docker endpoint. Re-run host acceptance after the final change and verify the host daemon and existing containers remain active through install and uninstall.

Repeat `make install-local` to check convergence. For host acceptance, record the source commit, `flake.lock` digest, output paths, tool versions, service states, node status, Docker endpoint, kubeconfig mode and persistent-data checks.

## Uninstall and retained state

```bash
nix --extra-experimental-features 'nix-command flakes' develop .#default --command make uninstall-local
```

Uninstall stops and disables only the ACE-owned k3s and Docker API readiness units, removes only verified ACE unit links and their Nix GC roots, removes the service-ownership manifest and generated kubeconfig files, and retains the data-version ownership record. It preserves `/var/lib/rancher/k3s`, any legacy `/var/lib/ace-local/docker` data, system Docker data at `/var/lib/docker`, the running `docker.service`, the shared Nix installation/store, project files and `node_modules`. The retained version record prevents an unreviewed pinned tool version from reusing that state. Run uninstall repeatedly to check convergence, then reinstall to verify that the retained k3s state is reused.

This operation is not cluster-data erasure. Do not run the upstream k3s uninstall script as part of this workflow.

## Troubleshooting

- **Systemd is unavailable:** verify `systemctl --system show --property=Version --value` succeeds in Ubuntu/WSL, then rerun the bootstrap or Make target.
- **Non-interactive sudo is unavailable:** configure the approved operator account for the narrowly required `sudo -n` workflow before running the lifecycle target. The scripts do not prompt mid-transaction.
- **The existing Docker endpoint is unavailable:** confirm `docker info` works for the operator inside the Nix shell, and verify `docker.service` and `/run/docker.sock`. A socket path alone is not proof that the daemon responds.
- **An unrelated unit or kubeconfig path exists:** preserve it and resolve the conflict explicitly; the lifecycle manager will not overwrite it.
- **Ownership metadata, a journal or a GC root is invalid:** stop and inspect the ACE-owned state. The manager fails closed rather than guessing ownership; it preserves persistent cluster and Docker data.
- **The locked k3s version differs from the recorded data version:** use a separately reviewed migration procedure. This lifecycle does not upgrade existing cluster data implicitly.
- **A transaction was interrupted:** rerun the same lifecycle command after reviewing any reported invalid state. Valid install/uninstall journals are recovered under the serialized lifecycle lock; invalid journals remain a hard failure.

## Evidence boundaries

The temporary-root lifecycle test proves only the state-machine behavior represented by its fake systemd, kubectl and Docker adapters. Real Nix evaluation/builds and real Ubuntu/WSL install-twice, uninstall-twice and reinstall checks are required before claiming host readiness. These checks do not certify ACE providers, agent behavior or benchmark outcomes.
