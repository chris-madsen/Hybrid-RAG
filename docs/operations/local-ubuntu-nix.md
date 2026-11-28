# Local Ubuntu/WSL environment with Nix

This runbook provisions the repository's pinned development toolchain and ACE-owned local k3s and Docker services on Ubuntu x86_64, including Ubuntu under WSL with a running systemd system manager.

The IaC source of truth is `flake.nix`, `flake.lock`, and the Nix expressions in `nix/local-environment.nix`. The bootstrap installs Nix only when a working Nix command is absent. The `make install-local` and `make uninstall-local` targets reconcile only the declared ACE units; they do not install host packages through apt or modify the project dependency lockfiles.

The temporary-root lifecycle harness exercises reconciliation, rollback, conflict handling and idempotence without modifying host services. It does not establish that Nix evaluates, that real units start, or that the host lifecycle is idempotent. Record those results separately against the exact commit and lock used.

## Prerequisites

- Ubuntu x86_64 with systemd running as the system manager. In WSL, verify systemd is enabled and restart the distribution after changing WSL configuration.
- `curl`, `sha256sum`, `mktemp`, `timeout`, and `sudo` available on the host for the first Nix bootstrap.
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

Before the first service installation, review the exact `flake.lock` and the rendered k3s and Docker unit files at the output paths above. Confirm that their executable store paths, data roots, socket, restart behavior and service names match the reviewed IaC. The privileged manager accepts only the exact unit paths and content hashes produced by this flake.

To inspect the development shell and install the project's locked npm dependencies once:

```bash
nix --extra-experimental-features 'nix-command flakes' develop .#default --command node --version
nix --extra-experimental-features 'nix-command flakes' develop .#default --command make install
```

`make install` installs project dependencies. `make install-local` does not run `npm ci` and does not replace npm, Go, Cargo or uv project lockfiles.

## Install local services

With no existing Docker endpoint selected, the shell's Docker wrapper uses the ACE-managed daemon at `unix:///run/ace-docker/docker.sock`:

```bash
make install-local
```

If an existing local Unix socket is intended for acceptance commands, select it explicitly. The operator must be able to use it; installation checks the endpoint before host mutations and the manager verifies it responds during readiness:

```bash
ACE_LOCAL_DOCKER_ENDPOINT=unix:///run/docker.sock make install-local
```

The selected endpoint is accepted only as a local `unix:///...` socket. Remote Docker contexts, mismatched `DOCKER_HOST` values and `DOCKER_CONTEXT` are rejected. The ACE Docker service still has its own private socket and `/var/lib/docker` data root. The wrapper does not change socket permissions or add the operator to the root-equivalent `docker` group.

`make install-local` builds the two locked unit outputs, validates ownership and existing resources, registers exact Nix GC roots, and starts the ACE k3s and Docker services. Readiness requires a Ready local k3s node, a responding ACE Docker daemon, and a responding explicitly selected endpoint when one is configured. The generated operator kubeconfig is written only to `~/.config/ace/local-kubeconfig` with mode `0600`.

Run operator commands inside the locked shell so Docker endpoint policy and tool versions remain in effect:

```bash
nix --extra-experimental-features 'nix-command flakes' develop .#default --command \
  kubectl --kubeconfig "$HOME/.config/ace/local-kubeconfig" get nodes
nix --extra-experimental-features 'nix-command flakes' develop .#default --command docker info
systemctl --system status ace-local-k3s.service ace-local-docker.service
stat -c '%a %n' "$HOME/.config/ace/local-kubeconfig"
```

Repeat `make install-local` to check convergence. For host acceptance, record the source commit, `flake.lock` digest, output paths, tool versions, service states, node status, Docker endpoint, kubeconfig mode and persistent-data checks.

## Uninstall and retained state

```bash
make uninstall-local
```

Uninstall stops and disables only the ACE-owned services, removes only verified ACE unit links and their Nix GC roots, removes the service-ownership manifest and generated kubeconfig files, and retains the data-version ownership record. It preserves `/var/lib/rancher/k3s`, `/var/lib/docker`, the shared Nix installation/store, project files and `node_modules`. The retained version record prevents an unreviewed version change from reusing that state. Run uninstall repeatedly to check convergence, then reinstall to verify that the retained cluster and Docker data are reused.

This operation is not cluster-data erasure. Do not run the upstream k3s uninstall script as part of this workflow.

## Troubleshooting

- **Systemd is unavailable:** verify `systemctl --system show --property=Version --value` succeeds in Ubuntu/WSL, then rerun the bootstrap or Make target.
- **Non-interactive sudo is unavailable:** configure the approved operator account for the narrowly required `sudo -n` workflow before running the lifecycle target. The scripts do not prompt mid-transaction.
- **An existing Docker socket is reported:** set `ACE_LOCAL_DOCKER_ENDPOINT` to the intended local Unix socket. Confirm `docker info` works for the operator inside the Nix shell. A socket path alone is not proof that the daemon responds.
- **An unrelated unit or kubeconfig path exists:** preserve it and resolve the conflict explicitly; the lifecycle manager will not overwrite it.
- **Ownership metadata, a journal or a GC root is invalid:** stop and inspect the ACE-owned state. The manager fails closed rather than guessing ownership; it preserves persistent cluster and Docker data.
- **The locked k3s version differs from the recorded data version:** use a separately reviewed migration procedure. This lifecycle does not upgrade existing cluster data implicitly.
- **A transaction was interrupted:** rerun the same lifecycle command after reviewing any reported invalid state. Valid install/uninstall journals are recovered under the serialized lifecycle lock; invalid journals remain a hard failure.

## Evidence boundaries

The temporary-root lifecycle test proves only the state-machine behavior represented by its fake systemd, kubectl and Docker adapters. Real Nix evaluation/builds and real Ubuntu/WSL install-twice, uninstall-twice and reinstall checks are required before claiming host readiness. These checks do not certify ACE providers, agent behavior or benchmark outcomes.
