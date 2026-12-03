import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { realpath, readdir, open, stat, type FileHandle } from 'node:fs/promises';
import { constants } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { Effect } from 'effect';
import { domainError } from '../domain/errors.js';
import { err, ok, type Result } from '../domain/result.js';
import { ingestRepoPath, makeContentDigest, type FileObservation, type RepoPath, type WorkspaceSnapshot } from '../domain/workspace.js';
import type { ExactRead, WorkspaceChangeBaseline, WorkspaceChangeObservation, WorkspaceFilePort } from '../application/ports.js';
import type { DomainError } from '../domain/errors.js';
import { recoverResult } from '../application/effect-result.js';

const execFileAsync = promisify(execFile);
const gitMetadataMaxBuffer = 64 * 1024 * 1024;

const isWithin = (root: string, candidate: string): boolean => {
  const relation = relative(root, candidate);
  return relation === '' || (relation !== '..' && !relation.startsWith(`..${sep}`) && !isAbsolute(relation));
};

const nodeErrorCode = (cause: unknown): string | undefined => {
  if (typeof cause !== 'object' || cause === null || !('code' in cause)) return undefined;
  const code = cause.code;
  return typeof code === 'string' ? code : undefined;
};

const isNotGitRepository = (cause: unknown): boolean => {
  if (typeof cause !== 'object' || cause === null || !('stderr' in cause)) return false;
  return typeof cause.stderr === 'string' && /not a git repository/iu.test(cause.stderr);
};

const errorResult = <Value>(code: Parameters<typeof domainError>[0], path: string, message: string): Result<Value, ReturnType<typeof domainError>> =>
  err(domainError(code, path, message));

const makePortError = (code: Parameters<typeof domainError>[0], path: string, message: string) =>
  domainError(code, path, message);

export interface NodeWorkspacePortOptions {
  readonly allowedRoots: readonly string[];
  readonly excludedDirectories?: readonly string[];
}

// Read the very same file descriptor (never a second path lookup) with
// O_NOFOLLOW and check metadata before/after the read. This refuses a swapped
// leaf symlink and a changing inode rather than hashing unchecked bytes.
class WorkspaceReadRaceError extends Error {}

const withStableWorkspaceFile = async <T>(
  path: string,
  read: (descriptor: FileHandle, metadata: import('node:fs').Stats) => Promise<{
    readonly value: T;
    readonly byteLength: number;
  }>,
): Promise<{ readonly value: T; readonly metadata: import('node:fs').Stats }> => {
  const descriptor = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const before = await descriptor.stat();
    if (!before.isFile()) throw new WorkspaceReadRaceError('workspace path is not a regular file');
    const result = await read(descriptor, before);
    const after = await descriptor.stat();
    if (before.ino !== after.ino || before.dev !== after.dev
      || before.size !== after.size || before.mtimeMs !== after.mtimeMs
      || before.ctimeMs !== after.ctimeMs || result.byteLength !== after.size) {
      throw new WorkspaceReadRaceError('workspace file changed during read');
    }
    return { value: result.value, metadata: after };
  } finally {
    await descriptor.close();
  }
};

const readStableWorkspaceFile = async (path: string): Promise<{
  readonly bytes: Uint8Array;
  readonly metadata: import('node:fs').Stats;
}> => {
  const result = await withStableWorkspaceFile(path, async (descriptor) => {
    const bytes = new Uint8Array(await descriptor.readFile());
    return { value: bytes, byteLength: bytes.byteLength };
  });
  return { bytes: result.value, metadata: result.metadata };
};

// Snapshot observation needs a digest, not a retained copy of the source.
// Bound large-file memory while keeping the same descriptor/race checks as
// readExact. Never infer a digest from Git status, mtime or size.
const digestStableWorkspaceFile = (path: string) => withStableWorkspaceFile(path, async (descriptor, metadata) => {
  const hash = createHash('sha256');
  let byteLength = 0;
  if (metadata.size <= 1024 * 1024) {
    const bytes = await descriptor.readFile();
    hash.update(bytes);
    byteLength = bytes.byteLength;
  } else {
    const stream = descriptor.createReadStream({ autoClose: false, start: 0, end: metadata.size - 1 });
    for await (const bytes of stream as AsyncIterable<Buffer>) {
      hash.update(bytes);
      byteLength += bytes.byteLength;
    }
  }
  return { value: hash.digest('hex'), byteLength };
});

