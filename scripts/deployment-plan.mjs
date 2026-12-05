#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { closeSync, constants, fstatSync, openSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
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
  const target = Object.hasOwn(deploymentTargets.targets, targetKey) ? deploymentTargets.targets[targetKey] : undefined;
  if (target === undefined) throw new Error(`unknown deployment target: ${targetKey}`);
  const strategy = Object.hasOwn(deploymentTargets.strategies, target.strategy) ? deploymentTargets.strategies[target.strategy] : undefined;
  if (strategy === undefined) throw new Error(`deployment target ${targetKey} references unknown strategy: ${target.strategy}`);
  return { targetKey, ...target, strategy: target.strategy, strategyKind: strategy.kind };
};

export const updateDigestVariable = (source, variableName, digest) => {
  if (!/^sha256:[a-f0-9]{64}$/u.test(digest) || /^sha256:0{64}$/u.test(digest)) throw new TypeError('invalid image digest');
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

export const updateDeploymentImageDigest = (targetKey, image, digest, sourceSha) => {
  const target = resolveDeploymentTarget(targetKey);
  const variableName = Object.hasOwn(target.imageDigestVariables ?? {}, image) ? target.imageDigestVariables[image] : undefined;
  if (variableName === undefined) throw new Error(`unknown image for deployment target ${targetKey}: ${image}`);
  const digestPath = resolve(root, target.digestFile);
  const relativePath = relative(root, digestPath);
  if (relativePath.length === 0 || relativePath.startsWith('..') || isAbsolute(relativePath)) {
    throw new Error(`digest file escapes repository root: ${target.digestFile}`);
  }
  // The committed deployment map is read only in a trusted, clean checkout.
  // Read and inspect the same descriptor, never check a pathname then reopen it.
  if (realpathSync(dirname(digestPath)) !== dirname(digestPath)) {
    throw new Error('digest file has a symlinked parent');
  }
  const fd = openSync(digestPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let source;
  let mode;
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error('digest file is not regular');
    mode = stat.mode & 0o777;
    source = readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
  let updated = updateDigestVariable(source, variableName, digest);
  if (sourceSha !== undefined) {
    if (!/^[a-f0-9]{40}$/u.test(sourceSha) || /^0{40}$/u.test(sourceSha)) throw new Error('invalid image source SHA');
    const marker = new RegExp(`^([ \\t]*${variableName.replace('_DIGEST', '_SOURCE_SHA')}:[ \\t]*)"[a-f0-9]{40}"([ \\t]*)#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { closeSync, constants, fstatSync, openSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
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
  const target = Object.hasOwn(deploymentTargets.targets, targetKey) ? deploymentTargets.targets[targetKey] : undefined;
  if (target === undefined) throw new Error(`unknown deployment target: ${targetKey}`);
  const strategy = Object.hasOwn(deploymentTargets.strategies, target.strategy) ? deploymentTargets.strategies[target.strategy] : undefined;
  if (strategy === undefined) throw new Error(`deployment target ${targetKey} references unknown strategy: ${target.strategy}`);
  return { targetKey, ...target, strategy: target.strategy, strategyKind: strategy.kind };
};

export const updateDigestVariable = (source, variableName, digest) => {
  if (!/^sha256:[a-f0-9]{64}$/u.test(digest) || /^sha256:0{64}$/u.test(digest)) throw new TypeError('invalid image digest');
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

export const updateDeploymentImageDigest = (targetKey, image, digest, sourceSha) => {
  const target = resolveDeploymentTarget(targetKey);
  const variableName = Object.hasOwn(target.imageDigestVariables ?? {}, image) ? target.imageDigestVariables[image] : undefined;
  if (variableName === undefined) throw new Error(`unknown image for deployment target ${targetKey}: ${image}`);
  const digestPath = resolve(root, target.digestFile);
  const relativePath = relative(root, digestPath);
  if (relativePath.length === 0 || relativePath.startsWith('..') || isAbsolute(relativePath)) {
    throw new Error(`digest file escapes repository root: ${target.digestFile}`);
  }
, 'gmu');
    if ([...updated.matchAll(marker)].length !== 1) throw new Error('missing or duplicate image source marker');
    updated = updated.replace(marker, `$1"${sourceSha}"$2`);
  }
  if (updated === source) return { targetKey, image, digest, changed: false };
  const temporary = `${digestPath}.${process.pid}.tmp`;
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
  if (command === 'update-image-digest' && (rest.length === 6 || (rest.length === 8 && rest[6] === '--source'))
    && rest[0] === '--target' && rest[2] === '--image' && rest[4] === '--digest') {
    return { command, targetKey: rest[1], image: rest[3], digest: rest[5], sourceSha: rest[7] };
  }
  if (command === 'select-pending-images' && rest.length === 1 && /^[a-f0-9]{40}$/u.test(rest[0])) {
    const head = rest[0];
    const target = resolveDeploymentTarget('local-k3s');
    const source = readFileSync(resolve(root, target.digestFile), 'utf8');
    const images = componentOrder.filter((component) => {
      const variable = target.imageDigestVariables[component].replace('_DIGEST', '_SOURCE_SHA');
      const matches = [...source.matchAll(new RegExp(`^[ \\t]*${variable}:[ \\t]*"([a-f0-9]{40})"[ \\t]*#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { closeSync, constants, fstatSync, openSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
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
  const target = Object.hasOwn(deploymentTargets.targets, targetKey) ? deploymentTargets.targets[targetKey] : undefined;
  if (target === undefined) throw new Error(`unknown deployment target: ${targetKey}`);
  const strategy = Object.hasOwn(deploymentTargets.strategies, target.strategy) ? deploymentTargets.strategies[target.strategy] : undefined;
  if (strategy === undefined) throw new Error(`deployment target ${targetKey} references unknown strategy: ${target.strategy}`);
  return { targetKey, ...target, strategy: target.strategy, strategyKind: strategy.kind };
};

export const updateDigestVariable = (source, variableName, digest) => {
  if (!/^sha256:[a-f0-9]{64}$/u.test(digest) || /^sha256:0{64}$/u.test(digest)) throw new TypeError('invalid image digest');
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

export const updateDeploymentImageDigest = (targetKey, image, digest, sourceSha) => {
  const target = resolveDeploymentTarget(targetKey);
  const variableName = Object.hasOwn(target.imageDigestVariables ?? {}, image) ? target.imageDigestVariables[image] : undefined;
  if (variableName === undefined) throw new Error(`unknown image for deployment target ${targetKey}: ${image}`);
  const digestPath = resolve(root, target.digestFile);
  const relativePath = relative(root, digestPath);
  if (relativePath.length === 0 || relativePath.startsWith('..') || isAbsolute(relativePath)) {
    throw new Error(`digest file escapes repository root: ${target.digestFile}`);
  }
  // The committed deployment map is read only in a trusted, clean checkout.
  // Read and inspect the same descriptor, never check a pathname then reopen it.
  if (realpathSync(dirname(digestPath)) !== dirname(digestPath)) {
    throw new Error('digest file has a symlinked parent');
  }
  const fd = openSync(digestPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let source;
  let mode;
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error('digest file is not regular');
    mode = stat.mode & 0o777;
    source = readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
  let updated = updateDigestVariable(source, variableName, digest);
  if (sourceSha !== undefined) {
    if (!/^[a-f0-9]{40}$/u.test(sourceSha) || /^0{40}$/u.test(sourceSha)) throw new Error('invalid image source SHA');
    const marker = new RegExp(`^([ \\t]*${variableName.replace('_DIGEST', '_SOURCE_SHA')}:[ \\t]*)"[a-f0-9]{40}"([ \\t]*)#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { closeSync, constants, fstatSync, openSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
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
  const target = Object.hasOwn(deploymentTargets.targets, targetKey) ? deploymentTargets.targets[targetKey] : undefined;
  if (target === undefined) throw new Error(`unknown deployment target: ${targetKey}`);
  const strategy = Object.hasOwn(deploymentTargets.strategies, target.strategy) ? deploymentTargets.strategies[target.strategy] : undefined;
  if (strategy === undefined) throw new Error(`deployment target ${targetKey} references unknown strategy: ${target.strategy}`);
  return { targetKey, ...target, strategy: target.strategy, strategyKind: strategy.kind };
};

export const updateDigestVariable = (source, variableName, digest) => {
  if (!/^sha256:[a-f0-9]{64}$/u.test(digest) || /^sha256:0{64}$/u.test(digest)) throw new TypeError('invalid image digest');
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

export const updateDeploymentImageDigest = (targetKey, image, digest, sourceSha) => {
  const target = resolveDeploymentTarget(targetKey);
  const variableName = Object.hasOwn(target.imageDigestVariables ?? {}, image) ? target.imageDigestVariables[image] : undefined;
  if (variableName === undefined) throw new Error(`unknown image for deployment target ${targetKey}: ${image}`);
  const digestPath = resolve(root, target.digestFile);
  const relativePath = relative(root, digestPath);
  if (relativePath.length === 0 || relativePath.startsWith('..') || isAbsolute(relativePath)) {
    throw new Error(`digest file escapes repository root: ${target.digestFile}`);
  }
, 'gmu');
    if ([...updated.matchAll(marker)].length !== 1) throw new Error('missing or duplicate image source marker');
    updated = updated.replace(marker, `$1"${sourceSha}"$2`);
  }
  if (updated === source) return { targetKey, image, digest, changed: false };
  const temporary = `${digestPath}.${process.pid}.tmp`;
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
  if (command === 'update-image-digest' && (rest.length === 6 || (rest.length === 8 && rest[6] === '--source'))
    && rest[0] === '--target' && rest[2] === '--image' && rest[4] === '--digest') {
    return { command, targetKey: rest[1], image: rest[3], digest: rest[5], sourceSha: rest[7] };
  }
, 'gmu'))];
      if (matches.length !== 1) throw new Error(`missing or duplicate source marker: ${variable}`);
      const base = matches[0][1];
      if (/^0{40}$/u.test(base)) return true;
      execFileSync('git', ['merge-base', '--is-ancestor', base, head], { cwd: root });
      const paths = execFileSync('git', ['diff', '--no-renames', '--name-only', '-z', base, head, '--'], { cwd: root })
        .toString('utf8').split('\\0').filter(Boolean);
      return selectImageTargets(paths).includes(component);
    });
    return { command, images };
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
      const output = execFileSync('git', ['diff', '--no-renames', '--name-only', '-z', base, head, '--'], { cwd: root });
      return { command, changedPaths: output.toString('utf8').split('\0').filter(Boolean) };
    }
  }
  throw new Error('usage: deployment-plan.mjs resolve-target <target-key> | validate-images <target-key> | select-pending-images <sha> | select-images --base <sha> --head <sha> | select-images --changed-paths-json <json-array> | update-image-digest --target <key> --image <name> --digest sha256:<64-hex> [--source <sha>]');
};

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const request = parseArgs(process.argv.slice(2));
    const result = request.command === 'resolve-target'
      ? resolveDeploymentTarget(request.targetKey)
      : request.command === 'select-pending-images' ? { images: request.images }
      : request.command === 'validate-images'
        ? validateImageDigests(request.targetKey, readFileSync(resolve(root, resolveDeploymentTarget(request.targetKey).digestFile), 'utf8'))
      : request.command === 'update-image-digest'
        ? updateDeploymentImageDigest(request.targetKey, request.image, request.digest, request.sourceSha)
        : { images: selectImageTargets(request.changedPaths) };
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : 'deployment plan failed'}\n`);
    process.exitCode = error instanceof Error && (error.message.startsWith('unknown deployment target:')
      || error.message.startsWith('unknown image for deployment target')
      || error.message.startsWith('unclassified changed path')) ? 2 : 1;
  }
}
