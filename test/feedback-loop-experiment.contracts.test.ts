import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import {
  reconcileFeedbackTrials,
  observeFeedbackAcceptedTaskEconomics,
  validateFeedbackExperimentManifest,
  validateFeedbackTaskManifest,
  validateFeedbackReport,
  type FeedbackTaskManifest,
  type FeedbackTrialObservation,
} from '../src/domain/feedback-loop-experiment.js';
import { evaluateNativeResponsesStreamEvidence } from '../src/domain/native-responses-stream-receipt.js';
import { feedbackPreflightBlockedChecks, feedbackPreflightRequiredChecks } from '../src/domain/feedback-preflight.js';
import {
  feedbackHermesAgentImportPath,
  feedbackHermesVersion,
  validateFeedbackHarborJob,
  validateFeedbackNativeCbmTreatmentPair,
  validateMatchingFeedbackHarborJobs,
} from '../src/domain/feedback-harbor-config.js';

const revision = 'a'.repeat(40);
const digest = (character: string): string => character.repeat(64);
const finalWireCandidate = (requestId: string) => ({
  status: 'REAL_PROVIDER_CANDIDATE',
  requestId,
  attemptId: `bf-attempt-${'b'.repeat(32)}`,
} as const);

const streamReceipt = (requestId: string, attemptId = finalWireCandidate(requestId).attemptId) => {
  const result = evaluateNativeResponsesStreamEvidence({
    schemaVersion: 1, requestId, attemptId, sourceCommit: revision, bifrostCommit: revision,
    aceRuntimeSha256: digest('1'), bifrostPluginSha256: digest('2'), pluginOrderSha256: digest('3'),
    provider: 'openai', model: 'gpt-test', destinationSha256: digest('4'),
    finalWireBodySha256: digest('5'), serializedRequestSha256: digest('6'),
    streamTrueVerified: true, storeFalseVerified: true, protectedItemsVerified: true,
    events: [{ sequenceNumber: 1, type: 'response.completed' }],
    transportOutcome: 'terminal', usage: { inputTokens: 11, outputTokens: 7, totalTokens: 18 },
  });
  if (result._tag === 'Err') throw new Error(result.error.message);
  return result.value;
};

const manifest: FeedbackTaskManifest = {
  schemaVersion: 1,
  selection: 'smoke',
  dataset: { id: 'scale-ai/swe-atlas-qna', revision, rawSha256: digest('b') },
  tasks: [{ id: 'task-1', sourceRevision: revision, sourceDigest: digest('c'), taskDigest: digest('d') }],
  holdout: [],
};

const twoRepeats: FeedbackTaskManifest = {
  ...manifest, repetitions: 2,
  tasks: [
    { ...manifest.tasks[0]!, baseTaskId: 'task-1', repetitionIndex: 1 },
    { ...manifest.tasks[0]!, id: 'task-2', baseTaskId: 'task-1', repetitionIndex: 2 },
  ],
};

const observation = (
  arm: FeedbackTrialObservation['arm'],
  overrides: Partial<FeedbackTrialObservation> = {},
): FeedbackTrialObservation => ({
  arm,
  taskId: 'task-1',
  trialId: `${arm}-trial-1`,
  sourceRevision: revision,
  sourceDigest: digest('c'),
  taskDigest: digest('d'),
  quality: 'pass',
  usage: { inputTokens: 100, cachedInputTokens: 0, outputTokens: 20, costUsd: 0.01 },
  durationMs: 100,
  ...(arm === 'native' ? { nativeFileReads: 2 } : {}),
  observedAceCalls: arm === 'native' ? 0 : 1,
  observedAceRequestIds: arm === 'native' ? [] : ['request-1'],
  providerTraceRequestIds: arm === 'native' ? [] : ['request-1'],
  rawArtifactHashes: [{ path: `${arm}/result.json`, sha256: digest('e') }],
  ...overrides,
});

const reconcile = (native = observation('native'), ace = observation('ace_optional')) =>
  reconcileFeedbackTrials({ taskManifest: manifest, native: [native], ace: [ace] });

test('feedback loop retains paired usage but does not attribute it without final-wire evidence', () => {
  const result = reconcile(undefined, observation('ace_optional', {
    usage: { inputTokens: 40, cachedInputTokens: 10, outputTokens: 10, reasoningOutputTokens: 4, costUsd: 0.005 },
  }));
  assert.equal(result._tag, 'Ok');
  if (result._tag === 'Err') throw new Error(result.error.message);
  assert.equal(result.value.status, 'UNKNOWN');
  assert.equal(result.value.qualityGate, 'pass');
  assert.equal(result.value.nativeTotalTokens, 120);
  assert.equal(result.value.aceTotalTokens, 50);
  assert.equal(result.value.aceCachedInputTokens, 10);
  assert.equal(result.value.aceReasoningOutputTokens, 4);
  assert.equal(result.value.aceTotalTokens, 50, 'cached and reasoning subsets are not added to input/output totals');
  assert.equal(result.value.rows[0]?.aceCorrelation, 'UNKNOWN');
  assert.equal(result.value.tokenRatio, null);
});

test('optional ACE with no calls is ACE_NOT_USED and cannot claim token savings', () => {
  const result = reconcile(undefined, observation('ace_optional', {
    observedAceCalls: 0,
    observedAceRequestIds: [],
    providerTraceRequestIds: [],
  }));
  assert.equal(result._tag, 'Ok');
  assert.equal(result.value.status, 'ACE_NOT_USED');
  assert.equal(result.value.aceNotUsed, true);
  assert.equal(result.value.tokenRatio, null);
  assert.equal(result.value.rows[0]?.aceCorrelation, 'ACE_NOT_USED');
});

test('native arm with an ACE call is invalid instead of being treated as a clean baseline', () => {
  const result = reconcile(observation('native', {
    observedAceCalls: 1,
    observedAceRequestIds: ['native-request'],
    providerTraceRequestIds: ['native-request'],
  }));
  assert.equal(result._tag, 'Err');
  assert.match(result.error.message, /native arm/u);
});

test('observed ACE calls without provider correlation remain UNKNOWN', () => {
  const result = reconcile(undefined, observation('ace_optional', { providerTraceRequestIds: [] }));
  assert.equal(result._tag, 'Ok');
  assert.equal(result.value.status, 'UNKNOWN');
  assert.equal(result.value.tokenRatio, null);
  assert.equal(result.value.rows[0]?.aceCorrelation, 'UNKNOWN');
});

test('native pass and ACE fail is a per-task quality regression', () => {
  const result = reconcile(undefined, observation('ace_optional', { quality: 'fail' }));
  assert.equal(result._tag, 'Ok');
  assert.equal(result.value.status, 'QUALITY_REGRESSION');
  assert.deepEqual(result.value.qualityRegressionTaskIds, ['task-1']);
  assert.equal(result.value.tokenRatio, null);
});

test('failed trial evidence is retained and missing usage remains UNKNOWN', () => {
  const result = reconcile(observation('native', { quality: 'fail', usage: {} }));
  assert.equal(result._tag, 'Ok');
  assert.equal(result.value.status, 'UNKNOWN');
  assert.equal(result.value.rows[0]?.nativeQuality, 'fail');
  assert.equal(result.value.rows[0]?.nativeTotalTokens, null);
});

test('observed zero tokens are valid but missing tokens stay unknown, and subsets cannot exceed totals', () => {
  const result = reconcile(observation('native', { quality: 'fail', usage: { inputTokens: 0, outputTokens: 0 } }));
  assert.equal(result._tag, 'Ok');
  if (result._tag === 'Err') return;
  assert.equal(result.value.rows[0]?.nativeTotalTokens, 0);
  assert.equal(validateFeedbackReport(JSON.parse(JSON.stringify(result.value)))._tag, 'Ok',
    'an observed zero-token failed attempt must survive serialization and report validation');
  assert.equal(result.value.status, 'UNKNOWN');
  assert.equal(result.value.tokenRatio, null);
  const negative = reconcile(observation('native', { usage: { inputTokens: -1, outputTokens: 20 } }));
  assert.equal(negative._tag, 'Err');
  const invalidReasoningSubset = reconcile(undefined, observation('ace_optional', {
    usage: { inputTokens: 20, outputTokens: 10, reasoningOutputTokens: 11 },
  }));
  assert.equal(invalidReasoningSubset._tag, 'Err');
  if (invalidReasoningSubset._tag === 'Ok') return;
  assert.match(invalidReasoningSubset.error.message, /reasoning output tokens cannot exceed output tokens/u);
});

