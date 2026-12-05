import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const run = (...args) => spawnSync(process.execPath, ['infra/deployment/e2e-gitops-local.mjs', ...args], { encoding: 'utf8', timeout: 10_000 });

test('local GitOps E2E refuses to run without one explicit release version', () => {
  const missing = run();
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /--version <major\.infra\.logic>/u);
  const duplicate = run('--version', '0.1.0', '--version', '0.1.0');
  assert.notEqual(duplicate.status, 0);
  assert.match(duplicate.stderr, /--version <major\.infra\.logic>/u);
});

test('local GitOps E2E requires a clean protected-main checkout before cluster access', () => {
  const result = run('--version', '99.0.0');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /clean release checkout|protected main branch/u);
  assert.doesNotMatch(result.stderr, /kubectl|containerd|sudo/u);
});