const walkFiles = async (
  rootPath: string,
  currentPath: string,
  observedAtMs: number,
  excluded: ReadonlySet<string>,
  trackedPaths: ReadonlySet<string> | undefined,
  excludedRepositoryRoots: ReadonlySet<string> = new Set(),
): Promise<FileObservation[]> => {
  const files: FileObservation[] = [];
  const observe = async (absolutePath: string): Promise<FileObservation> => {
    const { metadata, value: digestValue } = await digestStableWorkspaceFile(absolutePath);
    const digest = makeContentDigest(digestValue);
    if (digest._tag === 'Err') throw new Error(digest.error.message);
    const filePath = relative(rootPath, absolutePath).split(sep).join('/');
    const repoPath = ingestRepoPath(filePath);
    if (repoPath._tag === 'Err') throw new Error(repoPath.error.message);
    return {
      repoPath: repoPath.value,
      digest: digest.value,
      sizeBytes: metadata.size,
      mtimeMs: metadata.mtimeMs,
      state: trackedPaths === undefined ? 'unknown' : trackedPaths.has(repoPath.value) ? 'tracked' : 'untracked',
      observedAtMs,
    };
  };
  // Keep directory traversal serial and exact reads bounded. Drain each
  // batch even on failure; no detached reads may survive a failed snapshot.
  const visit = async (directory: string): Promise<void> => {
    const relativeDirectory = relative(rootPath, directory).split(sep).join('/');
    if (relativeDirectory !== '' && excludedRepositoryRoots.has(relativeDirectory)) return;
    const entries = await readdir(directory, { withFileTypes: true });
    const batch: string[] = [];
    const drain = async (): Promise<void> => {
      const results = await Promise.allSettled(batch.splice(0).map(observe));
      for (const result of results) {
        if (result.status === 'rejected') throw result.reason;
        files.push(result.value);
      }
    };
    for (const entry of entries) {
      if (excluded.has(entry.name) || entry.isSymbolicLink()) continue;
      const absolutePath = join(directory, entry.name);
      // A gitlink path is outside parent source membership even if the
      // worktree has replaced that directory with a regular file.
      if (excludedRepositoryRoots.has(relative(rootPath, absolutePath).split(sep).join('/'))) continue;
      if (entry.isDirectory()) {
        await drain();
        await visit(absolutePath);
      } else if (entry.isFile()) {
        batch.push(absolutePath);
        if (batch.length === 4) await drain();
      }
    }
    await drain();
  };
  await visit(currentPath);
  return files.sort((left, right) => left.repoPath.localeCompare(right.repoPath));
};

const walkMetadata = async (
  rootPath: string,
  currentPath: string,
  excluded: ReadonlySet<string>,
  excludedRepositoryRoots: ReadonlySet<string> = new Set(),
): Promise<ReadonlyMap<RepoPath, { readonly sizeBytes: number; readonly mtimeMs: number }>> => {
  const relativeDirectory = relative(rootPath, currentPath).split(sep).join('/');
  if (relativeDirectory !== '' && excludedRepositoryRoots.has(relativeDirectory)) return new Map();
  const entries = await readdir(currentPath, { withFileTypes: true });
  const files = new Map<RepoPath, { readonly sizeBytes: number; readonly mtimeMs: number }>();
  for (const entry of entries) {
    if (excluded.has(entry.name)) continue;
    const absolutePath = join(currentPath, entry.name);
    if (entry.isSymbolicLink()
      || excludedRepositoryRoots.has(relative(rootPath, absolutePath).split(sep).join('/'))) continue;
    if (entry.isDirectory()) {
      for (const [repoPath, metadata] of await walkMetadata(rootPath, absolutePath, excluded, excludedRepositoryRoots)) files.set(repoPath, metadata);
      continue;
    }
    if (!entry.isFile()) continue;
    const metadata = await stat(absolutePath);
    const repoPath = ingestRepoPath(relative(rootPath, absolutePath).split(sep).join('/'));
    if (repoPath._tag === 'Err') throw new Error(repoPath.error.message);
    files.set(repoPath.value, { sizeBytes: metadata.size, mtimeMs: metadata.mtimeMs });
  }
  return files;
};