test('observed accepted-task economics includes failed and partial trials without certifying physical coverage', () => {
  const result = reconcile();
  assert.equal(result._tag, 'Ok');
  if (result._tag === 'Err') throw new Error(result.error.message);
  const row = result.value.rows[0]!;
  const rows = [
    { ...row, nativeTotalTokens: 100, aceTotalTokens: 20 },
    { ...row, taskId: 'failed', nativeQuality: 'fail' as const, aceQuality: 'partial' as const,
      nativeTotalTokens: 60, aceTotalTokens: 60 },
    { ...row, taskId: 'accepted', nativeTotalTokens: 40, aceTotalTokens: 20 },
  ];
  const economics = observeFeedbackAcceptedTaskEconomics(rows);
  assert.deepEqual(economics.native, { attemptedTasks: 3, acceptedTasks: 2, unknownQuality: 0,
    allObservedTokens: 200, observedTokensPerAcceptedTask: 100 });
  assert.equal(economics.ace.observedTokensPerAcceptedTask, 50);
  assert.equal(economics.observedRatio, 2);
  assert.equal(economics.providerCompleteness, 'unknown');
  assert.equal(observeFeedbackAcceptedTaskEconomics([{ ...row, nativeQuality: 'fail' }]).observedRatio, null);
  assert.equal(observeFeedbackAcceptedTaskEconomics([{ ...row, nativeTotalTokens: null }]).observedRatio, null);
  assert.equal(observeFeedbackAcceptedTaskEconomics([...rows, { ...row, nativeQuality: 'unknown' }]).observedRatio, null);
  assert.equal(observeFeedbackAcceptedTaskEconomics([{ ...row, nativeTotalTokens: 0 }]).observedRatio, null);
});

test('missing raw artifact hash is rejected', () => {
  const result = reconcile(observation('native', { rawArtifactHashes: [] }));
  assert.equal(result._tag, 'Err');
  assert.match(result.error.message, /raw artifact hash/u);
});

test('source/task digest mismatch blocks the paired result', () => {
  const result = reconcile(undefined, observation('ace_optional', { sourceDigest: digest('f') }));
  assert.equal(result._tag, 'Err');
  assert.equal(result.error.code, 'DIGEST_MISMATCH');
});

test('duplicate trial and request IDs are invalid', () => {
  const duplicateTrial = reconcile(observation('native', { trialId: 'same' }), observation('ace_optional', { trialId: 'same' }));
  assert.equal(duplicateTrial._tag, 'Err');
  const duplicateRequest = reconcile(undefined, observation('ace_optional', {
    observedAceRequestIds: ['request-1', 'request-1'],
    observedAceCalls: 2,
  }));
  assert.equal(duplicateRequest._tag, 'Err');
});


test('the same request ID may appear in several evidence channels of one trial, but not another trial', () => {
  const joined = reconcile(undefined, observation('ace_optional', {
    gatewayProjectionRequestIds: ['request-1'],
    contextTransformRequestIds: ['request-1'],
    observedAceContextCalls: 1,
    observedAceCalls: 2,
  }));
  assert.equal(joined._tag, 'Ok');
  if (joined._tag === 'Ok') {
    assert.equal(joined.value.rows[0]?.aceCorrelation, 'UNKNOWN',
      'cross-channel identity overlap is not signed proof of delivery');
  }
  assert.equal(validateFeedbackTaskManifest(twoRepeats)._tag, 'Ok');
  const repeated = reconcileFeedbackTrials({
    taskManifest: twoRepeats,
    native: [observation('native'), observation('native', { taskId: 'task-2', trialId: 'native-trial-2' })],
    ace: [
      observation('ace_optional'),
      observation('ace_optional', { taskId: 'task-2', trialId: 'ace-trial-2',
        observedAceRequestIds: ['request-1'] }),
    ],
  });
  assert.equal(repeated._tag, 'Err', 'request identity replay across trials must fail closed');
  if (repeated._tag === 'Err') assert.match(repeated.error.message, /request IDs/u);
});

test('provider trace IDs may correlate within one trial but cannot replay across frozen repeats', () => {
  assert.equal(validateFeedbackTaskManifest(twoRepeats)._tag, 'Ok');
  const joined = reconcileFeedbackTrials({
    taskManifest: twoRepeats,
    native: [
      observation('native'),
      observation('native', { taskId: 'task-2', trialId: 'native-trial-2' }),
    ],
    ace: [
      observation('ace_optional', {
        observedAceRequestIds: ['request-1'],
        providerTraceRequestIds: ['shared-provider-request'],
      }),
      observation('ace_optional', {
        taskId: 'task-2', trialId: 'ace-trial-2',
        observedAceRequestIds: ['request-2'],
        providerTraceRequestIds: ['shared-provider-request'],
      }),
    ],
  });
  assert.equal(joined._tag, 'Err', 'one ACE provider trace request cannot belong to two independent trials');
  if (joined._tag === 'Err') assert.match(joined.error.message, /request IDs/u);
});

test('physical attempt replay across trials and arms is rejected across evidence channels', () => {
  const requestA = `ace-${'a'.repeat(32)}`;
  const requestB = `ace-${'c'.repeat(32)}`;
  const native = observation('native', {
    nativeAdmissionRequestIds: [requestA], nativeResponsesStreamReceipts: [streamReceipt(requestA)],
  });
  const ace = observation('ace_optional', {
    observedAceCalls: 0, observedAceRequestIds: [], providerTraceRequestIds: [],
    nativeAdmissionRequestIds: [requestB], nativeResponsesStreamReceipts: [streamReceipt(requestB)],
  });
  const crossArm = reconcile(native, ace);
  assert.equal(crossArm._tag, 'Err', 'stream receipt physical attempt replay across arms must fail closed');
  if (crossArm._tag === 'Err') assert.match(crossArm.error.message, /attempt IDs/u);
  const crossChannel = reconcile(native, observation('ace_optional', {
    observedAceCalls: 0, observedAceRequestIds: [], providerTraceRequestIds: [],
    gatewayProjectionRequestIds: [requestB], finalWireAttemptBindings: [finalWireCandidate(requestB)],
  }));
  assert.equal(crossChannel._tag, 'Err', 'stream and final-wire identity replay across arms must fail closed');
  if (crossChannel._tag === 'Err') assert.match(crossChannel.error.message, /attempt IDs/u);
  assert.equal(validateFeedbackTaskManifest(twoRepeats)._tag, 'Ok');
  const sameArm = reconcileFeedbackTrials({
    taskManifest: twoRepeats,
    native: [native, { ...native, taskId: 'task-2', trialId: 'native-trial-2',
      nativeAdmissionRequestIds: [requestB], nativeResponsesStreamReceipts: [streamReceipt(requestB)] }],
    ace: [observation('ace_optional'), observation('ace_optional', {
      taskId: 'task-2', trialId: 'ace-trial-2', observedAceRequestIds: ['request-2'],
    })],
  });
  assert.equal(sameArm._tag, 'Err', 'stream receipt replay across tasks must fail closed');
  if (sameArm._tag === 'Err') assert.match(sameArm.error.message, /attempt IDs/u);
});

test('one trial can retain overlapping receipt channels and distinct retries, not conflicting attempt bindings', () => {
  const requestA = `ace-${'a'.repeat(32)}`;
  const requestB = `ace-${'c'.repeat(32)}`;
  const receipt = streamReceipt(requestA);
  const retry = streamReceipt(requestA, `bf-attempt-${'d'.repeat(32)}`);
  const ace = observation('ace_optional', {
    observedAceCalls: 0, observedAceRequestIds: [], providerTraceRequestIds: [],
    gatewayProjectionRequestIds: [requestA, requestB],
    finalWireAttemptBindings: [finalWireCandidate(requestA)],
    nativeResponsesStreamReceipts: [receipt, receipt, retry],
  });
  assert.equal(reconcile(undefined, ace)._tag, 'Ok', 'retain same-trial ambiguity and unique retries for diagnostics');
  const conflicting = reconcile(undefined, { ...ace, nativeResponsesStreamReceipts: [streamReceipt(requestB)] });
  assert.equal(conflicting._tag, 'Err', 'one attempt cannot bind two logical requests within a trial');
  if (conflicting._tag === 'Err') assert.match(conflicting.error.message, /attempt.*request/u);
});

