# Ubuntu Nix local environment design

**Status:** Proposed design; implementation has not started.

## Intent

Provide a repeatable Ubuntu/WSL environment for ACE local acceptance work. The current checkout has no Nix configuration, and its `Makefile` has no `install-local` or `uninstall-local` targets. The available Ubuntu 26.04 WSL instance has systemd enabled, passwordless `sudo`, about 31 GiB RAM and ample disk; it currently lacks Nix, GNU Make, Node.js, Go, Python, kubectl, k3s and Docker.

## Goals

- Pin developer tool inputs with a Nix flake and committed `flake.lock`.
- Bootstrap a pinned Nix release on Ubuntu/WSL only when it is absent; verify the installer before running it.
- Provide the language/tool versions exercised by current ACE checks: Node/npm, Go, Python/uv and Rust/Cargo, plus Git, Make and required command-line utilities.
- Provide kubectl and a local single-node k3s cluster for tests that require Kubernetes.
- Provide Docker-compatible image build/runtime commands for ACE scripts that invoke `docker`.
- Add `make install-local` and `make uninstall-local` lifecycle commands with repeatable outcomes.
- Document the bootstrap, installation, removal and verification commands in repository-maintained English.

## Non-goals and invariants

- This is a local developer/test environment, not an ACE production deployment or a certification of any ACE provider, gateway, agent or benchmark behavior.
- Do not change accepted ACE runtime architecture or authorize external model/provider traffic.
- Do not replace the repository's npm, Go, Cargo or upstream uv lockfiles with a second dependency resolver where those files already own dependency versions.
- Do not delete k3s or Docker persistent data during `uninstall-local`; do not remove the shared Nix installation/store.
- Do not overwrite or remove an unrelated pre-existing systemd service or Docker endpoint. Fail before mutation if an ownership conflict cannot be resolved safely.
- Treat the Nix flake and generated service definitions as infrastructure-as-code sources of truth. Apply scripts may reconcile those declarations with systemd, but must not install floating packages or invent host configuration.
- Keep kubeconfig credentials private and do not print them.

## Approaches considered

1. **Nix flake/devShell plus small Ubuntu bootstrap and Nix-generated systemd units - selected.** A flake pins the user-space toolchain and generates the k3s/Docker service definitions; a minimal bootstrap installs multi-user Nix on the existing systemd-enabled Ubuntu instance; Make scripts only apply or remove those declared units. This keeps Ubuntu, makes tool versions reviewable, and separates unprivileged builds from the privileged local services.
2. **Home Manager plus a separate service installer.** This can maintain a user package profile, but adds profile configuration without removing the need for a root-managed k3s service. It is unnecessary for one repository-local shell.
3. **A NixOS VM.** This offers declarative system services, but would replace the requested Ubuntu environment with a second operating system and another VM lifecycle.

## Proposed behavior

- `flake.nix` and committed `flake.lock` declare the exact Nixpkgs input, development tools and systemd unit definitions. Nix derivations produce immutable k3s and Docker unit files that refer to binaries from that locked input. The existing npm, Go, Cargo and upstream uv lockfiles remain authoritative for project dependencies. Tool versions should match the repository's current CI pins where Nixpkgs provides them; any unavoidable mismatch must be documented with the affected checks.
- A bootstrap script runs a version-pinned official Nix multi-user installer only if Nix is absent, verifies its pinned integrity value, and checks systemd and required privileges first. Re-running it with Nix installed is a no-op. The normal workflow enters the locked shell with `nix develop`, so GNU Make is available on a minimal Ubuntu install.
- The clean-environment commands are `bash scripts/bootstrap-local-nix.sh`, followed by `nix develop --command make install-local`. The Make target runs inside the locked flake shell because a minimal Ubuntu image does not include GNU Make.
- `make install-local` validates the host and resource ownership before changes, runs the locked project dependency install with `npm ci --ignore-scripts`, and reconciles only the systemd symlinks for the Nix-generated k3s service. It reconciles the generated Docker service only when no usable Docker endpoint already exists. It waits for local readiness and writes a mode-0600 user kubeconfig under the user's configuration directory. Re-running it converges to the declared unit links and reports versions without recreating persistent data. It does not install mutable Nix profiles, floating packages or host configuration absent from the flake.
- `make uninstall-local` is safe to run repeatedly. It stops/disables and removes only systemd symlinks that point to this flake's generated units and removes only the ACE-owned kubeconfig/provider prefix. It preserves `/var/lib/rancher/k3s`, Docker data, the shared Nix daemon/store, source files and existing `node_modules`.
- The official upstream k3s uninstall script is not used because it may remove cluster state. Systemd units point to pinned Nix store paths; the flake remains available so the Make targets can be rerun.

## Acceptance evidence

On the stated Ubuntu/WSL environment:

1. Bootstrap Nix twice; verify the second invocation leaves the pinned Nix installation unchanged.
2. Evaluate and check the locked flake, inspect the generated unit files, and record actual tool versions against CI pins.
3. Run `make install-local` twice; verify both services remain healthy, `kubectl get nodes` is Ready, the Docker daemon responds, and systemd unit definitions converge without duplicate resources.
4. Run `nix develop --command make uninstall-local` twice; verify owned services and kubeconfig are absent while k3s/Docker data directories and Nix remain present.
5. Run `nix develop --command make install-local` again to prove reinstall reuses preserved cluster data and returns to the same healthy state.
6. Run the requested ACE local checks only after tool/service readiness; report each command and exact source SHA separately. Provider egress, real-agent acceptance and benchmark claims remain outside this environment-installation gate.

## Owner-selected lifecycle boundary

The owner selected removal of the ACE-managed services while preserving cluster data. This design also preserves the shared Nix installation and Docker data; if complete cluster erasure is needed later, it must be a separate explicit operation.

