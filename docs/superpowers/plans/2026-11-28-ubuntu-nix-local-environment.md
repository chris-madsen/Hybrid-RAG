# Ubuntu Nix Local Environment Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Provide a pinned Nix development environment and idempotent local k3s/Docker service lifecycle on Ubuntu/WSL while preserving persistent cluster data.

**Architecture:** A committed flake and lock file declare the Linux toolchain and generate immutable systemd units. A pinned Nix bootstrap and a small host reconciler apply only those declared units; `make install-local` and `make uninstall-local` are the entry points. A root-managed Docker daemon uses a Nix-provided CLI wrapper with `sudo` for its private socket, without adding the user to the `docker` group.

**Tech Stack:** Nix flakes, Ubuntu/WSL systemd, Bash, GNU Make, Node.js test runner, k3s, kubectl, Docker Engine.

**Spec:** `docs/plans/2026-11-28-ubuntu-nix-local-environment-design.md`

## Global Constraints

- `flake.nix`, `flake.lock` and Nix-generated systemd units are the source of truth for tool versions and service definitions.
- Pin and verify the Nix bootstrap release; do not download a moving `latest` installer.
- Keep Ubuntu as the host OS; do not introduce NixOS, Home Manager or mutable Nix profiles.
- Match the repository CI toolchain pins where available and report any package-version differences.
- `make install-local` manages only ACE local services and the ACE kubeconfig; project npm dependencies remain under `make install`.
- `make uninstall-local` removes only ACE-owned service links and generated user configuration; preserve `/var/lib/rancher/k3s`, Docker data, the shared Nix installation/store, source files and `node_modules`.
- Keep root-owned ownership metadata for active unit generations, exact unit targets, Nix GC roots and the ACE kubeconfig identity; validate it before privileged mutations.
- Root each active service closure in Nix GC roots before activation; retain an old managed closure until a replacement is healthy. Never make an arbitrary store path a root-owned service based on its name alone.
- Require explicit selection of any existing Docker Unix socket used for acceptance. Do not adopt remote Docker contexts, add the user to the root-equivalent `docker` group, change socket permissions, expose unauthenticated TCP listeners, install floating packages with apt, or authorize provider egress.
- Define fail-closed rollback for partial install/readiness errors. Do not silently upgrade k3s against existing cluster data; a k3s version change requires a separately reviewed migration.
- Run host mutations only after preflight and ownership checks; never overwrite an unrelated Docker endpoint or systemd unit.

## Review Focus

- A pre-existing unrelated service link or unit file must cause a safe failure before service changes; cover a foreign symlink and a regular file in the lifecycle harness.
- An existing Docker endpoint must not be adopted without explicit operator selection; cover both the unselected conflict and selected local Unix socket branch.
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
- Produces: `.#devShells.x86_64-linux.default`, `.#ace-local-k3s-unit`, and `.#ace-local-docker-unit`.
- The development shell includes GNU Make, Git, Node/npm, Go versions used by the repository workflows, Python 3.13/3.14, uv, Rust tools, k3s, kubectl, shellcheck and the Docker CLI wrapper.
- Unit derivations point only to binaries from the locked Nix input; k3s data is rooted at `/var/lib/rancher/k3s`, Docker data at `/var/lib/docker`, and the ACE-managed root Docker daemon uses a dedicated Unix socket.