test('multiple ACE calls remain uncorrelated without model-bound final-wire evidence', () => {
  const result = reconcile(undefined, observation('ace_optional', {
    observedAceCalls: 3,
    observedAceRequestIds: ['request-1', 'request-2', 'request-3'],
    providerTraceRequestIds: ['request-1', 'request-2', 'request-3'],
  }));
  assert.equal(result._tag, 'Ok');
  if (result._tag === 'Err') return;
  assert.equal(result.value.status, 'UNKNOWN');
  assert.equal(result.value.aceObservedCalls, 3);
  assert.equal(result.value.aceCorrelatedCalls, 0);
});

test('internal provider-trace overlap does not count as partial final-wire correlation', () => {
  const result = reconcile(undefined, observation('ace_optional', {
    observedAceCalls: 3,
    observedAceRequestIds: ['request-1', 'request-2', 'request-3'],
    providerTraceRequestIds: ['request-1', 'request-3'],
  }));
  assert.equal(result._tag, 'Ok');
  if (result._tag === 'Err') return;
  assert.equal(result.value.status, 'UNKNOWN');
  assert.equal(result.value.aceObservedCalls, 3);
  assert.equal(result.value.aceCorrelatedCalls, 0);
  assert.equal(result.value.tokenRatio, null);
});

test('ace_expand and ace_context calls do not imply model-bound provider delivery', () => {
  const result = reconcile(undefined, observation('ace_optional', {
    observedAceCalls: 2,
    observedAceRequestIds: ['request-1'],
    providerTraceRequestIds: ['request-1'],
    observedAceContextCalls: 1,
  } as Partial<FeedbackTrialObservation> & { readonly observedAceContextCalls: number }));
  assert.equal(result._tag, 'Ok');
  if (result._tag === 'Err') return;
  assert.equal(result.value.status, 'UNKNOWN');
  assert.equal(result.value.aceObservedCalls, 2);
  assert.equal(result.value.aceCorrelatedCalls, 0);
  assert.equal(result.value.rows[0]?.aceCorrelation, 'UNKNOWN');
});

test('Hermes retrieval trace cannot stand in for model-bound ContextEngine delivery', () => {
  const result = reconcile(undefined, observation('ace_optional', {
    observedAceCalls: 1,
    observedAceContextCalls: 0,
    observedAceRequestIds: [],
    contextTransformRequestIds: ['transform-1'],
    hermesContextEvidence: [{
      schemaVersion: 1,
      requestId: 'transform-1',
      sessionId: 'session-1',
      turnId: 'turn-1',
      status: 'ready',
      receiptId: 'receipt-1',
      providerRequestId: 'retrieval-1',
      selectedEvidenceIds: ['evidence-1'],
      omittedEvidenceIds: [],
      bridgeDigest: digest('a'),
      pluginDigest: digest('b'),
      estimatedTokens: 20,
      limitations: [],
    }],
    providerTraceRequestIds: ['retrieval-1'],
  }));
  assert.equal(result._tag, 'Ok');
  if (result._tag === 'Err') return;
  assert.equal(result.value.status, 'UNKNOWN');
  assert.equal(result.value.rows[0]?.aceCorrelation, 'UNKNOWN');
  assert.equal(result.value.rows[0]?.aceCalled, true);
  assert.equal(result.value.aceObservedCalls, 1);
  assert.equal(result.value.aceCorrelatedCalls, 0);
  assert.equal(result.value.tokenRatio, null);
});

test('automatic Gateway projections and unpinned provider candidates remain non-attributable', () => {
  const requestId = `ace-${'a'.repeat(32)}`;
  const result = reconcile(undefined, observation('ace_optional', {
    observedAceCalls: 0,
    observedAceContextCalls: 0,
    observedAceRequestIds: [],
    gatewayProjectionRequestIds: [requestId],
    providerTraceRequestIds: [requestId],
    finalWireAttemptBindings: [finalWireCandidate(requestId)],
  }));
  assert.equal(result._tag, 'Ok');
  if (result._tag === 'Err') return;
  assert.equal(result.value.status, 'UNKNOWN');
  assert.equal(result.value.rows[0]?.aceCalled, true);
  assert.equal(result.value.rows[0]?.aceCorrelation, 'UNKNOWN');
  assert.equal(result.value.aceObservedCalls, 0);
  assert.equal(result.value.aceCorrelatedCalls, 0);
  assert.equal(result.value.tokenRatio, null);
});

test('quality regression never presents token savings even in the per-task row', () => {
  const result = reconcile(undefined, observation('ace_optional', {
    quality: 'fail',
    usage: { inputTokens: 20, cachedInputTokens: 0, outputTokens: 10 },
  }));
  assert.equal(result._tag, 'Ok');
  if (result._tag === 'Err') return;
  assert.equal(result.value.status, 'QUALITY_REGRESSION');
  assert.equal(result.value.rows[0]?.tokenRatio, null);
  assert.equal(result.value.tokenRatio, null);
});


test('failed paired tasks cannot be counted as savings per accepted task', () => {
  const bothFailed = reconcile(observation('native', { quality: 'fail' }), observation('ace_optional', { quality: 'fail' }));
  assert.equal(bothFailed._tag, 'Ok');
  if (bothFailed._tag === 'Ok') {
    assert.equal(bothFailed.value.status, 'UNKNOWN');
    assert.equal(bothFailed.value.tokenRatio, null);
    assert.equal(bothFailed.value.rows[0]?.tokenRatio, null);
  }
  const improved = reconcile(observation('native', { quality: 'fail' }));
  assert.equal(improved._tag, 'Ok');
  if (improved._tag === 'Ok') {
    assert.equal(improved.value.status, 'UNKNOWN');
    assert.equal(improved.value.tokenRatio, null);
    assert.equal(improved.value.rows[0]?.qualityDelta, 'no_regression');
  }
});

test('main task manifest requires ten frozen tasks and ten untouched holdout tasks', () => {
  const result = validateFeedbackTaskManifest({
    ...manifest,
    selection: 'main',
  });
  assert.equal(result._tag, 'Err');
  assert.match(result.error.message, /exactly 10/u);
});

test('holdout selection requires ten tasks and no main set', () => {
  const result = validateFeedbackTaskManifest({
    ...manifest,
    selection: 'holdout',
    tasks: Array.from({ length: 10 }, (_, index) => ({
      ...manifest.tasks[0],
      id: `holdout-${index}`,
    })),
  });
  assert.equal(result._tag, 'Ok');
});

test('local deterministic feedback manifests preserve their own dataset identity', () => {
  const result = validateFeedbackTaskManifest({
    schemaVersion: 1,
    selection: 'smoke',
    dataset: { id: 'local/ace-suite', revision, rawSha256: digest('b') },
    tasks: [{
      id: 'ace/ace-local-smoke-paired',
      sourceRevision: revision,
      sourceDigest: digest('c'),
      taskDigest: digest('d'),
      taskPath: 'benchmarks/harbor/ace-local-smoke-paired',
    }],
    holdout: [],
  });
  assert.equal(result._tag, 'Ok');
  if (result._tag === 'Ok') assert.equal(result.value.dataset.id, 'local/ace-suite');
});