const gitList = async (rootPath: string, args: readonly string[]): Promise<Set<string>> => {
  // Git errors inside a repository are not equivalent to a non-Git directory.
  // Failing closed prevents corrupt/permission-denied metadata from masquerading
  // as an empty tracked/deleted set.
  const result = await execFileAsync('git', [...args], {
    cwd: rootPath,
    encoding: 'utf8',
    // Large real repositories can exceed Node's 1 MiB execFile default for
    // NUL-delimited path lists. Keep the bound finite, but large enough to
    // observe a pinned worktree without treating metadata truncation as empty.
    maxBuffer: gitMetadataMaxBuffer,
  });
  return new Set(result.stdout.split('\0').filter((value) => value.length > 0));
};

const parseGitlinkPaths = (
  entries: ReadonlySet<string>,
): Result<ReadonlySet<RepoPath>, ReturnType<typeof domainError>> => {
  const paths = new Set<RepoPath>();
  for (const entry of entries) {
    const separator = entry.indexOf('\t');
    if (separator < 0) {
      return errorResult('SNAPSHOT_FAILED', 'git', 'Git index entry is malformed');
    }
    const metadata = entry.slice(0, separator).split(' ');
    if (metadata.length !== 3 || metadata.some((value) => value.length === 0)) {
      return errorResult('SNAPSHOT_FAILED', 'git', 'Git index entry is malformed');
    }
    if (metadata[0] !== '160000') continue;
    const repoPath = ingestRepoPath(entry.slice(separator + 1));
    if (repoPath._tag === 'Err') return repoPath;
    paths.add(repoPath.value);
  }
  return ok(paths);
};

// Git identifies current gitlinks and untracked embedded repositories as
// boundaries. A retired submodule checkout can remain a separate repository
// even after both the index and HEAD have lost its gitlink.
// Parent-repository diffs keep these boundaries opaque too. Without this
// option Git opens every nested worktree to inspect its local state.
const readRepositoryBoundaries = async (
  rootPath: string,
  headRevision: string,
  excluded: ReadonlySet<string>,
): Promise<Result<{
  readonly excludedRoots: ReadonlySet<RepoPath>;
  readonly untracked: ReadonlySet<string>;
}, ReturnType<typeof domainError>>> => {
  // Standard Git ignores hide embedded repositories too, but the workspace
  // snapshot intentionally observes in-scope ignored files. Discover opaque
  // directory records without those ignores, pruning the same literal
  // excluded basenames as the workspace walk. Keep ordinary Git status
  // semantics separate. Unusual exclusion names are not used as Git globs.
  const scanExcludes = [...excluded].filter((name) => /^[a-zA-Z0-9._-]+$/u.test(name))
    .map((name) => `--exclude=${name}`);
  const [indexEntries, headTreeEntries, untracked, scopeEntries] = await Promise.all([
    gitList(rootPath, ['ls-files', '--stage', '-z', '--', '.']),
    gitList(rootPath, ['ls-tree', '-r', '-z', headRevision, '--', '.']),
    gitList(rootPath, ['ls-files', '--others', '--exclude-standard', '-z', '--', '.']),
    gitList(rootPath, ['ls-files', '--others', '-z', ...scanExcludes, '--', '.']),
  ]);
  const indexPaths = parseGitlinkPaths(indexEntries);
  if (indexPaths._tag === 'Err') return indexPaths;
  const headPaths = parseGitlinkPaths(headTreeEntries);
  if (headPaths._tag === 'Err') return headPaths;
  // Retain a removed HEAD gitlink while its old checkout is still present,
  // but do not hide source explicitly added back to the parent Git index.
  // An index gitlink always wins (including conflicted index entries).
  const parentTracked = new Set<string>();
  for (const entry of indexEntries) {
    const separator = entry.indexOf('\t');
    const [mode, , stage] = entry.slice(0, separator).split(' ');
    if (mode !== '160000' && stage === '0') parentTracked.add(entry.slice(separator + 1));
  }
  const retainedHeadPaths = [...headPaths.value].filter((gitlinkPath) =>
    ![...parentTracked].some((repoPath) => repoPath === gitlinkPath || repoPath.startsWith(`${gitlinkPath}/`)));
  // Without --directory, Git's untracked listing emits opaque embedded
  // repository roots with a trailing slash, not ordinary file paths.
  // Never send that directory record to ingestRepoPath or hash its children.
  const excludedRoots = new Set([...indexPaths.value, ...retainedHeadPaths]);
  for (const entry of new Set([...untracked, ...scopeEntries])) {
    if (!entry.endsWith('/')) continue;
    const repoPath = ingestRepoPath(entry.slice(0, -1));
    if (repoPath._tag === 'Err') return repoPath;
    excludedRoots.add(repoPath.value);
  }
  return ok({ excludedRoots, untracked });
};

