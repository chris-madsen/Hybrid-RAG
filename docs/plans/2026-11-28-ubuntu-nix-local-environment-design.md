# Ubuntu Nix local environment design

**Status:** Proposed design; implementation has not started. Merging this document records a proposal only, not G02 approval, permission to bootstrap a host, or acceptance of the environment. The exact toolchain and privileged service lifecycle require explicit review before implementation.

## Intent

Provide a repeatable Ubuntu/WSL environment for ACE local acceptance work. The current checkout has no Nix configuration, and its `Makefile` has no `install-local` or `uninstall-local` targets. The available Ubuntu 26.04 WSL instance has systemd enabled, passwordless `sudo`, about 31 GiB RAM and ample disk; it currently lacks Nix, GNU Make, Node.js, Go, Python, kubectl, k3s and Docker.

## Goals

- Pin developer tool inputs with a Nix flake and committed `flake.lock`.
- Bootstrap a pinned Nix release on Ubuntu/WSL only when it is absent; verify the installer before running it.
- Provide the language/tool versions exercised by current ACE checks: Node/npm, Go, Python/uv and Rust/Cargo, plus Git, Make and required command-line utilities.
- Provide kubectl and a local single-node k3s cluster for tests that require Kubernetes.
- Provide Docker-compatible image build/runtime commands for ACE scripts that invoke `docker`, without adding the user to the root-equivalent `docker` group.
- Add `make install-local` and `make uninstall-local` lifecycle commands with repeatable outcomes.
- Document the bootstrap, installation, removal and verification commands in repository-maintained English.

## Non-goals and invariants

- This is a local developer/test environment, not an ACE production deployment or a certification of any ACE provider, gateway, agent or benchmark behavior.
- Do not change accepted ACE runtime architecture or authorize external model/provider traffic.
- Do not replace the repository's npm, Go, Cargo or upstream uv lockfiles with a second dependency resolver where those files already own dependency versions.
- Do not delete k3s or Docker persistent data during `uninstall-local`; do not remove the shared Nix installation/store.
- Do not overwrite or remove an unrelated pre-existing systemd service or Docker endpoint. Fail before mutation if an ownership conflict cannot be resolved safely.
- Treat the Nix flake and generated service definitions as infrastructure-as-code sources of truth. Apply scripts may reconcile those declarations with systemd, but must not install floating packages or invent host configuration.
- Keep kubeconfig credentials private and do not print them. A kubeconfig copied from k3s may grant cluster-admin privileges; scope it to the local acceptance operator and never overwrite an unrelated kubeconfig.
- Docker socket access is effectively host-root authority. Do not silently add users to the docker group, change socket permissions, expose unauthenticated TCP listeners, or adopt a remote Docker context. A usable existing endpoint must be explicitly identified as the intended local acceptance endpoint; otherwise fail before mutation.
- WSL is an optional local host environment, not a separate Windows-native runtime target. Keep the existing Linux acceptance contract.

## Approaches considered

1. **Nix flake/devShell plus small Ubuntu bootstrap and Nix-generated systemd units - selected.** A flake pins the user-space toolchain and generates the k3s/Docker service definitions; a minimal bootstrap installs multi-user Nix on the existing systemd-enabled Ubuntu instance; Make scripts only apply or remove those declared units. This keeps Ubuntu, makes tool versions reviewable, and separates unprivileged builds from the privileged local services.
2. **Home Manager plus a separate service installer.** This can maintain a user package profile, but adds profile configuration without removing the need for a root-managed k3s service. It is unnecessary for one repository-local shell.
3. **A NixOS VM.** This offers declarative system services, but would replace the requested Ubuntu environment with a second operating system and another VM lifecycle.

## Proposed behavior

