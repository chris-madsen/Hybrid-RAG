import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve as resolvePath } from 'node:path';
import test from 'node:test';
import { containsLikelySecret } from '../src/domain/sensitive-text.js';

const availablePort = async (): Promise<number> => new Promise((resolve, reject) => {
  const server = createServer();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const address = server.address();
    if (typeof address !== 'object' || address === null) {
      server.close();
      reject(new Error('no local port available'));
      return;
    }
    server.close((error) => error === undefined ? resolve(address.port) : reject(error));
  });
});
const digest = (value: string): string => createHash('sha256').update(value).digest('hex');
const readinessToken = ['readiness', 'fixture', 'secret'].join('-');
const readinessAuthorization = `Bearer ${readinessToken}`;
const workspaceId = '11111111-1111-4111-8111-111111111111';

const makeProjectionRequest = (sessionId: string, query: string) => {
  const body = { model: 'mock', store: false, input: query };
  const bodyBase64 = Buffer.from(JSON.stringify(body), 'utf8').toString('base64');
  return {
    schemaVersion: 'ace.context.v3',
    requestId: 'request-' + sessionId,
    attemptGroupId: 'turn-' + sessionId,
    agentSessionId: sessionId,
    workspaceId,
    dataClass: 'private',
    protocol: 'openai.responses',
    provider: 'mock',
    model: 'mock',
    bodyBase64,
    bodySha256: digest(Buffer.from(bodyBase64, 'base64').toString('utf8')),
    query,
    projectionMode: 'bifrost_hook',
    deadlineEpochMs: Date.now() + 30_000,
    attestation: {
      hostBuildDigest: digest('host'),
      sessionId,
      activeEngineId: 'gateway',
      effectiveCompressionControlsDigest: digest('controls'),
      durableActiveTranscriptRevision: 'r1',
      durableActiveTranscriptDigest: digest('transcript'),
      hostCompactionEpoch: 0,
      attestorId: 'local-test',
      providerManagedHistoryCapability: 'visible',
      hostTranscriptAttested: true,
      compactionEnabled: false,
    },
  };
};

const waitForCondition = async (
  predicate: () => boolean,
  label: string,
  timeoutMs = 15_000,
): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error('Timed out waiting for ' + label);
    await new Promise((resolveWait) => setTimeout(resolveWait, 10));
  }
};

test('DBC-01 real Gateway remains reachable but blocks projection when required retrieval is unavailable', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ace-gateway-readiness-'));
  const workspace = join(root, 'workspace');
  await mkdir(workspace);
  await writeFile(join(workspace, 'code.ts'), 'export const context = true;\n');
  const port = await availablePort();
  const session = 'session-readiness';
  const request = makeProjectionRequest(session, 'find context');
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/bin/ace-context-rpc.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      ACE_ALLOW_SOURCE_RUNTIME: 'true',
      ACE_WORKSPACE_ROOT: workspace,
      ACE_ALLOWED_ROOTS: root,
      ACE_WORKSPACE_ID: '11111111-1111-4111-8111-111111111111',
      ACE_STATE_DIR: join(root, 'state'),
      ACE_ARTIFACT_DIR: join(root, 'artifacts'),
      ACE_ENABLE_EXPERIMENTAL_QDRANT: 'false',
      ACE_CBM_COMMAND: join(root, 'missing-native-binary'),
      ACE_ENABLE_GRAPHITI: 'false',
      ACE_CONTEXT_RPC_HOST: '127.0.0.1',
      ACE_CONTEXT_RPC_PORT: String(port),
      ACE_CONTEXT_RPC_SHARED_SECRET: readinessToken,
      ACE_CONTEXT_EXTERNAL_LLM_OPT_IN: 'true',
      ACE_CONTEXT_ALLOWED_LLM_PROVIDERS_JSON: '["mock"]',
      ACE_CONTEXT_ALLOWED_LLM_MODELS_BY_PROVIDER_JSON: '{"mock":["mock"]}',
      ACE_CONTEXT_ALLOWED_LLM_DATA_CLASSES_JSON: '["private_source"]',
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  try {
    await new Promise<void>((resolve, reject) => {
      let stderr = '';
      let completed = false;
      const finish = (failure?: Error): void => {
        if (completed) return;
        completed = true;
        clearTimeout(timer);
        if (failure === undefined) resolve();
        else reject(failure);
      };
      const timer = setTimeout(() => finish(new Error('Gateway did not start: ' + stderr.slice(-1000))), 20_000);
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8');
        if (stderr.includes('ace-context-rpc listening')) finish();
      });
      child.once('error', (error) => finish(error));
      child.once('exit', (code) => finish(new Error('Gateway exited before ready: ' + code + ' ' + stderr.slice(-1000))));
    });
    const base = `http://127.0.0.1:${port}/internal/ace-context/v3`;
    const health = await fetch(base + '/health', {
      headers: { authorization: readinessAuthorization },
    });
    assert.equal(health.status, 200);
    const readiness = await health.json() as { providerWire: string };
    assert.equal(readiness.providerWire, 'not_certified');

    const response = await fetch(base + '/project', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: readinessAuthorization },
      body: JSON.stringify(request),
    });
    assert.equal(response.status, 200);
    const result = await response.json() as { kind: string; reasonCode: string };
    assert.equal(result.kind, 'BLOCK');
    assert.equal(result.reasonCode, 'NOT_READY');
  } finally {
    child.kill('SIGTERM');
    await new Promise<void>((resolve) => {
      if (child.exitCode !== null) { resolve(); return; }
      const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 2_000);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
    });
    await rm(root, { recursive: true, force: true });
  }
});