const isWithinExcludedRepository = (repoPath: string, gitlinkPaths: ReadonlySet<RepoPath>): boolean =>
  [...gitlinkPaths].some((gitlinkPath) =>
    repoPath === gitlinkPath || repoPath.startsWith(`${gitlinkPath}/`));

// Git reports paths independently of the filesystem walk's basename exclusions.
const isExcludedWorkspacePath = (
  repoPath: string,
  excluded: ReadonlySet<string>,
  repositoryRoots: ReadonlySet<RepoPath>,
): boolean => repoPath.split('/').some((segment) => excluded.has(segment))
  || isWithinExcludedRepository(repoPath, repositoryRoots);

const withoutExcludedWorkspacePaths = (
  paths: ReadonlySet<string>,
  excluded: ReadonlySet<string>,
  repositoryRoots: ReadonlySet<RepoPath>,
): ReadonlySet<string> => new Set([...paths].filter((repoPath) =>
  !isExcludedWorkspacePath(repoPath, excluded, repositoryRoots)));

const gitPaths = (values: ReadonlySet<string> | undefined): Result<RepoPath[], ReturnType<typeof domainError>> => {
  if (values === undefined) return ok([]);
  const paths: RepoPath[] = [];
  for (const value of values) {
    const repoPath = ingestRepoPath(value);
    if (repoPath._tag === 'Err') return repoPath;
    paths.push(repoPath.value);
  }
  return ok(paths.sort((left, right) => left.localeCompare(right)));
};

interface GitNameStatus {
  readonly status: string;
  readonly path?: string;
  readonly from?: string;
  readonly to?: string;
}

const parseGitNameStatus = (raw: string): Result<readonly GitNameStatus[], ReturnType<typeof domainError>> => {
  const tokens = raw.split('\0').filter((value) => value.length > 0);
  const entries: GitNameStatus[] = [];
  for (let index = 0; index < tokens.length;) {
    const status = tokens[index];
    if (status === undefined) return errorResult('SNAPSHOT_FAILED', 'git', 'Git name-status output is truncated');
    index += 1;
    if (status.startsWith('R')) {
      const from = tokens[index];
      const to = tokens[index + 1];
      if (from === undefined || to === undefined) return errorResult('SNAPSHOT_FAILED', 'git', 'Git rename output is truncated');
      entries.push({ status: 'R', from, to });
      index += 2;
    } else {
      const path = tokens[index];
      if (path === undefined) return errorResult('SNAPSHOT_FAILED', 'git', 'Git name-status path is missing');
      entries.push({ status: status.slice(0, 1), path });
      index += 1;
    }
  }
  return ok(entries);
};

const isWorkspaceGitBacked = async (
  rootPath: string,
  canonicalRoot: string,
  canonicalTopLevel: string,
): Promise<boolean> => {
  if (canonicalRoot === canonicalTopLevel) return true;
  // A directory merely located inside another checkout is not automatically
  // that checkout's workspace. Admit parent Git semantics only when this
  // subtree is (or historically was) owned by the repository.
  const tracked = await gitList(rootPath, ['ls-files', '-z', '--', '.']);
  if (tracked.size > 0) return true;
  const history = await execFileAsync('git', ['log', '-1', '--format=%H', '--', '.'], {
    cwd: rootPath,
    encoding: 'utf8',
  });
  return /^[a-f0-9]{40,64}$/iu.test(history.stdout.trim());
};

