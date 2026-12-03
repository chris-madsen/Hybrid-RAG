import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { resolveHermesWorktree, verifyHermesRoot } from '../src/adapters/hermes-worktree-binding.js';

test('Hermes workspace selection requires a registered canonical linked Git worktree', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'ace-hermes-worktree-')));
  const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { stdio: 'ignore' });
  try {
    git('init', '-q');
    await writeFile(join(root, 'code.ts'), 'export const original = true;\n');
    git('add', '.');
    git('-c', 'user.name=ACE', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'initial');
    verifyHermesRoot(root, root);
    await mkdir(join(root, '.worktrees'));
    const child = join(root, '.worktrees', 'subagent-one');
    const id = 'hermes-worktree:.worktrees/subagent-one';
    git('worktree', 'add', '-q', '--detach', child, 'HEAD');
    const first = resolveHermesWorktree(root, id);
    assert.ok(first);
    assert.equal(first.root, child);
    assert.throws(() => verifyHermesRoot(root, child));
    await symlink(child, join(root, '.worktrees', 'subagent-alias'), 'dir');
    assert.equal(resolveHermesWorktree(root, 'hermes-worktree:.worktrees/subagent-alias'), undefined);
    assert.equal(resolveHermesWorktree(root, 'hermes-worktree:../outside'), undefined);
    assert.equal(resolveHermesWorktree(root, 'hermes-worktree:.worktrees/subagent-missing'), undefined);
    git('worktree', 'remove', '--force', child);
    assert.equal(resolveHermesWorktree(root, id), undefined);
    git('worktree', 'add', '-q', '--detach', child, 'HEAD');
    assert.notEqual(resolveHermesWorktree(root, id)?.identity, first.identity);
  } finally { await rm(root, { recursive: true, force: true }); }
});
