import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, mkdtemp, mkdir, readdir, rename, rm, stat, unlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import { Effect } from 'effect';
import { makeHostWorkspacePort } from '../src/adapters/host-worktree-helper.js';
import { makeNodeWorkspacePort } from '../src/adapters/node-workspace-port.js';
import { observeWorkspaceManifest } from '../src/application/workspace-sync.js';
import { workspaceManifestFromSnapshot } from '../src/domain/workspace-manifest.js';
import type { HostHelperTransport, HostWorktreeValue } from '../src/adapters/host-worktree-helper.js';
import { ok } from '../src/domain/result.js';
import { makeWorkspaceId, type RepoPath } from '../src/domain/workspace.js';

const execFileAsync = promisify(execFile);
const git = (cwd: string, args: readonly string[]) => execFileAsync('git', [...args], { cwd, encoding: 'utf8' });
const path = (value: string): RepoPath => value as RepoPath;

const createGitWorkspace = async (): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), 'ace-workspace-observation-'));
  await git(root, ['init', '-q']);
  await git(root, ['config', 'user.email', 'ace-tests@example.invalid']);
  await git(root, ['config', 'user.name', 'ACE Tests']);
  await mkdir(join(root, 'src'));
  await writeFile(join(root, 'src/changed.ts'), 'export const changed = false;\n');
  await writeFile(join(root, 'src/renamed.ts'), 'export const renamed = true;\n');
  await writeFile(join(root, 'src/deleted.ts'), 'export const deleted = true;\n');
  await git(root, ['add', '.']);
  await git(root, ['commit', '-qm', 'fixture']);
  return root;
};

