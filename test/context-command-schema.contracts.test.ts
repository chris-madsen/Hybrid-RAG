import assert from 'node:assert/strict';
import test from 'node:test';
import { Effect } from 'effect';
import { makeContextCommands, type ContextCommandPorts } from '../src/application/context-commands.js';
import { domainError } from '../src/domain/errors.js';
import { err } from '../src/domain/result.js';

const fixture = () => {
  const calls = { workspace: 0, artifact: 0 };
  const unused = (): never => { throw new Error('unexpected port call'); };
  const ports: ContextCommandPorts = {
    clock: { nowMs: unused },
    ids: { newWorkspaceId: unused, newRequestId: unused },
    files: { canonicalizeRoot: unused, snapshot: unused, observeChanges: unused, readExact: unused },
    store: {
      get: () => Effect.sync(() => {
        calls.workspace += 1;
        return err(domainError('WORKSPACE_NOT_FOUND', 'workspace', 'fixture missing'));
      }),
      findByRoot: unused,
      save: unused,
    },
    artifacts: {
      storeExact: unused,
      readRange: () => Effect.sync(() => {
        calls.artifact += 1;
        return err(domainError('ARTIFACT_NOT_FOUND', 'artifact', 'fixture missing'));
      }),
    },
  };
  return { calls, commands: makeContextCommands(ports) };
};

test('host context command decoder accepts all existing source literals without broadening the union', async () => {
  const { calls, commands } = fixture();
  for (const source of ['code', 'structural', 'lsp', 'documentation', 'memory', 'history']) {
    for (const requirement of ['required', 'optional']) {
      const result = await Effect.runPromise(commands.handle({
        name: 'context_query',
        arguments: { workspace_id: 'effect-contract', query: 'find source', source_obligations: { [requirement]: [source] } },
      }));
      assert.equal(result.status, 'error');
      if (result.status === 'error') assert.equal(result.error.code, 'WORKSPACE_NOT_FOUND');
    }
  }
  assert.equal(calls.workspace, 12);
  for (const source of ['unknown', null, 1, ['code'], { value: 'code' }]) {
    const result = await Effect.runPromise(commands.handle({
      name: 'context_query',
      arguments: { workspace_id: 'effect-contract', query: 'find source', source_obligations: { required: [source] } },
    }));
    assert.equal(result.status, 'error');
    if (result.status === 'error') assert.equal(result.error.code, 'INVALID_INPUT');
  }
  assert.equal(calls.workspace, 12, 'invalid literals must fail before reading workspace state');
});

test('host artifact decoder preserves the base64 and UTF-8 union and optional format', async () => {
  const { calls, commands } = fixture();
  for (const format of ['base64', 'utf8', undefined]) {
    const result = await Effect.runPromise(commands.handle({
      name: 'context_expand',
      arguments: { handle: 'fixture', ...(format === undefined ? {} : { format }) },
    }));
    assert.equal(result.status, 'error');
    if (result.status === 'error') assert.equal(result.error.code, 'ARTIFACT_NOT_FOUND');
  }
  for (const format of ['hex', null, false, ['utf8']]) {
    const result = await Effect.runPromise(commands.handle({
      name: 'context_expand',
      arguments: { handle: 'fixture', format },
    }));
    assert.equal(result.status, 'error');
    if (result.status === 'error') assert.equal(result.error.code, 'INVALID_INPUT');
  }
  assert.equal(calls.artifact, 3, 'invalid formats must fail before artifact reads');
});
