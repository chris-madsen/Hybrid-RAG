import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readNativeAdmissionAudit } from '../src/adapters/harbor-four-arm-trial-evidence.js';
import { observeNativeAttemptUsage } from '../src/adapters/harbor-feedback-trial-evidence.js';
import type { NativeResponsesStreamReceipt } from '../src/domain/native-responses-stream-receipt.js';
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

test('native Hermes session usage keeps cache buckets separate and completeness unknown', () => {
  const summarize = (counters: Record<string, unknown>) => summarizeHermesSessionExport(Buffer.from(JSON.stringify({
    id: 'session-cache', messages: [{ role: 'user', content: 'private prompt' }], ...counters,
  }))).hermesReportedUsage;
  const reported = summarize({
    input_tokens: 100, cache_read_tokens: 800, cache_write_tokens: 100,
    output_tokens: 50, reasoning_tokens: 20, api_call_count: 3,
  });
  assert.deepEqual(reported, {
    source: 'hermes-session-export', providerCompleteness: 'unknown',
    apiCallCount: 3, uncachedInputTokens: 100, cacheReadTokens: 800,
    cacheWriteTokens: 100, promptTokens: 1000, outputTokens: 50, reasoningOutputTokens: 20,
  });
  const missing = summarize({ input_tokens: 10, output_tokens: 2 });
  assert.equal(missing.cacheReadTokens, null);
  assert.equal(missing.promptTokens, null);
  const zero = summarize({ input_tokens: 10, cache_read_tokens: 0, cache_write_tokens: 0 });
  assert.equal(zero.cacheReadTokens, 0);
  assert.equal(zero.promptTokens, 10);
  assert.equal(zero.providerCompleteness, 'unknown');
  assert.equal(summarize({ cache_read_tokens: -1 }).cacheReadTokens, null);
  assert.equal(summarize({ input_tokens: Number.MAX_SAFE_INTEGER, cache_read_tokens: 1, cache_write_tokens: 0 }).promptTokens, null);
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

test('native attempt usage is coverage diagnostic, not logical request or session accounting', () => {
  const first = attempt('root', 'a');
  const retry = { ...attempt('root', 'b'), requestId: first.requestId };
  const child = attempt('child', 'c');
  const missing = attempt('root', 'd');
  const receipt = (item: NativeAdmissionAttemptObservation, overrides: Partial<NativeResponsesStreamReceipt> = {}): NativeResponsesStreamReceipt => ({
    evidenceStatus: 'NOT_CERTIFIED', trustLimitation: 'unsigned_local_summary', streamStatus: 'completed',
    requestId: item.requestId, attemptId: item.attemptId, sourceCommit: 'a'.repeat(40),
    bifrostCommit: 'b'.repeat(40), aceRuntimeSha256: hash('ace'), bifrostPluginSha256: hash('plugin'),
    pluginOrderSha256: hash('order'), provider: item.provider, model: item.model,
    destinationSha256: item.destinationSha256, finalWireBodySha256: item.bodySha256,
    serializedRequestSha256: item.bodySha256, eventCount: 0, eventSequence: [], reasonCodes: [],
    usage: { status: 'observed', inputTokens: 100, outputTokens: 20, totalTokens: 120,
      cachedInputTokens: 80, reasoningOutputTokens: 5 }, ...overrides,
  });
  const observed = audit([first, retry, child, missing]);
  const result = observeNativeAttemptUsage(observed, [
    receipt(first), receipt(retry, { streamStatus: 'failed' }), receipt(child),
  ]);
  assert.equal(result.matchedReceiptAttempts, 3);
  assert.equal(result.allowedAttemptsWithoutMatchedReceipt, 1);
  assert.equal(result.matchedNonCompletedAttempts, 1);
  assert.equal(result.providerCompleteness, 'unknown');
  assert.deepEqual(result.matchedReceiptUsage, { inputTokens: 300, outputTokens: 60, totalTokens: 360,
    cachedInputTokens: 240, reasoningOutputTokens: 15 });
  const partial = observeNativeAttemptUsage(observed, [
    receipt(first), receipt(first), // Duplicate must not be summed.
    receipt(retry, { usage: { status: 'unknown', reason: 'usage_not_reported' } }),
    receipt(child, { finalWireBodySha256: hash('different') }),
  ]);
  assert.equal(partial.matchedReceiptAttempts, 1);
  assert.equal(partial.ambiguousReceiptAttempts, 1);
  assert.equal(partial.receiptAttemptsNotMatched, 2);
  assert.equal(partial.allowedAttemptsWithoutMatchedReceipt, 3);
  assert.equal(partial.matchedAttemptsWithInputAndOutput, 0);
  assert.equal(partial.matchedReceiptUsage.totalTokens, null);
  const noAudit = observeNativeAttemptUsage(undefined, [receipt(first)]);
  assert.equal(noAudit.allowedAuthorizationAttempts, null);
  assert.equal(noAudit.receiptAttemptsNotMatched, 1);
  assert.equal(noAudit.matchedReceiptUsage.totalTokens, null);
});
