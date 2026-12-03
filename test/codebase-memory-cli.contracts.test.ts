import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { Effect } from 'effect';
import { makeCodebaseMemoryGraph } from '../src/adapters/codebase-memory-graph.js';
import {
  makeCodebaseMemoryCli,
  parseCodebaseMemoryCliResult,
  resolveCodebaseMemoryCliCommand,
} from '../src/adapters/codebase-memory-cli.js';
import type { ProviderTraceEvent } from '../src/domain/provider-trace.js';

const fixture = resolve('test/fixtures/cbm-cli-fixture.mjs');
const root = resolve(process.cwd());
const readLog = (path: string): { pid: number; method: string; tool?: string; action?: string; baseBranch?: string; since?: string }[] => {
  try {
    return readFileSync(path, 'utf8').trim().split('\n')
      .filter(Boolean).map((line) => JSON.parse(line) as {
      pid: number; method: string; tool?: string; action?: string; baseBranch?: string; since?: string;
    });
  } catch { return []; }
};

test('upstream npm launcher resolves directly to the native executable, never its downloader', { skip: process.platform === 'win32' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'ace-cbm-cli-shim-'));
  try {
    const pkg = join(dir, 'codebase-memory-mcp');
    mkdirSync(join(pkg, 'bin'), { recursive: true });
    const shim = join(pkg, 'bin.js');
    writeFileSync(shim, '#!/usr/bin/env node\nthrow Error("do not execute shim");\n');
    chmodSync(shim, 0o755);
    const launcher = join(dir, 'launcher');
    symlinkSync(shim, launcher);
    const binary = join(pkg, 'bin', 'codebase-memory-mcp');
    assert.equal(resolveCodebaseMemoryCliCommand(launcher), binary, 'missing native binary must not invoke downloader');
    writeFileSync(binary, 'fixture');
    chmodSync(binary, 0o755);
    assert.equal(resolveCodebaseMemoryCliCommand(launcher), binary);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('ACE graph operations use pinned CBM CLI commands without an agent-tool session', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ace-cbm-cli-'));
  const log = join(dir, 'calls.jsonl');
  const traces: ProviderTraceEvent[] = [];
  process.env.ACE_CBM_TEST_LOG = log;
  const graph = makeCodebaseMemoryGraph({
    rootPath: root, command: process.execPath, args: [fixture, '--native-bm25', '--daemon-status-indented'], timeoutMs: 5_000,
    trace: { record: (event) => traces.push(event) }, candidates: () => [],
  });
  try {
    assert.equal((await Effect.runPromise(graph.reindex()))._tag, 'Ok');
    assert.equal((await Effect.runPromise(graph.outline('src/app.ts' as never)))._tag, 'Ok');
    assert.equal((await Effect.runPromise(graph.trace('test-cbm.src.handler')))._tag, 'Ok');
    assert.equal((await Effect.runPromise(graph.queryGraph('MATCH (n) RETURN n LIMIT 1')))._tag, 'Ok');
    assert.equal((await Effect.runPromise(graph.detectChanges('HEAD')))._tag, 'Ok');
    const searched = await Effect.runPromise(graph.search({
      query: 'empty lexical', mode: { _tag: 'bm25' }, limit: 2, requestId: 'request-cbm-cli-test',
    }));
    assert.equal(searched._tag, 'Ok', JSON.stringify(searched));
    await graph.close();
    assert.deepEqual(traces.map((event) => event.operation).filter((operation) => !operation.endsWith('_request_queued')), [
      'index_repository', 'get_file_outline', 'trace_path', 'query_graph', 'detect_changes', 'search_graph',
    ]);
    assert.deepEqual(traces.map((event) => event.operation).filter((operation) => operation.endsWith('_request_queued')),
      ['index_repository_request_queued', 'search_graph_request_queued']);
    assert.ok(traces.every((event) => event.providerVersion === 'codebase-memory-mcp/0.12.1'));
    assert.ok(traces.every((event) => !('query' in event) && !('arguments' in event) && !('result' in event)));
    const entries = readLog(log);
    const cliEntries = entries.filter((item) => item.method === 'cli');
    assert.deepEqual(cliEntries.map((item) => item.tool), [
      'index_repository', 'get_file_outline', 'trace_path', 'query_graph', 'detect_changes', 'search_graph',
    ]);
    const changeDetection = cliEntries.find((item) => item.tool === 'detect_changes');
    assert.equal(changeDetection?.baseBranch, 'HEAD');
    assert.equal(changeDetection?.since, undefined, 'the pinned CLI uses base_branch, not the retired since field');
    assert.deepEqual(entries.filter((item) => item.method === 'daemon').map((item) => item.action),
      ['start', 'status', 'status', 'stop'], 'the CBM coordination daemon is held for one ACE graph lifetime');
    assert.ok(cliEntries.every((item) => item.method === 'cli'));
    assert.ok(new Set(cliEntries.map((item) => item.pid)).size > 1, 'retrieval commands remain one-shot CLI processes');
  } finally {
    await graph.close();
    delete process.env.ACE_CBM_TEST_LOG;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('daemon startup failure blocks CBM retrieval and remains a typed not-ready result', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ace-cbm-cli-daemon-failure-'));
  const log = join(dir, 'calls.jsonl');
  process.env.ACE_CBM_TEST_LOG = log;
  const client = makeCodebaseMemoryCli({
    rootPath: root, command: process.execPath, args: [fixture, '--daemon-start-fail'], timeoutMs: 5_000,
  });
  try {
    const result = await client.invoke('index_repository', { repo_path: root });
    assert.equal(result._tag, 'Err');
    if (result._tag === 'Err') assert.equal(result.error.code, 'NOT_READY');
    assert.deepEqual(readLog(log).filter((entry) => entry.method === 'cli' && entry.tool === 'index_repository'), []);
    await client.close();
    assert.deepEqual(readLog(log).filter((entry) => entry.method === 'daemon').map((entry) => entry.action),
      ['start', 'status']);
  } finally {
    await client.close();
    delete process.env.ACE_CBM_TEST_LOG;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('shutdown accepts an explicit inactive daemon status after another ACE client stopped it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ace-cbm-cli-shared-daemon-'));
  const log = join(dir, 'calls.jsonl');
  process.env.ACE_CBM_TEST_LOG = log;
  const makeClient = () => makeCodebaseMemoryCli({
    rootPath: root, command: process.execPath,
    args: [fixture, '--daemon-status-inactive-after-stop'], timeoutMs: 5_000,
  });
  const first = makeClient();
  const second = makeClient();
  try {
    assert.equal((await first.invoke('index_repository', { repo_path: root }))._tag, 'Ok');
    assert.equal((await second.invoke('index_repository', { repo_path: root }))._tag, 'Ok');
    await second.close();
    await assert.doesNotReject(() => first.close());
    assert.deepEqual(readLog(log).filter((entry) => entry.method === 'daemon').map((entry) => entry.action), [
      'start', 'status', 'start', 'status', 'status', 'stop', 'status',
    ]);
  } finally {
    await Promise.all([first.close().catch(() => undefined), second.close().catch(() => undefined)]);
    delete process.env.ACE_CBM_TEST_LOG;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the CLI rejects non-retrieval commands before spawning a process', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ace-cbm-cli-deny-'));
  const log = join(dir, 'calls.jsonl');
  process.env.ACE_CBM_TEST_LOG = log;
  const client = makeCodebaseMemoryCli({ rootPath: root, command: process.execPath, args: [fixture] });
  try {
    const unauthorized = await client.invoke('manage_adr', { mode: 'update' });
    assert.equal(unauthorized._tag, 'Err');
    if (unauthorized._tag === 'Err') assert.equal(unauthorized.error.code, 'INVALID_INPUT');
    assert.deepEqual(readLog(log), []);
    await client.close();
    assert.equal((await client.invoke('search_graph', {}))._tag, 'Err');
  } finally {
    await client.close();
    delete process.env.ACE_CBM_TEST_LOG;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a provider process failure invalidates the published graph until explicit reindex', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ace-cbm-cli-failure-'));
  const log = join(dir, 'calls.jsonl');
  process.env.ACE_CBM_TEST_LOG = log;
  const graph = makeCodebaseMemoryGraph({
    rootPath: root, command: process.execPath, args: [fixture, '--native-bm25'], timeoutMs: 5_000,
    candidates: () => [],
  });
  try {
    assert.equal((await Effect.runPromise(graph.reindex()))._tag, 'Ok');
    assert.equal(graph.isIndexed(), true);
    const failed = await Effect.runPromise(graph.search({ query: 'crash-provider', mode: { _tag: 'bm25' }, limit: 2 }));
    assert.equal(failed._tag, 'Err');
    assert.equal(graph.isIndexed(), false);
    assert.equal((await Effect.runPromise(graph.outline('src/app.ts' as never)))._tag, 'Err');
    assert.equal((await Effect.runPromise(graph.reindex()))._tag, 'Ok');
    assert.equal(graph.isIndexed(), true);
  } finally {
    await graph.close();
    delete process.env.ACE_CBM_TEST_LOG;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('unsupported CLI versions, failed JSON and timeouts never become empty results', async () => {
  const wrong = makeCodebaseMemoryCli({
    rootPath: root, command: process.execPath, args: [fixture, '--wrong-version'], timeoutMs: 5_000,
  });
  try {
    const result = await wrong.invoke('index_repository', { repo_path: root });
    assert.equal(result._tag, 'Err');
    if (result._tag === 'Err') assert.equal(result.error.code, 'UNSUPPORTED_PROVIDER');
  } finally { await wrong.close(); }

  const hanging = makeCodebaseMemoryCli({
    rootPath: root, command: process.execPath, args: [fixture, '--hang-tool=search_graph'], timeoutMs: 30,
  });
  try {
    const timedOut = await hanging.invoke('search_graph', { project: 'fixture-project', query: 'hang-provider' });
    assert.equal(timedOut._tag, 'Err');
    if (timedOut._tag === 'Err') assert.equal(timedOut.error.code, 'NOT_READY');
  } finally { await hanging.close(); }

  assert.equal(parseCodebaseMemoryCliResult({ cols: ['qn'], rows: [] })._tag, 'Ok');
  assert.equal(parseCodebaseMemoryCliResult({ error: 'index failed' })._tag, 'Err');
  assert.equal(parseCodebaseMemoryCliResult('not JSON')._tag, 'Err');
});

test('suspend waits for an in-flight CLI process to exit before allowing replacement', {
  timeout: 15_000, skip: process.platform === 'win32',
}, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ace-cbm-cli-cancel-'));
  const log = join(dir, 'calls.jsonl');
  process.env.ACE_CBM_TEST_LOG = log;
  const client = makeCodebaseMemoryCli({
    rootPath: root, command: process.execPath,
    args: [fixture, '--ignore-termination'], timeoutMs: 10_000,
  });
  try {
    assert.equal((await client.invoke('index_repository', { repo_path: root }))._tag, 'Ok');
    const inFlight = client.invoke('search_graph', { query: 'hang-provider' });
    const limit = Date.now() + 3_000;
    while (!readLog(log).some((entry) => entry.tool === 'search_graph')) {
      assert.ok(Date.now() < limit, 'fixture did not receive the in-flight CLI search');
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 10));
    }
    const pid = readLog(log).find((entry) => entry.tool === 'search_graph')?.pid;
    assert.ok(pid);
    await client.suspend();
    assert.equal((await inFlight)._tag, 'Err');
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
    assert.equal((await client.invoke('index_repository', { repo_path: root }))._tag, 'Err');
    client.resume();
    assert.equal((await client.invoke('index_repository', { repo_path: root }))._tag, 'Ok');
  } finally {
    await client.close();
    delete process.env.ACE_CBM_TEST_LOG;
    rmSync(dir, { recursive: true, force: true });
  }
});


