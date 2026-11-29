# Ubuntu Nix local environment design

**Status (2026-11-29):** PR #407 now extends the earlier Nix/k3s foundation with a Nix-managed Graphiti Core/FalkorDB environment and an ACE/Bifrost Helm deployment. The provider import, pinned Bifrost UI/typecheck/Go build, musl/static Alpine artifact check, chart lint/render, and bounded lifecycle/contract checks pass in the current Ubuntu WSL. A real local install is NOT-RUN: this distro has no existing Docker Engine package, service, daemon, or socket, and install fails closed before service mutation. The prior 0c69bc0b8b0b8470c665c3ffff6322c1819fadb1 host cycle is historical evidence for the earlier service-only lifecycle, not acceptance of the new Helm workloads.

## Intent

Provide a repeatable Ubuntu/WSL environment for ACE local acceptance work. The host integration evidence in this change was collected on Ubuntu 24.04 WSL with systemd. It does not establish behavior on a clean Ubuntu host or Ubuntu 26.04.

## Goals

- Pin developer tool inputs with a Nix flake and committed `flake.lock`.
- Bootstrap a pinned Nix release on Ubuntu/WSL only when it is absent; verify the installer before running it.
- Provide the language/tool versions exercised by current ACE checks: Node/npm, Go, Python/uv and Rust/Cargo, plus Git, Make and required command-line utilities.
- Provide kubectl and a local single-node k3s cluster for tests that require Kubernetes.
- Provide Docker-compatible image build/runtime commands for ACE scripts through the host's existing Docker Engine, without adding the user to the root-equivalent `docker` group or starting a second daemon.
- Add `make install-local` and `make uninstall-local` lifecycle commands with repeatable outcomes.
- Document the bootstrap, installation, removal and verification commands in repository-maintained English.

## Non-goals and invariants

- This is a local developer/test environment, not an ACE production deployment or a certification of any ACE provider, gateway, agent or benchmark behavior.
- Do not change accepted ACE runtime architecture or authorize external model/provider traffic.
- Do not replace the repository's npm, Go, Cargo or upstream uv lockfiles with a second dependency resolver where those files already own dependency versions.
- Do not delete k3s or Docker persistent data during `uninstall-local`; do not remove the shared Nix installation/store.
- Use the existing system Docker Engine at `/run/docker.sock`; do not create a second dockerd, Docker data root, containerd instance or network configuration.
- Treat the Nix flake and generated service definitions as infrastructure-as-code sources of truth. Apply scripts may reconcile those declarations with systemd, but must not install floating packages or invent host configuration.
- Keep kubeconfig credentials private and do not print them. A kubeconfig copied from k3s may grant cluster-admin privileges; scope it to the local acceptance operator and never overwrite an unrelated kubeconfig.
- Docker socket access is effectively host-root authority. Do not silently add users to the docker group, change socket permissions, expose unauthenticated TCP listeners, or adopt a remote Docker context. An existing local endpoint is optional and, when selected for an additional acceptance check, must be explicitly identified.
- WSL is an optional local host environment, not a separate Windows-native runtime target. Keep the existing Linux acceptance contract.

## Approaches considered

1. **Nix flake/devShell plus small Ubuntu bootstrap and Nix-generated systemd units - selected.** A flake pins the user-space toolchain and generates the k3s service plus a Docker API readiness unit that uses the existing system daemon; a minimal bootstrap installs multi-user Nix on the existing systemd-enabled Ubuntu instance; Make scripts only apply or remove those declared units. This keeps Ubuntu, makes tool versions reviewable, and separates unprivileged builds from the privileged local services.
2. **Home Manager plus a separate service installer.** This can maintain a user package profile, but adds profile configuration without removing the need for a root-managed k3s service. It is unnecessary for one repository-local shell.
3. **A NixOS VM.** This offers declarative system services, but would replace the requested Ubuntu environment with a second operating system and another VM lifecycle.

## Proposed behavior

