import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

const sha256 = (value: string | Buffer): string => createHash('sha256').update(value).digest('hex');
const revision = 'a'.repeat(40);
const digest = (character: string): string => character.repeat(64);

const taskManifest = {
  schemaVersion: 1,
  selection: 'smoke',
  dataset: { id: 'scale-ai/swe-atlas-qna', revision, rawSha256: digest('b') },
  tasks: [{ id: 'task-1', sourceRevision: revision, sourceDigest: digest('c'), taskDigest: digest('d') }],
  holdout: [],
};

const experimentFor = (taskManifestSha256: string) => ({
  schemaVersion: 1,
  runId: 'c08-synthetic-attribution-contract',
  sourceCommit: revision,
  taskManifestSha256,
  agent: 'hermes',
  agentVersion: '0.22.3',
  model: 'openai-codex/gpt-5.6-luna',
  reasoningEffort: 'high',
  harborVersion: '0.24.0',
  taskImages: [{ reference: 'registry.example/task:1', digest: `sha256:${digest('e')}` }],
  agentAdapterSha256: digest('1'),
  aceContextBridgeSha256: digest('2'),
  contextPluginSha256: digest('3'),
  seed: 'c08-seed',
  mode: 'cold',
  nConcurrentTrials: 1,
  nAttempts: 1,
  authenticationRoute: 'Hermes openai-codex OAuth',
});

const writeTrial = (
  root: string,
  name: string,
  agentResult: Readonly<Record<string, number>>,
  projectionRequestId?: string,
): string => {
  const directory = join(root, name);
  mkdirSync(join(directory, 'agent'), { recursive: true });
  writeFileSync(join(directory, 'result.json'), JSON.stringify({
    trial_id: `${name}-trial`,
    task_name: 'task-1',
    started_at: '2026-11-20T10:00:00.000Z',
    finished_at: '2026-11-20T10:01:00.000Z',
    verifier_result: { rewards: { reward: 1 } },
    exception_info: null,
    agent_result: agentResult,
  }));
  if (projectionRequestId !== undefined) {
    writeFileSync(join(directory, 'agent', 'ace-responses-projection.jsonl'), `${JSON.stringify({
      schemaVersion: 'ace.context.v3',
      requestId: projectionRequestId,
      decision: { kind: 'PREPARED' },
      baseBodySha256: digest('6'),
      projectedBodySha256: digest('7'),
      bodyBase64: 'e30=',
      reasonCode: 'VERIFIED_CONTEXT_ADDED',
    })}\n`);
  }
  return directory;
};

const writeHermesSession = (trialDirectory: string, toolCalls: number): void => {
  const calls = Array.from({ length: toolCalls }, (_, index) => ({ id: `call-${index + 1}` }));
  const messages = [
    { role: 'user', content: 'complete the frozen task' },
    { role: 'assistant', content: null, tool_calls: calls },
    ...calls.map((call) => ({ role: 'tool', tool_call_id: call.id, content: 'tool result' })),
    { role: 'assistant', content: 'task completed' },
  ];
  writeFileSync(join(trialDirectory, 'agent', 'hermes-session.jsonl'), `${JSON.stringify({
    id: `session-${toolCalls}`,
    messages,
  })}\n`);
};

