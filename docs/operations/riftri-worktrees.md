# Riftri portable copy-on-write worktree qualification

Status: owner-selected implementation candidate; actual Hermes CoW is BLOCKED by the pinned upstream configuration guard. No deployment or production claim.

## Scope and design

Riftri v0.7.1 replaces the unmerged Simgit candidate. The existing Nix pin exposes `ace-riftri` on x86_64/aarch64 Linux and macOS. Linux devShell includes the tool. Existing Linux service declarations and the ACE/CBM routing contract are unchanged. macOS package availability is not a macOS Kubernetes deployment claim. Release SHA-256 values are pinned; upstream release signature verification is not claimed.

The [upstream agent integration](https://github.com/assistant-ui/riftri/blob/v0.7.1/docs/agent-integration.md) supplies per-process Git interception, explicit allocation/removal and journaled recovery. Git and Hermes remain the branch and agent lifecycle authorities. Do not write an alternative manager. Backend selection is native APFS cloning, Linux reflink, or Kernel OverlayFS. Neither a shared mutable checkout nor a shared CBM index is introduced.

For a qualified operator task repository, the existing task lifecycle can be used inside Riftri's process-scoped shim:

```sh
nix build .#ace-riftri
# In an isolated test repository, not a live agent checkout:
riftri doctor --destination ../ace-task --json
riftri enable
riftri exec -- npm run worktree:start -- --task-id example --path ../ace-task
riftri exec -- npm run worktree:cleanup -- --task-id example
```

Cleanup still requires the existing exact merged PR and clean tree checks. Use the same scoped shim for managed worktree removal; do not remove a managed mount with bare Git. No automatic enablement, global shell changes, force deletion, helper installation or GC is added.

## Blocking compatibility finding (Hermes v0.22.3)

Hermes [noninteractive_repo_git_env](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/hermes_cli/_subprocess_compat.py#L512-L604) injects protective local configuration: disables hooks, fsmonitor, external diff, and discovered clean/smudge/process filters. [Riftri's v0.7.1 test](https://github.com/assistant-ui/riftri/blob/v0.7.1/crates/riftri-cli/tests/git_environment.rs#L338-L376) explicitly refuses injected local config, including core.hooksPath. An unconditional `riftri exec -- hermes` is therefore unsafe as a deployment instruction: its optimized creation fails and Hermes may downgrade to shared cwd; ACE must continue denying unbound child calls.

Do not unset GIT_CONFIG_COUNT, remove Hermes protections, turn off the Riftri guard or pass through an unreported ordinary Git allocation. Upstream compatibility must safely preserve the exact effective hardened configuration through base checkout, Git hooks, filter validation, removal and archive recovery. Require positive and negative regression tests (including malicious hooks and filters), nested creation, dirty archive/restore and cleanup. The probe in this PR imports the actual pinned Hermes hardening helper and characterizes the refusal; success of that negative test is NOT successful Hermes CoW.

## Qualification

The matrix exercises real Btrfs, ext4 with caller-visible kernel OverlayFS inside a disposable namespace, and macOS APFS; it checks actual backend identity, nested linked worktrees, private writes, dirty retention, existing PR-aware task lifecycle and the hardened Hermes refusal. The namespace test is not a production host mount test. All checks must run before claims are made.

For ext4 host rollout, retain the existing unprivileged read-only ACE runtime. Qualify mount visibility and recursive read-only protection in the real k3s namespace, including newly mounted children, unmount and reboot recovery. Decide separately whether the upstream narrow setuid mount helper is necessary; do not install it or grant privileged ACE automatically.

The pnpm qualification remains independent. Current npm and native Hermes defaults remain authoritative. No agent currently running is restarted or migrated by this PR.
