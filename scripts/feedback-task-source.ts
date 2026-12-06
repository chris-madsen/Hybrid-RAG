import { constants } from 'node:fs';
import { open } from 'node:fs/promises';

/** Read one regular file without following a symlink or racing a path recheck. */
export const readTaskTomlNoFollow = async (path: string): Promise<string> => {
  const noFollow = constants.O_NOFOLLOW;
  if (typeof noFollow !== 'number') throw new Error('O_NOFOLLOW is required for task.toml reads');
  const handle = await open(path, constants.O_RDONLY | noFollow | constants.O_NONBLOCK);
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile()) throw new Error('task.toml must be a regular file');
    return await handle.readFile('utf8');
  } finally {
    await handle.close();
  }
};
