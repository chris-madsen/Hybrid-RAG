import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdtempSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { gradeLiveResult, outcome, parseArgs } from '../scripts/run-local-e2e.mjs';

const sourceCommit = 'a'.repeat(40);
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');

function fixture(mode = 'smoke') {
  const runDirectory = mkdtempSync(join(tmpdir(), 'ace-e2e-test-'));
  const ids = ['hermes_session', 'cbm_tool_call', 'bifrost_physical_send', 'task_verifier'];
  if (mode === 'full') ids.push('tool_continuation', 'compaction_resume', 'source_freshness', 'policy_negative_case');
  const checks = {};
  for (const id of ids) {
    const bytes = Buffer.from(`trusted verifier observation ${id}\n`);
    writeFileSync(join(runDirectory, `${id}.json`), bytes);
    checks[id] = { status: 'PASS', evidence: { path: `${id}.json`, sha256: hash(bytes) } };
  }
  return { runDirectory, raw: { schemaVersion: 1, mode, sourceCommit, checks } };
}

test('CLI rejects unsupported options/modes', () => {
  assert.equal(parseArgs(['--mode', 'full']).mode, 'full');
  assert.equal(parseArgs(['--', '--mode', 'full']).mode, 'full');
  assert.throws(() => parseArgs(['--mode', 'pay-provider']), /Unsupported/);
  assert.throws(() => parseArgs(['--arbitrary', 'yes']), /Usage/);
});

test('smoke and full require every verified independent witness', () => {
  for (const mode of ['smoke', 'full']) {
    const { runDirectory, raw } = fixture(mode);
    assert.equal(gradeLiveResult(raw, { mode, sourceHead: sourceCommit, runDirectory }).status, 'PASS');
    const missing = structuredClone(raw);
    delete missing.checks.bifrost_physical_send;
    assert.equal(gradeLiveResult(missing, { mode, sourceHead: sourceCommit, runDirectory }).status, 'BLOCKED');
    const failed = structuredClone(raw);
    failed.checks.task_verifier.status = 'FAIL';
    assert.equal(gradeLiveResult(failed, { mode, sourceHead: sourceCommit, runDirectory }).status, 'FAIL');
  }
});

test('rejects forged, stale or escaped evidence and wrong run identity', () => {
  const { runDirectory, raw } = fixture();
  const run = (item) => gradeLiveResult(item, { mode: 'smoke', sourceHead: sourceCommit, runDirectory }).status;
  const forged = structuredClone(raw);
  forged.checks.cbm_tool_call.evidence.sha256 = 'f'.repeat(64);
  assert.equal(run(forged), 'FAIL');
  const outside = structuredClone(raw);
  outside.checks.cbm_tool_call.evidence.path = '../outside.json';
  assert.equal(run(outside), 'FAIL');
  const absent = structuredClone(raw);
  absent.checks.cbm_tool_call.evidence = null;
  assert.equal(run(absent), 'FAIL');
  symlinkSync(join(runDirectory, 'cbm_tool_call.json'), join(runDirectory, 'linked.json'));
  const linked = structuredClone(raw);
  linked.checks.cbm_tool_call.evidence.path = 'linked.json';
  assert.equal(run(linked), 'FAIL');
  assert.equal(run({ ...raw, sourceCommit: 'b'.repeat(40) }), 'FAIL');
  assert.equal(run({ ...raw, mode: 'full' }), 'FAIL');
});

test('overall verdict preserves failures ahead of missing prerequisites', () => {
  assert.equal(outcome([{ status: 'PASS' }]), 'PASS');
  assert.equal(outcome([{ status: 'BLOCKED' }]), 'BLOCKED');
  assert.equal(outcome([{ status: 'FAIL' }, { status: 'BLOCKED' }]), 'FAIL');
  assert.equal(outcome([{ status: 'NOT_RUN' }]), 'BLOCKED');
});