test('NodeWorkspacePort excludes ephemeral cache directories from source snapshots', async () => {
  const root = await createGitWorkspace();
  try {
    const cache = join(root, '.cache', 'ace-live-probe');
    await mkdir(cache, { recursive: true });
    await writeFile(join(cache, 'run-live-probe-fixed.mjs'), Buffer.from([0xff, 0x00, 0x2f]));

    // A persisted snapshot from before the exclusion can contain a committed
    // cache member. A later Git diff can also report new untracked/staged cache
    // paths even though the full filesystem walk intentionally omits them.
    const oldPath = path('.cache/old.ts');
    await writeFile(join(root, oldPath), 'export const oldCache = true;\n');
    await git(root, ['add', oldPath]);
    await git(root, ['commit', '-qm', 'previously admitted cache file']);
    const oldPort = makeNodeWorkspacePort({ allowedRoots: [root], excludedDirectories: ['.git'] });
    const old = await Effect.runPromise(oldPort.snapshot(root, 1));
    assert.equal(old._tag, 'Ok');
    const prior = workspaceManifestFromSnapshot(old.value, 'cache-scope');
    assert.ok(prior.files.some((file) => file.repoPath === oldPath));

    const stagedPath = path('.cache/staged.ts');
    await writeFile(join(root, stagedPath), 'export const stagedCache = true;\n');
    await git(root, ['add', stagedPath]);
    const newPath = path('.cache/untracked.ts');
    await writeFile(join(root, newPath), 'export const untrackedCache = true;\n');
    await writeFile(join(root, 'src/changed.ts'), 'export const changed = true;\n');

    const port = makeNodeWorkspacePort({ allowedRoots: [root] });
    const snapshot = await Effect.runPromise(port.snapshot(root, 2));
    assert.equal(snapshot._tag, 'Ok');
    assert.equal(snapshot.value.files.some((file) => file.repoPath.startsWith('.cache/')), false);
    assert.ok(snapshot.value.files.some((file) => file.repoPath === 'src/changed.ts'));
    assert.equal(snapshot.value.stagedPaths?.some((file) => file.startsWith('.cache/')), false);
    assert.equal(snapshot.value.untrackedPaths?.some((file) => file.startsWith('.cache/')), false);
    const incremental = await Effect.runPromise(observeWorkspaceManifest(port, root, prior,
      () => true, new Set([oldPath, stagedPath, newPath])));
    assert.equal(incremental._tag, 'Ok');
    assert.ok(incremental.value.delta?.deleted.includes(oldPath));
    assert.equal(incremental.value.manifest?.files.some((file) => file.repoPath.startsWith('.cache/')), false);
    assert.equal(incremental.value.manifest?.contentIdentity,
      workspaceManifestFromSnapshot(snapshot.value, 'cache-scope').contentIdentity);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('NodeWorkspacePort keeps Git submodule contents outside the parent workspace snapshot', async () => {
  const root = await createGitWorkspace();
  try {
    const submodulePath = 'infra/upstream/bifrost';
    const submoduleRoot = join(root, submodulePath);
    await mkdir(join(submoduleRoot, 'src'), { recursive: true });
    await git(submoduleRoot, ['init', '-q']);
    await git(submoduleRoot, ['config', 'user.email', 'ace-submodule@example.invalid']);
    await git(submoduleRoot, ['config', 'user.name', 'ACE Submodule']);
    await writeFile(join(submoduleRoot, 'src', 'upstream.ts'), 'export const upstream = true;\n');
    await git(submoduleRoot, ['add', '.']);
    await git(submoduleRoot, ['commit', '-qm', 'submodule fixture']);
    const submoduleHead = (await git(submoduleRoot, ['rev-parse', 'HEAD'])).stdout.trim();

    await writeFile(join(root, '.gitmodules'),
      `[submodule "bifrost"]\n\tpath = ${submodulePath}\n\turl = https://example.invalid/bifrost.git\n`);
    await git(root, ['add', '.gitmodules']);
    await git(root, ['update-index', '--add', '--cacheinfo', `160000,${submoduleHead},${submodulePath}`]);
    await git(root, ['commit', '-qm', 'pin submodule fixture']);
    await writeFile(join(root, 'src', 'untracked.ts'), 'export const untracked = true;\n');

    const port = makeNodeWorkspacePort({ allowedRoots: [root] });
    const detachedGitRoot = await mkdtemp(join(tmpdir(), 'ace-submodule-git-'));
    const detachedGitDir = join(detachedGitRoot, 'bifrost-admin');
    await rename(join(submoduleRoot, '.git'), detachedGitDir);
    const submoduleGitFile = join(submoduleRoot, '.git');
    await writeFile(submoduleGitFile, 'gitdir: /tmp/ace-missing-bifrost-gitdir\n');
    try {
      const isolatedSnapshot = await Effect.runPromise(port.snapshot(root, 2));
      assert.equal(isolatedSnapshot._tag, 'Ok',
        isolatedSnapshot._tag === 'Err' ? isolatedSnapshot.error.message : 'expected Gitlink metadata to remain opaque');
      if (isolatedSnapshot._tag === 'Ok') {
        const isolatedChanges = await Effect.runPromise(port.observeChanges(root, isolatedSnapshot.value.headRevision));
        assert.equal(isolatedChanges._tag, 'Ok',
          isolatedChanges._tag === 'Err' ? isolatedChanges.error.message : 'expected Git changes to ignore submodule internals');
      }
    } finally {
      await rm(submoduleGitFile, { force: true });
      await rename(detachedGitDir, submoduleGitFile);
      await rm(detachedGitRoot, { recursive: true, force: true });
    }
    const snapshot = await Effect.runPromise(port.snapshot(root, 2));
    assert.equal(snapshot._tag, 'Ok');
    if (snapshot._tag === 'Err') return;

    assert.equal(snapshot.value.files.some((file) => file.repoPath.startsWith(`${submodulePath}/`)), false);
    assert.equal(snapshot.value.files.find((file) => file.repoPath === 'src/untracked.ts')?.state, 'untracked');

    const nestedFile = join(submoduleRoot, 'src', 'upstream.ts');
    await writeFile(nestedFile, 'export const upstream = false;\n');
    await git(submoduleRoot, ['add', '.']);
    await git(submoduleRoot, ['commit', '-qm', 'advance submodule']);
    const changes = await Effect.runPromise(port.observeChanges(root, snapshot.value.headRevision));
    assert.equal(changes._tag, 'Ok');
    if (changes._tag === 'Err') return;
    const changedPaths = [
      ...changes.value.changedPaths,
      ...changes.value.addedPaths,
      ...changes.value.deletedPaths,
      ...changes.value.renamed.flatMap(({ from, to }) => [from, to]),
      ...(changes.value.untrackedPaths ?? []),
      ...(changes.value.stagedPaths ?? []),
      ...(changes.value.unstagedPaths ?? []),
    ];
    assert.equal(changedPaths.some((repoPath) =>
      repoPath === submodulePath || repoPath.startsWith(`${submodulePath}/`)), false);
    assert.ok(changes.value.untrackedPaths?.includes(path('src/untracked.ts')));

    await git(root, ['update-index', '--force-remove', submodulePath]);
    const stagedRemoval = await Effect.runPromise(port.snapshot(root, 3));
    assert.equal(stagedRemoval._tag, 'Ok');
    if (stagedRemoval._tag === 'Err') return;
    assert.equal(stagedRemoval.value.files.some((file) => file.repoPath.startsWith(`${submodulePath}/`)), false);

    // Committing the removal loses the last HEAD gitlink, but Git still
    // reports the retained independent checkout as an opaque directory.
    await git(root, ['commit', '-qm', 'retire gitlink']);
    assert.ok((await git(root, ['ls-files', '--others', '--exclude-standard', '-z', '--', '.']))
      .stdout.split('\0').includes(`${submodulePath}/`));
    const afterRemoval = await Effect.runPromise(port.snapshot(root, 4));
    assert.equal(afterRemoval._tag, 'Ok');
    if (afterRemoval._tag === 'Err') return;
    assert.equal(afterRemoval.value.files.some((file) => file.repoPath.startsWith(`${submodulePath}/`)), false);
    assert.ok(afterRemoval.value.untrackedPaths?.includes(path('src/untracked.ts')));
    const incremental = await Effect.runPromise(observeWorkspaceManifest(port, root,
      workspaceManifestFromSnapshot(stagedRemoval.value, 'retired-gitlink')));
    assert.equal(incremental._tag, 'Ok');
    if (incremental._tag === 'Err') return;
    assert.equal(incremental.value.manifest?.contentIdentity,
      workspaceManifestFromSnapshot(afterRemoval.value, 'retired-gitlink').contentIdentity);
    // Separate registration still sees the independent checkout's source.
    const nestedSnapshot = await Effect.runPromise(port.snapshot(submoduleRoot, 5));
    assert.equal(nestedSnapshot._tag, 'Ok');
    if (nestedSnapshot._tag === 'Err') return;
    assert.ok(nestedSnapshot.value.files.some((file) => file.repoPath === 'src/upstream.ts'));

    // Git's standard ignore list hides the old checkout entirely. The full
    // snapshot still observes ordinary in-scope ignored files, not nested
    // repository members. Forcing a never-admitted source path cannot add it.
    await writeFile(join(root, '.gitignore'), 'infra/\n');
    await git(root, ['add', '.gitignore']);
    await git(root, ['commit', '-qm', 'ignore retired checkout']);
    assert.ok(!(await git(root, ['ls-files', '--others', '--exclude-standard', '-z', '--', '.']))
      .stdout.split('\0').includes(`${submodulePath}/`));
    const ignored = await Effect.runPromise(port.snapshot(root, 6));
    assert.equal(ignored._tag, 'Ok');
    if (ignored._tag === 'Err') return;
    assert.equal(ignored.value.files.some((file) => file.repoPath.startsWith(`${submodulePath}/`)), false);
    const forced = await Effect.runPromise(observeWorkspaceManifest(port, root,
      workspaceManifestFromSnapshot(afterRemoval.value, 'retired-gitlink'),
      () => true, new Set([path(`${submodulePath}/src/upstream.ts`)])));
    assert.equal(forced._tag, 'Ok');
    if (forced._tag === 'Err') return;
    assert.equal(forced.value.manifest?.contentIdentity,
      workspaceManifestFromSnapshot(ignored.value, 'retired-gitlink').contentIdentity);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('Gitlink conversion retires previous source membership and staged parent files can re-enter it', async () => {
  const root = await createGitWorkspace();
  try {
    const boundary = 'vendor';
    const oldPath = path('vendor/member.ts');
    const nested = join(root, boundary);
    await mkdir(nested);
    await writeFile(join(root, oldPath), 'export const original = true;\n');
    await git(root, ['add', boundary]);
    await git(root, ['commit', '-qm', 'parent-owned directory']);
    const port = makeNodeWorkspacePort({ allowedRoots: [root] });
    const before = await Effect.runPromise(port.snapshot(root, 1));
    assert.equal(before._tag, 'Ok');
    const prior = workspaceManifestFromSnapshot(before.value, 'gitlink-boundary');
    assert.ok(prior.files.some((file) => file.repoPath === oldPath));

    // Turn the existing directory into a nested repository and stage its
    // gitlink. Keep the same source name so an exact refresh could otherwise
    // accidentally retain or reread it as parent-owned source.
    await git(nested, ['init', '-q']);
    await git(nested, ['-c', 'user.email=ace@example.invalid', '-c', 'user.name=ACE',
      'add', '.']);
    await git(nested, ['-c', 'user.email=ace@example.invalid', '-c', 'user.name=ACE',
      'commit', '-qm', 'nested repository']);
    const nestedHead = (await git(nested, ['rev-parse', 'HEAD'])).stdout.trim();
    await git(root, ['rm', '--cached', '-r', boundary]);
    await git(root, ['update-index', '--add', '--cacheinfo', `160000,${nestedHead},${boundary}`]);

    const excluded = await Effect.runPromise(observeWorkspaceManifest(port, root, prior,
      () => true, new Set([oldPath])));
    assert.equal(excluded._tag, 'Ok');
    assert.ok(excluded.value.manifest);
    assert.ok(excluded.value.delta?.deleted.includes(oldPath));
    assert.equal(excluded.value.manifest.files.some((file) => file.repoPath === oldPath), false);
    const fullExcluded = await Effect.runPromise(port.snapshot(root, 2));
    assert.equal(fullExcluded._tag, 'Ok');
    assert.equal(excluded.value.manifest.contentIdentity,
      workspaceManifestFromSnapshot(fullExcluded.value, 'gitlink-boundary').contentIdentity);

    await git(root, ['commit', '-qm', 'nested gitlink']);
    // Reconcile an old persisted membership even with no current Git diff.
    const committed = await Effect.runPromise(port.snapshot(root, 3));
    assert.equal(committed._tag, 'Ok');
    const contaminated = { ...prior, headRevision: committed.value.headRevision };
    const repaired = await Effect.runPromise(observeWorkspaceManifest(port, root, contaminated,
      () => true, new Set([oldPath])));
    assert.equal(repaired._tag, 'Ok');
    assert.ok(repaired.value.delta?.deleted.includes(oldPath));

    // The parent index now explicitly owns ordinary files under the former
    // gitlink. Do not retain the old HEAD exclusion until commit.
    await git(root, ['rm', '--cached', boundary]);
    await rm(join(nested, '.git'), { recursive: true, force: true });
    await writeFile(join(root, oldPath), 'export const ownedAgain = true;\n');
    await git(root, ['add', boundary]);
    const staged = await Effect.runPromise(port.snapshot(root, 4));
    assert.equal(staged._tag, 'Ok');
    assert.equal(staged.value.files.find((file) => file.repoPath === oldPath)?.state, 'tracked');
    const reentered = await Effect.runPromise(observeWorkspaceManifest(port, root,
      workspaceManifestFromSnapshot(committed.value, 'gitlink-boundary')));
    assert.equal(reentered._tag, 'Ok');
    assert.equal(reentered.value.manifest?.contentIdentity,
      workspaceManifestFromSnapshot(staged.value, 'gitlink-boundary').contentIdentity);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('NodeWorkspacePort observes changed, added, deleted, and renamed paths without a full snapshot', async () => {
  const root = await createGitWorkspace();
  try {
    const port = makeNodeWorkspacePort({ allowedRoots: [root] });
    const initial = await Effect.runPromise(port.snapshot(root, 1));
    assert.equal(initial._tag, 'Ok');

    await writeFile(join(root, 'src/changed.ts'), 'export const changed = true;\n');
    await rename(join(root, 'src/renamed.ts'), join(root, 'src/moved.ts'));
    await unlink(join(root, 'src/deleted.ts'));
    await writeFile(join(root, 'src/added.ts'), 'export const added = true;\n');
    await git(root, ['add', '-A']);

    const observed = await Effect.runPromise(port.observeChanges(root, initial.value.headRevision));
    assert.equal(observed._tag, 'Ok');
    assert.deepEqual(observed.value.changedPaths, ['src/changed.ts']);
    assert.deepEqual(observed.value.addedPaths, ['src/added.ts']);
    assert.deepEqual(observed.value.deletedPaths, ['src/deleted.ts']);
    assert.deepEqual(observed.value.renamed, [{ from: 'src/renamed.ts', to: 'src/moved.ts' }]);
    assert.deepEqual(observed.value.untrackedPaths, []);
    assert.deepEqual(observed.value.stagedPaths?.sort(), [
      'src/added.ts', 'src/changed.ts', 'src/moved.ts',
    ]);
    assert.deepEqual(observed.value.deletedPaths, ['src/deleted.ts']);
    assert.deepEqual(observed.value.unstagedPaths, []);
    assert.equal(typeof observed.value.branch, 'string');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('exact snapshot hashes large and Git-hidden edits with deterministic membership', async () => {
  const root = await createGitWorkspace();
  try {
    const changed = join(root, 'src/changed.ts');
    const large = Buffer.alloc(2 * 1024 * 1024 + 17, 97);
    await writeFile(join(root, 'src/large.txt'), large);
    await git(root, ['add', 'src/large.txt']);
    await git(root, ['commit', '-qm', 'large fixture']);
    const fixedTime = new Date('2024-05-01T00:00:00.000Z');
    await utimes(changed, fixedTime, fixedTime);
    await git(root, ['update-index', '--assume-unchanged', 'src/changed.ts']);
    const port = makeNodeWorkspacePort({ allowedRoots: [root] });
    const before = await Effect.runPromise(port.snapshot(root, 1));
    assert.equal(before._tag, 'Ok');
    const prior = before.value.files.find((file) => file.repoPath === 'src/changed.ts');
    assert.ok(prior);
    const modified = 'export const changed = falsE;\n';
    await writeFile(changed, modified);
    await utimes(changed, fixedTime, fixedTime);
    assert.equal((await stat(changed)).size, prior.sizeBytes);
    assert.equal((await stat(changed)).mtimeMs, prior.mtimeMs);
    assert.equal((await git(root, ['diff', '--name-only'])).stdout.trim(), '');
    const after = await Effect.runPromise(port.snapshot(root, 2));
    assert.equal(after._tag, 'Ok');
    assert.deepEqual(after.value.files.map((file) => file.repoPath),
      before.value.files.map((file) => file.repoPath));
    assert.equal(after.value.files.find((file) => file.repoPath === 'src/changed.ts')?.digest,
      createHash('sha256').update(modified).digest('hex'));
    assert.notEqual(after.value.files.find((file) => file.repoPath === 'src/changed.ts')?.digest, prior.digest);
    assert.equal(after.value.files.find((file) => file.repoPath === 'src/large.txt')?.digest,
      createHash('sha256').update(large).digest('hex'));
    assert.deepEqual(after.value.files.map((file) => file.repoPath),
      after.value.files.map((file) => file.repoPath).sort((left, right) => left.localeCompare(right)));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('NodeWorkspacePort reconciles all prior paths once when a non-Git workspace becomes Git', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ace-workspace-git-transition-'));
  try {
    await mkdir(join(root, 'src'), { recursive: true });
    await writeFile(join(root, 'src', 'one.ts'), 'export const one = 1;\n');
    const port = makeNodeWorkspacePort({ allowedRoots: [root] });
    const before = await Effect.runPromise(port.snapshot(root, 1));
    assert.equal(before._tag, 'Ok');
    if (before._tag === 'Err') return;
    assert.equal(before.value.headRevision, 'unavailable');

    await git(root, ['init', '--quiet']);
    await git(root, ['add', '.']);
    await git(root, [
      '-c', 'user.name=ACE Transition Fixture',
      '-c', 'user.email=ace-transition@example.invalid',
      'commit', '--quiet', '-m', 'first git snapshot',
    ]);

    const observed = await Effect.runPromise(port.observeChanges(root, {
      headRevision: before.value.headRevision,
      files: before.value.files.map((file) => ({
        repoPath: file.repoPath,
        sizeBytes: file.sizeBytes,
        ...(file.mtimeMs === undefined ? {} : { mtimeMs: file.mtimeMs }),
      })),
    }));
    assert.equal(observed._tag, 'Ok');
    if (observed._tag === 'Err') return;
    assert.match(observed.value.headRevision, /^[a-f0-9]{40,64}$/u);
    assert.ok(observed.value.changedPaths.includes('src/one.ts' as never),
      'first real Git HEAD must force exact reconciliation of pre-Git source');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('non-Git digest reconciliation detects a same-size edit with restored mtime and no watcher event', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ace-nongit-digest-'));
  try {
    await mkdir(join(root, 'src'));
    const file = join(root, 'src', 'entry.ts');
    await writeFile(file, 'export const value = 1;\n');
    const stableTime = new Date('2024-05-01T00:00:00.000Z');
    await utimes(file, stableTime, stableTime);
    const port = makeNodeWorkspacePort({ allowedRoots: [root] });
    const before = await Effect.runPromise(port.snapshot(root, 1));
    assert.equal(before._tag, 'Ok');
    if (before._tag === 'Err') return;
    assert.equal(before.value.headRevision, 'unavailable');
    const baseline = {
      headRevision: before.value.headRevision,
      files: before.value.files.map((observedFile) => ({
        repoPath: observedFile.repoPath,
        sizeBytes: observedFile.sizeBytes,
        mtimeMs: observedFile.mtimeMs,
        sourceDigest: observedFile.digest,
      })),
    };
    const fresh = await Effect.runPromise(port.observeChanges(root, baseline));
    assert.equal(fresh._tag, 'Ok');
    if (fresh._tag === 'Ok') assert.deepEqual(fresh.value.changedPaths, []);

    await writeFile(file, 'export const value = 2;\n');
    await utimes(file, stableTime, stableTime);
    assert.equal((await stat(file)).mtimeMs, baseline.files[0]?.mtimeMs);
    assert.equal((await stat(file)).size, baseline.files[0]?.sizeBytes);
    const observed = await Effect.runPromise(port.observeChanges(root, baseline));
    assert.equal(observed._tag, 'Ok');
    if (observed._tag === 'Ok') {
      assert.deepEqual(observed.value.changedPaths, [path('src/entry.ts')]);
      assert.deepEqual(observed.value.addedPaths, []);
      assert.deepEqual(observed.value.deletedPaths, []);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('non-Git observation reconciles missing legacy digest and skips out-of-scope private bytes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ace-nongit-scope-'));
  try {
    await mkdir(join(root, 'src'));
    await writeFile(join(root, 'src', 'entry.ts'), 'export const value = 1;\n');
    await writeFile(join(root, 'private.env'), 'password=example-not-a-real-secret\n');
    const port = makeNodeWorkspacePort({ allowedRoots: [root] });
    const before = await Effect.runPromise(port.snapshot(root, 1));
    assert.equal(before._tag, 'Ok');
    if (before._tag === 'Err') return;
    const baseline = {
      headRevision: before.value.headRevision,
      files: before.value.files.map((file) => ({
        repoPath: file.repoPath,
        sizeBytes: file.sizeBytes,
        mtimeMs: file.mtimeMs,
        // Simulate persisted metadata-only baselines from older builds.
      })),
    };
    const inScope = (repoPath: RepoPath): boolean => String(repoPath).startsWith('src/');
    const observed = await Effect.runPromise(port.observeChanges(root, baseline, inScope));
    assert.equal(observed._tag, 'Ok');
    if (observed._tag === 'Ok') {
      assert.deepEqual(observed.value.changedPaths, [path('src/entry.ts')]);
      assert.deepEqual(observed.value.untrackedPaths, [path('src/entry.ts')]);
      assert.equal(observed.value.changedPaths.includes(path('private.env')), false);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('NodeWorkspacePort keeps a clean non-Git workspace as an explicit no-change observation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ace-workspace-non-git-'));
  try {
    const port = makeNodeWorkspacePort({ allowedRoots: [root] });
    const observed = await Effect.runPromise(port.observeChanges(root));
    assert.equal(observed._tag, 'Ok');
    assert.deepEqual(observed.value, {
      headRevision: 'unavailable',
      changedPaths: [],
      addedPaths: [],
      deletedPaths: [],
      renamed: [],
      untrackedPaths: [],
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('NodeWorkspacePort does not inherit status from a parent Git checkout', async () => {
  const root = await mkdtemp(join(process.cwd(), '.tmp-ace-workspace-parent-git-'));
  try {
    const port = makeNodeWorkspacePort({ allowedRoots: [root] });
    const observed = await Effect.runPromise(port.observeChanges(root));
    assert.equal(observed._tag, 'Ok');
    if (observed._tag === 'Ok') {
      assert.equal(observed.value.headRevision, 'unavailable');
      assert.deepEqual(observed.value.changedPaths, []);
      assert.deepEqual(observed.value.addedPaths, []);
      assert.deepEqual(observed.value.deletedPaths, []);
      assert.deepEqual(observed.value.renamed, []);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('NodeWorkspacePort preserves scoped Git semantics for a tracked monorepo subdirectory', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'ace-workspace-parent-scope-'));
  try {
    await git(parent, ['init', '-q']);
    await git(parent, ['config', 'user.email', 'ace-tests@example.invalid']);
    await git(parent, ['config', 'user.name', 'ACE Tests']);
    await mkdir(join(parent, 'package'), { recursive: true });
    await mkdir(join(parent, 'sibling'), { recursive: true });
    await writeFile(join(parent, 'package', 'one.ts'), 'export const one = 1;\n');
    await writeFile(join(parent, 'sibling', 'outside.ts'), 'export const outside = 1;\n');
    await git(parent, ['add', '.']);
    await git(parent, ['commit', '-qm', 'fixture']);

    const root = join(parent, 'package');
    const port = makeNodeWorkspacePort({ allowedRoots: [root] });
    const initial = await Effect.runPromise(port.snapshot(root, 1));
    assert.equal(initial._tag, 'Ok');
    if (initial._tag === 'Err') return;
    assert.equal(initial.value.gitStatus, 'available');
    assert.match(initial.value.headRevision, /^[a-f0-9]{40,64}$/u);
    assert.deepEqual(initial.value.files.map((file) => [file.repoPath, file.state]), [['one.ts', 'tracked']]);

    await writeFile(join(parent, 'package', 'one.ts'), 'export const one = 2;\n');
    await writeFile(join(parent, 'sibling', 'outside.ts'), 'export const outside = 2;\n');
    await writeFile(join(parent, 'sibling', 'untracked.ts'), 'export const untracked = true;\n');

    const observed = await Effect.runPromise(port.observeChanges(root, {
      headRevision: initial.value.headRevision,
      files: initial.value.files.map((file) => ({
        repoPath: file.repoPath,
        sizeBytes: file.sizeBytes,
        ...(file.mtimeMs === undefined ? {} : { mtimeMs: file.mtimeMs }),
      })),
    }));
    assert.equal(observed._tag, 'Ok');
    if (observed._tag === 'Err') return;
    assert.deepEqual(observed.value.changedPaths, ['one.ts']);
    assert.deepEqual(observed.value.addedPaths, []);
    assert.deepEqual(observed.value.untrackedPaths, []);
    assert.equal(observed.value.changedPaths.some((changedPath) => changedPath.includes('sibling')), false);
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});

test('NodeWorkspacePort snapshots a Git worktree with read-only Git metadata', async () => {
  const root = await createGitWorkspace();
  const gitDirectory = join(root, '.git');
  const originalModes: { readonly path: string; readonly mode: number }[] = [];
  const makeReadOnly = async (directory: string): Promise<void> => {
    const directoryMode = (await stat(directory)).mode & 0o777;
    originalModes.push({ path: directory, mode: directoryMode });
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const entryPath = join(directory, entry.name);
      const entryMode = (await stat(entryPath)).mode & 0o777;
      originalModes.push({ path: entryPath, mode: entryMode });
      if (entry.isDirectory()) await makeReadOnly(entryPath);
      else await chmod(entryPath, entryMode & ~0o222);
    }
    await chmod(directory, directoryMode & ~0o222);
  };
  try {
    const sourcePath = join(root, 'src/changed.ts');
    const before = await stat(sourcePath);
    await utimes(sourcePath, before.atime, new Date(before.mtimeMs + 5000));
    await makeReadOnly(gitDirectory);
    const port = makeNodeWorkspacePort({ allowedRoots: [root] });
    const snapshot = await Effect.runPromise(port.snapshot(root, 1));
    assert.equal(snapshot._tag, 'Ok', snapshot._tag === 'Err' ? snapshot.error.message : 'expected a complete Git snapshot');
    if (snapshot._tag === 'Ok') {
      assert.equal(snapshot.value.gitStatus, 'available');
      assert.match(snapshot.value.headRevision, /^[a-f0-9]{40,64}$/u);
    }
  } finally {
    for (const entry of originalModes.reverse()) await chmod(entry.path, entry.mode);
    await rm(root, { recursive: true, force: true });
  }
});

test('host-worktree helper forwards and validates observe_changes', async () => {
  const workspace = makeWorkspaceId('host-observation-contract');
  assert.equal(workspace._tag, 'Ok');
  if (workspace._tag === 'Err') return;
  const transport: HostHelperTransport = {
    invoke: async (request) => request.operation === 'observe_changes'
      ? ok<HostWorktreeValue>({
        changeObservation: {
          headRevision: 'a'.repeat(40),
          changedPaths: [path('src/changed.ts')],
          addedPaths: [path('src/added.ts')],
          deletedPaths: [],
          renamed: [],
        },
      })
      : ok<HostWorktreeValue>({ logicalRoot: '/logical' }),
  };
  const port = makeHostWorkspacePort(workspace.value, transport);
  const observed = await Effect.runPromise(port.observeChanges('/logical', 'b'.repeat(40)));
  assert.equal(observed._tag, 'Ok');
  assert.deepEqual(observed.value.addedPaths, ['src/added.ts']);
});