test('freeze CLI creates a provenance-bound one-task smoke manifest', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ace-feedback-smoke-freeze-'));
  const tasksPath = join(root, 'task-identities.jsonl');
  const output = join(root, 'frozen');
  await writeFile(tasksPath, `${JSON.stringify({
    ...manifest.tasks[0],
    taskPath: 'tasks/task-1',
  })}\n`);
  const run = spawnSync(resolve('node_modules/.bin/tsx'), [
    'scripts/freeze-feedback-task-manifest.ts',
    '--tasks', tasksPath,
    '--dataset-revision', revision,
    '--dataset-sha256', digest('b'),
    '--output', output,
    '--smoke-id', 'task-1',
  ], { cwd: resolve('.'), encoding: 'utf8', timeout: 120_000 });
  assert.equal(run.status, 0, run.stderr);
  const frozen = JSON.parse(await readFile(join(output, 'task-manifest.json'), 'utf8')) as FeedbackTaskManifest;
  assert.equal(frozen.selection, 'smoke');
  assert.equal(frozen.tasks.length, 1);
  assert.equal(frozen.tasks[0]?.id, 'task-1');
  assert.deepEqual(frozen.holdout, []);
  const selection = JSON.parse(await readFile(join(output, 'selection.json'), 'utf8')) as Record<string, unknown>;
  assert.equal(selection.smokeId, 'task-1');
  assert.equal(validateFeedbackTaskManifest(frozen)._tag, 'Ok');
});

test('freeze CLI rejects mixed selection modes instead of silently ignoring extra IDs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ace-feedback-mixed-freeze-'));
  const tasksPath = join(root, 'task-identities.jsonl');
  const output = join(root, 'frozen');
  await writeFile(tasksPath, `${JSON.stringify({
    ...manifest.tasks[0],
    taskPath: 'tasks/task-1',
  })}\n`);
  const run = spawnSync(resolve('node_modules/.bin/tsx'), [
    'scripts/freeze-feedback-task-manifest.ts',
    '--tasks', tasksPath,
    '--dataset-revision', revision,
    '--dataset-sha256', digest('b'),
    '--output', output,
    '--smoke-id', 'task-1',
    '--main-id', 'task-1',
  ], { cwd: resolve('.'), encoding: 'utf8', timeout: 120_000 });
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /Usage:/u);
});

test('freeze CLI creates a provenance-bound holdout-only manifest', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ace-feedback-holdout-freeze-'));
  const tasksPath = join(root, 'task-identities.jsonl');
  const output = join(root, 'frozen');
  const tasks = Array.from({ length: 10 }, (_, index) => ({
    ...manifest.tasks[0],
    id: `holdout-${index}`,
    taskPath: `tasks/holdout-${index}`,
  }));
  await writeFile(tasksPath, `${tasks.map((task) => JSON.stringify(task)).join('\n')}\n`);
  const args = tasks.flatMap((task) => ['--holdout-only-id', task.id]);
  const run = spawnSync(resolve('node_modules/.bin/tsx'), [
    'scripts/freeze-feedback-task-manifest.ts',
    '--tasks', tasksPath,
    '--dataset-revision', revision,
    '--dataset-sha256', digest('b'),
    '--output', output,
    ...args,
  ], { cwd: resolve('.'), encoding: 'utf8', timeout: 120_000 });
  assert.equal(run.status, 0, run.stderr);
  const frozen = JSON.parse(await readFile(join(output, 'task-manifest.json'), 'utf8')) as FeedbackTaskManifest;
  assert.equal(frozen.selection, 'holdout');
  assert.equal(frozen.tasks.length, 10);
  assert.deepEqual(frozen.holdout, []);
  assert.equal(validateFeedbackTaskManifest(frozen)._tag, 'Ok');
});

test('freeze CLI expands the pinned five-question dataset into complete repetitions', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ace-feedback-cbm-repeats-'));
  const tasksPath = join(root, 'task-identities.jsonl');
  const output = join(root, 'frozen');
  const tasks = ['D1', 'D2', 'D3', 'D4', 'D5'].map((id) => ({
    id,
    sourceRevision: revision,
    sourceDigest: digest('c'),
    taskDigest: digest('d'),
    taskPath: `tasks/${id}`,
  }));
  await writeFile(tasksPath, `${tasks.map((task) => JSON.stringify(task)).join('\n')}\n`);
  const args = tasks.flatMap((task) => ['--holdout-only-id', task.id]);
  const run = spawnSync(resolve('node_modules/.bin/tsx'), [
    'scripts/freeze-feedback-task-manifest.ts',
    '--tasks', tasksPath,
    '--dataset-id', 'upstream/codebase-memory-typescript',
    '--dataset-revision', revision,
    '--dataset-sha256', digest('b'),
    '--repetitions', '3',
    '--output', output,
    ...args,
  ], { cwd: resolve('.'), encoding: 'utf8', timeout: 120_000 });
  assert.equal(run.status, 0, run.stderr);
  const frozen = JSON.parse(await readFile(join(output, 'task-manifest.json'), 'utf8')) as FeedbackTaskManifest;
  assert.equal(frozen.selection, 'holdout');
  assert.equal(frozen.repetitions, 3);
  assert.equal(frozen.tasks.length, 15);
  assert.deepEqual(
    frozen.tasks.filter((task) => task.baseTaskId === 'D1').map((task) => task.repetitionIndex),
    [1, 2, 3],
  );
  assert.equal(frozen.tasks.find((task) => task.id === 'D1-r2')?.taskPath, 'tasks/D1/r2');
  assert.deepEqual(frozen.holdout, []);
  assert.equal(validateFeedbackTaskManifest(frozen)._tag, 'Ok');
});

test('freeze CLI expands the fixed five-question main cohort without inventing a holdout', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ace-feedback-cbm-repeats-'));
  const tasksPath = join(root, 'task-identities.jsonl');
  const output = join(root, 'frozen');
  const tasks = ['D1', 'D2', 'D3', 'D4', 'D5'].map((id) => ({
    id,
    sourceRevision: revision,
    sourceDigest: digest('c'),
    taskDigest: digest('d'),
    taskPath: `tasks/${id}`,
  }));
  await writeFile(tasksPath, `${tasks.map((task) => JSON.stringify(task)).join('\n')}\n`);
  const args = tasks.flatMap((task) => ['--main-id', task.id]);
  const run = spawnSync(resolve('node_modules/.bin/tsx'), [
    'scripts/freeze-feedback-task-manifest.ts',
    '--tasks', tasksPath,
    '--dataset-id', 'upstream/codebase-memory-typescript',
    '--dataset-revision', revision,
    '--dataset-sha256', digest('b'),
    '--repetitions', '3',
    '--output', output,
    ...args,
  ], { cwd: resolve('.'), encoding: 'utf8', timeout: 120_000 });
  assert.equal(run.status, 0, run.stderr);
  const frozen = JSON.parse(await readFile(join(output, 'task-manifest.json'), 'utf8')) as FeedbackTaskManifest;
  assert.equal(frozen.selection, 'main');
  assert.equal(frozen.repetitions, 3);
  assert.equal(frozen.tasks.length, 15);
  assert.deepEqual(
    frozen.tasks.filter((task) => task.baseTaskId === 'D1').map((task) => task.repetitionIndex),
    [1, 2, 3],
  );
  assert.equal(frozen.tasks.find((task) => task.id === 'D1-r2')?.taskPath, 'tasks/D1/r2');
  assert.deepEqual(frozen.holdout, []);
  assert.equal(validateFeedbackTaskManifest(frozen)._tag, 'Ok');
  for (const change of [
    { dataset: { ...frozen.dataset, id: 'scale-ai/swe-atlas-qna' }, tasks: frozen.tasks },
    { tasks: frozen.tasks.map((task) => task.baseTaskId === 'D5' ? { ...task, baseTaskId: 'other' } : task) },
    { tasks: frozen.tasks.map((task, index) => index === 0 ? { ...task, taskPath: undefined } : task) },
    { tasks: frozen.tasks.map((task) => task.baseTaskId === 'D5' ? { ...task, sourceDigest: digest('f') } : task) },
  ]) assert.equal(validateFeedbackTaskManifest({ ...frozen, ...change })._tag, 'Err');
});

test('holdout mutation and duplicate IDs are rejected before trials are reconciled', () => {
  const mainTasks = Array.from({ length: 10 }, (_, index) => ({
    ...manifest.tasks[0],
    id: `main-${index}`,
  }));
  const holdoutTasks = Array.from({ length: 10 }, (_, index) => ({
    ...manifest.tasks[0],
    id: index === 0 ? 'main-0' : `holdout-${index}`,
  }));
  const result = validateFeedbackTaskManifest({
    ...manifest,
    selection: 'main',
    tasks: mainTasks,
    holdout: holdoutTasks,
  });
  assert.equal(result._tag, 'Err');
  assert.match(result.error.message, /unique/u);
});

