import assert from 'node:assert/strict';
import test from 'node:test';
import { Effect } from 'effect';
import { makeNonCodeContextProvider } from '../src/adapters/non-code-context-provider.js';
import { makeWorkspaceId } from '../src/domain/workspace.js';
import { ok } from '../src/domain/result.js';
import { exactUtf8ByteRange, exactUtf8Span, utf16ColumnAtUtf8Byte } from '../src/domain/utf8-range.js';

const workspace = makeWorkspaceId('native-source-verification');
if (workspace._tag === 'Err') throw new Error(workspace.error.message);
const workspaceId = workspace.value;

test('native byte-range verification rejects cross-line columns and split UTF-8 sequences', () => {
  const bytes = Buffer.from('abc\nxyz\n');
  assert.deepEqual(exactUtf8ByteRange(bytes, { startLine: 1, startColumn: 1, endLine: 1, endColumn: 4 }), { offset: 0, length: 3 });
  assert.equal(exactUtf8ByteRange(bytes, { startLine: 1, startColumn: 6, endLine: 2, endColumn: 2 }), undefined);
  assert.equal(exactUtf8ByteRange(bytes, { startLine: 1, startColumn: 1, endLine: 1, endColumn: 6 }), undefined);
  assert.equal(exactUtf8ByteRange(bytes, { startLine: 2, startColumn: 1, endLine: 1, endColumn: 4 }), undefined);
  const unicode = Buffer.from('éclair\n');
  assert.equal(exactUtf8ByteRange(unicode, { startLine: 1, startColumn: 2, endLine: 1, endColumn: 3 }), undefined);
});


test('shared UTF-8 ranges preserve Cyrillic, combining marks, emoji, CRLF and multiline spans', () => {
  const first = 'тест 😀 e\u0301';
  const second = 'вторая строка';
  const bytes = Buffer.from(`${first}\r\n${second}\r\n`, 'utf8');
  const emojiStart = Buffer.byteLength('тест ', 'utf8') + 1;
  const emojiEnd = emojiStart + Buffer.byteLength('😀', 'utf8');
  const combiningStart = Buffer.byteLength('тест 😀 ', 'utf8') + 1;
  const combiningEnd = combiningStart + Buffer.byteLength('e\u0301', 'utf8');

  assert.equal(exactUtf8Span(bytes, {
    startLine: 1,
    startColumn: emojiStart,
    endLine: 1,
    endColumn: emojiEnd,
  }), '😀');
  assert.equal(exactUtf8Span(bytes, {
    startLine: 1,
    startColumn: combiningStart,
    endLine: 1,
    endColumn: combiningEnd,
  }), 'e\u0301');
  assert.equal(exactUtf8Span(bytes, {
    startLine: 1,
    startColumn: 1,
    endLine: 1,
    endColumn: Buffer.byteLength(first, 'utf8') + 1,
  }), first);
  assert.equal(exactUtf8Span(bytes, {
    startLine: 1,
    startColumn: 1,
    endLine: 2,
    endColumn: Buffer.byteLength(second, 'utf8') + 1,
  }), `${first}\r\n${second}`);

  const emojiLine = Buffer.from('😀X', 'utf8');
  assert.equal(utf16ColumnAtUtf8Byte(emojiLine, 1, 1), 1);
  assert.equal(utf16ColumnAtUtf8Byte(emojiLine, 1, 5), 3);
  assert.equal(utf16ColumnAtUtf8Byte(emojiLine, 1, 6), 4);
});

test('bounded Graphiti memory remains partial and retains immutable source provenance', async () => {
  const provider = makeNonCodeContextProvider({
    workspaceId, rootPath: '/repo', newRequestId: () => 'memory-context-request',
    memory: {
      search: () => Effect.succeed(ok({
        hits: [{
          episode: {
            episodeId: 'episode-memory' as never, workspaceId, sessionId: 'session-memory',
            sourcePointer: 'codex://session-memory/1', occurredAtMs: 10, importedAtMs: 11,
            contentDigest: 'c'.repeat(64) as never, searchText: 'historical decision', tombstoned: false,
          },
          matchingExcerpt: 'Historical decision.',
        }],
        conflicts: [], evidenceCompleteness: 'provider_bounded_top_k',
      })),
    },
  });
  const result = await Effect.runPromise(provider.search({
    workspaceId, query: 'historical decision', includeCode: false, includeDocs: false, includeMemory: true,
  }));
  assert.equal(result._tag, 'Ok');
  if (result._tag === 'Err') return;
  assert.equal(result.value.complete, false);
  assert.deepEqual(result.value.partialSources, ['memory']);
  assert.equal(result.value.sourceCoverage?.find((item) => item.source === 'memory')?.reason, 'provider_bounded_top_k');
  assert.equal(result.value.evidence[0]?.citation, 'codex://session-memory/1');
  assert.equal(result.value.evidence[0]?.proofClass, 'derived');
  assert.equal(result.value.evidence[0]?.sourceDigest, 'c'.repeat(64));
});

test('non-code providers share one request identity without graph or source reads', async () => {
  const ids: (string | undefined)[] = [];
  const provider = makeNonCodeContextProvider({
    workspaceId, rootPath: '/repo', newRequestId: () => 'cross-provider-request',
    documentation: { search: (input) => {
      ids.push(input.requestId);
      return Effect.succeed(ok([{
        evidenceId: 'doc' as never, source: 'documentation', citation: 'docs/decision.md',
        content: 'Architecture rationale.', proofClass: 'derived', freshness: 'current',
      }]));
    } },
    memory: { search: (input) => {
      ids.push(input.requestId);
      return Effect.succeed(ok({ hits: [], conflicts: [] }));
    } },
  });
  const result = await Effect.runPromise(provider.search({
    workspaceId, query: 'architecture rationale', includeCode: false, includeDocs: true, includeMemory: true,
  }));
  assert.equal(result._tag, 'Ok');
  if (result._tag === 'Err') return;
  assert.deepEqual(ids, ['cross-provider-request', 'cross-provider-request']);
  assert.equal(result.value.requestId, 'cross-provider-request');
  assert.equal(result.value.complete, true);
  assert.deepEqual(result.value.evidence.map((item) => item.source), ['documentation']);
});


test('non-code memory rejects foreign or tombstoned hits before delivery', async () => {
  for (const foreign of [true, false]) {
    const provider = makeNonCodeContextProvider({
      workspaceId, rootPath: '/repo', newRequestId: () => 'foreign-memory',
      memory: { search: () => Effect.succeed(ok({
        hits: [{
          episode: {
            episodeId: 'episode-foreign' as never, workspaceId: foreign ? 'other-workspace' as never : workspaceId,
            sessionId: 'session', sourcePointer: 'codex://session/1', occurredAtMs: 10, importedAtMs: 11,
            contentDigest: 'c'.repeat(64) as never, searchText: 'private', tombstoned: !foreign,
          },
          matchingExcerpt: 'private', decisionStates: [],
        }],
        conflicts: [],
      })) },
    });
    const result = await Effect.runPromise(provider.search({
      workspaceId, query: 'why', includeDocs: false, includeMemory: true,
    }));
    assert.equal(result._tag, 'Err');
    if (result._tag === 'Err') assert.equal(result.error.code, 'POLICY_DENIED');
  }
});