- `flake.nix` and committed `flake.lock` declare the exact Nixpkgs input, development tools and systemd unit definitions. Nix derivations produce immutable k3s and Docker unit files that refer to binaries from that locked input. The existing npm, Go, Cargo and upstream uv lockfiles remain authoritative for project dependencies. Tool versions should match the repository's current CI pins where Nixpkgs provides them; any unavoidable mismatch must be documented with the affected checks.
- A bootstrap script runs a version-pinned official Nix multi-user installer only if Nix is absent, verifies its pinned integrity value, and checks systemd and required privileges first. Re-running it with Nix installed is a no-op. The normal workflow enters the locked shell with `nix develop`, so GNU Make is available on a minimal Ubuntu install.
- The clean-environment commands are `bash scripts/bootstrap-local-nix.sh`, followed by `nix develop --command make install` once for project dependencies and `nix develop --command make install-local` for host services. Both Make targets run inside the locked flake shell because a minimal Ubuntu image does not include GNU Make.
- `make install-local` validates the host and resource ownership before changes and refuses an existing Docker endpoint unless the operator explicitly selects that local Unix socket as the acceptance endpoint. Otherwise it reconciles only the systemd links for the Nix-generated k3s and root-managed Docker units, with the ACE Docker service using a dedicated socket and data root. The Nix shell wrapper uses `sudo` only for that ACE-managed socket; it does not add the user to the root-equivalent `docker` group. The target waits for the intended local services and node to become ready and writes a mode-0600 kubeconfig only at its ACE-owned path; it never overwrites an unrelated kubeconfig or adopts a remote Docker context. Re-running it converges without recreating persistent data. Project dependencies remain the responsibility of `make install`.
- `make uninstall-local` is safe to run repeatedly. It stops/disables and removes only systemd symlinks that point to this flake's generated units and removes only the ACE-owned kubeconfig/provider prefix. It preserves `/var/lib/rancher/k3s`, Docker data, the shared Nix daemon/store, source files and existing `node_modules`.
- The official upstream k3s uninstall script is not used because it may remove cluster state. Systemd units point to pinned Nix store paths. Register explicit persistent Nix GC roots for the exact generated service closure before activation; merely retaining the flake or systemd symlink does not protect it from garbage collection. Use standard Nix GC-root primitives, not a custom package manager. Retain the previous closure until a replacement is healthy and rollback is no longer needed; uninstall removes only owned roots after owned units are stopped and detached.
- Define a root-owned, narrowly scoped ownership record for installed units, unit targets, GC roots and kubeconfig identity, including prior managed generations. Validate canonical paths, service names, resolved immutable store targets, ownership and existing endpoints before any privileged mutation. A matching unit name or arbitrary Nix-store path is not proof of ACE ownership. Never run a user-supplied arbitrary unit as root merely because it was generated by Nix. The operator must explicitly authorize the reviewed source/lock and resulting privileged unit definitions. Preserve unrelated services and credentials, including across partial installation failures.
- Use existing systemd and Nix lifecycle operations. Define failure/rollback semantics for failed bootstrap, service start, readiness, interrupted install and upgrades; keep existing persistent data and any previously healthy managed generation. Readiness must verify the intended local cluster/endpoint rather than accepting an unrelated kubeconfig or Docker context. An uninstall that preserves cluster state is not a secure data erasure or complete cluster teardown.

## Acceptance evidence

On the stated Ubuntu/WSL environment:

1. Bootstrap Nix twice; verify the second invocation leaves the pinned Nix installation unchanged.
2. Evaluate and check the locked flake, inspect the generated unit files, and record actual tool versions against CI pins.
3. Run `make install-local` twice; verify both services remain healthy, `kubectl get nodes` is Ready, the Docker daemon responds, and systemd unit definitions converge without duplicate resources.
4. Run `nix develop --command make uninstall-local` twice; verify owned services and kubeconfig are absent while k3s/Docker data directories and Nix remain present.
5. Run `nix develop --command make install-local` again to prove reinstall reuses preserved cluster data and returns to the same healthy state. Verify managed closures are rooted during installation and remain restartable after standard GC (on a disposable host only); verify uninstall detaches only owned roots. Exercise unrelated service/kubeconfig/remote Docker conflicts, tampered ownership, changed locked generation, failed readiness and rollback, and prove no unauthorized service or state is changed.
6. Run the requested ACE local checks only after tool/service readiness; report each command and exact source SHA separately. Provider egress, real-agent acceptance and benchmark claims remain outside this environment-installation gate.

## Owner-selected lifecycle boundary

The owner selected removal of the ACE-managed services while preserving cluster data. This design also preserves the shared Nix installation and Docker data; if complete cluster erasure is needed later, it must be a separate explicit operation.

## Implementation evidence

- The pinned flake, bootstrap, generated service declarations, Make targets and local lifecycle manager are implemented in PR #407. The lifecycle manager validates exact unit output hashes, serializes changes, recovers valid interrupted transactions, preserves persistent data and requires explicit local Docker endpoint selection.
- At local source commit `6fb87590fb4a37c96ba4c01584f55c12774d0976`, the WSL Bash syntax check, temporary-root lifecycle harness and fake-Nix bootstrap no-op harness passed. The published PR commit `f39576ffc21f79f81cfd90db9492d0024aaab126` contains the same Task 2 implementation file blobs; tests were not represented as running at that different commit.
- The focused TypeScript contract command passed 5 tests and skipped 5 checks requiring Nix or Bash on Windows. `npm run verify:pr` passed typecheck, affected tests, lint and the gateway-only audit, then failed at `check:gateway-only` on two matches in the unchanged root and TypeSpec lockfiles; subsequent gates did not run.
- Nix evaluation/builds, rendered unit review, actual Nix bootstrap, privileged service activation, real `make install-local`/`make uninstall-local` idempotence and reinstall against preserved host data remain unverified. Temporary-root evidence does not certify those host behaviors.
