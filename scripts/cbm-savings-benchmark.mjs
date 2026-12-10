/** Evaluate original CBM v0.12.1 TypeScript D1-D5 via retained Harbor collector outputs.
 * This module never executes or substitutes a model task, and never invents questions.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

const BASE = 'benchmarks/cbm-savings/';
const FILES = {
  prereg: 'native-d1-d5-preregistration.json',
  preregCorrected: 'native-d1-d5-preregistration-v2.json',
  preregMedium: 'native-d1-d5-preregistration-medium-v1.json',
  questions: 'typescript-d1-d5.json',
};
const SHA = /^[a-f0-9]{64}$/u;
const HEAD = /^[a-f0-9]{40}$/u;
const qualityScore = { pass: 1, partial: 0.5, fail: 0 };
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const read = (file) => { const bytes = readFileSync(file); return { bytes, value: JSON.parse(bytes.toString('utf8')) }; };
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const measured = (n) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
const block = (reason, extra = {}) => ({ status: 'BLOCKED', reason, ...extra });
const fail = (reason, extra = {}) => ({ status: 'FAIL', reason, ...extra });

export function verifyCbmCohort(root, variant = 'xhigh') {
  if (!['xhigh', 'medium'].includes(variant)) return fail('Unrecognized CBM benchmark cohort');
  try {
    let prereg;
    try {
      // Agent B's corrected D5 source oracle is preferred as soon as its
      // independently reviewed preregistration is merged; questions never change.
      prereg = read(join(root, BASE, FILES.preregCorrected));
    } catch (error) {
      if (error.code !== 'ENOENT' || variant === 'medium') throw error;
      prereg = read(join(root, BASE, FILES.prereg));
    }
    if (variant === 'medium') {
      const medium = read(join(root, BASE, FILES.preregMedium));
      const { supersedes: _supersedes, ...base } = prereg.value;
      const expected = {
        ...base,
        sourceAceCommit: medium.value.sourceAceCommit,
        scope: 'native-D1-D5-medium-fixed-questions-not-unseen-holdout',
        reasoningEffort: 'medium',
        derivedFrom: { path: BASE + FILES.preregCorrected, sha256: sha256(prereg.bytes) },
      };
      if (!HEAD.test(medium.value.sourceAceCommit || '') || !isDeepStrictEqual(medium.value, expected)) {
        return fail('Medium cohort must preserve the corrected frozen CBM protocol except for reasoning effort and version identity');
      }
      prereg = medium;
    }
    const p = prereg.value;
    const q = read(join(root, BASE, FILES.questions));
    const oracleName = p.oracle?.path;
    if (!['benchmarks/cbm-savings/trpc-05ad118-oracle-v2.json',
          'benchmarks/cbm-savings/trpc-05ad118-oracle-v3.json'].includes(oracleName)) {
      return fail('Unrecognized CBM source-oracle provenance');
    }
    const o = read(join(root, oracleName));
    const ids = ['D1', 'D2', 'D3', 'D4', 'D5'];
    const expectedPairs = new Set(ids.flatMap((id) => [1, 2, 3].map((repeat) => id + ':' + repeat)));
    const pairs = p.trialOrder?.map((row) => row.taskId + ':' + row.repetitionIndex);
    if (p.model !== 'gpt-6-luna' || p.reasoningEffort !== variant || p.repetitions !== 3 || !Array.isArray(pairs) || pairs.length !== 15 ||
        new Set(pairs).size !== 15 || pairs.some((pair) => !expectedPairs.has(pair)) ||
        p.trialOrder.some((row) => row.armOrder?.length !== 2 ||
          !row.armOrder.includes('native') || !row.armOrder.includes('ace_optional') ||
          row.armOrder[0] !== row.firstArm) ||
        JSON.stringify(p.questionIds) !== JSON.stringify(ids) ||
        JSON.stringify(q.value.questions?.map((item) => item.id)) !== JSON.stringify(ids) ||
        q.value.questions.some((item) => typeof item.prompt !== 'string' || !item.prompt.trim()) ||
        q.value.attribution?.sourceRepository !== 'DeusData/codebase-memory-mcp' ||
        q.value.attribution?.sourceRef !== 'v0.12.1' ||
        q.value.attribution?.sourceCommit !== 'a7158ac2f48ca646b4527341b76f930f2aeff87e' ||
        q.value.attribution?.sourcePath !== 'docs/EVALUATION_PLAN.md' ||
        q.value.attribution?.sourceBlobSha1 !== 'efd56207db2fd258c227aae68c45f72a1ef8c89a' ||
        q.value.repository?.commit !== p.repository?.commit ||
        o.value.repository?.commit !== p.repository?.commit ||
        p.repository?.commit !== '05ad118fd697c28a596690cb6b071b6d5cb6dbd5' ||
        p.oracle?.sha256 !== sha256(o.bytes) || p.questionManifest?.sha256 !== sha256(q.bytes)) {
      return fail('Published CBM D1-D5 question/oracle/order provenance mismatch');
    }
    return {
      status: 'PASS',
      questionCount: ids.length,
      expectedPairs: expectedPairs.size,
      expectedTrials: expectedPairs.size * 2,
      source: 'DeusData/codebase-memory-mcp@v0.12.1 docs/EVALUATION_PLAN.md (working plan)',
      variant,
      preregistrationSha256: sha256(prereg.bytes),
      datasetRevision: q.value.attribution.sourceCommit,
      questionSha256: sha256(q.bytes),
      oracleSha256: sha256(o.bytes),
      prereg: p,
    };
  } catch {
    return fail('Pinned CBM questions, oracle or preregistration is missing/unreadable');
  }
}

export function gradeCollectedCbm({ root, resultDirectory, sourceCommit, variant = 'xhigh' }) {
  const cohort = verifyCbmCohort(root, variant);
  if (cohort.status !== 'PASS') return cohort;
  if (!resultDirectory) return block('No real paired Harbor results; supply --benchmark-results or approved --live-runner', {
    questionCount: cohort.questionCount, expectedPairs: cohort.expectedPairs, expectedTrials: cohort.expectedTrials,
    cohort: variant, preregistrationSha256: cohort.preregistrationSha256,
  });
  let collected;
  try {
    collected = {
      report: read(join(resultDirectory, 'metrics.json')),
      task: read(join(resultDirectory, 'task-manifest.json')),
      manifest: read(join(resultDirectory, 'manifest.json')).value,
    };
  } catch {
    return block('Existing Harbor collector has not produced metrics.json, task-manifest.json and manifest.json');
  }
  const { report, task, manifest } = collected;
  const p = cohort.prereg;
  const m = report.value;
  const t = task.value;
  // D1-D5 are published working-plan questions, never unseen holdout.
  // A forged holdout label must not upgrade public tasks to measured acceptance.
  if (!object(t) || t.selection !== 'main' || !Array.isArray(t.holdout) || t.holdout.length !== 0) {
    return fail('public D1-D5 requires the fixed main cohort with no unseen holdout');
  }
  if (!object(manifest) || manifest.schemaVersion !== 1 || !object(m)) {
    return fail('Invalid Harbor collector manifest or metrics object');
  }
  const e = manifest.experiment;
  if (!HEAD.test(sourceCommit || '') || e?.sourceCommit !== sourceCommit ||
      e?.model !== 'openai-codex/' + p.model || e?.reasoningEffort !== p.reasoningEffort ||
      e?.agent !== 'hermes' || e?.taskManifestSha256 !== sha256(task.bytes) ||
      manifest.taskManifestSha256 !== sha256(task.bytes) ||
      manifest.metricsSha256 !== sha256(report.bytes) ||
      t.dataset?.id !== 'upstream/codebase-memory-typescript' ||
      t.dataset?.revision !== cohort.datasetRevision ||
      t.dataset?.rawSha256 !== cohort.questionSha256 ||
      t.repetitions !== 3 || !Array.isArray(t.tasks) || t.tasks.length !== 15 ||
      !Array.isArray(m.rows) || m.rows.length !== 15 || m.schemaVersion !== 1) {
    return fail('Harbor outputs do not match frozen CBM cohort, source SHA, trial count or raw SHA-256');
  }
  const expected = new Set(p.trialOrder.map((row) => row.taskId + ':' + row.repetitionIndex));
  const taskMap = new Map();
  const digestByQuestion = new Map();
  for (const trial of t.tasks) {
    if (!object(trial) || typeof trial.id !== 'string' || !trial.id) return fail('Invalid CBM trial identity');
    const key = trial.baseTaskId + ':' + trial.repetitionIndex;
    if (!expected.has(key) || taskMap.has(trial.id) || !HEAD.test(trial.sourceRevision) ||
        trial.sourceRevision !== p.repository.commit ||
        trial.sourceDigest !== p.repository.archiveSha256 || !SHA.test(trial.taskDigest)) {
      return fail('Duplicate/unpinned/missing CBM D1-D5 task or source revision');
    }
    if (digestByQuestion.has(trial.baseTaskId) && digestByQuestion.get(trial.baseTaskId) !== trial.taskDigest) {
      return fail('CBM repetitions must use byte-identical task definitions for each question');
    }
    digestByQuestion.set(trial.baseTaskId, trial.taskDigest);
    taskMap.set(trial.id, key);
  }
  if (new Set(taskMap.values()).size !== 15) return fail('Missing or duplicated D1-D5 repetition');
  const seen = new Set();
  let baselineTokens = 0;
  let cbmTokens = 0;
  let baselineAccepted = 0;
  let cbmAccepted = 0;
  let unknownUsage = false;
  let unknownQuality = false;
  let regression = false;
  for (const row of m.rows) {
    if (!object(row)) return fail('Invalid CBM metrics row');
    const key = taskMap.get(row.taskId);
    if (!key || seen.has(key) || row.baseTaskId + ':' + row.repetitionIndex !== key ||
        !['pass', 'partial', 'fail', 'unknown'].includes(row.nativeQuality) ||
        !['pass', 'partial', 'fail', 'unknown'].includes(row.aceQuality)) {
      return fail('Metrics contain foreign/duplicate trial or unsupported blind grade');
    }
    seen.add(key);
    if (row.nativeQuality === 'unknown' || row.aceQuality === 'unknown') unknownQuality = true;
    else if (qualityScore[row.aceQuality] < qualityScore[row.nativeQuality]) regression = true;
    baselineAccepted += Number(row.nativeQuality === 'pass');
    cbmAccepted += Number(row.aceQuality === 'pass');
    for (const side of ['native', 'ace']) {
      const input = row[side + 'InputTokens'];
      const output = row[side + 'OutputTokens'];
      const total = row[side + 'TotalTokens'];
      if (input === null || output === null || total === null) {
        unknownUsage = true;
      } else if (!measured(input) || !measured(output) || !measured(total) || total !== input + output) {
        return fail('Invalid or non-additive input/output/token counters');
      } else if (side === 'native') baselineTokens += total;
      else cbmTokens += total;
    }
  }
  if (seen.size !== 15 ||
      !measured(baselineTokens) || !measured(cbmTokens) ||
      !unknownUsage && (m.nativeTotalTokens !== baselineTokens || m.aceTotalTokens !== cbmTokens)) {
    return fail('Harbor summary differs from retained CBM trial counters');
  }
  const baselinePerAccepted = baselineAccepted && !unknownUsage ? baselineTokens / baselineAccepted : null;
  const cbmPerAccepted = cbmAccepted && !unknownUsage ? cbmTokens / cbmAccepted : null;
  const ratio = baselinePerAccepted !== null && cbmPerAccepted !== null && cbmPerAccepted > 0
    ? baselinePerAccepted / cbmPerAccepted : null;
  // Descriptive full-cohort reported usage is distinct from cost per accepted task.
  // Keep this visible even before independent answer grading, without a savings claim.
  const reportedTokenFactor = !unknownUsage && cbmTokens > 0 ? baselineTokens / cbmTokens : null;
  const reportedTokenReductionPercent = !unknownUsage && baselineTokens > 0
    ? 100 * (baselineTokens - cbmTokens) / baselineTokens : null;
  const result = {
    questionCount: 5, pairs: 15, trials: 30,
    reportedTokenFactor, reportedTokenReductionPercent,
    cohort: variant, preregistrationSha256: cohort.preregistrationSha256,
    questionSha256: cohort.questionSha256, oracleSha256: cohort.oracleSha256,
    baselineTokens: unknownUsage ? null : baselineTokens, cbmTokens: unknownUsage ? null : cbmTokens,
    baselineAccepted, cbmAccepted, baselineTokensPerAccepted: baselinePerAccepted,
    cbmTokensPerAccepted: cbmPerAccepted, observedFactor: ratio,
    targetFactor: p.measurement.targetFactor,
    grading: 'Harbor verifier-reported PASS/PARTIAL/FAIL; reported session tokens per verifier-pass task',
    usageBasis: 'harbor-reported-not-physical-completeness',
    qualityBasis: 'harbor-verifier-not-independent-blind-grade',
    fiveXClaimAllowed: false,
  };
  // D5 source oracle v2 overstated error-normalizer positives; its corrective
  // v3 preregistration is independently reviewed by Agent B (PR #605).
  if (p.oracle.path.endsWith('-v2.json')) {
    return block('Corrected D5 oracle v3 is not yet merged; v2 quality/ratio is diagnostic only', result);
  }
  if (regression || cbmAccepted < baselineAccepted) return fail('CBM answer quality regression in retained graded trials', result);
  if (unknownUsage || unknownQuality || ratio === null) return block('Incomplete model usage, blind grading or zero accepted tasks', result);
  // The public main cohort is diagnostic under assessHarborAcceptance.
  // Never allow a self-declared release acceptance field to turn these
  // reported counters/rewards into independent physical or blind-grade proof.
  // A separate reviewed evidence protocol would be required to certify D1-D5.
  return block('Observed token ratio only; independent physical-attempt usage and blind quality remain unverified', result);
}
