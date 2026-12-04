#!/usr/bin/env node
// Real ACE projection -> Core -> native CBM retrieval E2E.
// Default: direct local projection. Optional G11 chain: real Hermes SDK ->
// Bifröst -> ACE/CBM -> physical-send denial. Neither certifies provider wire.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { mkdtemp, mkdir, readFile, readlink, rename, rm, writeFile } from 'node:fs/promises';
import { availableParallelism, tmpdir, totalmem } from 'node:os';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { spawnRealProviderProcess, stopRealProviderProcess } from './real-provider-process.mjs';
import { resolveRealProviderRuntime } from './real-provider-runtime.mjs';
import { assertLoopbackOnlyNetworkNamespace } from './network-namespace-evidence.mjs';

// The old positive projection scenarios cannot qualify native-agent admission.
// Fail explicitly rather than waiting for a retired Gateway index-ready log.
throw new Error('RETIRED_GATEWAY_PROJECTION_E2E: combined native client/source-view and admission E2E required');

const execFileAsync = promisify(execFile);
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const port = async () => new Promise((resolve, reject) => {
  const server = createServer();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const address = server.address();
    if (typeof address !== 'object' || address === null) { server.close(); reject(new Error('no local port')); return; }
    server.close((error) => error ? reject(error) : resolve(address.port));
  });
});
const processDescendants = (rootPid) => {
  assert.equal(process.platform, 'linux', 'native provider process-tree acceptance requires Linux');
  const childrenByParent = new Map();
  for (const line of execFileSync('ps', ['-eo', 'pid=,ppid=,args='], { encoding: 'utf8' }).split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.+)$/u.exec(line);
    if (!match) continue;
    const entry = { pid: Number(match[1]), parentPid: Number(match[2]), command: match[3] };
    const children = childrenByParent.get(entry.parentPid) ?? [];
    children.push(entry);
    childrenByParent.set(entry.parentPid, children);
  }
  const descendants = [];
  const pending = [rootPid];
  const seen = new Set(pending);
  while (pending.length > 0) {
    for (const child of childrenByParent.get(pending.shift()) ?? []) {
      if (seen.has(child.pid)) continue;
      seen.add(child.pid);
      descendants.push(child);
      pending.push(child.pid);
    }
  }
  return descendants;
};
const assertNoExternalRetrievalProcesses = (rootPid) => {
  const descendants = processDescendants(rootPid);
  const forbidden = descendants.filter((entry) =>
    /qdrant|fastembed|onnxruntime|sentence-transformers|typescript-language-server|reranker-worker|embedding-worker/iu.test(entry.command));
  assert.deepEqual(forbidden, [], 'native CBM mode must not start legacy vector, embedding, reranker or external LSP processes');
  return [...new Set(descendants.map((entry) => basename(entry.command.trim().split(/\s+/u)[0] ?? 'unknown')))].sort();
};
const readProviderTrace = async (path) => {
  try {
    const content = (await readFile(path, 'utf8')).trim();
    return content.length === 0 ? [] : content.split('\n').map((line) => JSON.parse(line));
  } catch {
    return [];
  }
};
const localChain = process.env.ACE_REAL_PROJECTION_G11_CHAIN === 'true';
if (localChain) assertLoopbackOnlyNetworkNamespace();
const runtime = await resolveRealProviderRuntime(import.meta.dirname);
const directory = await mkdtemp(join(tmpdir(), 'ace-gateway-real-projection-'));
const workspace = join(directory, 'workspace');
await mkdir(workspace);
const workspaceId = randomUUID();
const code = [
  'export function retryAfterTransientFailure(input: string) {',
  '  let attempt = 0;',
  '  while (attempt < 3) {',
  '    const value = input.trim();',
  '    if (value.length) return value;',
  '    attempt += 1;',
  '  }',
  "  throw new Error('retry failed');",
  '}',
].join('\n') + '\n';
const native = true;
assert.notEqual(process.env.ACE_REAL_PROJECTION_NATIVE_CBM, 'false', 'historical vector projection is retired');
const scale = process.env.ACE_REAL_PROJECTION_NATIVE_SCALE === 'true';
let corpusTree;
let corpusFiles;
let corpusBytes;
// Frozen development corpus: actual source from the exact built ACE commit,
// not generated filler or a release-grade external holdout.
const scaleCases = [
  { query: 'Find makeResponsesProjectionService in src/application/responses-projection-service.ts.', path: 'src/application/responses-projection-service.ts', symbol: 'makeResponsesProjectionService' },
  { query: 'Find workspaceManifestEqual in src/domain/workspace-manifest.ts.', path: 'src/domain/workspace-manifest.ts', symbol: 'workspaceManifestEqual' },
  { query: 'Find validateNativeResponsesStreamingRoutes in src/application/gateway-security-contract.ts.', path: 'src/application/gateway-security-contract.ts', symbol: 'validateNativeResponsesStreamingRoutes' },
  { query: 'Where does ACE read and verify the current semantic snapshot? Find readVerifiedSemanticSnapshot.', path: 'src/application/semantic-snapshot.ts', symbol: 'readVerifiedSemanticSnapshot' },
];
const initialQuery = scale ? scaleCases[0].query : 'Find retryAfterTransientFailure and its definition.';
const chainModel = 'gpt-5.6-sol';
const chainTracePath = join(directory, 'chain-retrieval-trace.jsonl');
const restart = process.env.ACE_REAL_PROJECTION_NATIVE_RESTART === 'true';
const nonGit = process.env.ACE_REAL_PROJECTION_NATIVE_NON_GIT === 'true';
const hermesWorktrees = process.env.ACE_REAL_PROJECTION_NATIVE_HERMES_WORKTREES === 'true';
const filler = Array.from({ length: 8 }, (_, i) => 'export const filler_' + i + ' = ' + i + ';').join('\n');
const codePath = join(workspace, 'service.ts');
if (scale) {
  assert.ok(native, 'scale uses native mode only');
  const archive = execFileSync('git', ['-C', runtime.runnerRoot, 'archive', runtime.sourceCommit, 'src'], { maxBuffer: 128 * 1024 * 1024 });
  execFileSync('tar', ['-xf', '-', '-C', workspace], { input: archive });
  corpusTree = execFileSync('git', ['-C', runtime.runnerRoot, 'rev-parse', `${runtime.sourceCommit}:src`], { encoding: 'utf8' }).trim();
  corpusFiles = execFileSync('git', ['-C', runtime.runnerRoot, 'ls-tree', '-r', '--name-only', `${runtime.sourceCommit}:src`], { encoding: 'utf8' }).trim().split('\n').length;
  corpusBytes = archive.byteLength;
  for (const item of scaleCases) assert.ok((await readFile(join(workspace, item.path), 'utf8')).includes(item.symbol));
} else {
  await writeFile(codePath, code + filler + '\n');
}
const git = (...args) => execFileSync('git', ['-C', workspace, ...args], { encoding: 'utf8' });
if (native && !nonGit) {
  git('init', '--quiet');
  git('add', '.');
  git('-c', 'user.name=ACE Test', '-c', 'user.email=ace@example.invalid', 'commit', '--quiet', '-m', 'native fixture');
}
const childNames = ['subagent-one', 'subagent-two'];
if (hermesWorktrees) {
  assert.ok(!nonGit && !scale && !localChain);
  for (const name of childNames) {
    const childRoot = join(workspace, '.worktrees', name);
    git('worktree', 'add', '--quiet', '--detach', childRoot, 'HEAD');
    await writeFile(join(childRoot, 'service.ts'), code.replace('return value;', "return value + '" + name + "';") + filler + '\n');
  }
}
const outage = process.env.ACE_REAL_PROJECTION_OUTAGE === 'true' || process.env.ACE_REAL_PROJECTION_HARD_OUTAGE === 'true';
const mutations = process.env.ACE_REAL_PROJECTION_NATIVE_MUTATIONS === 'true';
const worktree = process.env.ACE_REAL_PROJECTION_NATIVE_WORKTREE === 'true';
assert.ok(!worktree || (native && !outage && !mutations), 'native worktree evidence requires a healthy standalone fixture');
assert.ok(!mutations || (native && !outage), 'native mutation test requires a healthy native-only fixture');
assert.ok(!(restart || nonGit) || (native && !outage && !mutations && !worktree), 'native restart/non-Git scenarios require a standalone healthy fixture');
assert.ok([restart, nonGit, scale].filter(Boolean).length <= 1);
assert.ok(!scale || (native && !outage && !mutations && !worktree));
if (localChain) {
  assert.ok(!outage && !mutations && !worktree && !restart && !nonGit && !scale);
  assertLoopbackOnlyNetworkNamespace();
}
const maxWait = Number(process.env.ACE_REAL_PROJECTION_TIMEOUT_MS || '180000');
assert.ok(Number.isSafeInteger(maxWait) && maxWait >= 10000 && maxWait <= 600000);
const gatewayPort = await port();
const providerTracePath = join(directory, 'provider-trace.jsonl');
const nativeHome = join(directory, 'native-home');
await mkdir(nativeHome);
const nativeCache = join(nativeHome, 'cbm-cache');
// CBM_CACHE_DIR does not isolate the upstream account-wide rendezvous.
const nativeRuntimeDir = join(directory, 'r');
await mkdir(nativeRuntimeDir, { mode: 0o700 });
const nativeEnvironment = {
  // The zero-egress chain must not inherit operator credentials, provider flags,
  // proxy configuration or unrelated runtime policy from the invoking shell.
  ...(localChain ? { PATH: process.env.PATH, ACE_CBM_COMMAND: process.env.ACE_CBM_COMMAND } : process.env),
  HOME: nativeHome,
  XDG_CACHE_HOME: join(nativeHome, 'cache'),
  XDG_DATA_HOME: join(nativeHome, 'data'),
  CBM_CACHE_DIR: nativeCache,
  CBM_RUNTIME_DIR: nativeRuntimeDir,
  CBM_ALLOWED_ROOT: workspace,
};
const spawnRuntime = (overrides = {}) => spawnRealProviderProcess(process.execPath, [runtime.executable], {
  cwd: runtime.runtimeRoot,
  env: {
    // Inherited container defaults must never override isolated fixture paths.
    ...nativeEnvironment,
    ACE_RUNTIME_ROOT: runtime.runtimeRoot,
    ACE_WORKSPACE_ROOT: workspace,
    ACE_HERMES_WORKTREE_ROOT: hermesWorktrees ? workspace : '',
    ACE_ALLOWED_ROOTS: directory,
    ACE_STATE_DIR: join(directory, 'state'),
    ACE_ARTIFACT_DIR: join(directory, 'artifacts'),
    ACE_PROVIDER_TRACE_FILE: providerTracePath,
    ACE_WORKSPACE_ID: workspaceId,
    ...(native ? {
      ...(outage ? { ACE_CBM_COMMAND: join(directory, 'must-not-start-cbm') } : {}),
    } : {}),
    ACE_ENABLE_GRAPHITI: 'false',
    ACE_CONTEXT_RPC_HOST: '127.0.0.1',
    ACE_CONTEXT_RPC_PORT: String(gatewayPort),
    ACE_CONTEXT_RPC_SHARED_SECRET: 'real-provider-fixture-secret',
    ACE_CONTEXT_EXTERNAL_LLM_OPT_IN: 'true',
    ACE_CONTEXT_ALLOWED_LLM_PROVIDERS_JSON: '["mock"]',
    ACE_CONTEXT_ALLOWED_LLM_MODELS_BY_PROVIDER_JSON: '{"mock":["test-model"]}',
    ACE_CONTEXT_ALLOWED_LLM_DATA_CLASSES_JSON: '["private_source"]',
    ACE_CONTEXT_ALLOWED_LLM_DESTINATIONS_JSON: '[]',
    ACE_CONTEXT_ALLOWED_LLM_STREAMING_ROUTES_JSON: '[]',
    ...(localChain ? {
      ACE_CONTEXT_ALLOWED_LLM_PROVIDERS_JSON: '["openai"]',
      ACE_CONTEXT_ALLOWED_LLM_MODELS_BY_PROVIDER_JSON: JSON.stringify({ openai: [chainModel] }),
      ACE_CONTEXT_ALLOWED_LLM_DATA_CLASSES_JSON: '["private_source","private_conversation"]',
      ACE_BENCHMARK_TRACE_FILE: chainTracePath,
      ACE_EVIDENCE_SOURCE_COMMIT: runtime.sourceCommit,
    } : {}),
    ...overrides,
  },
  stdio: ['ignore', 'ignore', 'pipe'],
});
// The upstream daemon detaches from the frontend process group via setsid().
// Use the pinned native command and fixture-scoped rendezvous to retire it.
const { resolveCodebaseMemoryCliCommand } = await import(join(runtime.runtimeRoot, 'dist/adapters/codebase-memory-cli.js'));
const nativeCommand = resolveCodebaseMemoryCliCommand(nativeEnvironment.ACE_CBM_COMMAND?.trim() || 'codebase-memory-mcp');
const daemonControl = (subcommand) => execFileAsync(nativeCommand, ['daemon', subcommand], {
  env: nativeEnvironment, encoding: 'utf8', timeout: 15_000,
});
const processIdentity = async (pid) => {
  try {
    const stat = await readFile('/proc/' + pid + '/stat', 'utf8');
    const fields = stat.slice(stat.lastIndexOf(') ') + 2).split(' ');
    if (fields[0] === 'Z' || fields[0] === 'X') return undefined;
    return { pid, start: fields[19] };
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ESRCH') return undefined;
    throw error;
  }
};
const isSameProcess = async (identity) => {
  const current = await processIdentity(identity.pid);
  return current !== undefined && current.start === identity.start;
};
const ownedDaemon = async () => {
  let stdout;
  let muted = false;
  try {
    ({ stdout } = await daemonControl('status'));
  } catch (error) {
    if (error?.code !== 1) throw error;
    if (/^daemon: not running$/mu.test(error.stdout ?? '')) return undefined;
    if (!/^daemon: not responding \(endpoint held by pid \d+\)$/mu.test(error.stdout ?? '')) throw error;
    stdout = error.stdout;
    muted = true;
  }
  if (!muted) assert.match(stdout, /^daemon: active \((?:session-managed|permanent)\)$/mu);
  const match = muted ? /^daemon: not responding \(endpoint held by pid (\d+)\)$/mu.exec(stdout) : /^\s*pid: (\d+)\s*$/mu.exec(stdout);
  assert.ok(match, 'fixture daemon must expose its PID');
  const pid = Number(match[1]);
  const identity = await processIdentity(pid);
  if (identity === undefined) return undefined;
  try {
    const env = (await readFile('/proc/' + pid + '/environ', 'utf8')).split('\0');
    const executable = await readlink('/proc/' + pid + '/exe');
    if (!await isSameProcess(identity)) return undefined;
    assert.ok(env.includes('HOME=' + nativeHome)
      && env.includes('CBM_CACHE_DIR=' + nativeCache)
      && env.includes('CBM_RUNTIME_DIR=' + nativeRuntimeDir),
    'refusing cleanup of a daemon outside this fixture');
    assert.equal(executable, nativeCommand);
    assert.ok(identity.start);
    return { ...identity, muted };
  } catch (error) {
    if (!await isSameProcess(identity)) return undefined;
    throw error;
  }
};
const waitForDaemonExit = async (identity) => {
  if (identity === undefined) return;
  const until = Date.now() + 15_000;
  while (await isSameProcess(identity)) {
    assert.ok(Date.now() < until, 'fixture-owned native daemon did not exit; preserving its cache');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
};
let startupAt;
let child;
let ownsDaemonFixture = false;
let startupLog = '';
const endpoint = `http://127.0.0.1:${gatewayPort}/internal/ace-context/v3`;
const timeout = (ms) => AbortSignal.timeout(ms);
const waitForStartup = async (target = child, targetStartedAt = startupAt) => {
  let log = '';
  if (target === child) startupLog = '';
  await new Promise((resolve, reject) => {
    let done = false;
    let timer;
    const settle = (error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      target.stderr.off('data', onData);
      target.off('exit', onExit);
      target.off('error', onError);
      error ? reject(error) : resolve();
    };
    const onData = (chunk) => {
      log += chunk.toString('utf8');
      if (target === child) startupLog = log;
      if (log.includes('ace-context-rpc listening')) settle();
    };
    const onExit = (code) => settle(new Error('Gateway exited before listening: ' + code + ': ' + log.slice(-3000)));
    const onError = (error) => settle(error);
    timer = setTimeout(() => settle(new Error('Gateway startup timed out: ' + log.slice(-3000))),
      Math.max(0, targetStartedAt + maxWait - performance.now()));
    target.stderr.on('data', onData);
    target.once('exit', onExit);
    target.once('error', onError);
  });
};
const waitForNativeStartup = async (target = child, targetStartedAt = startupAt) => {
  const outcome = () => {
    if (startupLog.includes('native CBM code retrieval initialized')) return 'ready';
    if (startupLog.includes('native CBM index failed')) return 'failed';
    return undefined;
  };
  const existing = outcome();
  if (existing !== undefined) return existing;
  return new Promise((resolve, reject) => {
    let done = false;
    let timer;
    const settle = (error, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      target.stderr.off('data', onData);
      target.off('exit', onExit);
      target.off('error', onError);
      error ? reject(error) : resolve(value);
    };
    const onData = (chunk) => {
      if (target === child) startupLog += chunk.toString('utf8');
      check();
    };
    const check = () => {
      const current = outcome();
      if (current !== undefined) settle(undefined, current);
    };
    const onExit = (code) => settle(new Error('Gateway exited before native CBM initialization: ' + code + ': ' + startupLog.slice(-3000)));
    const onError = (error) => settle(error);
    timer = setTimeout(() => settle(new Error('Native CBM startup timed out: ' + startupLog.slice(-3000)), undefined),
      Math.max(0, targetStartedAt + maxWait - performance.now()));
    target.stderr.on('data', onData);
    target.once('exit', onExit);
    target.once('error', onError);
    check();
  });
};
try {
  // Warm only the disposable fixture's own daemon. The runtime client never
  // starts/stops an account-wide permanent daemon, including on cancellation.
  if (!outage) {
    assert.equal(await ownedDaemon(), undefined, 'fixture requires its own native daemon boundary');
    ownsDaemonFixture = true;
    await daemonControl('start');
    assert.ok(await ownedDaemon(), 'fixture daemon must be owned before starting ACE');
  }
  startupAt = performance.now();
  child = spawnRuntime();
  await waitForStartup();
  const startupReadyMs = performance.now() - startupAt;
  const startupOutcome = await waitForNativeStartup();
  const nativeStartupOutcomeMs = Math.round(performance.now() - startupAt);
  const expectedStartupOutcome = outage ? 'failed' : 'ready';
  let startupDiagnostics = '';
  if (startupOutcome !== expectedStartupOutcome) {
    const recentProviderEvents = (await readProviderTrace(providerTracePath)).slice(-20).map((event) => ({
      provider: event.provider, operation: event.operation, status: event.status,
      durationMs: event.durationMs, errorCode: event.errorCode,
    }));
    let daemonLogTail = [];
    try {
      daemonLogTail = (await readFile(join(nativeCache, 'logs', 'cbm-daemon.log'), 'utf8'))
        .split('\n')
        .filter((line) => /daemon\.(?:start|stop|runtime)|index\.|get_file_outline.*status=error|error/u.test(line))
        .slice(-30);
    } catch { /* the provider trace remains available if the daemon never started */ }
    startupDiagnostics = JSON.stringify({ providerEvents: recentProviderEvents, daemonLogTail });
  }
  assert.equal(startupOutcome, outage ? 'failed' : 'ready',
    'native context must reach its expected terminal state before a retrieval trial: '
      + startupLog.slice(-3000) + (startupDiagnostics ? '\n' + startupDiagnostics : ''));
  let nativeProcessNames = [];
  if (native) {
    assert.match(startupLog, /provider identities codebase_memory=codebase-memory-mcp\/0\.12\.1/u);
    assert.match(startupLog, /provider identities codebase_memory=codebase-memory-mcp\/0\.12\.1 lsp=not_configured/u);
    assert.doesNotMatch(startupLog, /embedding=fastembed\/onnx|qdrant=qdrant\/|lsp=typescript-language-server/u,
      'runtime provenance must list only providers active in native mode');
    nativeProcessNames = assertNoExternalRetrievalProcesses(child.pid);
    if (!outage) {
      const startupTrace = await readProviderTrace(providerTracePath);
      assert.ok(startupTrace.some((event) => event.provider === 'codebase_memory'
        && event.operation === 'index_repository' && event.status === 'success'),
      'native context publication must follow a completed CBM index operation');
    }
  }
  const health = await fetch(endpoint + '/health', {
    headers: { authorization: 'Bearer real-provider-fixture-secret' }, signal: timeout(10000),
  });
  assert.equal(health.status, 200);
  const healthBody = await health.json();
  assert.equal(healthBody.providerWire, 'not_certified');

  if (localChain) {
    const { runLocalNativeChain } = await import('./g11-local-native-chain.mjs');
    const observation = await runLocalNativeChain({
      directory, endpoint, workspaceId, model: chainModel, port, runtime,
      tracePath: chainTracePath, providerTracePath, core: child, stopRealProviderProcess,
    });
    console.log(JSON.stringify({ ...observation, rpcListenMs: Math.round(startupReadyMs), nativeStartupOutcomeMs }));
  } else {
  const body = {
    model: 'test-model', store: false,
    input: initialQuery,
    extra_field: { preserve: true },
  };
  const bodyBytes = Buffer.from(JSON.stringify(body), 'utf8');
  const bodyBase64 = bodyBytes.toString('base64');
  const sessionId = 'real-projection-session';
  const requestId = 'ace-' + randomUUID().replaceAll('-', '');
  const payload = {
    schemaVersion: 'ace.context.v3', protocol: 'openai.responses', requestId,
    attemptGroupId: requestId, agentSessionId: sessionId, workspaceId,
    dataClass: 'private', provider: 'mock', model: 'test-model',
    bodyBase64, bodySha256: digest(bodyBytes),
    query: initialQuery,
    projectionMode: 'bifrost_hook', deadlineEpochMs: Date.now() + maxWait,
    attestation: {
      hostBuildDigest: digest('host'), sessionId, activeEngineId: 'bifrost-visible-request-only',
      effectiveCompressionControlsDigest: digest('controls'),
      durableActiveTranscriptRevision: 'rev1', durableActiveTranscriptDigest: digest('transcript'),
      hostCompactionEpoch: 'unknown', attestorId: 'responses-projection-e2e',
      providerManagedHistoryCapability: 'visible', hostTranscriptAttested: false, compactionEnabled: false,
    },
  };
  const projectionStarted = performance.now();
  const responsePromise = fetch(endpoint + '/project', {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer real-provider-fixture-secret' },
    body: JSON.stringify(payload), signal: timeout(maxWait),
  });
  const response = await responsePromise;
  const decision = await response.json();
  const initialProjectionElapsedMs = Math.round(performance.now() - projectionStarted);
  let nativeOperationCounts;
  if (native) {
    nativeProcessNames = assertNoExternalRetrievalProcesses(child.pid);
    const traceEvents = await readProviderTrace(providerTracePath);
    const forbiddenProviders = traceEvents.filter((event) =>
      ['qdrant', 'embedding', 'sparse_embedding', 'reranker', 'lsp'].includes(event.provider));
    assert.deepEqual(forbiddenProviders, [], 'native retrieval trace must contain no legacy provider operations');
    const nativeEvents = traceEvents.filter((event) => event.provider === 'codebase_memory');
    nativeOperationCounts = Object.fromEntries([...new Set(nativeEvents.map((event) => event.operation))].map((operation) => [operation, nativeEvents.filter((event) => event.operation === operation).length]));
    assert.ok(nativeEvents.some((event) => event.operation === (outage ? 'index_repository' : 'search_graph')
      && event.status === (outage ? 'failure' : 'success')),
    'provider trace must prove the native CBM operation that determined the projection result');
  }
  assert.equal(response.status, 200, JSON.stringify(decision));
  if (decision.kind === 'BLOCK' && !scale) {
    assert.ok(outage, `normal ready real-provider fixture must not report BLOCK: ${decision.reasonCode}; ${startupLog.slice(-3000)}`);
    assert.equal(typeof decision.reasonCode, 'string');
    assert.ok(decision.reasonCode.length > 0, 'typed denial must specify a reason');
    assert.equal(decision.baseBodySha256, payload.bodySha256);
    if (native && outage) {
      assert.equal(decision.reasonCode, 'NOT_READY', 'missing native provider must cause the block, not a policy or malformed request');
      assert.equal(decision.projectionReceipt, undefined);
      assert.equal(decision.bodyBase64, undefined);
    }
    console.log(JSON.stringify({
      status: 'projection-honest-block', outage, reason: decision.reasonCode,
      rpcListenMs: Math.round(startupReadyMs), nativeStartupOutcomeMs,
    }));
  } else {
    if (!scale || decision.kind === 'PREPARED') {
    assert.equal(decision.kind, 'PREPARED', JSON.stringify(decision));
    assert.equal(outage, false, 'outage must fail closed rather than returning PREPARED');
    assert.equal(decision.baseBodySha256, payload.bodySha256);
    const projected = JSON.parse(Buffer.from(decision.bodyBase64, 'base64').toString('utf8'));
    assert.deepEqual(projected.extra_field, body.extra_field);
    assert.equal(projected.input[1].content, body.input);
    const contextMessage = projected.input.find((item) => item.role === 'developer' && String(item.content).includes('[ACE verified context]'));
    assert.ok(contextMessage, 'real gateway projection must visibly add verified ACE context');
    if (!scale) assert.match(contextMessage.content, /retryAfterTransientFailure/u);
    if (!scale) assert.match(contextMessage.content, /service\.ts/u, 'context must cite source file');
    if (!scale) {
      // Exercise the compiled Core's real signed receipt, not a fabricated
      // receipt or a provider request. The empty destination policy is deliberate.
      const newAttemptId = () => 'bf-attempt-' + randomUUID().replaceAll('-', '');
      const finalDigest = digest(Buffer.from(decision.bodyBase64, 'base64'));
      assert.equal(finalDigest, decision.projectedBodySha256);
      assert.equal(typeof decision.projectionReceipt, 'string');
      const attempt = {
        schemaVersion: payload.schemaVersion, requestId, attemptGroupId: requestId,
        agentSessionId: sessionId, workspaceId, dataClass: payload.dataClass,
        provider: payload.provider, model: payload.model, attemptId: newAttemptId(),
        method: 'POST', destination: 'https://chatgpt.com/backend-api/codex/responses',
        bodyBase64: decision.bodyBase64, bodySha256: finalDigest,
        preparedBodySha256: decision.projectedBodySha256,
        projectionReceipt: decision.projectionReceipt, deadlineEpochMs: payload.deadlineEpochMs,
      };
      const authorize = async (input, reasonCode) => {
        const result = await fetch(endpoint + '/authorize-attempt', {
          method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer real-provider-fixture-secret' },
          body: JSON.stringify(input), signal: timeout(maxWait),
        });
        assert.equal(result.status, 200);
        assert.deepEqual(await result.json(), { kind: 'BLOCK', attemptId: input.attemptId, bodySha256: input.bodySha256, reasonCode });
      };
      const [claims, signature] = decision.projectionReceipt.split('.');
      assert.ok(claims && signature);
      const alteredSignature = (signature[0] === 'A' ? 'B' : 'A') + signature.slice(1);
      const forged = { ...attempt, attemptId: newAttemptId(), projectionReceipt: claims + '.' + alteredSignature };
      const mismatched = { ...attempt, attemptId: newAttemptId(), preparedBodySha256: digest('different prepared body') };
      await authorize(forged, 'PROJECTION_RECEIPT_INVALID');
      await authorize(mismatched, 'ATTEMPT_BINDING_MISMATCH');
      await authorize(attempt, 'DESTINATION_NOT_ALLOWED');
      await authorize(attempt, 'ATTEMPT_REPLAYED_OR_CAPACITY_EXHAUSTED');
      const records = (await readFile(join(directory, 'state', 'gateway-policy-audit.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
      const physical = records.filter((entry) => entry.component === 'gateway-physical-send');
      assert.deepEqual(physical.map((entry) => [entry.correlationId, entry.reasonCode, entry.outcome]), [
        [forged.attemptId, 'PROJECTION_RECEIPT_INVALID', 'denied'],
        [mismatched.attemptId, 'ATTEMPT_BINDING_MISMATCH', 'denied'],
        [attempt.attemptId, 'DESTINATION_NOT_ALLOWED', 'denied'],
        [attempt.attemptId, 'ATTEMPT_REPLAYED_OR_CAPACITY_EXHAUSTED', 'denied'],
      ]);
      for (const [entry, input] of physical.map((entry, index) => [entry, [forged, mismatched, attempt, attempt][index]])) {
        assert.equal(entry.physicalSend.requestId, requestId);
        assert.equal(entry.physicalSend.workspaceId, workspaceId);
        assert.equal(entry.physicalSend.bodySha256, finalDigest);
        assert.equal(entry.physicalSend.preparedBodySha256, input.preparedBodySha256);
        assert.equal(entry.physicalSend.projectionReceiptSha256, digest(input.projectionReceipt));
        assert.equal(entry.physicalSend.destinationSha256, digest(input.destination));
      }
      console.log(JSON.stringify({ status: 'local-attempt-denial-pass', providerWireCertified: false }));
    }
    console.log(JSON.stringify({
      status: 'projection-pass', transport: 'ace-internal-projection-http',
      retrieval: 'native_cbm',
      ...(native ? { nativeProcessNames, nativeOperationCounts } : {}),
      elapsedMs: initialProjectionElapsedMs, decisionKind: decision.kind,
      rpcListenMs: Math.round(startupReadyMs), nativeStartupOutcomeMs,
      reasonCode: decision.reasonCode,
      source: scale ? 'frozen ACE source subtree' : nonGit ? 'non-Git native CBM fixture' : 'Git-backed native CBM fixture',
      projectedBodySha256: decision.projectedBodySha256,
      providerWireCertified: false,
    }));
    }
  if (hermesWorktrees) {
    const targets = [workspaceId, ...childNames.map((name) => 'hermes-worktree:.worktrees/' + name)];
    const requestFor = (id) => {
      const session = 'hermes-fixture-' + randomUUID();
      const request = 'ace-' + randomUUID().replaceAll('-', '');
      return { ...payload, workspaceId: id, agentSessionId: session, requestId: request,
        attemptGroupId: request, attestation: { ...payload.attestation, sessionId: session },
        deadlineEpochMs: Date.now() + maxWait };
    };
    const project = async (input) => {
      const result = await fetch(endpoint + '/project', {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer real-provider-fixture-secret' },
        body: JSON.stringify(input), signal: timeout(maxWait),
      });
      const outcome = await result.json();
      assert.equal(result.status, 200, JSON.stringify(outcome));
      return outcome;
    };
    const requests = targets.map(requestFor);
    const outcomes = await Promise.all(requests.map(project));
    for (const [i, outcome] of outcomes.entries()) {
      assert.equal(outcome.kind, 'PREPARED', JSON.stringify(outcome));
      const projected = JSON.parse(Buffer.from(outcome.bodyBase64, 'base64').toString('utf8'));
      const evidence = projected.input.find((entry) => entry.role === 'developer' && String(entry.content).includes('[ACE verified context]'));
      assert.ok(evidence, 'each workspace must receive verified evidence');
      assert.match(evidence.content, /retryAfterTransientFailure/u);
      for (const [j, name] of childNames.entries()) {
        assert.equal(evidence.content.includes("return value + '" + name + "';"), i === j + 1,
          'workspace evidence must not include a sibling or child source');
      }
    }
    const foreign = outcomes[1];
    const foreignRequest = requests[1];
    const attempt = {
      schemaVersion: payload.schemaVersion, requestId: foreignRequest.requestId,
      attemptGroupId: foreignRequest.attemptGroupId, agentSessionId: foreignRequest.agentSessionId,
      workspaceId: targets[2], dataClass: payload.dataClass, provider: payload.provider, model: payload.model,
      attemptId: 'bf-attempt-' + randomUUID().replaceAll('-', ''), method: 'POST',
      destination: 'https://chatgpt.com/backend-api/codex/responses',
      bodyBase64: foreign.bodyBase64, bodySha256: foreign.projectedBodySha256,
      preparedBodySha256: foreign.projectedBodySha256, projectionReceipt: foreign.projectionReceipt,
      deadlineEpochMs: foreignRequest.deadlineEpochMs,
    };
    const rejected = await fetch(endpoint + '/authorize-attempt', {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer real-provider-fixture-secret' },
      body: JSON.stringify(attempt), signal: timeout(maxWait),
    });
    assert.equal(rejected.status, 200);
    assert.equal((await rejected.json()).reasonCode, 'PROJECTION_RECEIPT_INVALID');
    git('worktree', 'remove', '--force', join(workspace, '.worktrees', childNames[0]));
    assert.equal((await project(requestFor(targets[1]))).kind, 'BLOCK');
    assert.equal((await project(requestFor(targets[2]))).kind, 'PREPARED');
    assert.equal((await project(requestFor('hermes-worktree:../outside'))).kind, 'BLOCK');
    console.log(JSON.stringify({ status: 'native-hermes-worktree-isolation-pass', workspaces: 3, providerWireCertified: false }));
  }
  if (mutations || worktree || restart || nonGit || scale) {
      const projectAgain = async (query = payload.query, signal = timeout(maxWait), deadlineMs = maxWait, targetEndpoint = endpoint, targetWorkspaceId = workspaceId) => {
        const nextBytes = Buffer.from(JSON.stringify({ ...body, input: query }), 'utf8');
        const next = {
          ...payload, workspaceId: targetWorkspaceId, query, bodyBase64: nextBytes.toString('base64'), bodySha256: digest(nextBytes),
          requestId: 'responses-projection-' + randomUUID(),
          attemptGroupId: randomUUID(), deadlineEpochMs: Date.now() + deadlineMs,
        };
        const result = await fetch(targetEndpoint + '/project', {
          method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer real-provider-fixture-secret',
            connection: 'close' },
          body: JSON.stringify(next), signal,
        });
        const outcome = await result.json();
        assert.equal(result.status, 200, JSON.stringify(outcome));
        assert.equal(outcome.baseBodySha256, next.bodySha256);
        return outcome;
      };
      if (scale) {
        const delivered = (result, item) => {
          if (result.kind !== 'PREPARED') return { hit: false, citedPaths: [], reason: result.reasonCode };
          const projected = JSON.parse(Buffer.from(result.bodyBase64, 'base64').toString('utf8'));
          const context = projected.input.find((entry) => entry.role === 'developer' && String(entry.content).includes('[ACE verified context]'));
          const sections = String(context?.content ?? '').split(/(?=^\[code\] )/mu);
          const citedPaths = sections.map((section) => /^\[code\] ([^:\n]+):/u.exec(section)?.[1]).filter(Boolean);
          return { hit: sections.some((section) => section.startsWith('[code] ' + item.path + ':') && section.includes(item.symbol)), citedPaths };
        };
        const initial = delivered(decision, scaleCases[0]);
        const measurements = [];
        // Twenty warm observations; retain misses and BLOCK results rather
        // than dropping them. This is a fixed development corpus, not SLO approval.
        for (let iteration = 0; iteration < 5; iteration += 1) {
          for (const item of scaleCases) {
            const started = performance.now();
            const result = await projectAgain(item.query);
            measurements.push({ case: item.symbol, durationMs: Math.round(performance.now() - started), kind: result.kind, ...delivered(result, item) });
          }
        }
        const beforeRefresh = performance.now();
        const refreshPath = join(workspace, 'src/domain/workspace-manifest.ts');
        const original = await readFile(refreshPath, 'utf8');
        const symbol = 'nativeScaleRefreshMarker';
        // Retain the original standalone-variable probe. CBM 0.12.1 BM25
        // excludes Variable nodes; a separate callable marker isolates the
        // lifecycle contract from that native free-text coverage limitation.
        const callable = 'nativeScaleFreshCallable';
        const callableSource = 'export function ' + callable + '() { return 914; }';
        await writeFile(refreshPath, original + '\nexport const nativeScaleRefreshMarker = 913;\n' + callableSource + '\n');
        const refreshed = await projectAgain('Find nativeScaleRefreshMarker in src/domain/workspace-manifest.ts.');
        const refreshMs = Math.round(performance.now() - beforeRefresh);
        // Inspect only the verified developer evidence, never the original
        // query (which already contains the symbol and would fake a hit).
        const refreshedInput = refreshed.kind === 'PREPARED'
          ? JSON.parse(Buffer.from(refreshed.bodyBase64, 'base64').toString('utf8')).input : [];
        const refreshedEvidence = refreshedInput.find((entry) => entry.role === 'developer' && String(entry.content).includes('[ACE verified context]'));
        const refreshHit = Boolean(refreshedEvidence?.content.includes('src/domain/workspace-manifest.ts:')
          && refreshedEvidence.content.includes('export const ' + symbol + ' = 913;'));
        const refreshedCallable = await projectAgain('Find ' + callable + ' in src/domain/workspace-manifest.ts.');
        const callableInput = refreshedCallable.kind === 'PREPARED'
          ? JSON.parse(Buffer.from(refreshedCallable.bodyBase64, 'base64').toString('utf8')).input : [];
        const callableEvidence = callableInput.find((entry) => entry.role === 'developer' && String(entry.content).includes('[ACE verified context]'));
        const refreshCallableHit = String(callableEvidence?.content ?? '').split(/(?=^\[code\] )/mu)
          .some((section) => section.startsWith('[code] src/domain/workspace-manifest.ts:') && section.includes(callableSource));
        const events = await readProviderTrace(providerTracePath);
        const indexEvents = events.filter((event) => event.provider === 'codebase_memory' && event.operation === 'index_repository' && event.status === 'success');
        assert.ok(indexEvents.length >= 2, 'cold and refresh must actually index');
        const durations = measurements.map((sample) => sample.durationMs).sort((a, b) => a - b);
        const percentile = (p) => durations[Math.ceil(p * durations.length) - 1];
        const readCounter = async (name) => { try { return (await readFile('/sys/fs/cgroup/' + name, 'utf8')).trim(); } catch { return null; } };
        const peak = await readCounter('memory.peak');
        const cpu = await readCounter('cpu.stat');
        const disk = Number(execFileSync('du', ['-sb', nativeHome], { encoding: 'utf8' }).trim().split(/\s+/u)[0]);
        const report = {
          status: 'native-scale-observed', scope: 'development-source-corpus-not-release-holdout',
          sourceCommit: runtime.sourceCommit, corpusTree, corpusFiles, corpusArchiveBytes: corpusBytes,
          node: process.version, provider: 'codebase-memory-mcp/0.12.1', availableParallelism: availableParallelism(), hostMemoryBytes: totalmem(),
          startupReadyMs: Math.round(startupReadyMs), nativeStartupOutcomeMs,
          coldIndexMs: indexEvents[0].durationMs, initial,
          warmSamples: measurements, warmP50Ms: percentile(0.5), warmP95Ms: percentile(0.95), refreshMs, refreshHit,
          refreshCallableHit,
          standaloneVariableFreeTextStatus: refreshHit ? 'hit' : 'miss',
          // This is a development observation, not an accepted retrieval holdout.
          lifecycleRegressionFailures: measurements.filter((sample) => !sample.hit).length
            + (refreshCallableHit ? 0 : 1) + (initial.hit ? 0 : 1),
          cgroupPeakBytes: peak !== null && /^\d+$/u.test(peak) ? Number(peak) : null,
          cgroupCpuStat: cpu, nativeHomeDiskBytes: disk, providerProcessNames: assertNoExternalRetrievalProcesses(child.pid),
          failures: measurements.filter((sample) => !sample.hit).length + (refreshHit ? 0 : 1) + (initial.hit ? 0 : 1),
          providerWireCertified: false, resourceBudgetApproved: false,
        };
        console.log(JSON.stringify(report));
        assert.equal(report.lifecycleRegressionFailures, 0,
          'native callable retrieval and refreshed exact source must pass');
        // Keep the historical 22-observation miss count, including the
        // standalone variable. Do not equate this scoped lifecycle gate with
        // acceptance of the original retrieval quality observations.
        assert.equal(report.failures, report.lifecycleRegressionFailures
          - (refreshCallableHit ? 0 : 1) + (refreshHit ? 0 : 1));
        if (!refreshHit) console.log('Native standalone-variable free-text probe: MISS; original development quality remains unaccepted.');
      }
      if (restart) {
        const previousRuntimePid = child.pid;
        await stopRealProviderProcess(child);
        assert.deepEqual(processDescendants(previousRuntimePid).filter((entry) =>
          basename(entry.command.trim().split(/\s+/u)[0] ?? 'unknown') === 'codebase-memory-mcp'), [],
        'no one-shot CBM CLI process may outlive the ACE runtime');
        // Reopen the same workspace identity and ACE state. The upstream CLI
        // owns its local index lifecycle; this checks reindex after runtime
        // restart, not a claimed cache hit.
        await writeFile(codePath, code.replace('return value;', "return value + '-after-restart';") + filler + '\n');
        const restartStartedAt = performance.now();
        child = spawnRuntime();
        await waitForStartup(child, restartStartedAt);
        const restartOutcome = await waitForNativeStartup(child, restartStartedAt);
        assert.equal(restartOutcome, 'ready', 'restarted runtime must finish CBM initialization before retrieval');
        const restartNativeStartupOutcomeMs = Math.round(performance.now() - restartStartedAt);
        const outcome = await projectAgain();
        assert.equal(outcome.kind, 'PREPARED', JSON.stringify(outcome));
        const projected = JSON.parse(Buffer.from(outcome.bodyBase64, 'base64').toString('utf8'));
        assert.match(projected.input[0].content, /-after-restart/u);
        assertNoExternalRetrievalProcesses(child.pid);
        console.log(JSON.stringify({
          status: 'native-restart-pass', persistence: false, providerWireCertified: false,
          nativeStartupOutcomeMs: restartNativeStartupOutcomeMs,
        }));
      }
      if (nonGit) {
        const changed = code.replace('return value;', "return value + '-non-git';") + filler + '\n';
        await writeFile(codePath, changed);
        const outcome = await projectAgain();
        assert.equal(outcome.kind, 'PREPARED', JSON.stringify(outcome));
        const projected = JSON.parse(Buffer.from(outcome.bodyBase64, 'base64').toString('utf8'));
        assert.match(projected.input[0].content, /-non-git/u);
        await rm(codePath);
        const removed = await projectAgain();
        assert.equal(removed.kind, 'BLOCK');
        assert.equal(removed.projectionReceipt, undefined);
        console.log(JSON.stringify({ status: 'native-non-git-pass', providerWireCertified: false }));
      }
      if (worktree) {
        const initialBranch = git('branch', '--show-current').trim();
        assert.ok(initialBranch);
        const addedPath = join(workspace, 'worktree-feature.ts');
        const symbol = 'resolveWorktreePublicationMarker';
        const query = `Find ${symbol} and its implementation in worktree-feature.ts.`;
        const addedCode = (marker) => `export function ${symbol}() {\n  return '${marker}';\n}\n`;
        const verifyAdded = async (marker, forbidden) => {
          const outcome = await projectAgain(query);
          assert.equal(outcome.kind, 'PREPARED', JSON.stringify(outcome));
          const projected = JSON.parse(Buffer.from(outcome.bodyBase64, 'base64').toString('utf8'));
          const context = projected.input.find((item) => item.role === 'developer'
            && String(item.content).includes('[ACE verified context]'));
          assert.ok(context);
          assert.ok(context.content.includes('worktree-feature.ts:'), 'new source must be cited');
          assert.ok(context.content.includes(symbol));
          assert.ok(context.content.includes(marker), 'exact current worktree bytes required');
          if (forbidden) assert.ok(!context.content.includes(forbidden), 'stale branch bytes must not appear');
        };
        await writeFile(addedPath, addedCode('native-worktree-untracked'));
        await verifyAdded('native-worktree-untracked');
        git('add', 'worktree-feature.ts');
        await verifyAdded('native-worktree-untracked');
        git('reset', '--quiet', 'HEAD', '--', 'worktree-feature.ts');
        await verifyAdded('native-worktree-untracked');
        git('add', 'worktree-feature.ts');
        git('-c', 'user.name=ACE Test', '-c', 'user.email=ace@example.invalid', 'commit', '--quiet', '-m', 'add worktree feature');
        await verifyAdded('native-worktree-untracked');
        git('switch', '--quiet', '-c', 'alternate-worktree');
        await writeFile(addedPath, addedCode('native-worktree-alternate'));
        await verifyAdded('native-worktree-alternate', 'native-worktree-untracked');
        git('add', 'worktree-feature.ts');
        git('-c', 'user.name=ACE Test', '-c', 'user.email=ace@example.invalid', 'commit', '--quiet', '-m', 'alternate feature');
        await verifyAdded('native-worktree-alternate', 'native-worktree-untracked');
        git('switch', '--quiet', initialBranch);
        await verifyAdded('native-worktree-untracked', 'native-worktree-alternate');
        assertNoExternalRetrievalProcesses(child.pid);
        console.log(JSON.stringify({ status: 'native-worktree-pass', transitions: ['add-untracked', 'stage', 'unstage', 'commit', 'edit', 'branch-commit', 'branch-switch'], providerWireCertified: false }));
      }
      if (mutations) {
      // Every healthy edit/rename must project new bytes.
      const assertCurrent = (outcome, citation) => {
        assert.equal(outcome.kind, 'PREPARED', JSON.stringify(outcome));
        const projected = JSON.parse(Buffer.from(outcome.bodyBase64, 'base64').toString('utf8'));
        const context = projected.input.find((item) => item.role === 'developer'
          && String(item.content).includes('[ACE verified context]'));
        assert.ok(context);
        assert.match(context.content, /return value \+ '-changed'/u);
        assert.ok(context.content.includes(citation), 'current source citation required');
        return context.content;
      };
      await writeFile(codePath, code.replace('return value;', "return value + '-changed';") + filler + '\n');
      assertCurrent(await projectAgain(), 'service.ts:');
      const renamed = join(workspace, 'renamed.ts');
      await rename(codePath, renamed);
      const renamedContext = assertCurrent(await projectAgain(), 'renamed.ts:');
      assert.ok(!renamedContext.includes('service.ts:'), 'deleted path must not survive rename');
      await rm(renamed);
      const removed = await projectAgain();
      assert.equal(removed.kind, 'BLOCK', 'deleted sole source must not yield stale or falsely certified empty context');
      assert.equal(removed.reasonCode, 'NOT_READY');
      assert.equal(removed.projectionReceipt, undefined);
      nativeProcessNames = assertNoExternalRetrievalProcesses(child.pid);
      console.log(JSON.stringify({ status: 'native-mutations-pass', edits: ['modify', 'rename', 'delete'], providerWireCertified: false }));
      }
    }
  }
  }
} catch (error) {
  throw error;
} finally {
  let before;
  try {
    if (ownsDaemonFixture) before = await ownedDaemon();
  } finally {
    if (child !== undefined) await stopRealProviderProcess(child);
  }
  if (ownsDaemonFixture) {
    const after = await ownedDaemon();
    if (after !== undefined) {
      if (before !== undefined) assert.ok(after.pid === before.pid && after.start === before.start, 'unexpected daemon replacement during teardown');
      // A detached daemon can temporarily hold its rendezvous while its last
      // session closes. Do not send control requests to a muted endpoint.
      if (!after.muted) {
        try {
          await daemonControl('stop');
        } catch (error) {
          if (await isSameProcess(after)) throw error;
        }
      }
    }
    await waitForDaemonExit(after ?? before);
  }
  await rm(directory, { recursive: true, force: true });
}