test('feedback report validator rejects malformed rows and inconsistent economic counters', () => {
  const reconciled = reconcile();
  assert.equal(reconciled._tag, 'Ok');
  if (reconciled._tag === 'Err') return;
  assert.equal(validateFeedbackReport(reconciled.value)._tag, 'Ok');
  assert.equal(validateFeedbackReport({ ...reconciled.value, rows: [] })._tag, 'Err');
  assert.equal(validateFeedbackReport({ ...reconciled.value, nativeTotalTokens: 0 })._tag, 'Err');
  assert.equal(validateFeedbackReport({ ...reconciled.value, qualityRegressionTaskIds: [7] })._tag, 'Err');
  assert.equal(validateFeedbackReport({ ...reconciled.value, nativeTotalTokens: (reconciled.value.nativeTotalTokens ?? 0) + 1 })._tag, 'Err');
  // A fabricated internally consistent aggregate or ratio must not override the trial rows.
  assert.equal(validateFeedbackReport({ ...reconciled.value, nativeInputTokens: 1000, nativeTotalTokens: 1020 })._tag, 'Err');
  assert.equal(validateFeedbackReport({ ...reconciled.value, tokenRatio: 500 })._tag, 'Err');
  assert.equal(validateFeedbackReport({ ...reconciled.value, rows: reconciled.value.rows.map((row) => ({
    ...row, tokenRatio: 500,
  })) })._tag, 'Err');
});


test('Harbor agent preparation cannot silently restore retired direct ACE context injection', async () => {
  const pkg = JSON.parse(await readFile('package.json', 'utf8')) as { scripts: Record<string, string> };
  assert.equal(pkg.scripts['prepare:harbor-feedback'], undefined);
  const runtime = await readFile('src/bin/ace-runtime.ts', 'utf8');
  assert.match(runtime, /Direct agent context bridge mode is retired/u);
});

test('untrusted RepoBench pickle is rejected before Python can deserialize it', async (t) => {
  const python = spawnSync('python3', ['--version'], { encoding: 'utf8' });
  if (python.status !== 0) return t.skip('Python3 is unavailable in this test runtime');
  const root = await mkdtemp(join(tmpdir(), 'ace-untrusted-pickle-'));
  const input = join(root, 'records.raw');
  const output = join(root, 'records.jsonl');
  const bytes = Buffer.from('not a trusted pickle');
  await writeFile(input, bytes);
  const argumentsPrefix = [
    'scripts/repobench-r-pickle-to-json.py',
    '--input', input, '--config', 'python_cff', '--split', 'test_easy', '--output', output,
  ];
  const mismatched = spawnSync('python3', [
    ...argumentsPrefix, '--expected-sha256', 'a'.repeat(64), '--trust-pickle-source',
  ], { cwd: resolve('.'), encoding: 'utf8' });
  assert.equal(mismatched.status, 2);
  assert.match(mismatched.stderr, /digest does not match/u);
  const validDigest = createHash('sha256').update(bytes).digest('hex');
  const noOptIn = spawnSync('python3', [
    ...argumentsPrefix, '--expected-sha256', validDigest,
  ], { cwd: resolve('.'), encoding: 'utf8' });
  assert.equal(noOptIn.status, 2);
  assert.match(noOptIn.stderr, /trust-pickle-source/u);
});

test('RepoBench Parquet converter rejects an unpinned digest before importing a reader', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ace-repobench-parquet-'));
  const input = join(root, 'records.parquet');
  const output = join(root, 'records.jsonl');
  await writeFile(input, 'not parquet');
  const run = spawnSync('python3', [
    'scripts/repobench-r-parquet-to-json.py',
    '--input', input,
    '--config', 'python_cff',
    '--split', 'test_easy',
    '--output', output,
    '--expected-sha256', digest('a'),
  ], { cwd: resolve('.'), encoding: 'utf8', timeout: 120_000 });
  assert.equal(run.status, 2);
  assert.match(run.stderr, /digest/u);
});

const hermesAgent = (withAce: boolean, overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  import_path: feedbackHermesAgentImportPath,
  model_name: 'openai-codex/gpt-5.6-luna',
  kwargs: {
    version: feedbackHermesVersion,
    reasoning_effort: 'high',
    bifrost_endpoint_sha256: digest('a'),
    ace_context_enabled: withAce,
    ...(withAce
      ? { ace_context_bridge_sha256: digest('a'), context_plugin_sha256: digest('b') }
      : {}),
  },
  ...overrides,
});

const harborJob = (withAce = false, overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  tasks: [{ path: '/frozen/task-a' }],
  agents: [hermesAgent(withAce)],
  skip_credential_checks: true,
  n_concurrent_trials: 1,
  n_attempts: 1,
  environment: {
    type: 'kubernetes',
    force_build: false,
    delete: true,
    kwargs: {
      namespace: 'ace-harbor-cbm-test',
      image_mode: 'prebuilt',
      image_builder: 'none',
      image_pull_policy: 'Never',
      compose_strategy: 'pods',
      service_account: 'ace-harbor-task',
      automount_service_account_token: false,
    },
  },
  ...overrides,
});

