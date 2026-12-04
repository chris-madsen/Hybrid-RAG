import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Effect } from 'effect';
import { ok } from '../src/domain/result.js';
import { type RepoPath } from '../src/domain/workspace.js';
import {
  observeWorkspaceManifest,
} from '../src/application/workspace-sync.js';
import { workspaceManifestFromFiles, workspaceManifestFromSnapshot } from '../src/domain/workspace-manifest.js';
import { makeNodeWorkspacePort } from '../src/adapters/node-workspace-port.js';
import type { WorkspaceFilePort } from '../src/application/ports.js';

const path = (value: string): RepoPath => value as RepoPath;
const digest = (value: string): string => value.repeat(64);

test('changed-path observation exact-reads only affected files and does not rebuild an unchanged dirty file', async () => {
  const source = Buffer.from('export const value = 2;\n');
  const sourceDigest = digest('b') as never;
  const current = workspaceManifestFromFiles({
    headRevision: 'a'.repeat(40),
    scopeFingerprint: 'scope-v1',
    files: [{
      repoPath: path('src/one.ts'),
      sourceDigest,
      sizeBytes: source.byteLength,
      mtimeMs: 10,
      state: 'tracked',
    }],
  });
  let reads = 0;
  const files: WorkspaceFilePort = {
    canonicalizeRoot: () => { throw new Error('not used'); },
    snapshot: () => { throw new Error('changed-path observation must not snapshot the repository'); },
    observeChanges: (_root, previous) => {
      assert.equal(typeof previous === 'string' ? previous : previous?.headRevision, current.headRevision);
      return Effect.succeed(ok({
        headRevision: current.headRevision,
        changedPaths: [path('src/one.ts')],
        addedPaths: [],
        deletedPaths: [],
        renamed: [],
        stagedPaths: [path('src/one.ts')],
        unstagedPaths: [],
        untrackedPaths: [],
        branch: 'main',
      }));
    },
    readExact: (_root, repoPath) => {
      reads += 1;
      assert.equal(repoPath, path('src/one.ts'));
      return Effect.succeed(ok({
        bytes: source,
        digest: sourceDigest,
        sizeBytes: source.byteLength,
        mtimeMs: 20,
      }));
    },
  };

  const observed = await Effect.runPromise(observeWorkspaceManifest(files, '/repo', current));
  assert.equal(observed._tag, 'Ok');
  if (observed._tag === 'Ok') {
    assert.equal(observed.value.changed, false);
    assert.deepEqual(observed.value.delta?.changed, []);
    assert.deepEqual(observed.value.workingContext?.stagedPaths, [path('src/one.ts')]);
    assert.equal(observed.value.workingContext?.branch, 'main');
    assert.equal(observed.value.manifest?.files.find((file) => file.repoPath === path('src/one.ts'))?.mtimeMs, 20);
  }
  assert.equal(reads, 1);
});


test('retrieval-scoped observation ignores out-of-scope and sensitive path changes without reading them', async () => {
  const current = workspaceManifestFromFiles({
    headRevision: 'a'.repeat(40),
    scopeFingerprint: 'scope-v1',
    files: [
      { repoPath: path('src/one.ts'), sourceDigest: digest('a') as never, sizeBytes: 1, state: 'tracked' },
      { repoPath: path('README.md'), sourceDigest: digest('b') as never, sizeBytes: 1, state: 'tracked' },
      { repoPath: path('.env'), sourceDigest: digest('c') as never, sizeBytes: 1, state: 'untracked' },
    ],
  });
  let reads = 0;
  const files: WorkspaceFilePort = {
    canonicalizeRoot: () => { throw new Error('not used'); },
    snapshot: () => { throw new Error('scoped observation must not snapshot'); },
    observeChanges: () => Effect.succeed(ok({
      headRevision: current.headRevision,
      changedPaths: [path('.env')],
      addedPaths: [],
      deletedPaths: [path('README.md')],
      renamed: [],
      untrackedPaths: [path('.env')],
    })),
    readExact: () => {
      reads += 1;
      throw new Error('out-of-scope or sensitive paths must not be exact-read');
    },
  };
  const observed = await Effect.runPromise(observeWorkspaceManifest(
    files,
    '/repo',
    current,
    (repoPath) => repoPath.endsWith('.ts'),
  ));
  assert.equal(observed._tag, 'Ok');
  if (observed._tag === 'Ok') assert.equal(observed.value.changed, false);
  assert.equal(reads, 0);
});


test('Workspace manifest observes digest-only non-Git changes through the real file port before claiming no change', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ace-sync-nongit-digest-'));
  try {
    await mkdir(join(root, 'src'));
    const source = join(root, 'src', 'one.ts');
    await writeFile(source, 'export const value = 1;\n');
    const stableTime = new Date('2024-05-01T00:00:00.000Z');
    await utimes(source, stableTime, stableTime);
    const files = makeNodeWorkspacePort({ allowedRoots: [root] });
    const initial = await Effect.runPromise(files.snapshot(root, 1));
    assert.equal(initial._tag, 'Ok');
    if (initial._tag === 'Err') return;
    assert.equal(initial.value.headRevision, 'unavailable');
    const current = workspaceManifestFromSnapshot(initial.value, 'scope-src-only');
    const includePath = (repoPath: RepoPath) => String(repoPath).startsWith('src/');
    const fresh = await Effect.runPromise(observeWorkspaceManifest(files, root, current, includePath));
    assert.equal(fresh._tag, 'Ok');
    if (fresh._tag === 'Ok') assert.equal(fresh.value.changed, false);

    await writeFile(source, 'export const value = 2;\n');
    await utimes(source, stableTime, stableTime);
    assert.equal((await stat(source)).mtimeMs, current.files[0]?.mtimeMs);
    const changed = await Effect.runPromise(observeWorkspaceManifest(files, root, current, includePath));
    assert.equal(changed._tag, 'Ok');
    if (changed._tag === 'Err') return;
    assert.equal(changed.value.changed, true);
    assert.deepEqual(changed.value.delta?.changed, [path('src/one.ts')]);
    assert.ok(changed.value.manifest);
    assert.notEqual(changed.value.manifest.files[0]?.sourceDigest, current.files[0]?.sourceDigest);
    const verified = await Effect.runPromise(observeWorkspaceManifest(files, root, changed.value.manifest, includePath));
    assert.equal(verified._tag, 'Ok');
    if (verified._tag === 'Ok') assert.equal(verified.value.changed, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
