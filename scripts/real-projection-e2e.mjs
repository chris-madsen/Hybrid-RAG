#!/usr/bin/env node
// Compiled native admission and independent upstream CBM lifecycle probe.
// No provider request is made. G11 optionally exercises the real pinned SDK
// and Bifrost physical-denial path inside a loopback-only namespace.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { mkdtemp, mkdir, readFile, readlink, rename, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { spawnRealProviderProcess, stopRealProviderProcess } from './real-provider-process.mjs';
import { resolveRealProviderRuntime } from './real-provider-runtime.mjs';
import { assertLoopbackOnlyNetworkNamespace } from './network-namespace-evidence.mjs';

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

const localChain = process.env.ACE_REAL_PROJECTION_G11_CHAIN === 'true';
if (localChain || process.env.ACE_REAL_PROJECTION_ISOLATED_CONTAINER === 'true') assertLoopbackOnlyNetworkNamespace();
const runtime = await resolveRealProviderRuntime(import.meta.dirname);
assert.equal(runtime.runnerCommit, runtime.sourceCommit);
assert.equal(runtime.runnerClean, true);
const directory = await mkdtemp(join(tmpdir(), 'ace-native-admission-'));
const workspace = join(directory, 'workspace');
const nativeHome = join(directory, 'native-home');
const nativeCache = join(nativeHome, 'cbm-cache');
const nativeRuntimeDir = join(directory, 'r');
const marker = join(directory, 'gateway-started-cbm');
const forbiddenCommand = join(directory, 'forbidden-cbm');
await mkdir(workspace);
await mkdir(nativeHome, { mode: 0o700 });
await mkdir(nativeRuntimeDir, { mode: 0o700 });
await writeFile(forbiddenCommand, '#!/bin/sh\n: > "$ACE_CBM_TEST_INDEX_STARTED_FILE"\nexit 1\n', { mode: 0o700 });
const nativeEnvironment = {
  PATH: process.env.PATH, HOME: nativeHome, XDG_CACHE_HOME: join(nativeHome, 'cache'),
  XDG_DATA_HOME: join(nativeHome, 'data'), CBM_CACHE_DIR: nativeCache,
  CBM_RUNTIME_DIR: nativeRuntimeDir, CBM_ALLOWED_ROOT: workspace,
  ACE_CBM_COMMAND: process.env.ACE_CBM_COMMAND,
};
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