test('the Gateway stays reachable and blocks while the initial CBM index is held', {
  skip: process.platform === 'win32',
}, async () => {
  const root = await mkdtemp(join(tmpdir(), 'ace-gateway-slow-index-'));
  const workspace = join(root, 'workspace');
  await mkdir(join(workspace, 'src'), { recursive: true });
  await writeFile(join(workspace, 'src', 'handler.ts'), 'export function handler() {\n  return true;\n}\n');
  const indexStarted = join(root, 'cbm-index-started');
  const indexRelease = join(root, 'cbm-index-release');
  const providerTrace = join(root, 'provider-trace.jsonl');
  const cbmCommand = join(root, 'cbm-cli-fixture');
  const fixture = resolvePath('test/fixtures/cbm-cli-fixture.mjs');
  await writeFile(cbmCommand,
    '#!/bin/sh\nexec ' + process.execPath + ' ' + fixture + ' --native-bm25 "$@"\n',
    { mode: 0o700 });
  const port = await availablePort();
  const session = 'session-slow-index';
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/bin/ace-context-rpc.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      ACE_ALLOW_SOURCE_RUNTIME: 'true',
      ACE_WORKSPACE_ROOT: workspace,
      ACE_ALLOWED_ROOTS: root,
      ACE_WORKSPACE_ID: workspaceId,
      ACE_STATE_DIR: join(root, 'state'),
      ACE_ARTIFACT_DIR: join(root, 'artifacts'),
      ACE_ENABLE_EXPERIMENTAL_QDRANT: 'false',
      ACE_CBM_COMMAND: cbmCommand,
      ACE_CBM_TEST_INDEX_STARTED_FILE: indexStarted,
      ACE_CBM_TEST_INDEX_RELEASE_FILE: indexRelease,
      ACE_CBM_TEST_RETURN_CANDIDATE: 'true',
      ACE_PROVIDER_TRACE_FILE: providerTrace,
      ACE_ENABLE_GRAPHITI: 'false',
      ACE_CONTEXT_RPC_HOST: '127.0.0.1',
      ACE_CONTEXT_RPC_PORT: String(port),
      ACE_CONTEXT_RPC_SHARED_SECRET: readinessToken,
      ACE_CONTEXT_EXTERNAL_LLM_OPT_IN: 'true',
      ACE_CONTEXT_ALLOWED_LLM_PROVIDERS_JSON: '["mock"]',
      ACE_CONTEXT_ALLOWED_LLM_MODELS_BY_PROVIDER_JSON: '{"mock":["mock"]}',
      ACE_CONTEXT_ALLOWED_LLM_DATA_CLASSES_JSON: '["private_source"]',
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8'); });
  const base = `http://127.0.0.1:${port}/internal/ace-context/v3`;
  try {
    await waitForCondition(() => existsSync(indexStarted), 'CBM initial index barrier');
    let health: Response | undefined;
    try {
      health = await fetch(base + '/health', {
        headers: { authorization: readinessAuthorization },
        signal: AbortSignal.timeout(2_000),
      });
    } catch { /* asserted below with the startup invariant */ }
    assert.ok(health, 'Context RPC must listen while CBM indexing is in progress');
    assert.equal(health.status, 200);
    const beforeRequest = makeProjectionRequest(session + '-before', 'startup handler');
    const unavailable = await fetch(base + '/project', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: readinessAuthorization },
      body: JSON.stringify(beforeRequest),
    });
    assert.equal(unavailable.status, 200);
    const blocked = await unavailable.json() as { kind: string; reasonCode: string; baseBodySha256: string };
    assert.deepEqual(blocked, {
      kind: 'BLOCK', reasonCode: 'NOT_READY', baseBodySha256: beforeRequest.bodySha256,
    });
    await writeFile(indexRelease, 'continue');
    await waitForCondition(
      () => stderr.includes('ace-runtime native CBM code retrieval initialized'),
      'CBM context publication',
    );
    const afterRequest = makeProjectionRequest(session + '-after', 'startup handler');
    const available = await fetch(base + '/project', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: readinessAuthorization },
      body: JSON.stringify(afterRequest),
    });
    assert.equal(available.status, 200);
    const prepared = await available.json() as { kind: string; reasonCode: string };
    assert.equal(prepared.kind, 'PREPARED', JSON.stringify({
      prepared,
      providerTrace: await readFile(providerTrace, 'utf8'),
    }));
    assert.equal(prepared.reasonCode, 'VERIFIED_CONTEXT_ADDED');
  } finally {
    await writeFile(indexRelease, 'continue');
    try {
      await waitForCondition(
        () => child.exitCode !== null || stderr.includes('ace-runtime native CBM code retrieval initialized'),
        'startup completion before signal',
        15_000,
      );
    } catch { /* bounded fallback below */ }
    if (child.exitCode === null) child.kill('SIGTERM');
    await new Promise<void>((resolveExit) => {
      if (child.exitCode !== null) { resolveExit(); return; }
      const timer = setTimeout(() => { child.kill('SIGKILL'); resolveExit(); }, 2_000);
      child.once('exit', () => { clearTimeout(timer); resolveExit(); });
    });
    await rm(root, { recursive: true, force: true });
  }
});

