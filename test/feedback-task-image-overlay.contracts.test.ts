import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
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
