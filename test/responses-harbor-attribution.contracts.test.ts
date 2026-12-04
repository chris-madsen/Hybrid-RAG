import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { evaluateNativeExecutionAttribution, verifyFinalWireEvidenceEnvelope } from '../scripts/real-provider-evidence.mjs';
import { evaluateNativeResponsesFinalWireEvidence } from '../src/domain/provider-trace-receipt.js';
import type { NativeAdmissionAudit, NativeAdmissionAttemptObservation } from '../src/adapters/harbor-four-arm-trial-evidence.js';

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
    writeFileSync(join(aceTrialDirectory, 'agent', 'gateway-policy-audit.jsonl'),
      [auditRecord, auditRecord, { ...auditRecord, outcome: 'denied' }].map((record) => JSON.stringify(record)).join('\n') + '\n');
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
    const diagnostic = (sessionUsage.trials[1] as unknown as { nativeAdmissionAudit: Record<string, unknown> }).nativeAdmissionAudit;
    assert.equal(diagnostic.status, 'DIAGNOSTIC_ONLY');
    assert.equal(diagnostic.observedAuthorizationAttempts, 1);
    assert.equal(diagnostic.allowedAuthorizationAttempts, 1);
    assert.equal(diagnostic.deniedAuthorizationAttempts, 1);
    assert.equal(diagnostic.visibleHistoryPartial, true);
    assert.equal(diagnostic.nativeExecutionAttribution, 'UNKNOWN');
    assert.equal(diagnostic.providerDelivery, 'UNKNOWN');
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