for (const initialFailure of ['NOT_READY', 'WORKTREE_RACED'] as const) {
  test('primary Context RPC recovers from initial ' + initialFailure + ' without restarting', {
    skip: process.platform === 'win32',
  }, async () => {
    const root = await mkdtemp(join(tmpdir(), 'ace-gateway-index-retry-'));
    const workspace = join(root, 'workspace');
    await mkdir(join(workspace, 'src'), { recursive: true });
    await writeFile(join(workspace, 'src', 'handler.ts'), 'export function handler() {\n  return true;\n}\n');
    const failedOnce = join(root, 'cbm-index-failed-once');
    const retryStarted = join(root, 'cbm-retry-index-started');
    const retryRelease = join(root, 'cbm-retry-index-release');
    const cliLog = join(root, 'cbm-cli.log');
    const providerTrace = join(root, 'provider-trace.jsonl');
    const cbmCommand = join(root, 'cbm-cli-fixture');
    const fixture = resolvePath('test/fixtures/cbm-cli-fixture.mjs');
    await writeFile(cbmCommand,
      '#!/bin/sh\nexec ' + process.execPath + ' ' + fixture + ' --native-bm25 "$@"\n',
      { mode: 0o700 });
    const port = await availablePort();
    const session = 'session-index-retry';
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/bin/ace-context-rpc.ts'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        ACE_ALLOW_SOURCE_RUNTIME: 'true',
        ACE_WORKSPACE_ROOT: workspace,
        ACE_ALLOWED_ROOTS: root,
        ACE_WORKSPACE_ID: workspaceId,
        ACE_STATE_DIR: join(root, 'state'),
        ACE_ARTIFACT_DIR: join(root, 'artifacts'),
        ACE_ENABLE_EXPERIMENTAL_QDRANT: 'false',
        ACE_CBM_COMMAND: cbmCommand,
        ...(initialFailure === 'NOT_READY'
          ? { ACE_CBM_TEST_INDEX_NOT_READY_ONCE_FILE: failedOnce }
          : { ACE_CBM_TEST_INDEX_RACE_ONCE_FILE: failedOnce }),
        ACE_CBM_TEST_INDEX_STARTED_FILE: retryStarted,
        ACE_CBM_TEST_INDEX_RELEASE_FILE: retryRelease,
        ACE_CBM_TEST_LOG: cliLog,
        ACE_CBM_TEST_RETURN_CANDIDATE: 'true',
        ACE_PROVIDER_TRACE_FILE: providerTrace,
        ACE_ENABLE_GRAPHITI: 'false',
        ACE_CONTEXT_RPC_HOST: '127.0.0.1',
        ACE_CONTEXT_RPC_PORT: String(port),
        ACE_CONTEXT_RPC_SHARED_SECRET: readinessToken,
        ACE_CONTEXT_EXTERNAL_LLM_OPT_IN: 'true',
        ACE_CONTEXT_ALLOWED_LLM_PROVIDERS_JSON: '["mock"]',
        ACE_CONTEXT_ALLOWED_LLM_MODELS_BY_PROVIDER_JSON: '{"mock":["mock"]}',
        ACE_CONTEXT_ALLOWED_LLM_DATA_CLASSES_JSON: '["private_source"]',
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8'); });
    const base = `http://127.0.0.1:${port}/internal/ace-context/v3`;
    try {
      await waitForCondition(() => stderr.includes('ace-context-rpc listening'), 'Context RPC listen');
      await waitForCondition(
        () => existsSync(failedOnce) && stderr.includes('ace-runtime context NOT_READY: native CBM index failed (' + initialFailure + ')'),
        'transient initial CBM failure',
      );

      const health = await fetch(base + '/health', {
        headers: { authorization: readinessAuthorization },
        signal: AbortSignal.timeout(2_000),
      });
      assert.equal(health.status, 200);

      const expiredRequest = { ...makeProjectionRequest(session + '-expired', 'startup handler'),
        deadlineEpochMs: Date.now() - 1 };
      const expired = await fetch(base + '/project', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: readinessAuthorization },
        body: JSON.stringify(expiredRequest),
      });
      assert.deepEqual(await expired.json(), {
        kind: 'BLOCK', reasonCode: 'DEADLINE_EXCEEDED', baseBodySha256: expiredRequest.bodySha256,
      });
      const deniedRequest = makeProjectionRequest(session + '-denied', ['password', 'fixture-only'].join(': '));
      const denied = await fetch(base + '/project', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: readinessAuthorization },
        body: JSON.stringify(deniedRequest),
      });
      assert.deepEqual(await denied.json(), {
        kind: 'BLOCK', reasonCode: 'SECRET_DETECTED', baseBodySha256: deniedRequest.bodySha256,
      });
      assert.equal(existsSync(retryStarted), false, 'a blocked request must not start a native retry');
      const beforeRetry = makeProjectionRequest(session + '-before', 'startup handler');
      const blockedBeforeRetry = await fetch(base + '/project', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: readinessAuthorization },
        body: JSON.stringify(beforeRetry),
      });
      assert.equal(blockedBeforeRetry.status, 200);
      assert.deepEqual(await blockedBeforeRetry.json(), {
        kind: 'BLOCK', reasonCode: 'NOT_READY', baseBodySha256: beforeRetry.bodySha256,
      });

      await waitForCondition(() => existsSync(retryStarted), 'recovery CBM index attempt', 5_000);
      const whileRetrying = makeProjectionRequest(session + '-retrying', 'startup handler');
      const blockedWhileRetrying = await fetch(base + '/project', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: readinessAuthorization },
        body: JSON.stringify(whileRetrying),
      });
      assert.equal(blockedWhileRetrying.status, 200);
      assert.deepEqual(await blockedWhileRetrying.json(), {
        kind: 'BLOCK', reasonCode: 'NOT_READY', baseBodySha256: whileRetrying.bodySha256,
      });

      await writeFile(retryRelease, 'continue');
      await waitForCondition(
        () => stderr.includes('ace-runtime native CBM code retrieval initialized'),
        'CBM context republished after retry',
      );
      const afterRetry = makeProjectionRequest(session + '-after', 'startup handler');
      const preparedResponse = await fetch(base + '/project', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: readinessAuthorization },
        body: JSON.stringify(afterRetry),
      });
      assert.equal(preparedResponse.status, 200);
      const prepared = await preparedResponse.json() as { kind: string; reasonCode: string };
      assert.equal(prepared.kind, 'PREPARED', JSON.stringify(prepared));
      assert.equal(prepared.reasonCode, 'VERIFIED_CONTEXT_ADDED');

      const indexCalls = (await readFile(cliLog, 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as {
        readonly method: string;
        readonly tool?: string;
      }).filter((entry) => entry.method === 'cli' && entry.tool === 'index_repository');
      assert.equal(indexCalls.length, 2);
      const trace = (await readFile(providerTrace, 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as {
        readonly operation: string;
        readonly status: string;
        readonly errorCode?: string;
      });
      const indexResults = trace.filter((entry) => entry.operation === 'index_repository');
      assert.deepEqual(indexResults.map((entry) => entry.status),
        initialFailure === 'NOT_READY' ? ['failure', 'success'] : ['success', 'success']);
      if (initialFailure === 'NOT_READY') assert.equal(indexResults[0]?.errorCode, 'NOT_READY');
      assert.ok(trace.some((entry) => entry.operation === 'search_graph' && entry.status === 'success'));
    } finally {
      await writeFile(retryRelease, 'continue');
      try {
        await waitForCondition(
          () => child.exitCode !== null || stderr.includes('ace-runtime native CBM code retrieval initialized'),
          'retry completion before signal',
          15_000,
        );
      } catch { /* bounded fallback below */ }
      if (child.exitCode === null) child.kill('SIGTERM');
      await new Promise<void>((resolveExit) => {
        if (child.exitCode !== null) { resolveExit(); return; }
        const timer = setTimeout(() => { child.kill('SIGKILL'); resolveExit(); }, 2_000);
        child.once('exit', () => { clearTimeout(timer); resolveExit(); });
      });
      await rm(root, { recursive: true, force: true });
    }
  });
}