- `flake.nix` and committed `flake.lock` declare the exact Nixpkgs input, development tools and systemd unit definitions. Nix derivations produce an immutable k3s unit and a Docker API oneshot check that calls the pinned Docker CLI at `/run/docker.sock`; neither starts or configures a Docker daemon. The existing npm, Go, Cargo and upstream uv lockfiles remain authoritative for project dependencies. Tool versions should match the repository's current CI pins where Nixpkgs provides them; any unavoidable mismatch must be documented with the affected checks.
- A bootstrap script runs a version-pinned official Nix multi-user installer only if Nix is absent, verifies its pinned integrity value, and checks systemd and required privileges first. Re-running it with Nix installed is a no-op. The normal workflow enters the locked shell with `nix develop`, so GNU Make is available on a minimal Ubuntu install.
- The clean-environment commands are `bash scripts/bootstrap-local-nix.sh`, followed by `nix develop --command make install` once for project dependencies and `nix develop --command make install-local` for host services. Both Make targets run inside the locked flake shell because a minimal Ubuntu image does not include GNU Make.
- `make install-local` validates the host and resource ownership before changes. It requires non-interactive sudo access to the existing host Docker API before mutations, starts only ACE k3s and a oneshot readiness check for the existing Docker service, then waits for both the local k3s node and Docker API to respond. It writes a mode-0600 kubeconfig only at its ACE-owned path; it never overwrites an unrelated kubeconfig or adopts a remote Docker context. Project dependencies remain the responsibility of `make install`.
- `make uninstall-local` is safe to run repeatedly. It stops/disables and removes only systemd symlinks that point to this flake's generated units and removes only the ACE-owned kubeconfig/provider prefix. It preserves `/var/lib/rancher/k3s`, Docker data, the shared Nix daemon/store, source files and existing `node_modules`.
- The official upstream k3s uninstall script is not used because it may remove cluster state. Systemd units point to pinned Nix store paths. Register explicit persistent Nix GC roots for the exact generated service closure before activation; merely retaining the flake or systemd symlink does not protect it from garbage collection. Use standard Nix GC-root primitives, not a custom package manager. Retain the previous closure until a replacement is healthy and rollback is no longer needed; uninstall removes only owned roots after owned units are stopped and detached.
- Define a root-owned, narrowly scoped ownership record for installed units, unit targets, GC roots and kubeconfig identity, including prior managed generations. Validate canonical paths, service names, resolved immutable store targets, ownership and existing endpoints before any privileged mutation. A matching unit name or arbitrary Nix-store path is not proof of ACE ownership. Never run a user-supplied arbitrary unit as root merely because it was generated by Nix. The operator must explicitly authorize the reviewed source/lock and resulting privileged unit definitions. Preserve unrelated services and credentials, including across partial installation failures.
- Use existing systemd and Nix lifecycle operations. Define failure/rollback semantics for failed bootstrap, service start, readiness, interrupted install and upgrades; keep existing persistent data and any previously healthy managed generation. Readiness must verify the intended local cluster/endpoint rather than accepting an unrelated kubeconfig or Docker context. An uninstall that preserves cluster state is not a secure data erasure or complete cluster teardown.

## Acceptance evidence

On the stated Ubuntu/WSL environment:

1. Bootstrap Nix twice; verify the second invocation leaves the pinned Nix installation unchanged.
2. Evaluate and check the locked flake, inspect the generated unit files, and record actual tool versions against CI pins.
3. Run `make install-local` twice; verify ACE k3s remains healthy, `kubectl get nodes` is Ready, the host Docker daemon responds, and systemd unit definitions converge without duplicate resources. Verify the existing Docker service, data and containers remain unchanged.
4. Run `nix develop --command make uninstall-local` twice; verify ACE-owned units and kubeconfig are absent, the system `docker.service` remains active, and k3s/Docker data directories and Nix remain present.
5. Run `nix develop --command make install-local` again to prove reinstall reuses preserved cluster data and returns to the same healthy state. Verify managed closures are rooted during installation and remain restartable after standard GC (on a disposable host only); verify uninstall detaches only owned roots. Exercise unrelated service/kubeconfig/remote Docker conflicts, tampered ownership, changed locked generation, failed readiness and rollback, and prove no unauthorized service or state is changed.
6. Run the requested ACE local checks only after tool/service readiness; report each command and exact source SHA separately. Provider egress, real-agent acceptance and benchmark claims remain outside this environment-installation gate.

## Owner-selected lifecycle boundary

The owner selected removal of ACE-owned units while preserving cluster data and the shared Nix installation. On 2026-11-29, the owner selected use of the existing system Docker Engine instead of a second ACE-managed daemon. `uninstall-local` must leave that host Docker service and its data running and intact.

## Owner-directed local memory and Kubernetes extension

The owner expanded this work to install Graphiti Core as a pinned Python dependency and FalkorDB as a local k3s database, then deploy ACE context RPC beside the pinned upstream Bifrost release. This installs the memory library and its storage only. The ACE Graphiti provider, extraction models, embeddings, reranking, ingestion, and recall remain outside this change and stay NOT_READY. No model-invoked context tool is installed.