test('C08 feedback collector and renderer keep unsigned delivery, missing costs, and ratios diagnostic', () => {
  const root = mkdtempSync(join(tmpdir(), 'ace-c08-harbor-attribution-'));
  try {
    const taskManifestPath = join(root, 'task-manifest.json');
    const taskManifestBytes = Buffer.from(`${JSON.stringify(taskManifest, null, 2)}\n`);
    writeFileSync(taskManifestPath, taskManifestBytes);
    const experimentPath = join(root, 'experiment-manifest.json');
    writeFileSync(experimentPath, `${JSON.stringify(experimentFor(sha256(taskManifestBytes)), null, 2)}\n`);

    const nativeRoot = join(root, 'native');
    const aceRoot = join(root, 'ace');
    mkdirSync(nativeRoot);
    mkdirSync(aceRoot);
    const nativeTrialDirectory = writeTrial(nativeRoot, 'native-trial', {
      n_input_tokens: 100,
      n_cache_tokens: 20,
      n_output_tokens: 30,
      n_reasoning_tokens: 7,
      cost_usd: 0.01,
    });
    writeHermesSession(nativeTrialDirectory, 2);
    const projectionRequestId = `ace-${'8'.repeat(32)}`;
    const aceTrialDirectory = writeTrial(aceRoot, 'ace-trial', {
      n_input_tokens: 40,
      n_cache_tokens: 10,
      n_output_tokens: 15,
      n_reasoning_tokens: 5,
      cost_usd: 0.005,
    }, projectionRequestId);
    writeHermesSession(aceTrialDirectory, 4);
    const attemptId = 'bf-attempt-' + 'b'.repeat(32);
    const auditRecord = {
      component: 'gateway-physical-send', correlationId: attemptId, outcome: 'allowed',
      physicalSend: {
        attemptId, requestId: projectionRequestId, workspaceId: 'ws-one', bodySha256: digest('1'),
        nativeInput: { receiptPurpose: 'native_policy_only', sessionIdSha256: digest('2'), functionHistoryStatus: 'PARTIAL' },
      },
    };
    writeFileSync(join(aceTrialDirectory, 'agent', 'gateway-policy-audit.jsonl'), JSON.stringify({
      component: 'gateway-physical-send', correlationId: attemptId, outcome: 'allowed', physicalSend: {},
    }) + '\n');
    const nativeAggregate = join(nativeRoot, 'aggregate.json');
    const aceAggregate = join(aceRoot, 'aggregate.json');
    writeFileSync(nativeAggregate, JSON.stringify({ n_total_trials: 1 }));
    writeFileSync(aceAggregate, JSON.stringify({ n_total_trials: 1 }));

    const runDirectory = join(root, 'run');
    const collect = spawnSync(process.execPath, [
      '--import', 'tsx',
      'scripts/collect-feedback-loop.ts',
      taskManifestPath,
      experimentPath,
      nativeAggregate,
      aceAggregate,
      runDirectory,
    ], { cwd: resolve('.'), encoding: 'utf8', timeout: 60_000 });
    assert.equal(collect.status, 0, collect.stderr);
    assert.match(collect.stdout, /"acceptance":"diagnostic-only"/u);
    assert.match(collect.stdout, /"fiveXClaimAllowed":false/u);

    const metrics = JSON.parse(readFileSync(join(runDirectory, 'metrics.json'), 'utf8')) as Record<string, unknown>;
    assert.equal(metrics.status, 'UNKNOWN');
    assert.equal(metrics.nativeTotalTokens, 130);
    assert.equal(metrics.aceTotalTokens, 55);
    assert.equal(metrics.nativeCachedInputTokens, 20);
    assert.equal(metrics.aceCachedInputTokens, 10);
    assert.equal(metrics.nativeReasoningOutputTokens, 7);
    assert.equal(metrics.aceReasoningOutputTokens, 5);
    assert.equal(metrics.nativeToolCalls, 2);
    assert.equal(metrics.aceToolCalls, 4);
    assert.equal(metrics.nativeToolResults, 2);
    assert.equal(metrics.aceToolResults, 4);
    assert.equal(metrics.observedTokenRatio, 130 / 55);
    const sessionUsage = JSON.parse(readFileSync(join(runDirectory, 'hermes-session-usage.json'), 'utf8')) as {
      readonly trials: readonly { readonly toolCallCount: number | null; readonly toolResultCount: number | null; readonly toolLoopStatus: string }[];
    };
    assert.deepEqual(sessionUsage.trials.map((trial) => [trial.toolCallCount, trial.toolResultCount]), [[2, 2], [4, 4]]);
    assert.ok(sessionUsage.trials.every((trial) => trial.toolLoopStatus === 'complete'));
    assert.equal(metrics.tokenRatio, null, 'projection and retrieval traces cannot attribute model-bound savings');
    assert.equal(metrics.aceCorrelatedCalls, 0);

    const runManifest = JSON.parse(readFileSync(join(runDirectory, 'manifest.json'), 'utf8')) as {
      readonly acceptance: { readonly status: string; readonly fiveXClaimAllowed: boolean; readonly blockers: readonly string[] };
      readonly agentLoopEvidence: { readonly path: string; readonly sha256: string; readonly status: string };
      readonly rawArtifactHashes: readonly { readonly path: string; readonly sha256: string }[];
      readonly nativeResponsesEvidence: { readonly finalWireEvidenceStatus: string; readonly streamReceiptCount: number };
      readonly costTelemetry: {
        readonly nonModelExternalAndInfrastructure: { readonly status: string; readonly amountUsd: number | null };
        readonly totalExternal: { readonly status: string; readonly amountUsd: number | null };
      };
    };
    assert.equal(runManifest.acceptance.status, 'diagnostic-only');
    assert.equal(runManifest.acceptance.fiveXClaimAllowed, false);
    assert.equal(runManifest.agentLoopEvidence.status, 'NOT_RUN');
    assert.ok(runManifest.rawArtifactHashes.some((artifact) => artifact.path === runManifest.agentLoopEvidence.path
      && artifact.sha256 === runManifest.agentLoopEvidence.sha256));
    assert.equal(runManifest.nativeResponsesEvidence.finalWireEvidenceStatus, 'NOT_RUN');
    assert.equal(runManifest.nativeResponsesEvidence.streamReceiptCount, 0);
    assert.deepEqual(runManifest.costTelemetry.nonModelExternalAndInfrastructure, { status: 'unknown', amountUsd: null });
    assert.deepEqual(runManifest.costTelemetry.totalExternal, { status: 'unknown', amountUsd: null });
    assert.ok(runManifest.acceptance.blockers.includes('NON_MODEL_EXTERNAL_COSTS_UNKNOWN'));

    const summaryPath = join(root, 'report.md');
    const render = () => spawnSync(process.execPath, [
      '--import', 'tsx', 'scripts/render-feedback-summary.ts', runDirectory, summaryPath, '--external-output',
    ], { cwd: resolve('.'), encoding: 'utf8', timeout: 60_000 });
    const rendered = render();
    assert.equal(rendered.status, 0, rendered.stderr);
    const summary = readFileSync(summaryPath, 'utf8');
    assert.match(summary, /DBC-12 acceptance: diagnostic-only/u);
    assert.match(summary, /Fivefold claim: NOT_ALLOWED/u);
    assert.match(summary, /Final-wire evidence: NOT_RUN/u);
    assert.match(summary, /Non-model external\/infrastructure cost: UNKNOWN/u);
    assert.match(summary, /Full-session Hermes tool calls: native=2; ACE=4/u);
    assert.match(summary, /Observed token ratio: 2\.3636363636363638/u);
    assert.match(summary, /Token totals are provider input plus output/u);
    assert.match(summary, /Native reasoning subset/u);

    const forgedManifest = JSON.parse(readFileSync(join(runDirectory, 'manifest.json'), 'utf8')) as Record<string, any>;
    forgedManifest.acceptance.status = 'measured-not-necessarily-5x';
    forgedManifest.acceptance.fiveXClaimAllowed = true;
    writeFileSync(join(runDirectory, 'manifest.json'), `${JSON.stringify(forgedManifest, null, 2)}\n`);
    const forgedRender = render();
    assert.notEqual(forgedRender.status, 0);
    assert.match(forgedRender.stderr, /does not match independently recomputed evidence/u);

    // Native admission has no legacy projection journal. It remains diagnostic
    // even when an authorization attempt was observed and the task passed.
    writeFileSync(join(aceTrialDirectory, 'agent', 'gateway-policy-audit.jsonl'),
      [auditRecord, auditRecord, { ...auditRecord, outcome: 'denied' }].map((record) => JSON.stringify(record)).join('\n') + '\n');
    const mixed = spawnSync(process.execPath, [
      '--import', 'tsx', 'scripts/collect-feedback-loop.ts', taskManifestPath,
      experimentPath, nativeAggregate, aceAggregate, join(root, 'mixed-run'),
    ], { cwd: resolve('.'), encoding: 'utf8', timeout: 60_000 });
    assert.notEqual(mixed.status, 0);
    assert.match(mixed.stderr, /mixed legacy projection and native admission journals/u);
    rmSync(join(aceTrialDirectory, 'agent', 'ace-responses-projection.jsonl'));
    const nativeAdmissionRun = join(root, 'native-admission-run');
    const nativeAdmissionCollect = spawnSync(process.execPath, [
      '--import', 'tsx',
      'scripts/collect-feedback-loop.ts',
      taskManifestPath,
      experimentPath,
      nativeAggregate,
      aceAggregate,
      nativeAdmissionRun,
    ], { cwd: resolve('.'), encoding: 'utf8', timeout: 60_000 });
    assert.equal(nativeAdmissionCollect.status, 0, nativeAdmissionCollect.stderr);
    assert.match(nativeAdmissionCollect.stdout, /"acceptance":"diagnostic-only"/u);
    assert.match(nativeAdmissionCollect.stdout, /"fiveXClaimAllowed":false/u);
    const nativeAdmissionMetrics = JSON.parse(readFileSync(join(nativeAdmissionRun, 'metrics.json'), 'utf8')) as Record<string, unknown>;
    assert.equal(nativeAdmissionMetrics.status, 'UNKNOWN');
    assert.equal(nativeAdmissionMetrics.tokenRatio, null);
    assert.equal(nativeAdmissionMetrics.aceCorrelatedCalls, 0);
    const nativeSessionUsage = JSON.parse(readFileSync(join(nativeAdmissionRun, 'hermes-session-usage.json'), 'utf8')) as typeof sessionUsage;
    const diagnostic = (nativeSessionUsage.trials[1] as unknown as { nativeAdmissionAudit: Record<string, unknown> }).nativeAdmissionAudit;
    assert.equal(diagnostic.status, 'DIAGNOSTIC_ONLY');
    assert.equal(diagnostic.observedAuthorizationAttempts, 1);
    assert.equal(diagnostic.allowedAuthorizationAttempts, 1);
    assert.equal(diagnostic.deniedAuthorizationAttempts, 1);
    assert.equal(diagnostic.visibleHistoryPartial, true);
    assert.equal(diagnostic.nativeExecutionAttribution, 'UNKNOWN');
    assert.equal(diagnostic.providerDelivery, 'UNKNOWN');

    writeFileSync(join(aceRoot, 'ace-trial', 'result.json'), JSON.stringify({
      trial_id: 'ace-trial-trial',
      task_name: 'task-1',
      started_at: '2026-11-20T10:00:00.000Z',
      finished_at: '2026-11-20T10:01:00.000Z',
      verifier_result: null,
      exception_info: { type: 'VerifierTimeoutError' },
      timed_out: true,
      agent_result: {},
    }));
    const failedCollect = spawnSync(process.execPath, [
      '--import', 'tsx',
      'scripts/collect-feedback-loop.ts',
      taskManifestPath,
      experimentPath,
      nativeAggregate,
      aceAggregate,
      runDirectory,
    ], { cwd: resolve('.'), encoding: 'utf8', timeout: 60_000 });
    assert.equal(failedCollect.status, 2, failedCollect.stderr);
    const failedMetrics = JSON.parse(readFileSync(join(runDirectory, 'metrics.json'), 'utf8')) as Record<string, unknown>;
    assert.equal(failedMetrics.status, 'QUALITY_REGRESSION');
    assert.deepEqual(failedMetrics.qualityRegressionTaskIds, ['task-1']);
    assert.equal(failedMetrics.tokenRatio, null);
    const failedSummary = render();
    assert.equal(failedSummary.status, 0, failedSummary.stderr);
    assert.match(readFileSync(summaryPath, 'utf8'), /DBC-12 acceptance: rejected/u);
    assert.match(readFileSync(summaryPath, 'utf8'), /Fivefold claim: NOT_ALLOWED/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});



// Harbor runs inside the trusted Runner; its absolute task_id paths survive
// export to an unrelated private evidence directory.
test('fixed CBM collector binds runtime task paths and provider-qualified model after artifact export', () => {
  const root = mkdtempSync(join(tmpdir(), 'ace-cbm-exported-cohort-'));
  try {
    const tasks = ['D1', 'D2', 'D3', 'D4', 'D5'].flatMap((baseTaskId) =>
      [1, 2, 3].map((repetitionIndex) => ({
        id: baseTaskId + '-r' + repetitionIndex,
        baseTaskId, repetitionIndex,
        taskPath: 'tasks/' + baseTaskId + '/r' + repetitionIndex,
        sourceRevision: '05ad118fd697c28a596690cb6b071b6d5cb6dbd5',
        sourceDigest: digest('c'), taskDigest: digest('d'),
      })));
    mkdirSync(join(root, 'frozen'));
    const manifestPath = join(root, 'frozen', 'task-manifest.json');
    const manifestBytes = Buffer.from(JSON.stringify({
      schemaVersion: 1, selection: 'main', repetitions: 3,
      dataset: { id: 'upstream/codebase-memory-typescript',
        revision: 'a7158ac2f48ca646b4527341b76f930f2aeff87e',
        rawSha256: '3699481ece540129b4456afb5e2172ce6af14a0c57e6fc355dc1b9b496054258' },
      tasks, holdout: [],
    }));
    writeFileSync(manifestPath, manifestBytes);
    const experimentPath = join(root, 'experiment.json');
    writeFileSync(experimentPath, JSON.stringify({
      ...experimentFor(sha256(manifestBytes)),
      model: 'openai-codex/gpt-6-luna', reasoningEffort: 'medium',
    }));
    const aggregates = ['native', 'cbm'].map((arm) => {
      const job = join(root, arm);
      mkdirSync(job);
      for (const [index, task] of tasks.entries()) {
        const trial = join(job, arm + '-' + task.id);
        mkdirSync(join(trial, 'agent'), { recursive: true });
        // Missing admission evidence stays UNKNOWN, never a delivery claim.
        writeFileSync(join(trial, 'agent', 'gateway-policy-audit.jsonl'), '');
        writeFileSync(join(trial, 'result.json'), JSON.stringify({
          trial_name: arm + '-' + task.id, task_name: 'chris-madsen/hybrid-rag-cbm__' + task.baseTaskId.toLowerCase(),
          task_id: { path: '/work/' + task.taskPath },
          started_at: new Date(Date.parse('2026-12-10T01:40:54Z') + index * 60000).toISOString(),
          finished_at: new Date(Date.parse('2026-12-10T01:41:37Z') + index * 60000).toISOString(),
          exception_info: null, reward_valid: true, verifier_result: { rewards: { reward: 1 } },
          agent_result: { n_input_tokens: arm === 'native' ? 100 : 40, n_output_tokens: 10 },
        }));
      }
      const aggregate = join(job, 'result.json');
      writeFileSync(aggregate, JSON.stringify({ n_total_trials: tasks.length }));
      return aggregate;
    });
    const output = join(root, 'collected');
    const collect = (extra: string[]) => spawnSync(process.execPath, [
      '--import', 'tsx', 'scripts/collect-feedback-loop.ts', manifestPath, experimentPath,
      ...aggregates, output, ...extra,
    ], { cwd: resolve('.'), encoding: 'utf8', timeout: 60000 });
    assert.notEqual(collect([]).status, 0, 'host path must not silently match a Runner path');
    assert.notEqual(collect(['--harbor-task-root', 'work']).status, 0);
    assert.notEqual(collect(['--harbor-task-root', '/other']).status, 0);
    const run = collect(['--harbor-task-root', '/work']);
    assert.equal(run.status, 0, run.stderr || run.stdout);
    const report = JSON.parse(readFileSync(join(output, 'metrics.json'), 'utf8'));
    assert.equal(report.rows.length, 15);
    assert.equal(report.nativeTotalTokens, 1650);
    assert.equal(report.aceTotalTokens, 750);
    const manifest = JSON.parse(readFileSync(join(output, 'manifest.json'), 'utf8'));
    assert.equal(manifest.harborTaskRoot, '/work');
    assert.equal(manifest.experiment.model, 'openai-codex/gpt-6-luna');
    assert.equal(manifest.acceptance.status, 'diagnostic-only');
    assert.equal(manifest.acceptance.fiveXClaimAllowed, false);

    // Keep each native Harbor aggregate as written by its own job.
    // The serial run index only references these immutable original files.
    const indexes = ['native', 'cbm'].map((arm) => {
      const entries = tasks.map((task, index) => {
        const name = 'cbm-medium-' + String(index + 1).padStart(2, '0')
          + '-' + task.baseTaskId.toLowerCase() + '-r' + task.repetitionIndex + '-' + arm;
        const job = join(root, 'jobs', name);
        const trial = join(job, arm + '-' + task.id);
        mkdirSync(join(trial, 'agent'), { recursive: true });
        const result = JSON.parse(readFileSync(join(root, arm, arm + '-' + task.id, 'result.json'), 'utf8'));
        // Serial candidate retains artifact integrity, not an independent grade.
        result.verifier_result.rewards = { artifact_integrity: 1 };
        const trialBytes = JSON.stringify(result);
        writeFileSync(join(trial, 'result.json'), trialBytes);
        mkdirSync(join(trial, 'verifier'));
        const answer = 'synthetic artifact only';
        writeFileSync(join(trial, 'verifier', 'answer.md'), answer);
        writeHermesSession(trial, index + 1);
        const bytes = JSON.stringify({ n_total_trials: 1 });
        writeFileSync(join(job, 'result.json'), bytes);
        return { path: 'jobs/' + name + '/result.json', sha256: sha256(bytes),
          trialPath: 'jobs/' + name + '/' + arm + '-' + task.id + '/result.json',
          trialSha256: sha256(trialBytes), answerSha256: sha256(answer),
          sessionSha256: sha256(readFileSync(join(trial, 'agent', 'hermes-session.jsonl'))) };
      });
      const path = join(root, arm + '-results.json');
      writeFileSync(path, JSON.stringify({
        schemaVersion: 1, kind: 'harbor-serial-job-results', arm: arm === 'native' ? 'native' : 'ace_optional',
        results: entries,
      }));
      return path;
    });
    const serialOutput = join(root, 'serial-collected');
    const serial = () => spawnSync(process.execPath, [
      '--import', 'tsx', 'scripts/collect-feedback-loop.ts', manifestPath, experimentPath,
      ...indexes, serialOutput, '--harbor-task-root', '/work',
    ], { cwd: resolve('.'), encoding: 'utf8', timeout: 60000 });
    const serialRun = serial();
    assert.equal(serialRun.status, 0, serialRun.stderr || serialRun.stdout);
    const serialReport = JSON.parse(readFileSync(join(serialOutput, 'metrics.json'), 'utf8'));
    assert.equal(serialReport.rows.length, 15);
    assert.ok(serialReport.rows.every((row: { nativeQuality: string; aceQuality: string }) => row.nativeQuality === 'unknown' && row.aceQuality === 'unknown'));
    assert.equal(serialReport.nativeTotalTokens, report.nativeTotalTokens);
    assert.equal(serialReport.aceTotalTokens, report.aceTotalTokens);
    const serialManifest = JSON.parse(readFileSync(join(serialOutput, 'manifest.json'), 'utf8'));
    assert.equal(serialManifest.acceptance.fiveXClaimAllowed, false);
    const aceIndex = JSON.parse(readFileSync(indexes[1]!, 'utf8'));
    const firstAceJob = join(root, aceIndex.results[0].path, '..');
    const firstAceResult = join(firstAceJob, 'cbm-D1-r1', 'result.json');
    const originalAceResult = readFileSync(firstAceResult, 'utf8');
    const claimed = JSON.parse(originalAceResult);
    claimed.verifier_result.rewards = { reward: 1 };
    const changedResult = JSON.stringify(claimed);
    writeFileSync(firstAceResult, changedResult);
    assert.equal(serial().status, 2, 'modified trial result must block collection even with unchanged aggregate');
    const originalAceIndex = JSON.stringify(aceIndex);
    aceIndex.results[0].trialSha256 = sha256(changedResult);
    writeFileSync(indexes[1]!, JSON.stringify(aceIndex));
    assert.equal(serial().status, 2, 'missing delivery evidence cannot turn a claimed reward into acceptance');
    writeFileSync(firstAceResult, originalAceResult);
    writeFileSync(indexes[1]!, originalAceIndex);
    const nativeIndex = JSON.parse(readFileSync(indexes[0]!, 'utf8'));
    const original = JSON.stringify(nativeIndex);
    nativeIndex.results[0].sha256 = digest('0');
    writeFileSync(indexes[0]!, JSON.stringify(nativeIndex));
    assert.equal(serial().status, 2, 'changed aggregate must block collection');
    writeFileSync(indexes[0]!, original);
    nativeIndex.results[0] = nativeIndex.results[1];
    writeFileSync(indexes[0]!, JSON.stringify(nativeIndex));
    assert.equal(serial().status, 2, 'duplicate aggregate must block collection');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