const observeNonGitChanges = async (
  rootPath: string,
  previous: string | WorkspaceChangeBaseline | undefined,
  excluded: ReadonlySet<string>,
  includePath: (repoPath: RepoPath) => boolean = () => true,
): Promise<Result<WorkspaceChangeObservation, ReturnType<typeof domainError>>> => {
  try {
    // Metadata is only a cheap change hint. A non-Git workspace has no index
    // authority capable of proving an unchanged same-size/restored-mtime file.
    // Reconcile every in-scope unchanged hint against the previous exact digest
    // before the caller may treat an empty search as verified current.
    const current = await walkMetadata(rootPath, rootPath, excluded);
    const prior = new Map((typeof previous === 'object' && previous !== null ? previous.files : [])
      .map((file) => [file.repoPath, file] as const));
    const changed = new Set<RepoPath>();
    const added = new Set<RepoPath>();
    const deleted = new Set<RepoPath>();
    const inScopePaths: RepoPath[] = [];
    for (const [repoPath, metadata] of current) {
      if (!includePath(repoPath)) continue;
      inScopePaths.push(repoPath);
      const previousFile = prior.get(repoPath);
      if (previousFile === undefined) {
        added.add(repoPath);
      } else if (previousFile.sizeBytes !== metadata.sizeBytes
        || previousFile.mtimeMs !== metadata.mtimeMs
        || previousFile.sourceDigest === undefined) {
        // A legacy metadata-only baseline never proves current source bytes.
        changed.add(repoPath);
      } else {
        const safePath = await resolveSafePath(rootPath, repoPath);
        if (safePath._tag === 'Err') return safePath;
        const { bytes, metadata: verified } = await readStableWorkspaceFile(safePath.value);
        if (verified.size !== metadata.sizeBytes || verified.mtimeMs !== metadata.mtimeMs) {
          // The directory scan raced a content edit: force an exact reread.
          changed.add(repoPath);
          continue;
        }
        const digest = createHash('sha256').update(bytes).digest('hex');
        if (digest !== previousFile.sourceDigest) changed.add(repoPath);
      }
    }
    for (const repoPath of prior.keys()) {
      if (includePath(repoPath) && !current.has(repoPath)) deleted.add(repoPath);
    }
    return ok({
      headRevision: 'unavailable',
      changedPaths: [...changed].sort(),
      addedPaths: [...added].sort(),
      deletedPaths: [...deleted].sort(),
      renamed: [],
      untrackedPaths: inScopePaths.sort(),
    });
  } catch {
    // Failed verification cannot certify the absence of changed source.
    return errorResult('SNAPSHOT_FAILED', 'workspace', 'non-Git digest reconciliation failed');
  }
};