- [x] Add the pinned Nixpkgs input and outputs for the development shell and both service units.
- [x] Generate systemd unit files from Nix expressions; include restart policy, explicit binary paths and persistent-data locations.
- [x] Add the Docker CLI wrapper. It uses an existing endpoint only when the operator explicitly selects a local Unix socket; for the dedicated ACE-managed socket it invokes `sudo` without changing socket permissions or group membership.
- [x] Add contract assertions that flake outputs and unit definitions preserve the declared data roots, use Nix store paths and do not configure a public Docker TCP endpoint.
- [ ] Run `nix flake check` and build both unit outputs; inspect their rendered contents and record actual tool versions against the CI pins.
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
- [x] Test unrelated unit/kubeconfig conflicts, unselected Docker endpoints, tampered ownership metadata, missing GC roots, failed readiness and rollback using temporary paths and fake command adapters.
- [x] Implement install reconciliation: validate the exact reviewed flake output and ownership record; register root-owned GC roots before activation; create/update only owned unit links; start services; verify the local k3s node and selected Docker socket; and atomically write a mode-0600 kubeconfig only at its ACE-owned path.
- [x] Preserve an existing healthy managed generation until the replacement passes readiness. On failure, restore its unit links and GC roots; if no managed generation existed, detach only resources created by this attempt. Preserve persistent data in either case.
- [x] Reject a changed k3s version against existing state unless a separately reviewed migration procedure is supplied; do not run the upstream uninstaller.
- [x] Implement uninstall reconciliation: stop/disable/remove only verified ACE links and then detach their owned GC roots and service ownership metadata; retain the data-version ownership record and leave k3s/Docker data roots, shared Nix, source tree, unrelated credentials and project dependencies untouched.
- [x] Add `.PHONY` Make targets and clear help text; do not make these targets rerun `npm ci`.
- [x] Run `bash -n` on both scripts, the focused contract test, and `git diff --check`; commit the tested lifecycle slice.

### Task 3: Document clean Ubuntu/WSL setup and verify host idempotence

**Files:**
- Create: `docs/operations/local-ubuntu-nix.md`
- Modify: `docs/operations/testing-strategy.md`
- Modify: `docs/plans/2026-11-28-ubuntu-nix-local-environment-design.md`

- [x] Document prerequisites, pinned bootstrap, the `nix develop` command (including required experimental-feature flags if needed), one-time `make install`, local service install/uninstall, data-retention behavior and troubleshooting.
- [x] Link the runbook from the testing strategy and update the design status only with observed implementation and test evidence.
- [ ] On Ubuntu/WSL, bootstrap twice and record the no-op second run and Nix version.
- [ ] Review the exact flake lock and rendered privileged unit definitions before applying them to the host.
- [ ] Run `make install-local` twice; verify owned unit targets converge, the ACE-owned k3s node reports Ready, the explicitly selected local Docker socket responds, closures remain GC-rooted, and the kubeconfig is mode 0600.
- [ ] Run `make uninstall-local` twice; verify ACE-managed services, unit links, service ownership metadata, kubeconfigs and GC roots are absent while the data-version ownership record, k3s/Docker data directories and shared Nix remain present.
- [ ] Reinstall and verify the k3s state is reused; record exact branch head, commands, results and limitations without claiming provider or agent acceptance.
- [ ] Commit the runbook and retained evidence, then update the open PR with the tested head.

### Task 4: Run the bounded ACE checks enabled by the local environment

**Files:**
- No ACE runtime changes are planned for this task.

- [ ] Install locked project dependencies once with `make install` inside the Nix shell.
- [ ] Run only the checks identified by the current ACE local acceptance plan and the repository's bounded PR policy; do not silently escalate to `npm test`, `verify:full` or provider E2E.
- [ ] Report every run, failure, skipped gate and source SHA. Local toolchain/service readiness is not evidence of real-provider, real-agent or benchmark acceptance.

## Self-Review

- Spec coverage: Nix toolchain and service declarations are in Task 1; bootstrap, ownership and lifecycle are in Task 2; real WSL idempotence and operator instructions are in Task 3; subsequent ACE checks are explicitly separate in Task 4.
- Step scan: each implementation and verification step has a specific file set, command or observable result; no provider architecture change is included.
- Type consistency: no new TypeScript runtime interfaces are introduced; tests use the existing Node test runner and shell scripts remain orchestration only.
- Review Focus: all five failure classes are assigned to the temporary-root contract harness or real WSL integration checks.
- Proportion: the plan adds only the toolchain, lifecycle reconciler, focused contract tests and operator runbook required by the design.