Harbor remains a host CLI and keeps using the existing Docker Engine for task containers. The Nix configuration does not create a second daemon. The inspected Ubuntu WSL has no Docker Engine at all, so image builds, k3s workload install, PVC binding, and real install/uninstall/reinstall idempotency cannot be verified on this host until the selected existing Docker API is available.

## Implementation evidence

- The pinned flake, bootstrap, generated service declarations, Make targets and local lifecycle manager are implemented in PR #407. The lifecycle manager validates exact unit output hashes, serializes changes, recovers valid interrupted transactions and preserves persistent data.
- In the initial two-daemon run on 2026-11-29, Nix 2.36.0 was available on Ubuntu 24.04 WSL. The pinned bootstrap was run twice and reported the existing Nix installation both times. `nix flake check` and both unit builds passed. The dev shell reported Node 22.23.5, Go 1.27.4 and 1.23.12, Python 3.13.18 and 3.14.10, uv 0.12.3, k3s 1.37.2+k3s1, kubectl 1.37.2 and Docker CLI 29.9.3. The repository's exact Node 22.23.4 CI pin differs by patch version; the workflows using the general Node 22 pin do not specify a patch.
- Real host commands completed two consecutive `make install-local` runs, two uninstall runs, a reinstall and a final `make uninstall-local`. The k3s node reported Ready, the generated kubeconfig was mode 0600, both installed services became active, and the ACE Docker endpoint responded. Repeated install converged. Repeated uninstall left the ACE services, links, kubeconfigs and owned GC-root symlinks absent while retaining the data-version record, `/var/lib/rancher/k3s`, `/var/lib/ace-local/docker`, `/var/lib/docker` and shared Nix.
- The host's system Docker service remained active, and container `math_service` retained ID `77e326447fd418537355d5f2a3831ec3a7c44437608cbedd0612d35b5d272318`. The ACE dockerd journal said it created a containerd client at `/run/containerd/containerd.sock`; `docker info` reported `driver-type=io.containerd.snapshotter.v1`; Docker's documentation states that the containerd image store uses a separate storage path from Docker's `--data-root` ([containerd image store](https://docs.docker.com/engine/storage/containerd/)). Thus the separate ACE `--data-root` did not prove isolation. The ACE services were stopped and removed after diagnosis; persistent data remains.
- The host cycle ran against an uncommitted local source tree whose Git `HEAD` was `f79707c23cf8e343dca19111ae4f921c8baca519`; the installation manifest recorded that `HEAD`, not a digest of the working tree. Repeat the host acceptance cycle after committing the final implementation before claiming evidence for that commit.
- On Windows, the focused TypeScript contract command passed 9 tests and skipped 6 checks requiring Linux/Nix. In WSL, `bash -n`, the flake-staging harness and temporary-root lifecycle harness passed. `npm run verify:pr` passed typecheck, affected-test selection/contracts, lint and gateway-only audit, then failed at `check:gateway-only` on two matches in unchanged `package-lock.json` and `typespec/package-lock.json`; later gates did not run.
- The earlier two-daemon host evidence is historical and does not verify the selected existing-Docker design. It is superseded by the exact-head acceptance record below. Temporary-root evidence remains distinct from real host behavior.
- At exact published PR head `0c69bc0b8b0b8470c665c3ffff6322c1819fadb1`, the real commands `make install-local` twice, `make uninstall-local` twice, `make install-local` again and a final `make uninstall-local` all completed on Ubuntu 24.04.4 WSL. The locked Nix flake check, `bash -n` for the lifecycle/bootstrap scripts, `test/local-environment.lifecycle.sh`, `test/local-environment.flake-staging.sh` and `test/local-environment.bootstrap-noop.sh` passed. `flake.lock` bytes in the WSL checkout had SHA-256 `934b94adc1c31fbaa32f3f57cd5e3fe1de785f030c3b4d5aead8b7340a494870`; Nix was 2.36.0, host Docker Engine 29.1.3, and k3s `v1.37.2+k3s1`. The k3s node `zoya` reported `Ready`. System `docker.service` remained active; container `math_service` kept ID `77e326447fd418537355d5f2a3831ec3a7c44437608cbedd0612d35b5d272318`. After final uninstall, both ACE units were inactive, the ACE kubeconfig was absent, and `/var/lib/rancher/k3s`, `/var/lib/ace-local/docker`, `/var/lib/docker` and `/var/lib/containerd` remained present. This is host lifecycle evidence only, not provider/agent or benchmark acceptance.