test('live and benchmark E2E refuse uncommitted source under a valid HEAD', () => {
  const root = mkdtempSync(join(tmpdir(), 'ace-e2e-dirty-source-'));
  mkdirSync(join(root, 'scripts'));
  mkdirSync(join(root, 'test'));
  mkdirSync(join(root, 'bin'));
  const entry = resolve(fileURLToPath(new URL('../scripts/run-local-e2e.mjs', import.meta.url)));
  copyFileSync(entry, join(root, 'scripts', 'run-local-e2e.mjs'));
  copyFileSync(resolve(dirname(entry), 'cbm-savings-benchmark.mjs'),
    join(root, 'scripts', 'cbm-savings-benchmark.mjs'));
  writeFileSync(join(root, 'test', 'gateway-only-audit.test.mjs'),
    'import {test} from "node:test"; test("fixture", () => {});\n');
  writeFileSync(join(root, 'bin', 'pnpm'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  assert.equal(git('init').status, 0);
  assert.equal(git('add', '.').status, 0);
  assert.equal(git('-c', 'user.name=E2E Test', '-c', 'user.email=e2e@example.invalid', 'commit', '-m', 'fixture').status, 0);
  writeFileSync(join(root, 'untracked-task-source.ts'), 'export const materialChange = true;\n');
  for (const mode of ['smoke', 'full', 'benchmark']) {
    const output = mkdtempSync(join(tmpdir(), 'ace-e2e-private-reports-'));
    const result = spawnSync(process.execPath, [join(root, 'scripts', 'run-local-e2e.mjs'),
      '--mode', mode, '--output', output], {
      cwd: root, encoding: 'utf8',
      env: { ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}` }, timeout: 15000,
    });
    assert.equal(result.status, 2, result.stderr || result.stdout);
    const reportPath = /Report: (.+report\.json)/u.exec(result.stdout)?.[1];
    assert.ok(reportPath);
    const report = JSON.parse(readFileSync(reportPath, 'utf8'));
    assert.equal(report.status, 'BLOCKED');
    assert.equal(report.steps.find((step) => step.id === 'source_cleanliness')?.status, 'BLOCKED',
      `${mode} must not bind provider/benchmark evidence to dirty HEAD`);
    assert.equal(report.steps.some((step) => step.id === 'cbm_savings' || step.id === 'live_preflight'), false);
  }
});

test('actual CLI writes private report and returns PASS or FAIL from subprocesses', () => {
  const root = mkdtempSync(join(tmpdir(), 'ace-e2e-cli-'));
  mkdirSync(join(root, 'scripts'));
  mkdirSync(join(root, 'test'));
  mkdirSync(join(root, 'bin'));
  const entry = resolve(fileURLToPath(new URL('../scripts/run-local-e2e.mjs', import.meta.url)));
  copyFileSync(entry, join(root, 'scripts', 'run-local-e2e.mjs'));
  copyFileSync(resolve(dirname(entry), 'cbm-savings-benchmark.mjs'), join(root, 'scripts', 'cbm-savings-benchmark.mjs'));
  writeFileSync(join(root, 'test', 'gateway-only-audit.test.mjs'), 'import {test} from "node:test"; test("fixture", () => {});\n');
  writeFileSync(join(root, 'bin', 'pnpm'), '#!/bin/sh\nexit "${E2E_FIXTURE_PNPM_EXIT:-0}"\n', { mode: 0o755 });
  const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  assert.equal(git('init').status, 0);
  assert.equal(git('add', '.').status, 0);
  assert.equal(git('-c', 'user.name=E2E Test', '-c', 'user.email=e2e@example.invalid', 'commit', '-m', 'fixture').status, 0);
  const destination = join(root, 'private');
  const run = (status) => spawnSync(process.execPath, [join(root, 'scripts', 'run-local-e2e.mjs'), '--mode', 'offline', '--output', destination], {
    cwd: root, encoding: 'utf8', env: { ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}`, E2E_FIXTURE_PNPM_EXIT: status }, timeout: 15000,
  });
  const ok = run('0');
  assert.equal(ok.status, 0, ok.stderr || ok.stdout);
  assert.match(ok.stdout, /Overall: PASS/u);
  const failed = run('1');
  assert.equal(failed.status, 1, failed.stderr || failed.stdout);
  assert.match(failed.stdout, /Overall: FAIL/u);
  const resultPath = /Report: (.+report\.json)/u.exec(failed.stdout)?.[1];
  assert.ok(resultPath);
  const report = JSON.parse(readFileSync(resultPath, 'utf8'));
  assert.equal(report.status, 'FAIL');
  assert.equal(report.steps.find((step) => step.id === 'native_cbm_contracts').status, 'FAIL');
});
