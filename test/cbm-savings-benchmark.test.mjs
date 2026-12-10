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

function writeCollection({ native = 5000, cbm = 400, regression = false, missing = false, certified = true, selection = 'main', protocol = original, model = 'openai-codex/' + protocol.model, datasetRevision = 'a7158ac2f48ca646b4527341b76f930f2aeff87e', datasetSha256 = original.questionManifest.sha256, sourceDigest = protocol.repository.archiveSha256, unknownQuality = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ace-upstream-cbm-benchmark-'));
  const tasks = original.trialOrder.map(({ taskId, repetitionIndex }) => ({
    id: taskId + '-r' + repetitionIndex,
    baseTaskId: taskId,
    repetitionIndex,
    sourceRevision: original.repository.commit,
    sourceDigest, taskDigest: 'b'.repeat(64),
  }));
  const rows = tasks.map((t, i) => ({
    taskId: t.id, baseTaskId: t.baseTaskId, repetitionIndex: t.repetitionIndex,
    nativeQuality: unknownQuality ? 'unknown' : 'pass', aceQuality: unknownQuality ? 'unknown' : regression && i === 0 ? 'fail' : 'pass',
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
    dataset: { id: 'upstream/codebase-memory-typescript', revision: datasetRevision,
      rawSha256: datasetSha256 }, tasks,
  };
  const taskBytes = Buffer.from(JSON.stringify(task));
  const metricsBytes = Buffer.from(JSON.stringify(metrics));
  const manifest = {
    schemaVersion: 1,
    experiment: { agent: 'hermes', sourceCommit, model,
      reasoningEffort: protocol.reasoningEffort, taskManifestSha256: sha256(taskBytes) },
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

test('diagnostic ratio uses all reported tokens divided by verifier-pass tasks', () => {
  const resultDirectory = writeCollection({ native: 5000, cbm: 400 });
  const result = gradeCollectedCbm({ root, sourceCommit, resultDirectory });
  assert.equal(result.status, 'BLOCKED', result.reason);
  assert.equal(result.baselineAccepted, 15);
  assert.equal(result.cbmAccepted, 15);
  assert.equal(result.observedFactor, 12.5);
  const underTarget = gradeCollectedCbm({ root, sourceCommit, resultDirectory: writeCollection({ native: 1000, cbm: 800 }) });
  assert.equal(underTarget.observedFactor, 1.25);
  assert.equal(underTarget.status, 'BLOCKED');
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

test('binds the freezer dataset to CBM question bytes, not the tRPC source archive', () => {
  const valid = gradeCollectedCbm({ root, sourceCommit, resultDirectory: writeCollection() });
  assert.equal(valid.status, 'BLOCKED', valid.reason);
  const confused = gradeCollectedCbm({ root, sourceCommit, resultDirectory: writeCollection({
    datasetRevision: original.repository.commit, datasetSha256: original.repository.archiveSha256,
  }) });
  assert.equal(confused.status, 'FAIL');
});

test('the explicit medium cohort preserves the original questions, oracle and order without mixing efforts', () => {
  const medium = verifyCbmCohort(root, 'medium');
  assert.equal(medium.status, 'PASS', medium.reason);
  assert.equal(medium.prereg.reasoningEffort, 'medium');
  assert.equal(medium.prereg.model, original.model);
  assert.equal(original.reasoningEffort, 'xhigh');
  assert.deepEqual(medium.prereg.trialOrder, original.trialOrder);
  assert.equal(medium.questionSha256, original.questionManifest.sha256);
  assert.equal(medium.oracleSha256, original.oracle.sha256);
  const resultDirectory = writeCollection({ protocol: medium.prereg });
  assert.equal(gradeCollectedCbm({ root, sourceCommit, resultDirectory, variant: 'medium' }).status, 'BLOCKED');
  assert.equal(gradeCollectedCbm({ root, sourceCommit, resultDirectory }).status, 'FAIL');
  assert.equal(gradeCollectedCbm({ root, sourceCommit, resultDirectory: writeCollection(), variant: 'medium' }).status, 'FAIL');
  assert.equal(verifyCbmCohort(root, 'bogus').status, 'FAIL');
  assert.equal(parseArgs(['--mode', 'benchmark', '--benchmark-cohort', 'medium']).benchmarkCohort, 'medium');
  assert.throws(() => parseArgs(['--mode', 'benchmark', '--benchmark-cohort', 'bogus']));
});

test('accepts the exact collector model identity and rejects other provider/model spellings', () => {
  const valid = gradeCollectedCbm({ root, sourceCommit, resultDirectory: writeCollection() });
  assert.equal(valid.status, 'BLOCKED', valid.reason);
  for (const model of [original.model, 'openai/' + original.model, 'openai-codex/other']) {
    assert.equal(gradeCollectedCbm({ root, sourceCommit, resultDirectory: writeCollection({ model }) }).status, 'FAIL');
  }
});


test('a public main cohort cannot inherit release acceptance from a self-declared collector field', () => {
  const result = gradeCollectedCbm({ root, sourceCommit, resultDirectory: writeCollection() });
  assert.equal(result.status, 'BLOCKED');
  assert.equal(result.observedFactor, 12.5);
  assert.equal(result.fiveXClaimAllowed, false);
  assert.equal(result.usageBasis, 'harbor-reported-not-physical-completeness');
});

test('malformed retained collection fails closed instead of throwing', () => {
  const directory = writeCollection();
  writeFileSync(join(directory, 'manifest.json'), 'null');
  assert.equal(gradeCollectedCbm({ root, sourceCommit, resultDirectory: directory }).status, 'FAIL');
});


test('complete reported session usage remains visible before independent quality grading', () => {
  const result = gradeCollectedCbm({ root, sourceCommit,
    resultDirectory: writeCollection({ native: 1000, cbm: 400, unknownQuality: true }) });
  assert.equal(result.status, 'BLOCKED');
  assert.equal(result.reportedTokenFactor, 2.5);
  assert.equal(result.reportedTokenReductionPercent, 60);
  assert.equal(result.observedFactor, null);
  assert.equal(result.fiveXClaimAllowed, false);
  assert.equal(result.baselineTokens, 15000);
  assert.equal(result.cbmTokens, 6000);
});

test('missing usage prevents even a descriptive all-session ratio', () => {
  const result = gradeCollectedCbm({ root, sourceCommit,
    resultDirectory: writeCollection({ missing: true, unknownQuality: true }) });
  assert.equal(result.status, 'BLOCKED');
  assert.equal(result.reportedTokenFactor, null);
  assert.equal(result.reportedTokenReductionPercent, null);
});

test('a different archive digest at the same source revision is not the frozen cohort', () => {
  const result = gradeCollectedCbm({ root, sourceCommit,
    resultDirectory: writeCollection({ sourceDigest: '0'.repeat(64) }) });
  assert.equal(result.status, 'FAIL');
});


test('the three repetitions of each question must bind byte-identical task definitions', () => {
  const resultDirectory = writeCollection();
  const taskPath = join(resultDirectory, 'task-manifest.json');
  const manifestPath = join(resultDirectory, 'manifest.json');
  const task = JSON.parse(readFileSync(taskPath, 'utf8'));
  task.tasks[0].taskDigest = 'f'.repeat(64);
  const bytes = Buffer.from(JSON.stringify(task));
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.taskManifestSha256 = sha256(bytes);
  manifest.experiment.taskManifestSha256 = sha256(bytes);
  writeFileSync(taskPath, bytes);
  writeFileSync(manifestPath, JSON.stringify(manifest));
  assert.equal(gradeCollectedCbm({ root, sourceCommit, resultDirectory }).status, 'FAIL');
});
