# Simgit task worktree qualification

Status: implementation candidate; actual filesystem and Hermes/CBM acceptance are not certified.

The owner selected Simgit for physical source deduplication. Use the pinned upstream [v0.5.0 allocator contract](https://github.com/abendrothj/simgit/blob/v0.5.0/docs/agent-integration.md), not a new filesystem manager. Its release archive digest is pinned in the Nix toolchain. The canonical executable is simgit; do not shadow the Linux sg command.

## Task worktrees

In a Nix development shell:

```sh
nix develop
simgit doctor --json
ACE_TASK_WORKTREE_BACKEND=simgit-reflink npm run worktree:start -- --task-id example --path ../example
```

The existing PR-aware lifecycle still owns task IDs, branch selection, registry, exact merged-PR HEAD verification and guarded local ref deletion. Simgit owns physical allocation and removal; its cleanup token is retained. The candidate requires a real reflink backend and an outside-source path. Unsupported modes fail closed; existing ordinary Git worktrees and the default Git backend are unchanged. No global GC, discard-dirty, remote branch deletion or forced cleanup is added.

## Separate Hermes integration boundary

Pinned Hermes v0.22.3 creates nested .worktrees/subagent-* through native Git and archives/removes them itself. Simgit upstream requires the harness to allocate outside the source checkout and carry its cleanup token; the present ACE selector and read-only hostPath admit only the nested registered Hermes worktrees. Replacing the Git executable or silently putting Simgit mounts inside the checkout would violate those contracts. A future Hermes allocator integration must change creation and cleanup together and preserve canonical Git identity, per-agent context, and read-only CBM visibility. Do not enable FUSE or host mount propagation until real k3s containment, restart, nested delegation and dirty retention are verified. No changes to the runtime gateway or CBM scope are made in this candidate.

## Acceptance

Run the real reflink qualification script on a disposable Btrfs/XFS directory in the same filesystem as the intended worktrees. Verify the upstream reported mode, independent writes, clean status, branch identity, dirty cleanup refusal and safe cleanup. The local operator deployment and native Hermes integration remain NOT_RUN.
