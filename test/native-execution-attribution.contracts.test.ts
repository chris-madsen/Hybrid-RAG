import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readNativeAdmissionAudit } from '../src/adapters/harbor-four-arm-trial-evidence.js';
import { summarizeHermesSessionExport, observeNativeToolVisibility } from '../scripts/real-provider-evidence.mjs';
import type { NativeAdmissionAudit, NativeAdmissionAttemptObservation } from '../src/adapters/harbor-four-arm-trial-evidence.js';

const hash = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');
const name = 'mcp__codebase_memory_mcp__search_graph';
const session = (sessionId: string, names: readonly (string | undefined)[]) => summarizeHermesSessionExport(Buffer.from(JSON.stringify({
  id: sessionId,
  messages: [
    { role: 'user', content: 'task' },
    { role: 'assistant', tool_calls: names.map((value, i) => ({ id: 'call-' + i, function: { name: value, arguments: 'private args' } })) },
    ...names.map((_value, i) => ({ role: 'tool', tool_call_id: 'call-' + i, content: 'private result' })),
    { role: 'assistant', content: 'done' },
  ],
})));
const attempt = (sessionId: string, id: string): NativeAdmissionAttemptObservation => ({
  requestId: 'ace-' + id.repeat(32), attemptId: 'bf-attempt-' + id.repeat(32),
  workspaceIdSha256: hash('workspace'), sessionIdSha256: hash(sessionId),
  bodySha256: hash('body'), bodyBytes: 123, dataClass: 'private', sourceScopeSha256: hash('scope'),
  occurredAtMs: 2000, provider: 'openai', model: 'gpt-test',
  destinationSha256: hash('https://chatgpt.com/backend-api/codex/responses'),
  calls: [{ callIdSha256: hash('call-0'), nameSha256: hash(name) }], outputs: [hash('call-0')],
});
const audit = (attempts: readonly NativeAdmissionAttemptObservation[]): NativeAdmissionAudit => ({
  status: 'DIAGNOSTIC_ONLY', requestIds: attempts.map((entry) => entry.requestId),
  journalSha256: [hash('journal')], observedAuthorizationAttempts: attempts.length,
  allowedAuthorizationAttempts: attempts.length, deniedAuthorizationAttempts: 0,
  visibleHistoryPartial: false, allowedVisibleAttempts: attempts,
  nativeExecutionAttribution: 'UNKNOWN', providerDelivery: 'UNKNOWN',
});

test('native observations use existing session export and never certify execution or provider delivery', () => {
  const a = session('a', [name, 'read_file']);
  const b = session('b', [name]);
  const observed = audit([attempt('a', 'a'), attempt('a', 'b'), attempt('b', 'c')]);
  const first = observeNativeToolVisibility(a, observed);
  assert.equal(first.nativeNamedCalls, 1);
  assert.equal(first.nativeNamedCallsWithVisibleResult, 1);
  assert.equal(first.matchingGatewayVisibleCalls, 1);
  assert.equal(first.status, 'NOT_RUN');
  assert.equal(first.nativeExecutionAttribution, 'UNKNOWN');
  assert.equal(first.providerDelivery, 'UNKNOWN');
  assert.deepEqual(first.nativeToolCallsByName, { search_graph: 1 });
  assert.equal(first.nativeToolCallCount, 1);
  const incompleteSession = summarizeHermesSessionExport(Buffer.from(JSON.stringify({
    id: 'failed-session',
    messages: [
      { role: 'user', content: 'task' },
      { role: 'assistant', tool_calls: [{ id: 'failed-call', function: { name, arguments: '{}' } }] },
    ],
  })));
  const incomplete = observeNativeToolVisibility(incompleteSession, undefined);
  assert.equal(incomplete.status, 'NOT_RUN');
  assert.equal(incomplete.nativeToolCallCount, 1);
  assert.deepEqual(incomplete.nativeToolCallsByName, { search_graph: 1 });
  assert.equal(observeNativeToolVisibility(b, observed).matchingGatewayVisibleCalls, 1);
  assert.equal(observeNativeToolVisibility(a, audit([attempt('b', 'c')])).matchingGatewayVisibleCalls, null);
  assert.equal(observeNativeToolVisibility(a, undefined).matchingGatewayVisibleCalls, null);
  assert.equal(observeNativeToolVisibility(session('a', [undefined]), observed).nativeNamedCalls, null);
  assert.equal(observeNativeToolVisibility(undefined, observed).nativeNamedCalls, null);
  assert.equal(observeNativeToolVisibility(session('a', ['read_file']), observed).nativeNamedCalls, 0);
  assert.equal(observeNativeToolVisibility(a, { ...observed, visibleHistoryPartial: true }).matchingGatewayVisibleCalls, null);
  assert.equal(JSON.stringify(a).includes('private args'), false);
  assert.equal(JSON.stringify(a).includes('private result'), false);
});

test('historical audit is not a native-mode marker; mixed and unbound journals are not accepted as evidence', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ace-native-audit-'));
  try {
    await mkdir(join(root, 'agent'));
    const path = join(root, 'agent', 'gateway-policy-audit.jsonl');
    const attemptId = 'bf-attempt-' + 'a'.repeat(32);
    const legacy = { component: 'gateway-physical-send', correlationId: attemptId, outcome: 'allowed', physicalSend: {} };
    const native = { ...legacy, physicalSend: {
      attemptId, requestId: 'ace-' + 'a'.repeat(32), workspaceId: 'workspace',
      bodySha256: hash('body'), nativeInput: { receiptPurpose: 'native_policy_only', sessionIdSha256: hash('session'),
        functionHistoryStatus: 'PARTIAL' },
    } };
    const write = async (rows: readonly unknown[]) => writeFile(path, rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
    await write([legacy]);
    assert.equal(await readNativeAdmissionAudit(root), undefined);
    await write([native]);
    const diagnostic = await readNativeAdmissionAudit(root);
    assert.equal(diagnostic?.status, 'DIAGNOSTIC_ONLY');
    await write([legacy, native]);
    await assert.rejects(() => readNativeAdmissionAudit(root), /mixed legacy projection and native admission journals/u);
    await write([{ ...native, physicalSend: { ...native.physicalSend, nativeInput: { receiptPurpose: 'unknown' } } }]);
    const unknown = await readNativeAdmissionAudit(root);
    assert.equal(unknown?.status, 'UNKNOWN');
  } finally { await rm(root, { recursive: true, force: true }); }
});
