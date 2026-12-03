# Riftri portable copy-on-write worktree qualification

Status: owner-selected implementation candidate; actual Hermes CoW is BLOCKED by the pinned upstream configuration guard. No deployment or production claim.

## Scope and design

Riftri v0.7.1 replaces the unmerged Simgit candidate. The Nix flake now pins the exact upstream source and NAR hash (observed by Nix in job 144264764194) and exposes the patched source-build `ace-riftri` on x86_64/aarch64 Linux and macOS. Linux devShell includes the patched tool; the unmodified release is separately exposed as `ace-riftri-upstream` for negative controls. Existing Linux service declarations and the ACE/CBM routing contract are unchanged. macOS package availability is not a macOS Kubernetes deployment claim. Release SHA-256 values are pinned; upstream release signature verification is not claimed.

The [upstream agent integration](https://github.com/assistant-ui/riftri/blob/v0.7.1/docs/agent-integration.md) supplies per-process Git interception, explicit allocation/removal and journaled recovery. Git and Hermes remain the branch and agent lifecycle authorities. Do not write an alternative manager. Backend selection is native APFS cloning, Linux reflink, or Kernel OverlayFS. Neither a shared mutable checkout nor a shared CBM index is introduced.

For a qualified, trusted operator task repository, select explicit Riftri allocation. Task cleanup discovers storage ownership with the pinned upstream `worktree owner` API; it works outside the process that created the worktree and never substitutes bare Git for a known managed view.

```sh
nix shell .#ace-riftri
# In an isolated test repository, not a live agent checkout:
riftri doctor --destination ../ace-task --json
ACE_TASK_WORKTREE_BACKEND=riftri npm run worktree:start -- --task-id example --path ../ace-task
npm run worktree:cleanup -- --task-id example
```

Cleanup still requires the existing exact merged PR and clean tree checks. A recorded owner that disappears or changes is a blocker; the branch is preserved. Unmanaged worktrees retain Git cleanup. Do not remove a managed mount with bare Git. No automatic enablement, global shell changes, force deletion, helper installation or GC is added.

## Blocking compatibility finding (Hermes v0.22.3)

Hermes [noninteractive_repo_git_env](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/hermes_cli/_subprocess_compat.py#L512-L604) injects protective local configuration: disables hooks, fsmonitor, external diff, and discovered clean/smudge/process filters. [Riftri's v0.7.1 test](https://github.com/assistant-ui/riftri/blob/v0.7.1/crates/riftri-cli/tests/git_environment.rs#L338-L376) explicitly refuses injected local config, including core.hooksPath. An unconditional `riftri exec -- hermes` is therefore unsafe as a deployment instruction: its optimized creation fails and Hermes may downgrade to shared cwd; ACE must continue denying unbound child calls.

Do not unset GIT_CONFIG_COUNT, remove Hermes protections, turn off the Riftri guard or pass through an unreported ordinary Git allocation. Upstream compatibility must safely preserve the exact effective hardened configuration through base checkout, Git hooks, filter validation, removal and archive recovery. Require positive and negative regression tests (including malicious hooks and filters), nested creation, dirty archive/restore and cleanup. The probe imports the actual pinned Hermes hardening helper and process supervisor with the lock-pinned psutil dependency. It first proves the native Git control with an active malicious hook and filter, then characterizes Riftri's refusal; success of that negative test is NOT successful Hermes CoW.

## Exact ACE repository readiness gate

The actual repository has a Gitlink at `infra/upstream/bifrost` (see `.gitmodules`). Riftri v0.7.1's documented checkout policy refuses submodules and non-deterministic attributes. Passing a small supported fixture does not establish support for this tree. The source-build jobs also clone the exact ACE source commit and attempts a real allocation through the ACE task lifecycle using the pinned provider. Riftri owns creation of missing parent directories, so a provider compatibility refusal cannot leave a parent directory created by ACE. The gate checks the original Git registration and local refs are unchanged on refusal. The unmodified upstream control must reproduce the exact known gitlink refusal without mutation; that control is not production acceptance. The patched candidate must positively allocate and clean up the exact checkout, including on ext4. Any candidate refusal is a blocking failure. Do not remove the Bifröst submodule or weaken checkout policy merely to make this gate green. Upstream support for this checkout, including its attributes, is required before actual task activation in ACE.

## Qualification

The matrix exercises real Btrfs, ext4 with caller-visible kernel OverlayFS inside a disposable namespace, and macOS APFS; it checks actual backend identity, nested linked worktrees, private writes, dirty retention, existing PR-aware task lifecycle and the hardened Hermes refusal. The namespace test is not a production host mount test. The disposable Ubuntu runner temporarily relaxes its AppArmor user namespace restriction, restoring it at exit; no such change is proposed for the operator host. All checks must run before claims are made.

For ext4 host rollout, retain the existing unprivileged read-only ACE runtime. Qualify mount visibility and recursive read-only protection in the real k3s namespace, including newly mounted children, unmount and reboot recovery. Decide separately whether the upstream narrow setuid mount helper is necessary; do not install it or grant privileged ACE automatically.

The pnpm qualification remains independent. Current npm and native Hermes defaults remain authoritative. No agent currently running is restarted or migrated by this PR.

## Source compatibility candidate (not promoted)

The release binary remains pinned as an upstream control. The Linux candidate matrix uses the actual Nix-built executable; the macOS matrix builds the same pinned source and patches with Cargo. macOS/ARM Nix build qualification remains separate. No runtime Hermes patch activation is implied. The separate source-build candidate uses Riftri commit `e9530ec24dbc513d6c617af4935a6f8195d98213` and Hermes commit `5b147ab036d6d19131bff8d20701b5001eab844a`, both MIT licensed (notices retained alongside the patches). Riftri admits only exact noninteractive protective values, not arbitrary local configuration; Hermes replays user-configured safe.directory values, so the candidate accepts the empty reset and literal absolute paths only; wildcard, control characters, and parent traversal remain refused. This preserves explicit operator trust declarations without admitting a global trust expansion. Nonrecursive, full gitlink checkouts are a candidate extension of its existing Git checkout-index materializer, not a submodule manager. Recursive/sparse submodule materialization remains blocked. Existing checked-out-submodule removal protection is untouched.

For nested ext4 delegation the candidate changes only placement in the native Hermes allocator: with `HERMES_SUBAGENT_FLAT_WORKTREES=1`, all child checkout paths lie in the primary registered checkout's .worktrees directory, while the child is still created from the caller's HEAD. This avoids stacking OverlayFS destinations on an OverlayFS parent. The existing ACE selector already accepts each flat registered leaf; exact child binding is tracked independently in PR #433. The native allocator, archive and cleanup code remain the owners. This is a material placement decision proposed for qualification, not an accepted production deployment. No global shim, setuid helper or ACE privileged mount is installed.

The new source-build CI exercises actual pinned Hermes native allocation with parallel siblings, nested child from modified parent HEAD, real gitlinks, backend identity and protected malicious hook/filter refusal. Native Hermes deliberately refuses archives containing any gitlink; the candidate preserves dirty/committed gitlink worktrees and tests that retention, rather than weakening the native archive safeguard. Native archive/restore is exercised separately on a non-gitlink fixture; restored trees are not claimed to be CoW until proven. It also exercises the exact ACE tree on native reflink/APFS. Source candidate failures are real blockers. The original unmodified release matrix is an explicitly named regression control: it asserts exact known refusals and absence of mutation rather than demanding behavior the release does not provide. It does not use continue-on-error and cannot replace the positive source-build candidate gate. k3s visibility and production profile activation remain separate gates. See #432.

## Archive recovery compatibility

Hermes restores an archive into a new empty registered checkout using `git worktree add --no-checkout`. Riftri v0.7.1 explicitly does not support optimizing that operation. The candidate invokes the documented `RIFTRI_BYPASS=1` on that single native allocation only, not for cleanup, not as a retry, and not for ordinary subagent allocation. Recovered archive checkouts are explicitly ordinary Git, not CoW. Regression verifies the restored index, working bytes, deleted and untracked files, absence of Riftri ownership, and that subsequent allocations remain CoW. The original gitlink retention policy remains in effect; recursive submodule archive is not implemented. The upstream checkout-compatibility negative test now configures recursive submodule checkout, while the positive native fixture verifies ordinary uninitialized gitlinks.