test('a suspend/resume between admission and dispatch cannot resurrect an old CLI invocation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ace-cbm-cli-epoch-'));
  const log = join(dir, 'calls.jsonl');
  process.env.ACE_CBM_TEST_LOG = log;
  let cancellation: Promise<void> | undefined;
  let lost = 0;
  let client: ReturnType<typeof makeCodebaseMemoryCli>;
  client = makeCodebaseMemoryCli({
    rootPath: root, command: process.execPath, args: [fixture, '--native-bm25'], timeoutMs: 5_000,
    onLost: () => { lost += 1; },
    trace: { record: (event) => {
      if (event.operation === 'search_graph_request_queued' && event.requestId === 'old-request') {
        cancellation = client.suspend();
        client.resume();
      }
    } },
  });
  try {
    assert.equal((await client.invoke('index_repository', { repo_path: root }))._tag, 'Ok');
    const old = await client.invoke('search_graph', { query: 'empty lexical' }, 'old-request');
    assert.equal(old._tag, 'Err');
    assert.ok(cancellation);
    await cancellation;
    assert.equal(readLog(log).filter((entry) => entry.tool === 'search_graph').length, 0,
      'a cancelled request must not spawn in a replacement epoch');
    assert.equal(lost, 0, 'old cancellation cannot invalidate the replacement generation');
    assert.equal((await client.invoke('search_graph', { query: 'empty lexical' }, 'new-request'))._tag, 'Ok');
    assert.equal(readLog(log).filter((entry) => entry.tool === 'search_graph').length, 1);
  } finally {
    await client.close();
    delete process.env.ACE_CBM_TEST_LOG;
    rmSync(dir, { recursive: true, force: true });
  }
});
