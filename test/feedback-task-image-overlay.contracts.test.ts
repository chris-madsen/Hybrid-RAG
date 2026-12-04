import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { stagePinnedTaskImageOverlay } from '../scripts/feedback-task-image-overlay.js';

test('pinned task image overlay removes tags and keeps registry ports before adding its digest', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ace-task-image-overlay-'));
  const digest = 'sha256:' + 'a'.repeat(64);
  const cases = [
    ['swebench/example:latest', 'swebench/example'],
    ['registry.example:5000/swebench/example:latest', 'registry.example:5000/swebench/example'],
  ] as const;

  try {
    for (const [index, [reference, imageName]] of cases.entries()) {
      const source = join(root, 'source-' + index);
      const target = join(root, 'prepared', 'task-' + index);
      const sourceToml = '[environment]\ndocker_image = "' + reference + '"\ncpus = 1\n';
      await mkdir(join(source, 'environment'), { recursive: true });
      await writeFile(join(source, 'task.toml'), sourceToml, 'utf8');
      await writeFile(join(source, 'environment', 'Dockerfile'), 'FROM ubuntu:24.04\n', 'utf8');

      const result = await stagePinnedTaskImageOverlay(source, target, reference, digest);

      assert.equal(result.image, imageName + '@' + digest);
      const taskToml = await readFile(join(target, 'task.toml'), 'utf8');
      assert.ok(taskToml.includes('docker_image = "' + imageName + '@' + digest + '"'));
      assert.equal(await readFile(join(source, 'task.toml'), 'utf8'), sourceToml);
      assert.equal(existsSync(join(target, 'environment', 'Dockerfile')), false);
      await assert.rejects(() => stagePinnedTaskImageOverlay(source, target, reference, digest), /runtime task overlay already exists/u);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('pinned task overlay never mutates authoritative inputs through symbolic links', {
  skip: process.platform === 'win32',
}, async () => {
  const root = await mkdtemp(join(tmpdir(), 'ace-task-image-links-'));
  const reference = 'swebench/example:latest';
  const digest = 'sha256:' + 'b'.repeat(64);
  const source = join(root, 'source');
  const original = join(root, 'authoritative');
  const toml = '[environment]\ndocker_image = "' + reference + '"\n';
  try {
    await mkdir(source);
    await mkdir(original);
    await writeFile(join(original, 'task.toml'), toml);
    await writeFile(join(original, 'Dockerfile'), 'FROM ubuntu:24.04\n');
    await symlink(join(original, 'task.toml'), join(source, 'task.toml'));
    await assert.rejects(() => stagePinnedTaskImageOverlay(source, join(root, 'first'), reference, digest), /must not be symlinks/u);
    assert.equal(await readFile(join(original, 'task.toml'), 'utf8'), toml);
    await rm(join(source, 'task.toml'));
    await writeFile(join(source, 'task.toml'), toml);
    await symlink(original, join(source, 'environment'));
    await assert.rejects(() => stagePinnedTaskImageOverlay(source, join(root, 'second'), reference, digest), /must not be a symlink/u);
    assert.equal(await readFile(join(original, 'Dockerfile'), 'utf8'), 'FROM ubuntu:24.04\n');
    await rm(join(source, 'environment'));
    await symlink(source, join(root, 'output-link'));
    await assert.rejects(() => stagePinnedTaskImageOverlay(source, join(root, 'output-link', 'derived'), reference, digest), /outside the source task/u);
    assert.equal(existsSync(join(source, 'derived')), false);
    await assert.rejects(() => stagePinnedTaskImageOverlay(source, join(root, 'output-link', 'new-parent', 'derived'), reference, digest), /outside the source task/u);
    assert.equal(existsSync(join(source, 'new-parent')), false);
    assert.equal(await readFile(join(source, 'task.toml'), 'utf8'), toml);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test('overlay returns its checked canonical destination, not a mutable parent alias', {
  skip: process.platform === 'win32',
}, async () => {
  const root = await mkdtemp(join(tmpdir(), 'ace-task-alias-'));
  try {
    const source = join(root, 'source');
    const destination = join(root, 'destination');
    const alias = join(root, 'alias');
    const reference = 'swebench/example:latest';
    await mkdir(source);
    await mkdir(destination);
    await writeFile(join(source, 'task.toml'), '[environment]\ndocker_image = "' + reference + '"\n');
    await symlink(destination, alias);
    const result = await stagePinnedTaskImageOverlay(source, join(alias, 'task'), reference, 'sha256:' + 'c'.repeat(64));
    await rm(alias);
    await symlink(source, alias);
    assert.equal(await readFile(join(result.taskPath, 'task.toml'), 'utf8'),
      '[environment]\ndocker_image = "swebench/example@sha256:' + 'c'.repeat(64) + '"\n');
    assert.equal(existsSync(join(source, 'task')), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});