const observeGitChanges = async (
  rootPath: string,
  previous: string | WorkspaceChangeBaseline | undefined,
  excluded: ReadonlySet<string>,
  includePath: (repoPath: RepoPath) => boolean = () => true,
): Promise<Result<WorkspaceChangeObservation, ReturnType<typeof domainError>>> => {
  const previousHeadRevision = typeof previous === 'string' ? previous : previous?.headRevision;
  let headRevision: string;
  try {
    const topLevel = await execFileAsync('git', ['rev-parse', '--show-toplevel'], { cwd: rootPath, encoding: 'utf8' });
    const [canonicalRoot, canonicalTopLevel] = await Promise.all([
      realpath(rootPath),
      realpath(topLevel.stdout.trim()),
    ]);
    if (!await isWorkspaceGitBacked(rootPath, canonicalRoot, canonicalTopLevel)) {
      return await observeNonGitChanges(rootPath, previous, excluded, includePath);
    }
    const head = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: rootPath, encoding: 'utf8' });
    headRevision = head.stdout.trim();
  } catch (cause) {
    if (!isNotGitRepository(cause)) return errorResult('SNAPSHOT_FAILED', 'git', 'Git HEAD could not be observed');
    return observeNonGitChanges(rootPath, previous, excluded, includePath);
  }
  if (!/^[a-f0-9]{40,64}$/iu.test(headRevision)) return errorResult('SNAPSHOT_FAILED', 'git', 'Git HEAD revision is invalid');
  try {
    const boundaries = await readRepositoryBoundaries(rootPath, headRevision, excluded);
    if (boundaries._tag === 'Err') return boundaries;
    const { excludedRoots: submodulePaths, untracked } = boundaries.value;
    // A workspace can be registered before Git exists and later become a clean
    // repository. There is no commit range from the synthetic "unavailable"
    // baseline to the first real HEAD, so reconcile every prior/current path
    // exactly once on that transition instead of silently accepting stale
    // pre-Git digests.
    const transitionedFromNonGit = typeof previous === 'object'
      && previous !== null
      && previous.headRevision === 'unavailable';
    const transitionMetadata = transitionedFromNonGit
      ? await walkMetadata(rootPath, rootPath, excluded, submodulePaths)
      : undefined;
    const ranges = previousHeadRevision !== undefined
      && /^[a-f0-9]{40,64}$/iu.test(previousHeadRevision)
      && previousHeadRevision !== headRevision
      ? [
        ['diff', '--ignore-submodules=all', '--name-status', '-z', '-M', '--relative', `${previousHeadRevision}..${headRevision}`, '--', '.'],
        ['diff', '--ignore-submodules=all', '--name-status', '-z', '-M', '--relative', 'HEAD', '--', '.'],
      ] as const
      : [['diff', '--ignore-submodules=all', '--name-status', '-z', '-M', '--relative', 'HEAD', '--', '.']] as const;
    const outputs = await Promise.all(ranges.map((args) => execFileAsync('git', [...args], { cwd: rootPath, encoding: 'utf8' })));
    const [staged, unstaged, branchResult] = await Promise.all([
      gitList(rootPath, ['diff', '--ignore-submodules=all', '--cached', '--name-only', '-z', '--relative', '--diff-filter=ACMRT', '--', '.']),
      gitList(rootPath, ['diff', '--ignore-submodules=all', '--name-only', '-z', '--relative', '--diff-filter=ACMRT', '--', '.']),
      execFileAsync('git', ['branch', '--show-current'], { cwd: rootPath, encoding: 'utf8' }),
    ]);
    const parsed: GitNameStatus[] = [];
    for (const output of outputs) {
      const result = parseGitNameStatus(output.stdout);
      if (result._tag === 'Err') return result;
      parsed.push(...result.value);
    }
    const changed = new Set<RepoPath>();
    const added = new Set<RepoPath>();
    const deleted = new Set<RepoPath>();
    const renamed: { readonly from: RepoPath; readonly to: RepoPath }[] = [];
    if (transitionMetadata !== undefined && typeof previous === 'object' && previous !== null) {
      const priorPaths = new Set(previous.files.map((file) => file.repoPath));
      for (const repoPath of transitionMetadata.keys()) {
        if (priorPaths.has(repoPath)) changed.add(repoPath);
        else added.add(repoPath);
      }
      for (const repoPath of priorPaths) {
        if (!transitionMetadata.has(repoPath)) deleted.add(repoPath);
      }
    }
    // Retire baseline members that are now excluded by the filesystem scope
    // or an embedded-repository boundary, even without a Git diff and when
    // the caller requested an exact refresh.
    if (typeof previous === 'object' && previous !== null) {
      for (const file of previous.files) {
        if (isExcludedWorkspacePath(file.repoPath, excluded, submodulePaths)) deleted.add(file.repoPath);
      }
    }
    for (const entry of parsed) {
      if (entry.status === 'R') {
        const from = ingestRepoPath(entry.from);
        const to = ingestRepoPath(entry.to);
        if (from._tag === 'Err') return from;
        if (to._tag === 'Err') return to;
        const fromExcluded = isExcludedWorkspacePath(from.value, excluded, submodulePaths);
        const toExcluded = isExcludedWorkspacePath(to.value, excluded, submodulePaths);
        if (fromExcluded || toExcluded) {
          if (!fromExcluded) deleted.add(from.value);
          if (!toExcluded) added.add(to.value);
          continue;
        }
        renamed.push({ from: from.value, to: to.value });
        continue;
      }
      const repoPath = ingestRepoPath(entry.path);
      if (repoPath._tag === 'Err') return repoPath;
      if (isExcludedWorkspacePath(repoPath.value, excluded, submodulePaths)) continue;
      if (entry.status === 'D') deleted.add(repoPath.value);
      else if (entry.status === 'A') added.add(repoPath.value);
      else changed.add(repoPath.value);
    }
    for (const value of withoutExcludedWorkspacePaths(untracked, excluded, submodulePaths)) {
      const repoPath = ingestRepoPath(value);
      if (repoPath._tag === 'Err') return repoPath;
      added.add(repoPath.value);
    }
    const untrackedPaths = gitPaths(withoutExcludedWorkspacePaths(untracked, excluded, submodulePaths));
    const stagedPaths = gitPaths(withoutExcludedWorkspacePaths(staged, excluded, submodulePaths));
    const unstagedPaths = gitPaths(withoutExcludedWorkspacePaths(unstaged, excluded, submodulePaths));
    if (untrackedPaths._tag === 'Err') return untrackedPaths;
    if (stagedPaths._tag === 'Err') return stagedPaths;
    if (unstagedPaths._tag === 'Err') return unstagedPaths;
    const branch = branchResult.stdout.trim();
    return ok({
      headRevision,
      changedPaths: [...changed].sort(),
      addedPaths: [...added].filter((path) => !changed.has(path)).sort(),
      deletedPaths: [...deleted].sort(),
      renamed: renamed.sort((left, right) => left.from.localeCompare(right.from)),
      untrackedPaths: untrackedPaths.value,
      stagedPaths: stagedPaths.value,
      unstagedPaths: unstagedPaths.value,
      ...(branch.length === 0 ? {} : { branch }),
    });
  } catch {
    return errorResult('SNAPSHOT_FAILED', 'git', 'Git change observation failed');
  }
};

