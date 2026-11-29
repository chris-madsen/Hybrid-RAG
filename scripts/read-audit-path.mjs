import { closeSync, constants, fstatSync, openSync, readFileSync, readlinkSync } from 'node:fs';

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
