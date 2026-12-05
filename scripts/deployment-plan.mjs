#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const readJson = (relativePath) => JSON.parse(readFileSync(resolve(root, relativePath), 'utf8'));
const imageBuildInputs = readJson('infra/release/image-build-inputs.json');
const componentOrder = imageBuildInputs.componentOrder;
const imageInputs = imageBuildInputs.images;
const deploymentTargets = readJson('infra/deployment/deployment-targets.json');

const matchesInput = (path, input) => input.endsWith('/')
  ? path.startsWith(input)
  : path === input;

export const selectImageTargets = (changedPaths) => {
  if (!Array.isArray(changedPaths) || changedPaths.some((path) => typeof path !== 'string')) {
    throw new TypeError('changed paths must be an array of strings');
  }
  if (changedPaths.length === 0) throw new Error('no changed paths were provided');
  const selected = componentOrder.filter((component) => imageInputs[component]
    .some((input) => changedPaths.some((path) => matchesInput(path, input))));
  const unclassified = changedPaths.filter((path) => !selected.some((component) =>
    imageInputs[component].some((input) => matchesInput(path, input)))
    && !imageBuildInputs.nonImageInputs.some((input) => matchesInput(path, input)));
  if (unclassified.length > 0) {
    throw new Error(`unclassified changed path(s): ${unclassified.join(', ')}`);
  }
  return selected;
};

export const resolveDeploymentTarget = (targetKey) => {
  if (typeof targetKey !== 'string' || targetKey.trim().length === 0) {
    throw new TypeError('deployment target key is required');
  }
  const target = deploymentTargets.targets[targetKey];
  if (target === undefined) throw new Error(`unknown deployment target: ${targetKey}`);
  const strategy = deploymentTargets.strategies[target.strategy];
  if (strategy === undefined) throw new Error(`deployment target ${targetKey} references unknown strategy: ${target.strategy}`);
  return { targetKey, ...target, strategy: target.strategy, strategyKind: strategy.kind };
};

export const updateDigestVariable = (source, variableName, digest) => {
  if (!/^sha256:[a-f0-9]{64}$/u.test(digest)) throw new TypeError('invalid image digest');
  if (!/^[A-Z][A-Z0-9_]*$/u.test(variableName)) throw new TypeError('invalid image digest variable');
  const marker = new RegExp(`^(\\s*${variableName}:\\s*)"sha256:[a-f0-9]{64}"(\\s*(?:#.*)?)$`, 'gmu');
  const matches = [...source.matchAll(marker)];
  if (matches.length !== 1) throw new Error(`expected exactly one image digest marker for ${variableName}; found ${matches.length}`);
  return source.replace(marker, `$1"${digest}"$2`);
};

export const validateImageDigests = (targetKey, source) => {
  const target = resolveDeploymentTarget(targetKey);
  const imageDigests = {};
  for (const [image, variableName] of Object.entries(target.imageDigestVariables ?? {})) {
    const marker = new RegExp(`^\\s*${variableName}:\\s*"(sha256:[a-f0-9]{64})"\\s*$`, 'gmu');
    const matches = [...source.matchAll(marker)];
    if (matches.length !== 1) throw new Error(`expected exactly one image digest marker for ${variableName}; found ${matches.length}`);
    const digest = matches[0][1];
    if (/^sha256:0{64}$/u.test(digest)) throw new Error(`${image.toUpperCase()} image digest is not publishable until its first GHCR promotion is merged`);
    imageDigests[image] = digest;
  }
  return imageDigests;
};

export const updateDeploymentImageDigest = (targetKey, image, digest) => {
  const target = resolveDeploymentTarget(targetKey);
  const variableName = target.imageDigestVariables?.[image];
  if (variableName === undefined) throw new Error(`unknown image for deployment target ${targetKey}: ${image}`);
  const digestPath = resolve(root, target.digestFile);
  const relativePath = relative(root, digestPath);
  if (relativePath.length === 0 || relativePath.startsWith('..') || isAbsolute(relativePath)) {
    throw new Error(`digest file escapes repository root: ${target.digestFile}`);
  }
  if (lstatSync(digestPath).isSymbolicLink() || !statSync(digestPath).isFile()) {
    throw new Error(`digest file is not a regular non-symlink file: ${target.digestFile}`);
  }
  const source = readFileSync(digestPath, 'utf8');
  const updated = updateDigestVariable(source, variableName, digest);
  if (updated === source) return { targetKey, image, digest, changed: false };
  const temporary = `${digestPath}.${process.pid}.tmp`;
  const mode = statSync(digestPath).mode & 0o777;
  writeFileSync(temporary, updated, { encoding: 'utf8', flag: 'wx', mode });
  try {
    renameSync(temporary, digestPath);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
  return { targetKey, image, digest, changed: true };
};

const parseArgs = (args) => {
  const [command, ...rest] = args;
  if (command === 'resolve-target' && rest.length === 1) return { command, targetKey: rest[0] };
  if (command === 'validate-images' && rest.length === 1) return { command, targetKey: rest[0] };
  if (command === 'update-image-digest' && rest.length === 6
    && rest[0] === '--target' && rest[2] === '--image' && rest[4] === '--digest') {
    return { command, targetKey: rest[1], image: rest[3], digest: rest[5] };
  }
  if (command === 'select-images') {
    const changedJsonIndex = rest.indexOf('--changed-paths-json');
    if (changedJsonIndex >= 0 && rest.length === changedJsonIndex + 2) {
      return { command, changedPaths: JSON.parse(rest[changedJsonIndex + 1]) };
    }
    const baseIndex = rest.indexOf('--base');
    const headIndex = rest.indexOf('--head');
    if (baseIndex >= 0 && headIndex >= 0 && rest.length === 4) {
      const base = rest[baseIndex + 1];
      const head = rest[headIndex + 1];
      if (!/^[a-f0-9]{40,64}$/iu.test(base) || !/^[a-f0-9]{40,64}$/iu.test(head)) {
        throw new TypeError('base and head must be exact Git commit IDs');
      }
      const output = execFileSync('git', ['diff', '--name-only', '-z', base, head, '--'], { cwd: root });
      return { command, changedPaths: output.toString('utf8').split('\0').filter(Boolean) };
    }
  }
  throw new Error('usage: deployment-plan.mjs resolve-target <target-key> | validate-images <target-key> | select-images --base <sha> --head <sha> | select-images --changed-paths-json <json-array> | update-image-digest --target <key> --image <name> --digest sha256:<64-hex>');
};

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const request = parseArgs(process.argv.slice(2));
    const result = request.command === 'resolve-target'
      ? resolveDeploymentTarget(request.targetKey)
      : request.command === 'validate-images'
        ? validateImageDigests(request.targetKey, readFileSync(resolve(root, resolveDeploymentTarget(request.targetKey).digestFile), 'utf8'))
      : request.command === 'update-image-digest'
        ? updateDeploymentImageDigest(request.targetKey, request.image, request.digest)
        : { images: selectImageTargets(request.changedPaths) };
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : 'deployment plan failed'}\n`);
    process.exitCode = error instanceof Error && (error.message.startsWith('unknown deployment target:')
      || error.message.startsWith('unknown image for deployment target')
      || error.message.startsWith('unclassified changed path')) ? 2 : 1;
  }
}