const workspaceId = randomUUID();
const model = localChain ? 'gpt-5.6-sol' : 'test-model';
const destination = 'https://chatgpt.com/backend-api/codex/responses';
const codePath = join(workspace, 'service.ts');
const git = (...args) => execFileSync('git', ['-C', workspace, ...args], { encoding: 'utf8' });
await writeFile(codePath, 'export function retryAfterTransientFailure() { return 1; }\n');
git('init', '--quiet'); git('add', '.');
git('-c', 'user.name=ACE Test', '-c', 'user.email=ace@example.invalid', 'commit', '--quiet', '-m', 'native fixture');
const gatewayPort = await port();
const endpoint = 'http://127.0.0.1:' + gatewayPort + '/internal/ace-context/v3';
const auth = ['real', 'provider', 'fixture', 'secret'].join('-');
const headers = { 'content-type': 'application/json', authorization: 'Bearer ' + auth };
let child;
let ownsDaemonFixture = false;
const start = async (trusted, hermesWorktrees = false) => {
  child = spawnRealProviderProcess(process.execPath, [runtime.executable], {
    cwd: runtime.runtimeRoot, stdio: ['ignore', 'ignore', 'pipe'],
    env: { PATH: process.env.PATH, HOME: nativeHome,
      ACE_RUNTIME_ROOT: runtime.runtimeRoot, ACE_WORKSPACE_ROOT: workspace, ACE_ALLOWED_ROOTS: directory,
      ACE_WORKSPACE_ID: workspaceId, ACE_STATE_DIR: join(directory, 'state'), ACE_ARTIFACT_DIR: join(directory, 'artifacts'),
      ACE_HERMES_WORKTREE_ROOT: hermesWorktrees ? workspace : '',
      ACE_CBM_COMMAND: forbiddenCommand, ACE_CBM_TEST_INDEX_STARTED_FILE: marker,
      ACE_CONTEXT_RPC_HOST: '127.0.0.1', ACE_CONTEXT_RPC_PORT: String(gatewayPort), ACE_CONTEXT_RPC_SHARED_SECRET: auth,
      ACE_CONTEXT_NATIVE_TRUSTED_WORKSPACE: String(trusted), ACE_CONTEXT_EXTERNAL_LLM_OPT_IN: 'true',
      ACE_CONTEXT_ALLOWED_LLM_PROVIDERS_JSON: '["openai"]',
      ACE_CONTEXT_ALLOWED_LLM_MODELS_BY_PROVIDER_JSON: JSON.stringify({ openai: [model] }),
      ACE_CONTEXT_ALLOWED_LLM_DATA_CLASSES_JSON: '["private_source","private_conversation"]',
      ACE_CONTEXT_ALLOWED_LLM_DESTINATIONS_JSON: JSON.stringify([destination]),
      ACE_CONTEXT_ALLOWED_LLM_STREAMING_ROUTES_JSON: JSON.stringify(localChain ? [] : [{ provider: 'openai', model, destination }]),
    },
  });
  let log = '';
  let failure;
  child.on('error', (error) => { failure = error; });
  child.stderr.on('data', (chunk) => { log = (log + chunk.toString()).slice(-4000); });
  const until = Date.now() + 30000;
  while (Date.now() < until && child.exitCode === null && failure === undefined) {
    try {
      const response = await fetch(endpoint + '/health', { headers, signal: AbortSignal.timeout(1000) });
      if (response.ok) {
        assert.equal((await response.json()).providerWire, 'not_certified');
        return;
      }
    } catch { /* wait for listener */ }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('compiled Gateway did not start: ' + (failure?.message ?? log));
};
const stop = async () => { if (child !== undefined) { await stopRealProviderProcess(child); child = undefined; } };
const id = (prefix) => prefix + randomUUID().replaceAll('-', '');
const bodyBinding = (body) => {
  const bytes = Buffer.from(JSON.stringify(body));
  return { bodyBase64: bytes.toString('base64'), bodySha256: digest(bytes) };
};
const request = (workspaceId, input = 'Find retryAfterTransientFailure.') => {
  const requestId = id('ace-'), sessionId = id('session-');
  return {
    schemaVersion: 'ace.context.v3', protocol: 'openai.responses', requestId, attemptGroupId: requestId,
    agentSessionId: sessionId, workspaceId, dataClass: 'private', provider: 'openai', model,
    ...bodyBinding({ model, store: false, stream: true, input, extra_field: { preserve: true } }),
    projectionMode: 'native_policy_only', deadlineEpochMs: Date.now() + 60000,
    attestation: { hostBuildDigest: digest('host'), sessionId, activeEngineId: 'bifrost-visible-request-only',
      effectiveCompressionControlsDigest: digest('controls'), durableActiveTranscriptRevision: 'unattested',
      durableActiveTranscriptDigest: digest('transcript'), hostCompactionEpoch: 'unknown', attestorId: 'ace-bifrost',
      providerManagedHistoryCapability: 'unknown', hostTranscriptAttested: false, compactionEnabled: false },
  };
};
const rpc = async (route, payload, expected = 200) => {
  const result = await fetch(endpoint + route, { method: 'POST', headers, body: JSON.stringify(payload), signal: AbortSignal.timeout(15000) });
  const outcome = await result.json();
  assert.equal(result.status, expected, JSON.stringify(outcome));
  return outcome;
};
const prepare = async (payload) => {
  const result = await rpc('/project', payload);
  assert.equal(result.kind, 'PREPARED', JSON.stringify(result));
  assert.equal(result.reasonCode, 'POLICY_ONLY_PREPARED');
  assert.equal(result.bodyBase64, payload.bodyBase64);
  assert.equal(result.baseBodySha256, payload.bodySha256);
  assert.equal(result.projectedBodySha256, payload.bodySha256);
  return result;
};
const attempt = (payload, prepared) => ({
  schemaVersion: payload.schemaVersion, requestId: payload.requestId, attemptGroupId: payload.attemptGroupId,
  agentSessionId: payload.agentSessionId, workspaceId: payload.workspaceId, dataClass: payload.dataClass,
  provider: payload.provider, model: payload.model, attemptId: id('bf-attempt-'), method: 'POST', destination,
  bodyBase64: prepared.bodyBase64, bodySha256: prepared.projectedBodySha256, preparedBodySha256: prepared.projectedBodySha256,
  projectionReceipt: prepared.projectionReceipt, deadlineEpochMs: payload.deadlineEpochMs,
});
const deny = async (payload, reasonCode) => {
  const result = await rpc('/authorize-attempt', payload);
  assert.equal(result.kind, 'BLOCK');
  assert.equal(result.reasonCode, reasonCode);
};
const nativeCall = (tool, args) => {
  const result = JSON.parse(execFileSync(nativeCommand, ['cli', '--quiet', tool], {
    cwd: workspace, env: nativeEnvironment, input: JSON.stringify(args), encoding: 'utf8', timeout: 60000,
  }));
  assert.ok(result && typeof result === 'object' && !result.error && result.isError !== true, tool);
  return result;
};
const nativeIndex = () => {
  const indexed = nativeCall('index_repository', { repo_path: workspace, mode: 'full', persistence: false });
  assert.equal(typeof indexed.project, 'string');
  return indexed.project;
};
const assertSymbol = (project, name, expected) => {
  const result = nativeCall('search_graph', { project, label: 'Function', name_pattern: '^' + name + '$', format: 'json' });
  assert.ok(Array.isArray(result.cols));
  const column = result.cols.indexOf('name');
  assert.ok(column >= 0);
  const rows = [...(result.rows ?? []), ...(result.groups ?? []).flatMap((group) => group.rows ?? [])];
  assert.equal(rows.some((row) => row[column] === name), expected, 'native symbol oracle: ' + name);
};
try {
  if (localChain) {
    await start(true);
    const { runLocalNativeChain } = await import('./g11-local-native-chain.mjs');
    console.log(JSON.stringify(await runLocalNativeChain({
      directory, endpoint, workspaceId, model, port, runtime,
      tracePath: join(directory, 'retired-trace.jsonl'), providerTracePath: join(directory, 'retired-provider.jsonl'),
      core: child, stopRealProviderProcess,
    })));
  } else {
    // All admission assertions use the actual compiled service and fresh receipts.
    await start(false);
    const rejected = await rpc('/project', request(workspaceId));
    assert.equal(rejected.kind, 'BLOCK'); assert.equal(rejected.reasonCode, 'NATIVE_SOURCE_ACCESS_UNVERIFIED');
    await stop();
    for (const name of ['subagent-one', 'subagent-two']) git('worktree', 'add', '--quiet', '--detach', join(workspace, '.worktrees', name), 'HEAD');
    await start(true, true);
    const rootRequest = request(workspaceId);
    await rpc('/project', { ...rootRequest, query: 'legacy', projectionMode: 'bifrost_hook' }, 400);
    const prepared = await prepare(rootRequest);
    const original = attempt(rootRequest, prepared);
    assert.equal((await rpc('/authorize-attempt', original)).kind, 'ALLOW');
    await deny(original, 'ATTEMPT_REPLAYED_OR_CAPACITY_EXHAUSTED');
    await deny({ ...attempt(rootRequest, prepared), ...bodyBinding({ model, store: false, input: 'changed bytes' }) }, 'NATIVE_ADMISSION_BODY_CHANGED');
    await deny({ ...attempt(rootRequest, prepared), projectionReceipt: prepared.projectionReceipt + 'x' }, 'PROJECTION_RECEIPT_INVALID');
    const childIds = ['subagent-one', 'subagent-two'].map((name) => 'hermes-worktree:.worktrees/' + name);
    const childRequests = childIds.map((target) => request(target));
    const childPrepared = await Promise.all(childRequests.map(prepare));
    await deny({ ...attempt(childRequests[0], childPrepared[0]), workspaceId: childIds[1] }, 'PROJECTION_RECEIPT_INVALID');
    git('worktree', 'remove', '--force', join(workspace, '.worktrees/subagent-one'));
    assert.equal((await rpc('/project', request(childIds[0]))).kind, 'BLOCK');
    await prepare(request(childIds[1]));
    await stop(); await start(true, true);
    await deny(attempt(rootRequest, prepared), 'PROJECTION_RECEIPT_INVALID');
    await prepare(request(workspaceId));
    assert.equal(existsSync(marker), false, 'Gateway must not invoke CBM');
    console.log(JSON.stringify({ status: 'native-admission-pass', sourceCommit: runtime.sourceCommit,
      workspaceAuthorization: 'trusted_workspace', providerWireCertified: false }));
    // Native search lifecycle is an independent diagnostic, not Gateway retrieval.
    assert.equal(await ownedDaemon(), undefined);
    ownsDaemonFixture = true;
    await daemonControl('start');
    assert.ok(await ownedDaemon());
    git('worktree', 'remove', '--force', join(workspace, '.worktrees/subagent-two'));
    let project = nativeIndex();
    assertSymbol(project, 'retryAfterTransientFailure', true);
    await writeFile(codePath, 'export function changedNativeFixture() { return 2; }\n');
    project = nativeIndex();
    assertSymbol(project, 'changedNativeFixture', true);
    assertSymbol(project, 'retryAfterTransientFailure', false);
    await rename(codePath, join(workspace, 'renamed.ts'));
    project = nativeIndex();
    const outline = nativeCall('get_file_outline', { project, file_path: 'renamed.ts', format: 'json' });
    assert.equal(outline.file_path, 'renamed.ts');
    assert.ok(Array.isArray(outline.rows) && outline.rows.length > 0);
    // Keep an unrelated symbol so the empty-source case does not depend on
    // upstream empty-repository index semantics.
    await writeFile(join(workspace, 'remaining.ts'), 'export function remainingNativeFixture() { return 3; }\n');
    await rm(join(workspace, 'renamed.ts'));
    project = nativeIndex();
    assertSymbol(project, 'changedNativeFixture', false);
    assertSymbol(project, 'remainingNativeFixture', true);
    assert.equal(existsSync(marker), false);
    console.log(JSON.stringify({ status: 'native-lifecycle-pass', edits: ['modify', 'rename', 'delete'],
      providerWireCertified: false, agentLoopCertified: false }));
  }
} finally {
  await stop();
  if (ownsDaemonFixture) {
    const owned = await ownedDaemon();
    if (owned && !owned.muted) await daemonControl('stop');
    await waitForDaemonExit(owned);
  }
  await rm(directory, { recursive: true, force: true });
}
