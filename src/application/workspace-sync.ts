import { Effect } from 'effect';
import { domainError, type DomainError } from '../domain/errors.js';
import { err, ok, type Result } from '../domain/result.js';
import type { WorkspaceChangeBaseline, WorkspaceFilePort } from './ports.js';
import {
  diffWorkspaceManifests,
  workspaceManifestFromFiles,
  type WorkspaceManifest,
  type WorkspaceManifestDelta,
} from '../domain/workspace-manifest.js';
import type { FileState, RepoPath, WorkingContext } from '../domain/workspace.js';

export interface WorkspaceSyncProbe {
  readonly changed: boolean;
  readonly manifest?: WorkspaceManifest;
  readonly delta?: WorkspaceManifestDelta;
  readonly workingContext?: WorkingContext;
}

const deltaHasChanges = (delta: WorkspaceManifestDelta): boolean =>
  delta.scopeChanged || delta.changed.length > 0 || delta.added.length > 0
  || delta.deleted.length > 0 || delta.renamed.length > 0;

export const observeWorkspaceManifest = (
  files: WorkspaceFilePort,
  rootPath: string,
  current: WorkspaceManifest,
  includePath: (repoPath: RepoPath) => boolean = () => true,
  forceExactPaths: ReadonlySet<RepoPath> = new Set(),
): Effect.Effect<Result<WorkspaceSyncProbe, DomainError>> => Effect.gen(function* () {
  const baseline: WorkspaceChangeBaseline = {
    headRevision: current.headRevision,
    files: current.files.map((file) => ({
      repoPath: file.repoPath,
      sizeBytes: file.sizeBytes,
      sourceDigest: file.sourceDigest,
      ...(file.mtimeMs === undefined ? {} : { mtimeMs: file.mtimeMs }),
    })),
  };
  const observation = yield* files.observeChanges(rootPath, baseline, includePath);
  if (observation._tag === 'Err') return observation;

  const byPath = new Map(current.files.map((file) => [file.repoPath, { ...file }] as const));
  const renameState = new Map<RepoPath, FileState>();
  for (const entry of observation.value.renamed) {
    if (!includePath(entry.from) && !includePath(entry.to)) continue;
    const prior = byPath.get(entry.from);
    if (prior !== undefined) renameState.set(entry.to, prior.state);
    byPath.delete(entry.from);
  }
  for (const repoPath of observation.value.deletedPaths) {
    if (includePath(repoPath)) byPath.delete(repoPath);
  }

  const deleted = new Set(observation.value.deletedPaths);
  const renamedFrom = new Set(observation.value.renamed.map((entry) => entry.from));
  const untracked = new Set(observation.value.untrackedPaths ?? []);
  const toRead = new Set<RepoPath>([
    ...observation.value.changedPaths,
    ...observation.value.addedPaths,
    ...observation.value.renamed.map((entry) => entry.to),
    // Refresh is an exact reread of admitted membership, not another way
    // to admit an unobserved path. New files are already supplied by the
    // observation above; deleted or excluded files must stay retired.
    ...[...forceExactPaths].filter((repoPath) => byPath.has(repoPath)),
  ]);

  for (const repoPath of [...toRead].sort()) {
    if (deleted.has(repoPath) || renamedFrom.has(repoPath) || !includePath(repoPath)) continue;
    const exact = yield* files.readExact(rootPath, repoPath);
    if (exact._tag === 'Err') {
      return exact.error.code === 'FILE_NOT_FOUND'
        ? err(domainError('WORKTREE_RACED', 'repo_path', 'workspace path changed after Git observation'))
        : exact;
    }
    const prior = byPath.get(repoPath);
    byPath.set(repoPath, {
      repoPath,
      sourceDigest: exact.value.digest,
      sizeBytes: exact.value.sizeBytes ?? exact.value.bytes.byteLength,
      ...(exact.value.mtimeMs === undefined
        ? (prior?.mtimeMs === undefined ? {} : { mtimeMs: prior.mtimeMs })
        : { mtimeMs: exact.value.mtimeMs }),
      state: untracked.has(repoPath) ? 'untracked' : prior?.state ?? renameState.get(repoPath) ?? 'tracked',
    });
  }

  const manifest = workspaceManifestFromFiles({
    headRevision: observation.value.headRevision,
    scopeFingerprint: current.scopeFingerprint,
    files: [...byPath.values()],
    removedPaths: observation.value.deletedPaths,
  });
  const delta = diffWorkspaceManifests(current, manifest);
  return ok({
    changed: manifest.headRevision !== current.headRevision || deltaHasChanges(delta),
    manifest,
    delta,
    workingContext: {
      headRevision: observation.value.headRevision,
      ...(observation.value.branch === undefined ? {} : { branch: observation.value.branch }),
      stagedPaths: observation.value.stagedPaths ?? [],
      unstagedPaths: observation.value.unstagedPaths ?? [],
      untrackedPaths: observation.value.untrackedPaths ?? [],
      deletedPaths: observation.value.deletedPaths,
    },
  });
});
