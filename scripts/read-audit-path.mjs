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
export const isAdvisoryDocumentation = (path) => {
  if (!(path === 'README.md' || /^(?:docs|benchmarks\/reports)\/.+\.(?:md|mdx|rst|txt)$/iu.test(path))
      || /(?:^|\/)(?:AGENTS|SKILL|SOUL|TOOLS)\.md$/iu.test(path)) return false;
  const info = lstatSync(path);
  return info.isFile() && (info.mode & 0o111) === 0;
};
