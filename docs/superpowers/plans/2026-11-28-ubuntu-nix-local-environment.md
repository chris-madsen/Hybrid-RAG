# Ubuntu Nix Local Environment Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Provide a pinned Nix development environment and idempotent local k3s lifecycle on Ubuntu/WSL, using the existing system Docker Engine for Docker API commands and preserving persistent data.

**Architecture:** A committed flake and lock file declare the Linux toolchain and generate immutable systemd units. A pinned Nix bootstrap and a small host reconciler apply only those declared units; `make install-local` and `make uninstall-local` are the entry points. ACE manages k3s and a oneshot Docker API readiness check; Docker commands use the existing `/run/docker.sock` through a Nix-provided CLI wrapper. ACE does not start a second Docker daemon or manage Docker storage.

**Owner update (2026-11-29):** The initial two-daemon implementation shared the host containerd socket. The owner selected the existing system Docker Engine, so the readiness unit and operator documentation are being revised and host acceptance must be repeated.

**Superseding owner decision (2026-11-29):** The owner later selected Nix-managed rootless Podman instead of an existing Docker Engine. ACE, Bifrost, and FalkorDB remain k3s workloads; Harbor 0.24 uses its Podman Compose provider for task containers. `podman-compose` is a Compose provider, not a second daemon. A Harbor k3s environment provider remains tracked in [issue #408](https://github.com/chris-madsen/Hybrid-RAG/issues/408). Docker-specific plan details below are historical and superseded for current implementation and acceptance.

**Tech Stack:** Nix flakes, Ubuntu/WSL systemd, Bash, GNU Make, Node.js test runner, k3s, kubectl, Docker Engine.

**Spec:** `docs/plans/2026-11-28-ubuntu-nix-local-environment-design.md`

## Global Constraints

- `flake.nix`, `flake.lock` and Nix-generated systemd units are the source of truth for tool versions and service definitions.
- Pin and verify the Nix bootstrap release; do not download a moving `latest` installer.
- Keep Ubuntu as the host OS; do not introduce NixOS, Home Manager or mutable Nix profiles.
- Match the repository CI toolchain pins where available and report any package-version differences.
- `make install-local` manages only ACE local units and the ACE kubeconfig; project npm dependencies remain under `make install`.
- `make uninstall-local` removes only ACE-owned service links and generated user configuration; preserve `/var/lib/rancher/k3s`, the running system `docker.service`, Docker data, the shared Nix installation/store, source files and `node_modules`.
- Keep root-owned ownership metadata for active unit generations, exact unit targets, Nix GC roots and the ACE kubeconfig identity; validate it before privileged mutations.
- Root each active service closure in Nix GC roots before activation; retain an old managed closure until a replacement is healthy. Never make an arbitrary store path a root-owned service based on its name alone.
- Use the existing system Docker socket at `/run/docker.sock` through non-interactive sudo. Do not start a second daemon, adopt remote Docker contexts, add the user to the root-equivalent `docker` group, change socket permissions, expose unauthenticated TCP listeners, install floating packages with apt, or authorize provider egress.
- Define fail-closed rollback for partial install/readiness errors. Do not silently upgrade k3s against existing cluster data; a k3s version change requires a separately reviewed migration.
- Run host mutations only after preflight and ownership checks; never overwrite an unrelated Docker endpoint or systemd unit.

## Review Focus

- A pre-existing unrelated service link or unit file must cause a safe failure before service changes; cover a foreign symlink and a regular file in the lifecycle harness.
- Use the existing system Docker endpoint; the ACE readiness unit must invoke only the pinned Docker CLI and must not configure or start dockerd.
- A missing Nix installation must invoke only the pinned, checksum-verified installer; an already installed Nix must make bootstrap a no-op without network access.
- A failed k3s or Docker readiness check must return failure and must not report a ready environment or write an invalid kubeconfig.
- A tampered/missing ownership record or an unrooted service closure must fail before privileged service changes; cover both cases.
- Repeated install/uninstall must converge while preserving data; cover two installs and two uninstalls in a temporary service root, then verify the same behavior on the real WSL host.

---

### Task 1: Declare the toolchain and systemd infrastructure in Nix

**Files:**
- Create: `flake.nix`
- Create: `flake.lock`
- Create: `nix/local-environment.nix`
- Test: `test/local-environment.contracts.test.ts`

**Interfaces:**
- Produces: `.#devShells.x86_64-linux.default`, `.#ace-local-k3s-unit`, and `.#ace-local-docker-unit` (a Docker API readiness check, not a daemon).
- The development shell includes GNU Make, Git, Node/npm, Go versions used by the repository workflows, Python 3.13/3.14, uv, Rust tools, k3s, kubectl, shellcheck and the Docker CLI wrapper.
- Unit derivations point only to binaries from the locked Nix input; k3s data is rooted at `/var/lib/rancher/k3s`, and the Docker readiness unit checks the host's `/run/docker.sock` without creating Docker data.

- [x] Add the pinned Nixpkgs input and outputs for the development shell and both service units.
- [x] Generate systemd unit files from Nix expressions; include restart policy, explicit binary paths and persistent-data locations.
- [x] Add the Docker CLI wrapper. The first implementation used a private ACE daemon; the accepted design uses the existing system socket through non-interactive sudo, without changing host permissions.
- [x] Add contract assertions that flake outputs and unit definitions preserve the declared data roots, use Nix store paths and do not configure a public Docker TCP endpoint.
- [x] Run `nix flake check` and build both unit outputs; inspect their rendered contents and record actual tool versions against the CI pins. Nix 2.36.0 passed `flake check`; k3s and Docker unit outputs built. Tool versions are recorded in the design evidence; Nix Node is 22.23.5 while some workflows pin 22.23.4.
- [x] Commit the flake, lock file, Nix expressions and focused contract test.

### Task 2: Add pinned Nix bootstrap and safe local lifecycle targets

**Files:**
- Create: `scripts/bootstrap-local-nix.sh`
- Create: `scripts/local-environment.sh`
- Modify: `Makefile`
- Test: `test/local-environment.contracts.test.ts`

**Interfaces:**
- `bash scripts/bootstrap-local-nix.sh` installs the pinned multi-user Nix release only when Nix is missing; it checks systemd, privileges and installer integrity first.
- `make install-local` invokes `scripts/local-environment.sh install` from inside the flake development shell.
- `make uninstall-local` invokes `scripts/local-environment.sh uninstall` from inside the same shell.
- `scripts/local-environment.sh` accepts `install` and `uninstall`; production defaults stay on real systemd, root-owned ownership metadata and user configuration paths.
- Test-only path and command adapters run only as an unprivileged user against a temporary service root.

- [x] Test that bootstrap exits without invoking curl/download when a working Nix command is already on `PATH`.
- [x] Implement checksum verification and pinned multi-user installation; fail closed on missing systemd/privileges or a checksum mismatch.
- [x] Test unrelated unit/kubeconfig conflicts, coexistence with the system Docker service and default socket, tampered ownership metadata, missing GC roots, failed readiness and rollback using temporary paths and fake command adapters.
- [x] Implement install reconciliation: validate the exact reviewed flake output and ownership record; register root-owned GC roots before activation; create/update only owned unit links; start services; verify the local k3s node and selected Docker socket; and atomically write a mode-0600 kubeconfig only at its ACE-owned path. The Docker service definition is now being converted to a oneshot check of the existing system Docker API.
- [x] Preserve an existing healthy managed generation until the replacement passes readiness. On failure, restore its unit links and GC roots; if no managed generation existed, detach only resources created by this attempt. Preserve persistent data in either case.
- [x] Reject a changed k3s version against existing state unless a separately reviewed migration procedure is supplied; do not run the upstream uninstaller.
- [x] Implement uninstall reconciliation: stop/disable/remove only verified ACE links and then detach their owned GC roots and service ownership metadata; retain the data-version ownership record and leave k3s/Docker data roots, shared Nix, source tree, unrelated credentials and project dependencies untouched.
- [x] Add `.PHONY` Make targets and clear help text; do not make these targets rerun `npm ci`.
- [x] Run `bash -n` on lifecycle/bootstrap scripts and the WSL staging and temporary-root lifecycle harnesses; run the focused contract test and `git diff --check`.
- [x] Commit and publish the lifecycle slice after the Docker runtime decision and exact-head host acceptance; PR #407 host evidence is pinned to `0c69bc0b8b0b8470c665c3ffff6322c1819fadb1`.

### Task 3: Document clean Ubuntu/WSL setup and verify host idempotence

**Files:**
- Create: `docs/operations/local-ubuntu-nix.md`
- Modify: `docs/operations/testing-strategy.md`
- Modify: `docs/plans/2026-11-28-ubuntu-nix-local-environment-design.md`

- [x] Document prerequisites, pinned bootstrap, the `nix develop` command (including required experimental-feature flags if needed), one-time `make install`, local service install/uninstall, data-retention behavior and troubleshooting.
- [x] Link the runbook from the testing strategy and update the design status only with observed implementation and test evidence.
- [x] On Ubuntu 24.04 WSL, bootstrap twice; both invocations reported Nix 2.36.0 already available.
- [x] Review `flake.lock` SHA-256 `4ea288d6b370cb4546de2f60127bb07f2cc0f56279501babbffebc4b46692407` and rendered privileged unit definitions before applying them to the host.
- [x] Initial host run: both ACE services became active, the local k3s node reported Ready, the ACE Docker socket responded, GC roots existed, and the generated kubeconfig was mode 0600. The daemon also connected to the host's `/run/containerd/containerd.sock`; this evidence is for the superseded implementation.
- [x] Run `make uninstall-local` twice; ACE units, links, service ownership metadata, kubeconfigs and GC-root symlinks were removed while the data-version record, k3s/Docker data directories and shared Nix remained. The ACE GC-root directory remained empty.
- [x] Reinstall and verify that the k3s node returned Ready and prior state remained; then uninstall ACE services. The host's system Docker service and `math_service` remained active with the same container ID.
- [x] Repeat the host cycle after the Docker architecture change at exact PR head `0c69bc0b8b0b8470c665c3ffff6322c1819fadb1`: two installs, two uninstalls, reinstall, final uninstall; record node readiness, Docker container identity, daemon state and retained data in the design evidence.
- [x] Commit the runbook and retained evidence to the open PR; the PR remains ready for review with the host-evidence SHA recorded separately from later documentation commits.

### Task 4: Run the bounded ACE checks enabled by the local environment

**Files:**
- No ACE runtime changes are planned for this task.

- [x] Use the existing locked project dependencies; no `npm ci` was run during the local-environment iteration.
- [x] Run the bounded `npm run verify:pr`; typecheck, affected selection/contracts, lint and gateway-only audit passed, then `check:gateway-only` failed on matches in the two unchanged lockfiles. Later gates did not run. No full suite or provider E2E was run.
- [x] Repeat `npm run verify:pr` at exact implementation/head SHA `0c69bc0b8b0b8470c665c3ffff6322c1819fadb1`: typecheck, impact self-test, lint and gateway-only audit tests passed; affected-test selection reported no tests; the gate stopped at `check:gateway-only` on matches in unchanged `package-lock.json` and `typespec/package-lock.json`. Later gates did not run. Local readiness is not provider, agent or benchmark acceptance.

### Owner scope extension (2026-11-29): Graphiti storage and ACE/Bifrost k3s release

- [x] Pin Graphiti Core 0.31.2 and Harbor 0.24.0 in the locked Python environment; expose the Nix C++ runtime needed by Python extension wheels.
- [x] Configure the pinned upstream app-template for retained FalkorDB and ACE claims and deploy the pinned Bifrost chart with an ACE context RPC sidecar, loopback RPC, and local retained claims.
- [x] Keep Graphiti extraction/recall disabled and Harbor task containers on the existing Docker API.
- [x] Install the pinned Python provider environment; verify Graphiti Core/FalkorDB driver imports and Harbor CLI version.
- [x] Verify local Helm chart lint/render and the focused shell lifecycle/contract harness.
- [x] Build the pinned Bifrost UI and Go subscriber; compile the local server for Alpine/musl with upstream static-link flags and pass the pinned required-guard tests.
- [ ] Run the real install-twice, uninstall-twice, reinstall cycle and verify k3s readiness, FalkorDB/PVC readiness, and retained data. The current Ubuntu WSL has no Docker Engine or API socket, so this host acceptance remains NOT-RUN.

## Self-Review

- Spec coverage: Nix toolchain and service declarations are in Task 1; bootstrap, ownership and lifecycle are in Task 2; real WSL idempotence and operator instructions are in Task 3; subsequent ACE checks are explicitly separate in Task 4.
- Step scan: each implementation and verification step has a specific file set, command or observable result; no provider architecture change is included.
- Type consistency: no new TypeScript runtime interfaces are introduced; tests use the existing Node test runner and shell scripts remain orchestration only.
- Review Focus: all five failure classes are assigned to the temporary-root contract harness or real WSL integration checks.
- Proportion: the plan adds only the toolchain, lifecycle reconciler, focused contract tests and operator runbook required by the design.