test('C07 operator guidance pins Bifröst routing and keeps real agent evidence unaccepted', async () => {
  const readiness = await readFile('docs/operations/ace-configuration-and-readiness-matrix.md', 'utf8');
  assert.match(readiness, /ACE_AGENT_GATEWAY_BASE_URL/u);
  assert.match(readiness, /bifrost_endpoint_sha256/u);
  assert.match(readiness, /A missing provider-native token counter or context-window value is \*\*UNKNOWN telemetry\*\*/u);
  assert.match(readiness, /agent-loop-evidence\.json/u);
  assert.match(readiness, /full real C07 Hermes\/Harbor trials and C08 release acceptance remain NOT_RUN/u);
});


test('readiness bearer remains detectable at runtime without making its source fixture secret-bearing', async () => {
  const source = await readFile('test/context-rpc-runtime-readiness.test.ts', 'utf8');
  assert.equal(containsLikelySecret(readinessAuthorization), true);
  assert.equal(containsLikelySecret(source), false);
});


test('runtime rejects an explicit workspace identity that conflicts with persisted registration', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ace-workspace-binding-'));
  const workspace = join(root, 'workspace');
  const state = join(root, 'state');
  await mkdir(workspace);
  await mkdir(state);
  const previous = JSON.stringify({ schemaVersion: 1, workspaces: [{
    workspaceId: 'old-workspace',
    rootPath: await realpath(workspace), observationEpoch: 0, createdAtMs: 1,
  }] });
  await writeFile(join(state, 'workspaces.json'), previous);
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/bin/ace-context-rpc.ts'], {
    env: {
      ...process.env, ACE_ALLOW_SOURCE_RUNTIME: 'true', ACE_WORKSPACE_ROOT: workspace,
      ACE_ALLOWED_ROOTS: root, ACE_WORKSPACE_ID: 'new-workspace', ACE_STATE_DIR: state,
      ACE_ARTIFACT_DIR: join(root, 'artifacts'), ACE_ENABLE_GRAPHITI: 'false',
      ACE_CBM_COMMAND: join(root, 'must-not-start-cbm'), ACE_CONTEXT_RPC_PORT: '0',
      ACE_CONTEXT_RPC_SHARED_SECRET: readinessToken,
    }, stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8'); });
  try {
    const exit = await new Promise<number | null>((resolve, reject) => {
      const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('workspace binding startup timed out')); }, 20_000);
      child.once('error', (error) => { clearTimeout(timer); reject(error); });
      child.once('close', (code) => { clearTimeout(timer); resolve(code); });
    });
    assert.equal(exit, 1, stderr);
    assert.match(stderr, /Configured ACE_WORKSPACE_ID differs from the persisted workspace binding/u);
    assert.doesNotMatch(stderr, /ace-context-rpc listening/u);
    assert.equal(await readFile(join(state, 'workspaces.json'), 'utf8'), previous);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await rm(root, { recursive: true, force: true });
  }
});
