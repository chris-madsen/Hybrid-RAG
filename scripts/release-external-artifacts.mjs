import { createHash } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';

// The outer release aggregate has already passed schema/commit validation.
// Reopen every retained file at final release time: a hash *printed* in JSON
// is not proof that the corresponding bytes are still present and unchanged.
const object = (value) => typeof value === 'object' && value !== null && !Array.isArray(value) ? value : null;
const digest = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
const safePath = (value) => typeof value === 'string' && value.length > 0
  && !isAbsolute(value) && !value.includes('\\') && !value.includes('\0')
  && !value.split('/').some((part) => part === '' || part === '.' || part === '..');

export const verifyReleaseAggregateArtifactBytes = async (kind, document, repositoryRoot = process.cwd()) => {
  if (kind !== 'k3s-worktree' && kind !== 'backup-restore') {
    throw new TypeError('Unsupported hash-bound release aggregate kind');
  }
  if (process.platform !== 'linux') {
    throw new Error('BLOCKED: descriptor-bound release artifact verification requires Linux');
  }
  const value = object(document);
  if (!value || !Array.isArray(value.checks) || value.checks.length === 0) {
    throw new Error('BLOCKED: external release aggregate has no checks');
  }
  const root = await realpath(repositoryRoot);
  const seenPaths = new Set();
  const seenFileIdentities = new Set();
  let checkedCount = 0;
  const verify = async (entry, field) => {
    const artifact = object(entry);
    if (!artifact || !safePath(artifact.path) || !digest(artifact.sha256)) {
      throw new Error('BLOCKED: invalid retained artifact reference: ' + field);
    }
    const path = resolve(root, artifact.path);
    const inside = (target) => {
      const child = relative(root, target);
      return child.length > 0 && child !== '..' && !child.startsWith('..' + sep) && !isAbsolute(child);
    };
    if (!inside(path) || seenPaths.has(path)) {
      throw new Error('BLOCKED: escaped or repeated retained artifact path: ' + field);
    }
    seenPaths.add(path);
    // NOFOLLOW forbids a replacement leaf symlink. Verify the opened file's
    // resolved descriptor path before reading, so parent-directory symlinks
    // cannot redirect evidence to another filesystem location.
    const handle = await open(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
    try {
      const stat = await handle.stat();
      const resolved = await realpath('/proc/self/fd/' + handle.fd);
      if (!stat.isFile() || !inside(resolved)) {
        throw new Error('BLOCKED: retained evidence is not a regular in-workspace file: ' + field);
      }
      const identity = stat.dev + ':' + stat.ino;
      if (seenFileIdentities.has(identity)) {
        throw new Error('BLOCKED: repeated retained artifact inode: ' + field);
      }
      seenFileIdentities.add(identity);
      const hash = createHash('sha256');
      for await (const chunk of handle.createReadStream({ autoClose: false })) hash.update(chunk);
      if (hash.digest('hex') !== artifact.sha256) {
        throw new Error('BLOCKED: retained evidence digest mismatch: ' + field);
      }
      checkedCount++;
    } finally {
      await handle.close();
    }
  };
  for (const [index, raw] of value.checks.entries()) {
    const check = object(raw);
    if (!check || !Array.isArray(check.artifacts) || check.artifacts.length === 0) {
      throw new Error('BLOCKED: missing retained artifacts for external check ' + index);
    }
    for (const [number, item] of check.artifacts.entries()) {
      await verify(item, 'checks[' + index + '].artifacts[' + number + ']');
    }
  }
  if (kind === 'backup-restore') await verify(value.rawRun, 'rawRun');
  return { checkedCount, rawRunVerified: kind === 'backup-restore' };
};
