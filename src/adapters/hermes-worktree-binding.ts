import { execFileSync } from 'node:child_process';
import { lstatSync, realpathSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

// A worktree selector is not a filesystem capability. Only native Hermes
// worktrees registered by Git in this operator-owned checkout are admitted.
const selector = /^hermes-worktree:(?:\.worktrees\/subagent-[A-Za-z0-9_-]+)(?:\/\.worktrees\/subagent-[A-Za-z0-9_-]+)*$/u;
const git = (root: string, ...args: string[]): string => {
  const env = { ...process.env };
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE']) delete env[key];
  return execFileSync('git', ['--no-optional-locks', '-C', root, ...args], {
    env, encoding: 'utf8', timeout: 5000, maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
  });
};
const identity = (path: string): string => {
  const stat = statSync(path);
  return [stat.dev, stat.ino, stat.birthtimeMs].join(':');
};
const common = (root: string): string =>
  realpathSync(git(root, 'rev-parse', '--path-format=absolute', '--git-common-dir').trim());
export const verifyHermesRoot = (hostRoot: string, primaryRoot: string): void => {
  if (resolve(hostRoot) !== hostRoot || realpathSync(hostRoot) !== hostRoot
    || identity(hostRoot) !== identity(primaryRoot)
    || realpathSync(git(hostRoot, 'rev-parse', '--show-toplevel').trim()) !== hostRoot) {
    throw new Error('Hermes worktree root must be the same canonical mounted Git checkout as ACE primary workspace');
  }
};
export const resolveHermesWorktree = (hostRoot: string, id: string): { root: string; identity: string } | undefined => {
  if (id.length > 512 || !selector.test(id)) return undefined;
  try {
    const path = join(hostRoot, id.slice('hermes-worktree:'.length));
    if (realpathSync(path) !== path || !lstatSync(join(path, '.git')).isFile()
      || realpathSync(git(path, 'rev-parse', '--show-toplevel').trim()) !== path
      || common(path) !== common(hostRoot)) return undefined;
    const registered = git(hostRoot, 'worktree', 'list', '--porcelain', '-z')
      .split('\0').some((entry) => entry === 'worktree ' + path);
    if (!registered) return undefined;
    const admin = realpathSync(git(path, 'rev-parse', '--absolute-git-dir').trim());
    return { root: path, identity: identity(path) + ':' + identity(admin) };
  } catch { return undefined; }
};