const nativeCbmHarborJob = (
  cbmNativeEnabled: boolean,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> => {
  const agent = hermesAgent(false);
  const cbmNative = cbmNativeEnabled
    ? { enabled: true, version: '0.13.0', binary_sha256: digest('f'), project_name: 'workspace-trpc', workspace_root: '/workspace/trpc', source_commit: 'a'.repeat(40), representative_symbol: 'initTRPC' }
    : { enabled: false };
  return harborJob(false, {
    ...overrides,
    agents: [{ ...agent, kwargs: { ...agent.kwargs, cbm_native: cbmNative } }],
  });
};

test('feedback Harbor identity accepts matched baseline and native CBM treatment without direct ACE injection', () => {
  const checked = validateMatchingFeedbackHarborJobs(nativeCbmHarborJob(false), nativeCbmHarborJob(true));
  assert.equal(checked._tag, 'Ok');
  if (checked._tag === 'Ok') {
    assert.equal(checked.value.agent, 'hermes');
    assert.equal(checked.value.agentVersion, feedbackHermesVersion);
    assert.equal(checked.value.model, 'openai-codex/gpt-5.6-luna');
    assert.equal(checked.value.reasoningEffort, 'high');
    assert.equal(checked.value.hasAceContextEngine, false);
    assert.equal(checked.value.baselineNativeCbm.enabled, false);
    assert.equal(checked.value.nativeCbm.enabled, true);
    assert.equal(checked.value.nativeCbm.projectName, 'workspace-trpc');
    assert.equal(checked.value.gatewayDelivery, 'bifrost-provider-endpoint');
  }
  assert.equal(validateMatchingFeedbackHarborJobs(nativeCbmHarborJob(false), nativeCbmHarborJob(false))._tag, 'Err');
  assert.equal(validateFeedbackHarborJob(harborJob(true))._tag, 'Err');
  assert.equal(validateMatchingFeedbackHarborJobs(nativeCbmHarborJob(false), harborJob(true))._tag, 'Err');
});

test('subscription Hermes Harbor jobs must defer generic API-key checks to the pinned adapter', () => {
  const job = nativeCbmHarborJob(false, { skip_credential_checks: false });
  const checked = validateFeedbackHarborJob(job);
  assert.equal(checked._tag, 'Err');
  if (checked._tag === 'Err') {
    assert.match(checked.error.message, /skip_credential_checks/u);
  }
});

test('paired CBM jobs reject different or malformed prompt additions', () => {
  const withPrompt = (enabled: boolean, extra_instructions: unknown) =>
    nativeCbmHarborJob(enabled, { extra_instructions });
  assert.equal(validateMatchingFeedbackHarborJobs(
    nativeCbmHarborJob(false), withPrompt(true, []),
  )._tag, 'Ok');
  assert.equal(validateMatchingFeedbackHarborJobs(
    withPrompt(false, ['Verify tests.']), withPrompt(true, ['Verify tests.']),
  )._tag, 'Ok');
  for (const [left, right] of [
    [[], ['Use the index first.']],
    [['Verify tests.'], ['Verify tests. ']],
    [['First.', 'Second.'], ['Second.', 'First.']],
    [[], 'not an array'],
    [[42], [42]],
  ]) {
    const checked = validateMatchingFeedbackHarborJobs(
      withPrompt(false, left), withPrompt(true, right),
    );
    assert.equal(checked._tag, 'Err');
    if (checked._tag === 'Err') assert.match(checked.error.message, /identical explicit prompt additions/u);
  }
});

test('paired native CBM jobs differ only by CBM treatment and output labels', () => {
  const baseline = nativeCbmHarborJob(false, { job_name: 'baseline', jobs_dir: 'artifacts/a' });
  const treatment = nativeCbmHarborJob(true, { job_name: 'native-cbm', jobs_dir: 'artifacts/b' });
  assert.equal(validateMatchingFeedbackHarborJobs(baseline, treatment)._tag, 'Ok');
  const agent = (treatment.agents as Record<string, unknown>[])[0]!;
  const kwargs = agent.kwargs as Record<string, unknown>;
  const environment = treatment.environment as Record<string, unknown>;
  for (const candidate of [
    { ...treatment, agents: [{ ...agent, kwargs: { ...kwargs, max_turns: 1 } }] },
    { ...treatment, agents: [{ ...agent, kwargs: { ...kwargs, toolsets: 'terminal' } }] },
    { ...treatment, agents: [{ ...agent, env: { TERMINAL_ENV: 'local' } }] },
    { ...treatment, agents: [{ ...agent, override_timeout_sec: 1 }] },
    { ...treatment, environment: { ...environment, kwargs: {
      ...(environment.kwargs as Record<string, unknown>), cpu_limit: '1',
    } } },
    { ...treatment, tasks: [{ path: '/frozen/task-a', override_agent_timeout_sec: 1 }] },
    { ...treatment, timeout_multiplier: 2 },
  ]) {
    assert.equal(validateMatchingFeedbackHarborJobs(baseline, candidate)._tag, 'Err',
      'non-CBM execution drift must not be accepted as a matched pair');
  }
  // JSON object ordering is not a change to execution semantics.
  assert.equal(validateMatchingFeedbackHarborJobs(baseline, {
    ...treatment, agents: [{ ...agent, kwargs: Object.fromEntries(Object.entries(kwargs).reverse()) }],
  })._tag, 'Ok');
});

test('paired C08 jobs reject identical baseline treatments', () => {
  const agent = hermesAgent(false);
  const baseline = harborJob(false, {
    agents: [{ ...agent, kwargs: { ...agent.kwargs, cbm_native: { enabled: false } } }],
  });
  assert.equal(validateMatchingFeedbackHarborJobs(baseline, baseline)._tag, 'Err');
});

test('matched CBM Harbor jobs require the same prebuilt Kubernetes task runtime without API tokens', () => {
  const baseline = nativeCbmHarborJob(false);
  const treatment = nativeCbmHarborJob(true);
  const baselineEnvironment = baseline.environment as Record<string, unknown>;
  const treatmentEnvironment = treatment.environment as Record<string, unknown>;
  const baselineKwargs = baselineEnvironment.kwargs as Record<string, unknown>;
  const treatmentKwargs = treatmentEnvironment.kwargs as Record<string, unknown>;
  assert.equal(validateMatchingFeedbackHarborJobs(
    { ...baseline, environment: { ...baselineEnvironment, type: 'docker' } },
    treatment,
  )._tag, 'Err');
  assert.equal(validateMatchingFeedbackHarborJobs(
    baseline,
    { ...treatment, environment: { ...treatmentEnvironment, kwargs: {
      ...treatmentKwargs, automount_service_account_token: true,
    } } },
  )._tag, 'Err');
  assert.equal(validateMatchingFeedbackHarborJobs(
    baseline,
    { ...treatment, environment: { ...treatmentEnvironment, kwargs: {
      ...treatmentKwargs, namespace: 'different-namespace',
    } } },
  )._tag, 'Err');
  assert.equal(baselineKwargs.image_pull_policy, 'Never');
});

test('matched Harbor CBM pair preserves the treatment-arm identity', () => {
  const baseline = hermesAgent(false);
  const cbm = hermesAgent(false, {
    kwargs: {
      version: feedbackHermesVersion,
      reasoning_effort: 'high',
      bifrost_endpoint_sha256: digest('a'),
      cbm_native: {
        enabled: true,
        version: '0.13.0',
        binary_sha256: digest('f'),
        project_name: 'workspace-trpc',
        workspace_root: '/workspace/trpc',
        source_commit: 'a'.repeat(40),
        representative_symbol: 'initTRPC',
      },
    },
  });
  const result = validateMatchingFeedbackHarborJobs(
    harborJob(false, { agents: [{ ...baseline, kwargs: { ...baseline.kwargs, cbm_native: { enabled: false } } }] }),
    harborJob(false, { agents: [cbm] }),
  );
  assert.equal(result._tag, 'Ok');
  if (result._tag === 'Ok') assert.equal(result.value.nativeCbm?.enabled, true);
});

test('preflight keeps unknown token telemetry and post-run task evidence out of startup gates', () => {
  const localRequired = feedbackPreflightRequiredChecks('local-agent-loop');
  assert.equal(localRequired.includes('providerTokenWindow'), false);
  assert.equal(localRequired.includes('taskRuntimeProbe'), false);
  assert.equal(localRequired.includes('nativeTaskProjection'), false);
  assert.equal(localRequired.includes('agentRuntimeDigest'), false);

  const checks = Object.fromEntries(localRequired.map((name) => [name, { status: 'ready' as const }])) as
    Record<string, { readonly status: 'ready' | 'not_ready' | 'unknown' | 'not_required' }>;
  checks.providerTokenWindow = { status: 'unknown' };
  checks.taskRuntimeProbe = { status: 'not_ready' };
  assert.deepEqual(feedbackPreflightBlockedChecks('local-agent-loop', checks), []);
  assert.ok(feedbackPreflightRequiredChecks('paired-harbor-benchmark').includes('harborJobs'));
  assert.ok(feedbackPreflightRequiredChecks('paired-harbor-benchmark').includes('harborDatasetPinned'));
});

test('Harbor job rejects a native CBM treatment without pinned upstream identity', () => {
  const agent = hermesAgent(false);
  const incompleteTreatment = harborJob(false, {
    agents: [{ ...agent, kwargs: { ...agent.kwargs, cbm_native: { enabled: true } } }],
  });
  assert.equal(validateFeedbackHarborJob(incompleteTreatment)._tag, 'Err');
});

test('Harbor job retains the pinned native CBM treatment identity', () => {
  const agent = hermesAgent(false);
  const cbmJob = harborJob(false, {
    agents: [{
      ...agent,
      kwargs: {
        ...agent.kwargs,
        cbm_native: {
          enabled: true,
          version: '0.13.0',
          binary_sha256: digest('f'),
          project_name: 'workspace-trpc',
          workspace_root: '/workspace/trpc',
          source_commit: 'a'.repeat(40),
          representative_symbol: 'initTRPC',
        },
      },
    }],
  });
  const checked = validateFeedbackHarborJob(cbmJob);
  assert.equal(checked._tag, 'Ok');
  if (checked._tag === 'Ok') {
    assert.deepEqual(checked.value.nativeCbm, {
      enabled: true,
      version: '0.13.0',
      binarySha256: digest('f'),
      projectName: 'workspace-trpc',
      workspaceRoot: '/workspace/trpc',
      sourceCommit: 'a'.repeat(40),
      representativeSymbol: 'initTRPC',
    });
  }
});

test('native CBM treatment rejects an unpinned binary, unsafe project name and disabled metadata', () => {
  const base = hermesAgent(false);
  const invalidTreatments = [
    { enabled: true, version: '0.13.0', project_name: 'workspace' },
    { enabled: true, version: '0.13.0', binary_sha256: 'not-a-digest', project_name: 'workspace' },
    { enabled: true, version: '0.13.0', binary_sha256: digest('f'), project_name: '../workspace' },
    { enabled: false, version: '0.13.0' },
  ];
  for (const cbmNative of invalidTreatments) {
    const job = harborJob(false, {
      agents: [{ ...base, kwargs: { ...base.kwargs, cbm_native: cbmNative } }],
    });
    assert.equal(validateFeedbackHarborJob(job)._tag, 'Err');
  }
});

test('feedback Harbor identity rejects different frozen task sets between Hermes arms', () => {
  assert.equal(validateMatchingFeedbackHarborJobs(
    nativeCbmHarborJob(false),
    nativeCbmHarborJob(true, { tasks: [{ path: '/frozen/task-b' }] }),
  )._tag, 'Err');
});

test('native CBM treatment declarations validate a distinct profile pair without qualifying runtime activation', () => {
  const baseline = {
    schemaVersion: 1,
    arm: 'baseline',
    sharedRuntimeSha256: digest('1'),
    profileConfigSha256: digest('2'),
    nativeCbm: null,
  };
  const nativeCbm = {
    schemaVersion: 1,
    arm: 'original-native-cbm',
    sharedRuntimeSha256: digest('1'),
    profileConfigSha256: digest('3'),
    nativeCbm: {
      binarySha256: digest('f'),
      skillSha256: digest('5'),
      hookSha256: digest('6'),
      toolIds: ['cbm.search_graph', 'cbm.trace_path'],
    },
  };
  const checked = validateFeedbackNativeCbmTreatmentPair(
    nativeCbmHarborJob(false), nativeCbmHarborJob(true), baseline, nativeCbm,
  );
  assert.equal(checked._tag, 'Ok');
  if (checked._tag === 'Ok') {
    assert.equal(checked.value.declarationPair, 'validated');
    assert.equal(checked.value.activationEvidence, 'not-verified');
    assert.equal(checked.value.executionEligible, false);
    assert.ok(Object.isFrozen(checked.value));
    assert.ok(Object.isFrozen(checked.value.nativeCbmToolIds));
  }

  // A shared caller-supplied digest is not a substitute for checking the
  // observable prompt configuration. Do not silently normalize prompt text.
  assert.equal(validateFeedbackNativeCbmTreatmentPair(
    nativeCbmHarborJob(false), nativeCbmHarborJob(true, { extra_instructions: [] }), baseline, nativeCbm,
  )._tag, 'Ok');
  assert.equal(validateFeedbackNativeCbmTreatmentPair(
    nativeCbmHarborJob(false, { extra_instructions: ['Verify tests.'] }),
    nativeCbmHarborJob(true, { extra_instructions: ['Verify tests.'] }), baseline, nativeCbm,
  )._tag, 'Ok');
  for (const [left, right] of [
    [[], ['Use the index first.']],
    [['Verify tests.'], ['Verify tests. ']],
    [['First.', 'Second.'], ['Second.', 'First.']],
    [[], 'not an array'],
    [[42], [42]],
  ]) {
    const mismatch = validateFeedbackNativeCbmTreatmentPair(
      nativeCbmHarborJob(false, { extra_instructions: left }),
      nativeCbmHarborJob(true, { extra_instructions: right }), baseline, nativeCbm,
    );
    assert.equal(mismatch._tag, 'Err');
    if (mismatch._tag === 'Err') assert.match(mismatch.error.message, /identical explicit prompt additions/u);
  }

  assert.equal(validateFeedbackNativeCbmTreatmentPair(
    nativeCbmHarborJob(false), nativeCbmHarborJob(true), baseline, { ...nativeCbm, profileConfigSha256: baseline.profileConfigSha256 },
  )._tag, 'Err');
  assert.equal(validateFeedbackNativeCbmTreatmentPair(
    nativeCbmHarborJob(false), nativeCbmHarborJob(true), baseline, { ...nativeCbm, sharedRuntimeSha256: digest('7') },
  )._tag, 'Err');
  assert.equal(validateFeedbackNativeCbmTreatmentPair(
    nativeCbmHarborJob(false), nativeCbmHarborJob(true), { ...baseline, nativeCbm: { binarySha256: digest('f') } }, nativeCbm,
  )._tag, 'Err');
  assert.equal(validateFeedbackNativeCbmTreatmentPair(
    nativeCbmHarborJob(false), nativeCbmHarborJob(true), baseline, {
      ...nativeCbm,
      nativeCbm: { ...nativeCbm.nativeCbm, toolIds: [] },
    },
  )._tag, 'Err');
  assert.equal(validateFeedbackNativeCbmTreatmentPair(
    nativeCbmHarborJob(false), nativeCbmHarborJob(true), baseline, {
      ...nativeCbm,
      nativeCbm: { ...nativeCbm.nativeCbm, toolIds: ['duplicate', 'duplicate'] },
    },
  )._tag, 'Err');
});

test('feedback Harbor identity rejects agent/model/version drift and non-serial jobs', () => {
  assert.equal(validateFeedbackHarborJob(harborJob(false, {
    agents: [hermesAgent(false, { import_path: 'harbor.agents.installed.hermes:Hermes' })],
  }))._tag, 'Err');
  assert.equal(validateFeedbackHarborJob(harborJob(false, {
    agents: [hermesAgent(false, { model_name: 'unsupported-provider/gpt-5.6-luna' })],
  }))._tag, 'Err');
  // Harbor's factory dispatches built-in name *before* import_path:
  // accepting both would reintroduce a provider fallback without warning.
  for (const builtin of ['hermes', 'codex']) {
    const hijacked = validateFeedbackHarborJob(harborJob(false, {
      agents: [hermesAgent(false, { name: builtin })],
    }));
    assert.equal(hijacked._tag, 'Err', `built-in ${builtin} must not replace the custom OAuth adapter`);
  }
  assert.equal(validateFeedbackHarborJob(harborJob(false, {
    extra_instructions: ['Before answering, call ace_context'],
  }))._tag, 'Err');
  assert.equal(validateFeedbackHarborJob(harborJob(false, {
    agents: [hermesAgent(false, { kwargs: { version: 'latest', reasoning_effort: 'high' } })],
  }))._tag, 'Err');
  assert.equal(validateFeedbackHarborJob(harborJob(false, { n_concurrent_trials: 2 }))._tag, 'Err');
  assert.equal(validateFeedbackHarborJob(harborJob(false, { n_attempts: 2 }))._tag, 'Err');
  assert.equal(validateMatchingFeedbackHarborJobs(
    harborJob(false, { agents: [hermesAgent(false, { kwargs: {
      version: feedbackHermesVersion,
      reasoning_effort: 'high',
      bifrost_endpoint_sha256: digest('c'),
    } })] }),
    harborJob(),
  )._tag, 'Err');
});

test('native CBM experiment manifest does not require retired ACE context digests', () => {
  const checked = validateFeedbackExperimentManifest({
    schemaVersion: 1,
    runId: 'native-cbm-smoke-1',
    sourceCommit: revision,
    taskManifestSha256: digest('a'),
    agent: 'hermes',
    agentVersion: feedbackHermesVersion,
    model: 'openai-codex/gpt-6-luna',
    reasoningEffort: 'xhigh',
    bifrostEndpointSha256: digest('c'),
    harborVersion: '0.27.0',
    imageDigest: `sha256:${digest('b')}`,
    agentAdapterSha256: digest('d'),
    seed: 'native-cbm-d1-smoke',
    mode: 'cold',
    nConcurrentTrials: 1,
    nAttempts: 1,
    authenticationRoute: 'Hermes openai-codex OAuth via Bifröst',
  });
  assert.equal(checked._tag, 'Ok', checked._tag === 'Err' ? checked.error.message : undefined);
  if (checked._tag === 'Ok') {
    assert.equal(checked.value.bifrostEndpointSha256, digest('c'));
    assert.equal('aceContextBridgeSha256' in checked.value, false);
    assert.equal('contextPluginSha256' in checked.value, false);
  }
});

test('feedback experiment manifest rejects contradictory single-image and task-image digests', () => {
  const checked = validateFeedbackExperimentManifest({
    schemaVersion: 1,
    runId: 'smoke-1',
    sourceCommit: revision,
    taskManifestSha256: digest('a'),
    agent: 'hermes',
    agentVersion: feedbackHermesVersion,
    model: 'openai-codex/gpt-5.6-luna',
    reasoningEffort: 'high',
    harborVersion: '0.24.0',
    imageDigest: `sha256:${digest('b')}`,
    taskImages: [{ reference: 'registry.example/task:1', digest: `sha256:${digest('c')}` }],
    agentAdapterSha256: digest('d'),
    aceContextBridgeSha256: digest('e'),
    contextPluginSha256: digest('f'),
    seed: 'unknown',
    mode: 'cold',
    nConcurrentTrials: 1,
    nAttempts: 1,
    authenticationRoute: 'Hermes openai-codex OAuth',
  });
  assert.equal(checked._tag, 'Err');
});

test('feedback experiment manifest accepts pinned per-task Docker images for multi-image datasets', () => {
  const checked = validateFeedbackExperimentManifest({
    schemaVersion: 1,
    runId: 'main-serial-1',
    sourceCommit: revision,
    taskManifestSha256: digest('a'),
    agent: 'hermes',
    agentVersion: feedbackHermesVersion,
    model: 'openai-codex/gpt-5.6-luna',
    reasoningEffort: 'high',
    harborVersion: '0.24.0',
    taskImages: [
      { reference: 'registry.example/calypso:1', digest: `sha256:${digest('b')}` },
      { reference: 'registry.example/simple-login:1', digest: `sha256:${digest('c')}` },
    ],
    agentAdapterSha256: digest('d'),
    aceContextBridgeSha256: digest('e'),
    contextPluginSha256: digest('f'),
    seed: 'unknown',
    mode: 'cold',
    nConcurrentTrials: 1,
    nAttempts: 1,
    authenticationRoute: 'Hermes openai-codex OAuth',
  });
  assert.equal(checked._tag, 'Ok');
  if (checked._tag === 'Ok') assert.equal(checked.value.taskImages.length, 2);
  assert.equal(validateFeedbackExperimentManifest({
    schemaVersion: 1,
    runId: 'main-serial-1',
    sourceCommit: revision,
    taskManifestSha256: digest('a'),
    agent: 'hermes',
    agentVersion: feedbackHermesVersion,
    model: 'openai-codex/gpt-5.6-luna',
    reasoningEffort: 'high',
    harborVersion: '0.24.0',
    taskImages: [{ reference: 'registry.example/calypso:1', digest: 'not-a-digest' }],
    agentAdapterSha256: digest('d'),
    aceContextBridgeSha256: digest('e'),
    contextPluginSha256: digest('f'),
    seed: 'unknown',
    mode: 'cold',
    nConcurrentTrials: 1,
    nAttempts: 1,
    authenticationRoute: 'Hermes openai-codex OAuth',
  })._tag, 'Err');
});


test('three frozen repeats retain paired rows and all Hermes tool calls while token deltas stay observational', () => {
  const identities = ['D1', 'D2', 'D3', 'D4', 'D5'].flatMap((baseTaskId) =>
    [1, 2, 3].map((repetitionIndex) => ({
      id: `typescript-${baseTaskId}-r${repetitionIndex}`,
      baseTaskId,
      repetitionIndex,
      taskPath: `typescript/${baseTaskId}/r${repetitionIndex}`,
      sourceRevision: revision,
      sourceDigest: digest('c'),
      taskDigest: digest('d'),
    })));
  const repeatedManifest = {
    schemaVersion: 1,
    selection: 'holdout',
    dataset: {
      id: 'upstream/codebase-memory-typescript',
      revision,
      rawSha256: digest('b'),
    },
    repetitions: 3,
    tasks: identities,
    holdout: [],
  } as FeedbackTaskManifest;
  const native = identities.map((task) => observation('native', {
    taskId: task.id,
    trialId: `native-${task.id}`,
    sourceRevision: task.sourceRevision,
    sourceDigest: task.sourceDigest,
    taskDigest: task.taskDigest,
    usage: { inputTokens: 100, cachedInputTokens: 20, outputTokens: 20 },
    agentToolCalls: 6,
    agentToolResults: 6,
    rawArtifactHashes: [{ path: `native/${task.id}/result.json`, sha256: digest('e') }],
  }));
  const ace = identities.map((task, index) => {
    const requestId = `ace-${index.toString(16).padStart(32, '0')}`;
    return observation('ace_optional', {
      taskId: task.id,
      trialId: `ace-${task.id}`,
      sourceRevision: task.sourceRevision,
      sourceDigest: task.sourceDigest,
      taskDigest: task.taskDigest,
      usage: { inputTokens: 40, cachedInputTokens: 10, outputTokens: 10 },
      observedAceCalls: 0,
      observedAceRequestIds: [],
      gatewayProjectionRequestIds: [requestId],
      providerTraceRequestIds: [requestId],
      agentToolCalls: 3,
      agentToolResults: 3,
      durationMs: 200,
      rawArtifactHashes: [{ path: `ace/${task.id}/result.json`, sha256: digest('f') }],
    });
  });
  const result = reconcileFeedbackTrials({ taskManifest: repeatedManifest, native, ace });
  assert.equal(result._tag, 'Ok');
  if (result._tag === 'Err') throw new Error(result.error.message);
  assert.equal(result.value.rows.length, 15);
  assert.deepEqual(
    [result.value.rows[0]?.baseTaskId, result.value.rows[0]?.repetitionIndex],
    ['D1', 1],
  );
  assert.equal(result.value.nativeToolCalls, 90);
  assert.equal(result.value.aceToolCalls, 45);
  assert.equal(result.value.nativeTotalTokens, 1800);
  assert.equal(result.value.aceTotalTokens, 750);
  assert.equal(result.value.observedTokenRatio, 2.4);
  assert.equal(result.value.tokenRatio, null, 'observed savings are not causal without accepted final-wire evidence');
  assert.equal(result.value.status, 'UNKNOWN');
});

test('the upstream partial-quality grade is a regression when the matched baseline passes', () => {
  const result = reconcile(undefined, observation('ace_optional', {
    quality: 'partial',
    usage: { inputTokens: 20, outputTokens: 10 },
  }));
  assert.equal(result._tag, 'Ok');
  if (result._tag === 'Err') throw new Error(result.error.message);
  assert.equal(result.value.qualityGate, 'regression');
  assert.deepEqual(result.value.qualityRegressionTaskIds, ['task-1']);
  assert.equal(result.value.rows[0]?.aceQuality, 'partial');
  assert.equal(result.value.rows[0]?.observedTokenRatio, 4);
  assert.equal(result.value.rows[0]?.tokenRatio, null);
});

test('a repeated dataset with a missing frozen repeat is rejected before aggregation', () => {
  const tasks = ['D1', 'D2', 'D3', 'D4', 'D5'].flatMap((baseTaskId) =>
    [1, 2, 3].map((repetitionIndex) => ({
      id: `typescript-${baseTaskId}-r${repetitionIndex}`,
      baseTaskId,
      repetitionIndex,
      sourceRevision: revision,
      sourceDigest: digest('c'),
      taskDigest: digest('d'),
    })));
  tasks.pop();
  const result = validateFeedbackTaskManifest({
    schemaVersion: 1,
    selection: 'holdout',
    dataset: { id: 'upstream/codebase-memory-typescript', revision, rawSha256: digest('b') },
    repetitions: 3,
    tasks,
    holdout: [],
  });
  assert.equal(result._tag, 'Err');
});


test('repetitions reject source drift and reused task paths before aggregation', () => {
  const tasks = [1, 2, 3].map((repetitionIndex) => ({
    id: `task-r${repetitionIndex}`, baseTaskId: 'task', repetitionIndex,
    sourceRevision: revision, sourceDigest: digest('c'), taskDigest: digest('d'),
    taskPath: `tasks/task/r${repetitionIndex}`,
  }));
  const frozen = { ...manifest, repetitions: 3, tasks };
  assert.equal(validateFeedbackTaskManifest(frozen)._tag, 'Ok');
  for (const change of [{ sourceDigest: digest('e') }, { taskDigest: digest('e') },
    { sourceRevision: 'e'.repeat(40) }, { taskPath: tasks[0]!.taskPath }]) {
    assert.equal(validateFeedbackTaskManifest({
      ...frozen, tasks: [tasks[0], { ...tasks[1], ...change }, tasks[2]],
    })._tag, 'Err');
  }
});
