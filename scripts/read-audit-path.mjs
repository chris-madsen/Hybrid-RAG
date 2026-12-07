import { execFileSync } from 'node:child_process';
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readlinkSync } from 'node:fs';

const noFollow = constants.O_NOFOLLOW;
if (typeof noFollow !== 'number') {
  throw new Error('Policy audits require a filesystem with O_NOFOLLOW support.');
}

export const readAuditPathBytes = (path) => {
  let descriptor;
  try {
    descriptor = openSync(path, constants.O_RDONLY | noFollow | (constants.O_NONBLOCK ?? 0));
    if (!fstatSync(descriptor).isFile()) return null;
    return readFileSync(descriptor);
  } catch (error) {
    if (error?.code === 'ELOOP') return readlinkSync(path, { encoding: 'buffer' });
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null;
    throw error;
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
};

// Ordinary prose is advisory, never an exception for executable files,
// symlinks, active specifications, agent instructions or runtime inputs.
export const isOrdinaryDocumentationPath = (path) =>
  (path === 'README.md' || /^(?:docs|benchmarks\/reports)\/.+\.(?:md|mdx|rst|txt)$/iu.test(path))
  && !/(?:^|\/)(?:AGENTS|SKILL|SOUL|TOOLS)\.md$/iu.test(path);
export const isAdvisoryDocumentation = (path) => {
  if (!isOrdinaryDocumentationPath(path)) return false;
  const info = lstatSync(path);
  return info.isFile() && (info.mode & 0o111) === 0;
};

const git = (...args) => execFileSync('git', args, {encoding: 'utf8'});
// Classify both sides of renames and all Git modes. In PR CI inspect the
// checked-out merge tree, but only after binding both of its parents.
export const resolveAuditComparison = (base, head) => {
  if (![base, head].every((sha) => /^[0-9a-f]{40}$/u.test(sha ?? ''))) {
    throw new Error('Missing or invalid PR commit identity for audit scope');
  }
  const checkout = git('rev-parse', 'HEAD').trim();
  const parents = git('show', '-s', '--format=%P', 'HEAD').trim().split(' ');
  let target;
  let diffBase = base;
  // A PR event can retain its original base SHA while GitHub refreshes the
  // synthetic merge commit after main advances. Bind to the exact PR head
  // parent, then diff against that merge commit's current base parent.
  if (parents.length === 2 && parents[1] === head) {
    target = checkout;
    diffBase = parents[0];
    if (diffBase !== base) {
      try {
        git('merge-base', '--is-ancestor', base, diffBase);
      } catch {
        throw new Error('Audit merge base is not a verified descendant of the PR event base');
      }
    }
  } else if (checkout === head) {
    // Direct-head checks must compare the PR's changes, not changes made
    // independently on the base branch. Require a unique common ancestor.
    let common;
    try {
      common = git('merge-base', '--all', base, head).trim().split(/\s+/u);
    } catch {
      throw new Error('Audit direct head has no verified common ancestor with the PR event base');
    }
    if (common.length !== 1 || !/^[0-9a-f]{40}$/u.test(common[0])) {
      throw new Error('Audit direct head has no unique verified common ancestor');
    }
    target = head;
    diffBase = common[0];
  } else throw new Error('Audit checkout does not match PR head or bound merge tree');
  return { base: diffBase, target };
};

export const documentationOnlyPaths = (base, head) => {
  const comparison = resolveAuditComparison(base, head);
  const records = git('diff', '--raw', '--no-renames', '-z', comparison.base, comparison.target).split('\0');
  if (records.pop() !== '' || records.length % 2 !== 0) throw new Error('Invalid Git diff records');
  const docs = [];
  for (let i = 0; i < records.length; i += 2) {
    const meta = /^:(\d{6}) (\d{6}) [0-9a-f]+ [0-9a-f]+ ([ADM])$/u.exec(records[i]);
    const path = records[i + 1];
    if (!meta || !isOrdinaryDocumentationPath(path)
        || ![meta[1], meta[2]].every((mode) => mode === '000000' || mode === '100644')) return null;
    docs.push(path);
  }
  return docs.length ? new Set(docs) : null;
};
export const selectAuditPaths = (tracked, env = process.env) => {
  if (!env.ACE_AUDIT_PR_BASE_SHA && !env.ACE_AUDIT_PR_HEAD_SHA) return tracked;
  const docs = documentationOnlyPaths(env.ACE_AUDIT_PR_BASE_SHA, env.ACE_AUDIT_PR_HEAD_SHA);
  if (!docs) return tracked;
  console.warn('[audit] Documentation-only PR: scan changed prose; unrelated implementation is out of scope.');
  return tracked.filter((path) => docs.has(path));
};