const resolveSafePath = async (rootPath: string, repoPath: RepoPath): Promise<Result<string, ReturnType<typeof domainError>>> => {
  const candidate = resolve(rootPath, repoPath);
  if (!isWithin(rootPath, candidate)) return errorResult('PATH_ESCAPE', 'repo_path', 'path escapes workspace root');
  try {
    const resolved = await realpath(candidate);
    return isWithin(rootPath, resolved)
      ? ok(resolved)
      : errorResult('PATH_ESCAPE', 'repo_path', 'symlink resolves outside workspace root');
  } catch (cause) {
    return nodeErrorCode(cause) === 'ENOENT'
      ? errorResult('FILE_NOT_FOUND', 'repo_path', 'file does not exist')
      : errorResult('PATH_ESCAPE', 'repo_path', 'path could not be safely resolved');
  }
};

export const makeNodeWorkspacePort = (options: NodeWorkspacePortOptions): WorkspaceFilePort => {
  const excluded = new Set(options.excludedDirectories ?? [
    '.git',
    '.worktrees',
    '.ace',
    '.cache',
    '.venv',
    '.venv-system',
    'node_modules',
    'dist',
    'target',
    'coverage',
  ]);
  return {
    canonicalizeRoot: (candidate) =>
      recoverResult(Effect.tryPromise<Result<string, DomainError>, DomainError>({
        try: async () => {
          let canonical: string;
          try {
            canonical = await realpath(candidate);
            const rootStat = await stat(canonical);
            if (!rootStat.isDirectory()) return errorResult('WORKSPACE_ROOT_NOT_ALLOWED', 'root_path', 'workspace root is not a directory');
          } catch {
            return errorResult('WORKSPACE_ROOT_NOT_ALLOWED', 'root_path', 'workspace root is unavailable');
          }
          const allowed = await Promise.all(
            options.allowedRoots.map(async (root) => {
              try {
                return await realpath(root);
              } catch {
                return undefined;
              }
            }),
          );
          return allowed.some((root) => root !== undefined && isWithin(root, canonical))
            ? ok(canonical)
            : errorResult('WORKSPACE_ROOT_NOT_ALLOWED', 'root_path', 'workspace root is outside the allowlist');
        },
        catch: () => makePortError('WORKSPACE_ROOT_NOT_ALLOWED', 'root_path', 'workspace root check failed'),
      })),
    observeChanges: (rootPath, previousHeadRevision, includePath) =>
      recoverResult(Effect.tryPromise<Result<WorkspaceChangeObservation, DomainError>, DomainError>({
        try: () => observeGitChanges(rootPath, previousHeadRevision, excluded, includePath),
        catch: () => makePortError('SNAPSHOT_FAILED', 'git', 'Git change observation failed'),
      })),
    snapshot: (rootPath, observedAtMs) =>
      recoverResult(Effect.tryPromise<Result<WorkspaceSnapshot, DomainError>, DomainError>({
        try: async () => {
          let headRevision: string;
          try {
            const topLevel = await execFileAsync('git', ['rev-parse', '--show-toplevel'], { cwd: rootPath, encoding: 'utf8' });
            const [canonicalRoot, canonicalTopLevel] = await Promise.all([
              realpath(rootPath),
              realpath(topLevel.stdout.trim()),
            ]);
            if (!await isWorkspaceGitBacked(rootPath, canonicalRoot, canonicalTopLevel)) {
              const files = await walkFiles(rootPath, rootPath, observedAtMs, excluded, undefined);
              return ok({ headRevision: 'unavailable', files, removedPaths: [], gitStatus: 'not_repository' });
            }
            const headResult = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: rootPath, encoding: 'utf8' });
            headRevision = headResult.stdout.trim();
            if (!/^[a-f0-9]{40,64}$/iu.test(headRevision)) {
              return errorResult('SNAPSHOT_FAILED', 'git', 'Git HEAD revision is invalid or unavailable');
            }
          } catch (cause) {
            if (!isNotGitRepository(cause)) {
              return errorResult('SNAPSHOT_FAILED', 'git', 'Git HEAD could not be observed (permission, executable or state failure)');
            }
            const files = await walkFiles(rootPath, rootPath, observedAtMs, excluded, undefined);
            return ok({ headRevision: 'unavailable', files, removedPaths: [], gitStatus: 'not_repository' });
          }
          try {
            const [
              trackedPaths,
              boundaries,
              deletedWorktreePaths,
              deletedIndexPaths,
              stagedValues,
              unstagedValues,
              branchResult,
            ] = await Promise.all([
              gitList(rootPath, ['ls-files', '-z', '--', '.']),
              readRepositoryBoundaries(rootPath, headRevision, excluded),
              gitList(rootPath, ['diff', '--ignore-submodules=all', '--name-only', '-z', '--relative', '--diff-filter=D', '--', '.']),
              gitList(rootPath, ['diff', '--ignore-submodules=all', '--cached', '--name-only', '-z', '--relative', '--diff-filter=D', '--', '.']),
              gitList(rootPath, ['diff', '--ignore-submodules=all', '--cached', '--name-only', '-z', '--relative', '--diff-filter=ACMRT', '--', '.']),
              gitList(rootPath, ['diff', '--ignore-submodules=all', '--name-only', '-z', '--relative', '--diff-filter=ACMRT', '--', '.']),
              execFileAsync('git', ['branch', '--show-current'], { cwd: rootPath, encoding: 'utf8' }),
            ]);
            if (boundaries._tag === 'Err') return boundaries;
            const { excludedRoots: submodulePaths, untracked: untrackedValues } = boundaries.value;
            const files = await walkFiles(
              rootPath, rootPath, observedAtMs, excluded, trackedPaths, submodulePaths,
            );
            const deletedValues = withoutExcludedWorkspacePaths(
              new Set([...deletedWorktreePaths, ...deletedIndexPaths]), excluded, submodulePaths,
            );
            const removedPaths = gitPaths(deletedValues);
            const stagedPaths = gitPaths(withoutExcludedWorkspacePaths(stagedValues, excluded, submodulePaths));
            const unstagedPaths = gitPaths(withoutExcludedWorkspacePaths(unstagedValues, excluded, submodulePaths));
            const untrackedPaths = gitPaths(withoutExcludedWorkspacePaths(untrackedValues, excluded, submodulePaths));
            if (removedPaths._tag === 'Err') return removedPaths;
            if (stagedPaths._tag === 'Err') return stagedPaths;
            if (unstagedPaths._tag === 'Err') return unstagedPaths;
            if (untrackedPaths._tag === 'Err') return untrackedPaths;
            const branch = branchResult.stdout.trim();
            return ok({
              headRevision,
              files,
              removedPaths: removedPaths.value,
              gitStatus: 'available',
              ...(branch.length === 0 ? {} : { branch }),
              stagedPaths: stagedPaths.value,
              unstagedPaths: unstagedPaths.value,
              untrackedPaths: untrackedPaths.value,
              deletedPaths: removedPaths.value,
            });
          } catch {
            return errorResult('SNAPSHOT_FAILED', 'git', 'Git file state could not be observed completely');
          }
        },
        catch: () => makePortError('SNAPSHOT_FAILED', 'workspace', 'workspace snapshot failed'),
      })),
    readExact: (rootPath, repoPath) =>
      recoverResult(Effect.tryPromise<Result<ExactRead, DomainError>, DomainError>({
        try: async () => {
          const safePath = await resolveSafePath(rootPath, repoPath);
          if (safePath._tag === 'Err') return safePath;
          try {
            const { bytes, metadata } = await readStableWorkspaceFile(safePath.value);
            const digestValue = createHash('sha256').update(bytes).digest('hex');
            const digest = makeContentDigest(digestValue);
            return digest._tag === 'Ok'
              ? ok<ExactRead>({
                bytes,
                digest: digest.value,
                sizeBytes: metadata.size,
                mtimeMs: metadata.mtimeMs,
              })
              : digest;
          } catch (cause) {
            if (cause instanceof WorkspaceReadRaceError) {
              return errorResult('WORKTREE_RACED', 'repo_path', 'file changed while it was being read');
            }
            if (nodeErrorCode(cause) === 'ELOOP') {
              return errorResult('PATH_ESCAPE', 'repo_path', 'symlink substitution is refused');
            }
            return errorResult('FILE_NOT_FOUND', 'repo_path', 'file could not be read');
          }
        },
        catch: () => makePortError('FILE_NOT_FOUND', 'repo_path', 'file read failed'),
      })),
  };
};