test('native execution evidence links independent signatures, exact bodies and scoped calls without counting transcript replays', () => {
  const hostKey = generateKeyPairSync('ed25519');
  const wireKey = generateKeyPairSync('ed25519');
  const hostPublicKeyPem = hostKey.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const wirePublicKeyPem = wireKey.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const envelope = (payload: unknown, key = hostKey.privateKey) => {
    const bytes = Buffer.from(JSON.stringify(payload), 'utf8');
    return { schemaVersion: 1, payloadBase64: bytes.toString('base64'), signatureBase64: sign(null, bytes, key).toString('base64') };
  };
  const binding = {
    taskId: 'native-task', trialId: 'native-trial', sourceCommit: 'a'.repeat(40),
    sourceRevision: 'b'.repeat(40), sourceDigest: digest('c'), taskDigest: digest('d'),
    startedAtMs: 1000, finishedAtMs: 5000,
  };
  const call = {
    schemaVersion: 1, evidenceKind: 'hermes_native_execution', sourceCommit: binding.sourceCommit,
    sourceRevision: binding.sourceRevision, sourceDigest: binding.sourceDigest, taskDigest: binding.taskDigest,
    taskIdSha256: sha256(binding.taskId), trialIdSha256: sha256(binding.trialId),
    sessionIdSha256: sha256('session-a'), workspaceIdSha256: sha256('workspace-a'),
    turnIdSha256: sha256('turn-a'), callIdSha256: sha256('reused-call-id'), nameSha256: sha256('actual-native-tool'),
    sourceScopeSha256: sha256('source-view-a'), visibleBodySha256: sha256('native body A'),
    operation: 'search_graph', outcome: 'completed', coverage: 'complete',
    fallback: 'not_applicable', fallbackEvidence: 'none',
    durationMs: 100, completedAtMs: 1500, validUntilMs: 3500,
  };
  const child = { ...call, sessionIdSha256: sha256('session-b'), workspaceIdSha256: sha256('workspace-b'),
    sourceScopeSha256: sha256('source-view-b'), visibleBodySha256: sha256('native body B') };
  const attempt = (event: typeof call, id: string, request: string): NativeAdmissionAttemptObservation => ({
    attemptId: 'bf-attempt-' + id.repeat(32), requestId: 'ace-' + request.repeat(32),
    sessionIdSha256: event.sessionIdSha256, workspaceIdSha256: event.workspaceIdSha256,
    bodySha256: event.visibleBodySha256, sourceScopeSha256: event.sourceScopeSha256, occurredAtMs: 2000,
    provider: 'openai', model: 'gpt-test', destinationSha256: sha256('https://chatgpt.com/backend-api/codex/responses'),
    calls: [{ callIdSha256: event.callIdSha256, nameSha256: event.nameSha256 }], outputs: [event.callIdSha256],
  });
  const a = attempt(call, 'a', 'a');
  const replay = attempt(call, 'b', 'a');
  const b = attempt(child, 'c', 'c');
  const verifiedWire = (entry: NativeAdmissionAttemptObservation) => {
    const raw = {
      schemaVersion: 1, evidenceKind: 'real_provider', sourceCommit: binding.sourceCommit,
      bifrostCommit: 'c'.repeat(40), aceRuntimeSha256: digest('1'), bifrostPluginSha256: digest('2'),
      pluginOrderSha256: digest('3'), requestId: entry.requestId, attemptId: entry.attemptId,
      protocol: 'openai.responses', provider: entry.provider, model: entry.model, dataClass: 'public',
      destinationSha256: entry.destinationSha256, ingressBodySha256: entry.bodySha256,
      preparedBodySha256: entry.bodySha256, preparedBodySemanticSha256: digest('4'),
      finalWireBodySha256: entry.bodySha256, finalWireBodySemanticSha256: digest('4'),
      serializedRequestSha256: digest('5'), capturePoint: 'contextTransport-before-tls-write',
      physicalSendAuthorized: true, pluginOrderVerified: true, storeFalseVerified: true,
      nonStreamingVerified: true, protectedItemsVerified: true,
      providerAcknowledgement: { kind: 'real_provider', statusCode: 200,
        requestId: entry.requestId, attemptId: entry.attemptId, providerRequestId: 'resp_' + entry.attemptId },
    };
    return verifyFinalWireEvidenceEnvelope(envelope(raw, wireKey.privateKey), wirePublicKeyPem,
      evaluateNativeResponsesFinalWireEvidence).receipt;
  };
  const admission: NativeAdmissionAudit = {
    status: 'DIAGNOSTIC_ONLY', requestIds: [a.requestId, b.requestId], journalSha256: [digest('6')],
    observedAuthorizationAttempts: 3, allowedAuthorizationAttempts: 3, deniedAuthorizationAttempts: 0,
    visibleHistoryPartial: false, allowedVisibleAttempts: [a, replay, b],
    nativeExecutionAttribution: 'UNKNOWN', providerDelivery: 'UNKNOWN',
  };
  const inputs = { binding, admission, hostPublicKeyPem,
    hostEnvelopes: [envelope(call), envelope(call), envelope(child)],
    finalWireReceipts: [verifiedWire(a), verifiedWire(replay), verifiedWire(b)] };
  assert.ok(inputs.finalWireReceipts.every((receipt) => receipt.status === 'REAL_PROVIDER_CANDIDATE'));
  const result = evaluateNativeExecutionAttribution(inputs);
  assert.equal(result.status, 'CANDIDATE');
  assert.equal(result.signedHostCalls, 2, 'two children, same local call ID; duplicate journal entries are not executions');
  assert.equal(result.observedCbmCalls, 2);
  assert.equal(result.wireLinkedDiscoveryCalls, 2);
  assert.equal(result.matchedVisibleCalls, 2);
  assert.equal(result.observedDurationMs, 200);
  assert.deepEqual(result.operationCounts, { search_graph: 2 });
  assert.equal(JSON.stringify(result).includes('reused-call-id'), false);
  assert.equal(JSON.stringify(result).includes('workspace-a'), false);
  for (const altered of [
    { ...inputs, hostPublicKeyPem: undefined },
    { ...inputs, hostEnvelopes: [] },
    { ...inputs, hostEnvelopes: [envelope(call, wireKey.privateKey)] },
    { ...inputs, hostEnvelopes: [envelope({ ...call, trialIdSha256: sha256('foreign-trial') })] },
    { ...inputs, hostEnvelopes: [envelope(call), envelope({ ...call, turnIdSha256: sha256('reused-turn') })] },
    { ...inputs, hostEnvelopes: [envelope({ ...call, validUntilMs: 1999 }), envelope(child)] },
    { ...inputs, hostEnvelopes: [envelope({ ...call, visibleBodySha256: sha256('foreign body') }), envelope(child)] },
    { ...inputs, hostEnvelopes: [envelope({ ...call, nameSha256: sha256('other tool') }), envelope(child)] },
    { ...inputs, hostEnvelopes: [envelope({ ...call, sourceScopeSha256: sha256('foreign scope') }), envelope(child)] },
    { ...inputs, hostEnvelopes: [envelope(call)] },
    { ...inputs, hostEnvelopes: [envelope({ ...call, operation: 'index_status' }), envelope({ ...child, operation: 'list_projects' })] },
    { ...inputs, hostEnvelopes: [envelope({ ...call, operation: 'terminal', coverage: 'unknown' }), envelope(child)] },
    { ...inputs, hostEnvelopes: [envelope({ ...call, outcome: 'blocked', visibleBodySha256: null }), envelope(child)] },
    { ...inputs, admission: { ...admission, visibleHistoryPartial: true } },
    { ...inputs, finalWireReceipts: [] },
    { ...inputs, finalWireReceipts: [verifiedWire(a), verifiedWire(a)] },
    { ...inputs, finalWireReceipts: [verifiedWire({ ...a, bodySha256: sha256('changed body') }), verifiedWire(replay), verifiedWire(b)] },
  ]) {
    const invalid = evaluateNativeExecutionAttribution(altered);
    assert.notEqual(invalid.status, 'CANDIDATE');
    assert.equal(invalid.nativeExecutionAttribution, 'UNKNOWN');
  }
  const empty = evaluateNativeExecutionAttribution({ ...inputs, hostEnvelopes: [] });
  assert.equal(empty.observedCbmCalls, null, 'missing host facts are not zero calls');
  const denied = evaluateNativeExecutionAttribution({ ...inputs, hostEnvelopes: [
    envelope({ ...call, outcome: 'blocked', visibleBodySha256: null }), envelope(child),
  ] });
  assert.deepEqual(denied.outcomeCounts, { blocked: 1, completed: 1 });
});
