import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import test from 'node:test';
import { evaluateNativeExecutionAttribution, verifyFinalWireEvidenceEnvelope } from '../scripts/real-provider-evidence.mjs';
import { evaluateNativeResponsesFinalWireEvidence } from '../src/domain/provider-trace-receipt.js';
import type { NativeAdmissionAudit, NativeAdmissionAttemptObservation } from '../src/adapters/harbor-four-arm-trial-evidence.js';

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');
const digest = (character: string): string => character.repeat(64);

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
    bodySha256: event.visibleBodySha256, bodyBytes: 123, dataClass: 'public', sourceScopeSha256: event.sourceScopeSha256, occurredAtMs: 2000,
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
    { ...inputs, hostEnvelopes: [envelope(call, wireKey.privateKey), envelope(child, wireKey.privateKey)] },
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
    { ...inputs, admission: { ...admission, allowedVisibleAttempts: [{ ...a, dataClass: 'private' as const }, replay, b] } },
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
