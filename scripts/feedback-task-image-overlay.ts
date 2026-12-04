import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { cp, lstat, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const optionalStat = async (path: string) => {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
};
const assertOverlayInputs = async (task: string): Promise<void> => {
  if (!(await lstat(task)).isDirectory() || !(await lstat(join(task, 'task.toml'))).isFile()) {
    throw new Error('BLOCKED: task directory and task.toml must not be symlinks');
  }
  const environment = await optionalStat(join(task, 'environment'));
  if (environment !== undefined && !environment.isDirectory()) {
    throw new Error('BLOCKED: task environment directory must not be a symlink');
  }
};
const isInside = (parent: string, child: string): boolean => {
  const path = relative(parent, child);
  return path === '' || (!isAbsolute(path) && path !== '..' && !path.startsWith('../') && !path.startsWith('..\\'));
};

// Resolve the nearest existing ancestor before creating any directories.
const resolveOverlayTarget = async (path: string): Promise<string> => {
  if (await optionalStat(path) !== undefined) return realpath(path);
  const parent = dirname(path);
  if (parent === path) throw new Error('BLOCKED: runtime task overlay has no existing ancestor');
  return join(await resolveOverlayTarget(parent), basename(path));
};

export interface PinnedTaskImageOverlay {
  readonly taskPath: string;
  readonly sourceTaskTomlSha256: string;
  readonly effectiveTaskTomlSha256: string;
  readonly image: string;
}

/**
 * Harbor reads docker_image from [environment] in task.toml. Inspecting a
 * local image does NOT select it for a Harbor trial. Stage a derivative,
 * digest-pinned task outside the authoritative checkout instead of editing
 * any original benchmark task files.
 */
export const stagePinnedTaskImageOverlay = async (
  source: string,
  target: string,
  reference: string,
  digest: string,
  pinnedImageReference?: string,
): Promise<PinnedTaskImageOverlay> => {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:/-]*$/u.test(reference) || !/^sha256:[a-f0-9]{64}$/u.test(digest)) {
    throw new Error('BLOCKED: pinned task image reference or digest is invalid');
  }
  const lastColon = reference.lastIndexOf(':');
  const imageName = lastColon > reference.lastIndexOf('/') ? reference.slice(0, lastColon) : reference;
  const defaultPinnedImageReference = imageName + '@' + digest;
  const resolvedImageReference = pinnedImageReference ?? defaultPinnedImageReference;
  if (resolvedImageReference !== defaultPinnedImageReference && resolvedImageReference !== digest) {
    throw new Error('BLOCKED: runtime image locator does not match its verified immutable digest');
  }
  if (existsSync(target) || await optionalStat(target) !== undefined) throw new Error('BLOCKED: runtime task overlay already exists');
  await assertOverlayInputs(source);
  const canonicalSource = await realpath(source);
  const sourceToml = await readFile(join(source, 'task.toml'));
  const lines = sourceToml.toString('utf8').split(/\r?\n/u);
  const start = lines.findIndex((line) => /^\[environment\]\s*$/u.test(line));
  if (start < 0) throw new Error('BLOCKED: task lacks [environment] for pinned image selection');
  const endOffset = lines.slice(start + 1).findIndex((line) => /^\s*\[/u.test(line));
  const end = endOffset < 0 ? lines.length : start + 1 + endOffset;
  const before = lines.slice(0, start + 1);
  const inside = lines.slice(start + 1, end)
    .filter((line) => !/^\s*docker_image\s*=/u.test(line));
  const after = lines.slice(end);
  const effectiveToml = [...before, `docker_image = "${resolvedImageReference}"`, ...inside, ...after].join('\n');
  // Check lexical and canonical placement before copying. A symlinked
  // output parent must not turn a derivative into a source-tree mutation.
  const canonicalTarget = await resolveOverlayTarget(resolve(target));
  if (isInside(canonicalSource, resolve(target)) || isInside(canonicalSource, canonicalTarget)) {
    throw new Error('BLOCKED: runtime task overlay must be outside the source task');
  }
  await mkdir(dirname(canonicalTarget), { recursive: true });
  if (await realpath(dirname(canonicalTarget)) !== dirname(canonicalTarget)) {
    throw new Error('BLOCKED: runtime task overlay parent changed during staging');
  }
  await mkdir(canonicalTarget);
  await cp(canonicalSource, canonicalTarget, { recursive: true, force: false, errorOnExist: true, dereference: false });
  // Recheck the copied leaves before any mutation; do not follow a copied
  // symlink if the authoritative input changed during copying.
  await assertOverlayInputs(canonicalTarget);
  if (sha256(await readFile(join(canonicalTarget, 'task.toml'))) !== sha256(sourceToml)) {
    throw new Error('BLOCKED: task.toml changed during overlay staging');
  }
  // An existing Dockerfile would otherwise permit fallback to a build path.
  const dockerfile = join(canonicalTarget, 'environment', 'Dockerfile');
  if (await optionalStat(dockerfile) !== undefined) await rm(dockerfile);
  await rm(join(canonicalTarget, 'task.toml'));
  await writeFile(join(canonicalTarget, 'task.toml'), effectiveToml, { encoding: 'utf8', flag: 'wx' });
  return {
    taskPath: target,
    sourceTaskTomlSha256: sha256(sourceToml),
    effectiveTaskTomlSha256: sha256(Buffer.from(effectiveToml, 'utf8')),
    image: resolvedImageReference,
  };
};
