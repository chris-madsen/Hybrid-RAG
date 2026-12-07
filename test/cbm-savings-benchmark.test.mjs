import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { gradeCollectedCbm, verifyCbmCohort } from '../scripts/cbm-savings-benchmark.mjs';
import { parseArgs } from '../scripts/run-local-e2e.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sourceCommit = 'a'.repeat(40);
const sha256 = (b) => createHash('sha256').update(b).digest('hex');
const original = verifyCbmCohort(root).prereg;
const corrected = original.oracle.path.endsWith('-v3.json');

function writeCollection({ native = 5000, cbm = 400, regression = false, missing = false, certified = true, selection = 'main' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ace-upstream-cbm-benchmark-'));
  const tasks = original.trialOrder.map(({ taskId, repetitionIndex }) => ({
    id: taskId + '-r' + repetitionIndex,
    baseTaskId: taskId,
    repetitionIndex,
    sourceRevision: original.repository.commit,
    sourceDigest: 'a'.repeat(64), taskDigest: 'b'.repeat(64),
  }));
  const rows = tasks.map((t, i) => ({
    taskId: t.id, baseTaskId: t.baseTaskId, repetitionIndex: t.repetitionIndex,
    nativeQuality: 'pass', aceQuality: regression && i === 0 ? 'fail' : 'pass',
    nativeInputTokens: native - 100, nativeOutputTokens: 100, nativeTotalTokens: native,
    aceInputTokens: missing && i === 1 ? null : cbm - 100,
    aceOutputTokens: missing && i === 1 ? null : 100,
    aceTotalTokens: missing && i === 1 ? null : cbm,
  }));
  const total = (key) => rows.some((r) => r[key] === null) ? null : rows.reduce((a, r) => a + r[key], 0);
  const metrics = {
    schemaVersion: 1, status: regression ? 'QUALITY_REGRESSION' : 'PASS',
    rows, nativeTotalTokens: total('nativeTotalTokens'), aceTotalTokens: total('aceTotalTokens'),
  };
  const task = {
    schemaVersion: 1, selection, repetitions: 3, holdout: [],
    dataset: { id: 'upstream/codebase-memory-typescript', revision: original.repository.commit,
      rawSha256: original.repository.archiveSha256 }, tasks,
  };
  const taskBytes = Buffer.from(JSON.stringify(task));
  const metricsBytes = Buffer.from(JSON.stringify(metrics));
  const manifest = {
    schemaVersion: 1,
    experiment: { agent: 'hermes', sourceCommit, model: original.model,
      reasoningEffort: original.reasoningEffort, taskManifestSha256: sha256(taskBytes) },
    taskManifestSha256: sha256(taskBytes), metricsSha256: sha256(metricsBytes),
    acceptance: { status: certified ? 'measured-not-necessarily-5x' : 'diagnostic-only',
      blockers: certified ? [] : ['PHYSICAL_ATTEMPT_USAGE_NOT_VERIFIED'] },
  };
  writeFileSync(join(dir, 'task-manifest.json'), taskBytes);
  writeFileSync(join(dir, 'metrics.json'), metricsBytes);
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest));
  return dir;
}

test('reuses the published CBM v0.12.1 questions, frozen oracle, and 15 pairs', () => {
  const result = verifyCbmCohort(root);
  assert.equal(result.status, 'PASS', result.reason);
  assert.equal(result.questionCount, 5);
  assert.equal(result.expectedPairs, 15);
  assert.equal(result.expectedTrials, 30);
  assert.equal(result.questionSha256, original.questionManifest.sha256);
  assert.equal(result.oracleSha256, original.oracle.sha256);
  assert.equal(parseArgs(['--', '--mode', 'benchmark']).mode, 'benchmark');
});

test('benchmark without real Harbor results is BLOCKED, never fabricated PASS', () => {
  const result = gradeCollectedCbm({ root, sourceCommit });
  assert.equal(result.status, 'BLOCKED');
  assert.match(result.reason, /No real paired Harbor results/u);
});

test('public D1-D5 cannot be mislabeled as an unseen holdout', () => {
  const result = gradeCollectedCbm({ root, sourceCommit,
    resultDirectory: writeCollection({ selection: 'holdout' }) });
  assert.equal(result.status, 'FAIL',
    'known upstream questions must not acquire unseen-holdout acceptance status');
  assert.match(result.reason, /public.*D1-D5.*main/u);
});

test('5x is assessed from all attempted tokens divided by accepted tasks', () => {
  const resultDirectory = writeCollection({ native: 5000, cbm: 400 });
  const result = gradeCollectedCbm({ root, sourceCommit, resultDirectory });
  assert.equal(result.status, corrected ? 'PASS' : 'BLOCKED', result.reason);
  assert.equal(result.baselineAccepted, 15);
  assert.equal(result.cbmAccepted, 15);
  assert.equal(result.observedFactor, 12.5);
  const underTarget = gradeCollectedCbm({ root, sourceCommit, resultDirectory: writeCollection({ native: 1000, cbm: 800 }) });
  assert.equal(underTarget.observedFactor, 1.25);
  assert.equal(underTarget.status, corrected ? 'FAIL' : 'BLOCKED');
});

test('quality degradation fails even with a large token reduction', () => {
  const result = gradeCollectedCbm({ root, sourceCommit,
    resultDirectory: writeCollection({ native: 5000, cbm: 400, regression: true }) });
  assert.equal(result.status, corrected ? 'FAIL' : 'BLOCKED');
  assert.match(result.reason, corrected ? /quality regression/u : /D5 oracle v3/u);
});

test('unknown physical attempt coverage or tokens cannot certify a savings claim', () => {
  const unverified = gradeCollectedCbm({ root, sourceCommit,
    resultDirectory: writeCollection({ certified: false }) });
  assert.equal(unverified.status, 'BLOCKED');
  const unknownUsage = gradeCollectedCbm({ root, sourceCommit,
    resultDirectory: writeCollection({ missing: true }) });
  assert.equal(unknownUsage.status, 'BLOCKED');
});

test('changed source identity and tampered collector metrics fail closed', () => {
  const resultDirectory = writeCollection();
  assert.equal(gradeCollectedCbm({ root, sourceCommit: 'c'.repeat(40), resultDirectory }).status, 'FAIL');
  const path = join(resultDirectory, 'metrics.json');
  const raw = JSON.parse(readFileSync(path, 'utf8'));
  raw.rows[0].aceTotalTokens++;
  writeFileSync(path, JSON.stringify(raw));
  assert.equal(gradeCollectedCbm({ root, sourceCommit, resultDirectory }).status, 'FAIL');
});
