import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import test from 'node:test';
import { delimiter, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import {
  classifyFeedbackVerifierHttpStatus,
  hermesCodexAuthenticationRoute,
  inspectFeedbackVerifierConfiguration,
  verifierDeclarationMatches,
  isApprovedVerifierTransport,
  inspectFeedbackVerifierModelsResponse,
  inspectHermesAuthJson,
  validateNativeTaskProjectionReceipt,
} from '../src/domain/feedback-preflight.js';
import * as feedbackPreflight from '../src/domain/feedback-preflight.js';
import {
  feedbackHermesAgentImportPath,
  feedbackHermesVersion,
  type FeedbackReasoningEffort,
  validateFeedbackHarborJob,
  validateMatchingFeedbackHarborJobs,
} from '../src/domain/feedback-harbor-config.js';
import { validateFeedbackExperimentManifest } from '../src/domain/feedback-loop-experiment.js';
import { runtimeRelevantPath, sourceManifestBytes } from '../src/domain/runtime-provenance.js';
import { readTaskTomlNoFollow } from '../scripts/feedback-task-source.js';

const validAuth = JSON.stringify({
  providers: {
    'openai-codex': {
      auth_mode: 'chatgpt',
      tokens: {
        access_token: 'oauth-access-token',
        refresh_token: 'oauth-refresh-token',
      },
      last_refresh: '2026-10-22T16:00:00Z',
    },
  },
});

test('task.toml reader rejects a symlink without opening its target', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'ace-task-toml-nofollow-'));
  try {
    const outside = join(temporary, 'outside.toml');
    const leaf = join(temporary, 'task.toml');
    await writeFile(outside, '[verifier.env]\n');
    await symlink(outside, leaf);
    await assert.rejects(readTaskTomlNoFollow(leaf), (error: unknown) =>
      typeof error === 'object' && error !== null && 'code' in error && error.code === 'ELOOP');
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test('Hermes ChatGPT/Codex OAuth is ready without a manually supplied API key', () => {
  const observed = inspectHermesAuthJson('/home/test/.hermes/auth.json', validAuth);
  assert.equal(observed.status, 'ready');
  assert.equal(observed.authenticationRoute, hermesCodexAuthenticationRoute);
  assert.equal(observed.identity, '/home/test/.hermes/auth.json');
  assert.doesNotMatch(JSON.stringify(observed), /oauth-access-token|oauth-refresh-token|oauth-id-token/u);
});

test('current Hermes credential_pool OAuth schema is accepted without exposing tokens', () => {
  const observed = inspectHermesAuthJson('/home/test/.hermes/auth.json', JSON.stringify({
    active_provider: 'openai-codex',
    credential_pool: {
      'openai-codex': [{
        auth_type: 'oauth',
        access_token: 'oauth-access-token',
        refresh_token: 'oauth-refresh-token',
        last_refresh: '2026-10-23T16:18:50.493094Z',
      }],
    },
  }));
  assert.equal(observed.status, 'ready');
  assert.doesNotMatch(JSON.stringify(observed), /oauth-access-token|oauth-refresh-token/u);
});

test('Hermes Codex-OAuth preflight rejects missing or malformed OAuth state', () => {
  assert.equal(inspectHermesAuthJson('/tmp/auth.json', '').status, 'not_ready');
  assert.equal(inspectHermesAuthJson('/tmp/auth.json', '{}').status, 'not_ready');
  assert.equal(inspectHermesAuthJson('/tmp/auth.json', JSON.stringify({
    providers: { 'openai-codex': { auth_mode: 'chatgpt', tokens: { access_token: 'access-only' }, last_refresh: '2026-10-22T16:00:00Z' } },
  })).status, 'not_ready');
  assert.equal(inspectHermesAuthJson('/tmp/auth.json', JSON.stringify({
    providers: { 'openai-codex': { auth_mode: 'api_key', tokens: { access_token: 'access', refresh_token: 'refresh' }, last_refresh: '2026-10-22T16:00:00Z' } },
  })).status, 'not_ready');
  assert.equal(inspectHermesAuthJson('/tmp/auth.json', JSON.stringify({
    providers: { 'openai-codex': { auth_mode: 'chatgpt', tokens: { access_token: 'access', refresh_token: 'refresh' }, last_refresh: 'not-a-date' } },
  })).status, 'not_ready');
});

test('Hermes readiness requires one complete session without mixing credential records', () => {
  const lastRefresh = '2026-10-23T16:18:50Z';
  const access = { auth_type: 'oauth', access_token: 'test-access', last_refresh: lastRefresh };
  const refresh = { auth_type: 'oauth', refresh_token: 'test-refresh', last_refresh: lastRefresh };
  const inspect = (entries: readonly object[], legacy?: object) => inspectHermesAuthJson('/tmp/auth.json', JSON.stringify({
    credential_pool: { 'openai-codex': entries },
    providers: { 'openai-codex': legacy },
  }));
  assert.equal(inspect([access, refresh]).status, 'not_ready');
  assert.equal(inspect([access], { auth_mode: 'chatgpt', tokens: { refresh_token: 'test-refresh' }, last_refresh: lastRefresh }).status, 'not_ready');
  assert.equal(inspect([{}, { ...access, refresh_token: 'test-refresh' }]).status, 'ready');
  assert.equal(inspect([{ ...access, auth_type: 'api_key', refresh_token: 'test-refresh' }]).status, 'not_ready');
});

test('task verifier preflight never exposes credentials and classifies invalid configuration', () => {
  const missing = inspectFeedbackVerifierConfiguration({ apiKey: '', baseUrl: 'https://api.openai.com/v1', model: 'model' });
  assert.equal(missing.status, 'missing_configuration');
  const invalid = inspectFeedbackVerifierConfiguration({ apiKey: '${OPENAI_API_KEY}', baseUrl: 'not-a-url', model: 'model' });
  assert.equal(invalid.status, 'invalid_configuration');
  assert.doesNotMatch(JSON.stringify(invalid), /OPENAI_API_KEY/u);
});

test('verifier readiness rejects model-list success without the requested model', () => {
  const identity = 'https://api.openai.com/v1#model=eval-model';
  assert.equal(inspectFeedbackVerifierModelsResponse({
    data: [{ id: 'eval-model' }, { id: 'another-model' }],
  }, 'eval-model', identity).status, 'ready');
  for (const body of [
    { data: [{ id: 'another-model' }] },
    { data: [] },
    { data: [{ invalid: 'missing id' }] },
    { error: { message: 'not available' } },
    null,
  ]) {
    assert.notEqual(inspectFeedbackVerifierModelsResponse(body, 'eval-model', identity).status, 'ready');
  }
  const queryUrl = inspectFeedbackVerifierConfiguration({
    apiKey: 'x', baseUrl: 'https://example.invalid/v1?mode=1', model: 'm',
  });
  assert.equal(queryUrl.status, 'invalid_configuration');
  const userInfoUrl = new URL('https://example.invalid/v1');
  userInfoUrl.username = 'u';
  userInfoUrl.password = 'p';
  assert.equal(inspectFeedbackVerifierConfiguration({
    apiKey: 'x', baseUrl: userInfoUrl.toString(), model: 'm',
  }).status, 'invalid_configuration');
});

test('task declarations cannot choose a different verifier endpoint or environment secret', () => {
  const approved = 'https://verifier.example/v1';
  const environment = { EVAL_BASE_URL: approved, EVAL_API_KEY: 'approved-value', OTHER_SECRET: 'other-value' };
  assert.equal(verifierDeclarationMatches(undefined, approved, ['EVAL_BASE_URL'], environment), true);
  assert.equal(verifierDeclarationMatches(approved, approved, ['EVAL_BASE_URL'], environment), true);
  assert.equal(verifierDeclarationMatches('${EVAL_BASE_URL}', approved, ['EVAL_BASE_URL'], environment), true);
  assert.equal(verifierDeclarationMatches('https://other.example/v1', approved, ['EVAL_BASE_URL'], environment), false);
  assert.equal(verifierDeclarationMatches('${OTHER_SECRET}', 'other-value', ['EVAL_API_KEY'], environment), false);
  assert.equal(verifierDeclarationMatches('${EVAL_API_KEY:-other-value}', 'other-value', ['EVAL_API_KEY'], environment), false);
  assert.equal(verifierDeclarationMatches('literal-from-task', undefined, ['EVAL_API_KEY'], environment), false);
  assert.equal(verifierDeclarationMatches('${EVAL_API_KEY}', 'approved-value', ['EVAL_API_KEY'], environment), true);
});

test('authenticated verifier transport allows TLS and numeric loopback only', () => {
  for (const url of ['https://verifier.example/v1', 'http://127.0.0.1:8080/v1', 'http://[::1]:8080/v1']) {
    assert.equal(isApprovedVerifierTransport(url), true);
  }
  for (const url of ['http://verifier.example/v1', 'https://user:pass@verifier.example/v1', 'https://verifier.example/v1?secret=x', 'https://verifier.example/v1#fragment', 'file:///tmp/x']) {
    assert.equal(isApprovedVerifierTransport(url), false);
  }
});

test('task verifier HTTP probe rejects authentication without treating it as a successful result', () => {
  const identity = 'https://api.openai.com/v1#model=eval-model';
  assert.equal(classifyFeedbackVerifierHttpStatus(401, identity).status, 'authentication_rejected');
  assert.equal(classifyFeedbackVerifierHttpStatus(503, identity).status, 'unavailable');
  assert.equal(classifyFeedbackVerifierHttpStatus(200, identity).status, 'ready');
});
test('retired Stage0 tool runner is not a Gateway delivery path', async () => {
  const runtime = await readFile('src/bin/ace-runtime.ts', 'utf8');
  const pkg = JSON.parse(await readFile('package.json', 'utf8')) as { scripts: Record<string, string> };
  assert.match(runtime, /Direct agent context bridge mode is retired/u);
  assert.equal(pkg.scripts['test:feedback-stage0'], undefined);
  assert.equal(pkg.scripts['test:real-provider'], undefined);
  assert.equal(pkg.scripts['test:real-projection'], 'npm run build && node scripts/real-projection-e2e.mjs');
});

test('exact-current preflight binds experiment identity to checkout, jobs, Harbor and auth route', () => {
  const module = feedbackPreflight as unknown as {
    readonly validateFeedbackPreflightBinding?: (input: {
      readonly currentSourceCommit: string;
      readonly actualHarborVersion: string;
      readonly expectedAuthenticationRoute: string;
      readonly jobAgent: 'hermes';
      readonly jobAgentVersion: string;
      readonly jobModel: string;
      readonly jobReasoningEffort: FeedbackReasoningEffort;
      readonly actualBifrostEndpointSha256?: string;
      readonly jobBifrostEndpointSha256?: string;
      readonly experiment: {
        readonly sourceCommit: string;
        readonly agent: 'hermes';
        readonly agentVersion: string;
        readonly model: string;
        readonly reasoningEffort: FeedbackReasoningEffort;
        readonly harborVersion: string;
        readonly authenticationRoute: string;
        readonly bifrostEndpointSha256?: string;
      };
    }) => readonly string[];
  };
  assert.equal(typeof module.validateFeedbackPreflightBinding, 'function');
  if (module.validateFeedbackPreflightBinding === undefined) return;
  const base = {
    currentSourceCommit: 'a'.repeat(40),
    actualHarborVersion: 'harbor 0.24.0',
    expectedAuthenticationRoute: hermesCodexAuthenticationRoute,
    jobAgent: 'hermes' as const,
    jobAgentVersion: 'v0.22.3',
    jobModel: 'openai-codex/gpt-6-luna',
    jobReasoningEffort: 'xhigh' as const,
    actualBifrostEndpointSha256: '9'.repeat(64),
    jobBifrostEndpointSha256: '9'.repeat(64),
    experiment: {
      sourceCommit: 'a'.repeat(40),
      agent: 'hermes' as const,
      agentVersion: 'v0.22.3',
      model: 'openai-codex/gpt-6-luna',
      reasoningEffort: 'xhigh' as const,
      harborVersion: 'harbor 0.24.0',
      authenticationRoute: hermesCodexAuthenticationRoute,
      bifrostEndpointSha256: '9'.repeat(64),
    },
  };
  assert.deepEqual(module.validateFeedbackPreflightBinding(base), []);
  assert.deepEqual(module.validateFeedbackPreflightBinding({
    ...base,
    experiment: { ...base.experiment, sourceCommit: 'b'.repeat(40) },
  }), ['sourceCommit']);
  assert.deepEqual(module.validateFeedbackPreflightBinding({
    ...base,
    experiment: { ...base.experiment, agentVersion: 'v0.0.0' },
  }), ['agentVersion']);
  assert.deepEqual(module.validateFeedbackPreflightBinding({
    ...base,
    experiment: { ...base.experiment, model: 'openai-codex/different-model' },
  }), ['model']);
  assert.deepEqual(module.validateFeedbackPreflightBinding({
    ...base,
    experiment: { ...base.experiment, reasoningEffort: 'medium' },
  }), ['reasoningEffort']);
  assert.deepEqual(module.validateFeedbackPreflightBinding({
    ...base,
    experiment: { ...base.experiment, harborVersion: 'harbor 0.23.0' },
  }), ['harborVersion']);
  assert.deepEqual(module.validateFeedbackPreflightBinding({
    ...base,
    experiment: { ...base.experiment, authenticationRoute: 'different-route' },
  }), ['authenticationRoute']);
  assert.deepEqual(module.validateFeedbackPreflightBinding({
    ...base,
    actualBifrostEndpointSha256: '8'.repeat(64),
  }), ['bifrostEndpointSha256']);
});

test('Hermes feedback jobs and manifests preserve exact gpt-6-luna model and xhigh effort', () => {
  const job = (aceContextEnabled: boolean, cbmNativeEnabled?: boolean, imagePullPolicy: 'Never' | 'IfNotPresent' = 'Never') => ({
    tasks: [{ path: '/frozen/xhigh-task' }],
    agents: [{
      import_path: feedbackHermesAgentImportPath,
      model_name: 'openai-codex/gpt-6-luna',
      kwargs: {
        version: feedbackHermesVersion,
        reasoning_effort: 'xhigh',
        bifrost_endpoint_sha256: '9'.repeat(64),
        ace_context_enabled: aceContextEnabled,
        ...(aceContextEnabled ? {
          ace_context_bridge_sha256: 'a'.repeat(64),
          context_plugin_sha256: 'b'.repeat(64),
        } : {}),
        ...(cbmNativeEnabled === undefined ? {} : {
          cbm_native: cbmNativeEnabled ? {
            enabled: true,
            version: '0.12.1',
            binary_sha256: 'f'.repeat(64),
            project_name: 'workspace-trpc',
            workspace_root: '/workspace/trpc',
            source_commit: 'a'.repeat(40),
            representative_symbol: 'initTRPC',
          } : { enabled: false },
        }),
      },
    }],
    skip_credential_checks: true,
    n_concurrent_trials: 1,
    n_attempts: 1,
    environment: {
      type: 'kubernetes',
      force_build: false,
      delete: true,
      kwargs: {
        namespace: 'ace-harbor-cbm-test',
        image_mode: 'prebuilt',
        image_builder: 'none',
        image_pull_policy: imagePullPolicy,
        compose_strategy: 'pods',
        service_account: 'ace-harbor-task',
        automount_service_account_token: false,
      },
    },
  });
  const native = validateFeedbackHarborJob(job(false, false));
  const pair = validateMatchingFeedbackHarborJobs(job(false, false), job(false, true));
  assert.equal(native._tag, 'Ok');
  if (native._tag === 'Ok') {
    assert.equal(native.value.model, 'openai-codex/gpt-6-luna');
    assert.equal(native.value.reasoningEffort, 'xhigh');
  }
  assert.equal(pair._tag, 'Ok');
  const gitOps = validateMatchingFeedbackHarborJobs(
    job(false, false, 'IfNotPresent'),
    job(false, true, 'IfNotPresent'),
  );
  assert.equal(gitOps._tag, 'Ok');
  if (gitOps._tag === 'Ok') assert.equal(gitOps.value.taskRuntime.imagePullPolicy, 'IfNotPresent');
  assert.equal(validateFeedbackHarborJob(job(true))._tag, 'Err');

  const manifest = validateFeedbackExperimentManifest({
    schemaVersion: 1,
    runId: 'xhigh-smoke',
    sourceCommit: 'c'.repeat(40),
    taskManifestSha256: 'd'.repeat(64),
    agent: 'hermes',
    agentVersion: feedbackHermesVersion,
    model: 'openai-codex/gpt-6-luna',
    reasoningEffort: 'xhigh',
    harborVersion: 'harbor 0.24.0',
    taskImages: [{ reference: 'registry.example/task:1', digest: `sha256:${'e'.repeat(64)}` }],
    agentAdapterSha256: 'f'.repeat(64),
    aceContextBridgeSha256: 'a'.repeat(64),
    contextPluginSha256: 'b'.repeat(64),
    seed: 'unknown',
    mode: 'cold',
    nConcurrentTrials: 1,
    nAttempts: 1,
    authenticationRoute: hermesCodexAuthenticationRoute,
  });
  assert.equal(manifest._tag, 'Ok');
  if (manifest._tag === 'Ok') {
    assert.equal(manifest.value.model, 'openai-codex/gpt-6-luna');
    assert.equal(manifest.value.reasoningEffort, 'xhigh');
  }
});

test('unsupported feedback reasoning effort is blocked instead of normalized', () => {
  const job = {
    tasks: [{ path: '/frozen/unsupported-effort-task' }],
    agents: [{
      import_path: feedbackHermesAgentImportPath,
      model_name: 'openai-codex/gpt-6-luna',
      kwargs: {
        version: feedbackHermesVersion,
        reasoning_effort: 'ultra',
        ace_context_enabled: false,
      },
    }],
    skip_credential_checks: true,
    n_concurrent_trials: 1,
    n_attempts: 1,
  };
  const invalidJob = validateFeedbackHarborJob(job);
  assert.equal(invalidJob._tag, 'Err');
  if (invalidJob._tag === 'Err') assert.equal(invalidJob.error.code, 'INVALID_BENCHMARK');

  const invalidManifest = validateFeedbackExperimentManifest({
    schemaVersion: 1,
    runId: 'unsupported-effort',
    sourceCommit: 'c'.repeat(40),
    taskManifestSha256: 'd'.repeat(64),
    agent: 'hermes',
    agentVersion: feedbackHermesVersion,
    model: 'openai-codex/gpt-6-luna',
    reasoningEffort: 'ultra',
    harborVersion: 'harbor 0.24.0',
    taskImages: [{ reference: 'registry.example/task:1', digest: `sha256:${'e'.repeat(64)}` }],
    agentAdapterSha256: 'f'.repeat(64),
    aceContextBridgeSha256: 'a'.repeat(64),
    contextPluginSha256: 'b'.repeat(64),
    seed: 'unknown',
    mode: 'cold',
    nConcurrentTrials: 1,
    nAttempts: 1,
    authenticationRoute: hermesCodexAuthenticationRoute,
  });
  assert.equal(invalidManifest._tag, 'Err');
  if (invalidManifest._tag === 'Err') assert.equal(invalidManifest.error.code, 'INVALID_BENCHMARK');
});

test('explicit image digest cannot contradict experiment task-image provenance', () => {
  const module = feedbackPreflight as unknown as {
    readonly validateFeedbackImageOverride?: (
      requested: string | undefined,
      experimentImageDigest: string | undefined,
      taskImages: readonly { readonly reference: string; readonly digest: string }[],
    ) => readonly string[];
  };
  assert.equal(typeof module.validateFeedbackImageOverride, 'function');
  if (module.validateFeedbackImageOverride === undefined) return;
  const digestA = `sha256:${'a'.repeat(64)}`;
  const digestB = `sha256:${'b'.repeat(64)}`;
  assert.deepEqual(module.validateFeedbackImageOverride(undefined, digestA, [{ reference: 'task:1', digest: digestA }]), []);
  assert.deepEqual(module.validateFeedbackImageOverride(digestA, digestA, [{ reference: 'task:1', digest: digestA }]), []);
  assert.deepEqual(module.validateFeedbackImageOverride(digestB, digestA, [{ reference: 'task:1', digest: digestA }]), ['imageDigest']);
  assert.deepEqual(module.validateFeedbackImageOverride(digestA, undefined, [
    { reference: 'task:1', digest: digestA },
    { reference: 'task:2', digest: digestB },
  ]), ['imageDigest']);
});


test('OAuth preflight inspects the dedicated Hermes auth store, not Codex CLI state', async () => {
  const preflight = await readFile('scripts/feedback-loop-preflight.ts', 'utf8');
  assert.doesNotMatch(preflight, /CODEX_HOME|\.codex.*auth\.json/u);
  assert.match(preflight, /HERMES_AUTH_JSON_PATH/u);
  assert.match(preflight, /HERMES_HOME/u);
  assert.match(preflight, /\.hermes/u);
});


test('Hermes paired arms preserve native context defaults unless explicitly configured', async () => {
  const adapter = await readFile('scripts/harbor_hermes_codex_oauth.py', 'utf8');
  const beforeBranch = adapter.split('if ace_context_enabled:')[0];
  assert.match(beforeBranch, /if context_length is not None:\s+model_config\["context_length"\]\s*=\s*context_length/u);
  assert.match(beforeBranch, /if compression_threshold_tokens is not None:/u);
  assert.match(beforeBranch, /model_config\["provider"\]\s*=\s*"openai-codex"/u);
  assert.match(beforeBranch, /model_config\["base_url"\]\s*=\s*gateway_endpoint/u);
  assert.match(beforeBranch, /config\["model"\]\s*=\s*model_config/u);
});

test('task image receipt binds actual multiline smoke output to source, bundle and image', () => {
  const expected = { sourceCommit: 'a'.repeat(40), bundleSha256: 'b'.repeat(64),
    reference: 'task:1', digest: 'sha256:' + 'c'.repeat(64) };
  const receipt = { schemaVersion: 1, status: 'READY', gatewayHttpLiveness: true, nativeProjection: true,
    providerWireCertified: false, runtimeId: 'ace-harbor-runtime-v1', sourceCommit: expected.sourceCommit,
    bundleSha256: expected.bundleSha256, imageReference: expected.reference, imageDigest: expected.digest };
  const output = (value: unknown) => 'fixture log\r\n' + JSON.stringify(value) + '\n';
  assert.equal(validateNativeTaskProjectionReceipt(output(receipt), expected), true);
  for (const change of [
    { sourceCommit: 'd'.repeat(40) }, { bundleSha256: 'd'.repeat(64) },
    { imageDigest: 'sha256:' + 'd'.repeat(64) }, { imageReference: 'task:2' },
    { providerWireCertified: true }, { nativeProjection: false }, { status: 'BLOCKED' },
  ]) {
    assert.equal(validateNativeTaskProjectionReceipt(output({ ...receipt, ...change }), expected), false);
  }
  assert.equal(validateNativeTaskProjectionReceipt('not JSON', expected), false);
});

test('local loop gates only its own runtime while paired Harbor gates frozen benchmark inputs', () => {
  const local = feedbackPreflight.feedbackPreflightRequiredChecks('local-agent-loop');
  assert.deepEqual(local, [
    'sourceCheckout', 'runtimeProvenance', 'node', 'npm', 'hermesCodexAuth', 'bifrostEndpoint', 'k3sGateway', 'bifrostHealth',
  ]);
  const paired = feedbackPreflight.feedbackPreflightRequiredChecks('paired-harbor-benchmark');
  assert.ok(paired.includes('harborJobs'));
  assert.ok(paired.includes('cbmNativeRuntime'));
  assert.ok(paired.includes('harborDatasetPinned'));
  assert.ok(paired.includes('experimentBinding'));
  assert.ok(paired.includes('taskVerifier'));
  assert.ok(paired.includes('k3sGateway'));
  assert.equal(paired.includes('docker'), false);
  assert.equal(paired.includes('harbor'), false);
  assert.equal(paired.includes('astGrep'), false);
  assert.equal(paired.includes('typescriptLanguageServer'), false);
  assert.equal(paired.includes('aceRuntimeBundle'), false);
  assert.equal(paired.includes('nativeTaskProjection'), false);
  assert.equal(paired.includes('agentRuntimeDigest'), false);
  assert.equal(paired.includes('taskRuntimeProbe'), false);

  const checks = Object.fromEntries(local.map((name) => [name, { status: 'ready' as const }])) as
    Record<string, { readonly status: 'ready' | 'not_ready' | 'unknown' | 'not_required' }>;
  checks.harbor = { status: 'not_ready' };
  checks.docker = { status: 'not_ready' };
  assert.deepEqual(feedbackPreflight.feedbackPreflightBlockedChecks('local-agent-loop', checks), []);
  checks.bifrostEndpoint = { status: 'not_ready' };
  assert.deepEqual(feedbackPreflight.feedbackPreflightBlockedChecks('local-agent-loop', checks), ['bifrostEndpoint']);
  checks.bifrostEndpoint = { status: 'ready' };
  checks.bifrostHealth = { status: 'not_required' };
  assert.deepEqual(feedbackPreflight.feedbackPreflightBlockedChecks('local-agent-loop', checks), ['bifrostHealth']);
});

test('paired CBM preflight fails closed for a supplied invalid treatment manifest', () => {
  const required = feedbackPreflight.feedbackPreflightRequiredChecks('paired-harbor-benchmark');
  const checks = Object.fromEntries(required.map((name) => [name, { status: 'ready' as const }])) as
    Record<string, { readonly status: 'ready' | 'not_ready' | 'unknown' | 'not_required' }>;

  // No --cbm-treatment-manifest argument: optional, not silently "ready".
  checks.harborTreatmentDeclaration = { status: 'not_required' };
  assert.deepEqual(feedbackPreflight.feedbackPreflightBlockedChecks('paired-harbor-benchmark', checks), []);

  // Declared baseline/original-native-CBM evidence is malformed or conflicts
  // with the exact frozen jobs. No other check may hide that failure.
  for (const status of ['not_ready', 'unknown'] as const) {
    checks.harborTreatmentDeclaration = { status };
    assert.deepEqual(feedbackPreflight.feedbackPreflightBlockedChecks('paired-harbor-benchmark', checks),
      ['harborTreatmentDeclaration']);
  }
  delete checks.harborTreatmentDeclaration;
  assert.deepEqual(feedbackPreflight.feedbackPreflightBlockedChecks('paired-harbor-benchmark', checks),
    ['harborTreatmentDeclaration']);
  checks.harborTreatmentDeclaration = { status: 'ready' };
  assert.deepEqual(feedbackPreflight.feedbackPreflightBlockedChecks('paired-harbor-benchmark', checks), []);
  assert.deepEqual(feedbackPreflight.feedbackPreflightBlockedChecks('local-agent-loop', checks), ['bifrostHealth']);
});

test('local and paired preflights use k3s readiness without host Harbor or Docker', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'ace-feedback-preflight-'));
  try {
    const bin = join(temporary, 'bin');
    const kubeconfig = join(temporary, 'kubeconfig');
    const callLog = join(temporary, 'host-tool-calls.log');
    await mkdir(bin);
    await writeFile(kubeconfig, 'test-only placeholder\n');
    for (const name of ['harbor', 'docker']) {
      const shim = join(bin, name);
      await writeFile(shim, '#!/bin/sh\nprintf "%s\\n" "$0" >> "$PREFLIGHT_CALL_LOG"\nexit 0\n');
      await chmod(shim, 0o755);
    }
    const kubectl = join(bin, 'kubectl');
    await writeFile(kubectl, '#!/bin/sh\nprintf "%s" \'{"status":{"phase":"Running","containerStatuses":[{"name":"bifrost","ready":true},{"name":"ace-context","ready":true}]}}\'\n');
    await chmod(kubectl, 0o755);

    const invoke = (scope: 'local-agent-loop' | 'paired-harbor-benchmark', output: string,
      extra: readonly string[] = []) => spawnSync(process.execPath, [
      '--import', 'tsx', resolve('scripts/feedback-loop-preflight.ts'),
      ...(scope === 'paired-harbor-benchmark' ? ['--paired-harbor'] : []), '--output', output, ...extra,
    ], {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: [bin, dirname(process.execPath), process.env.PATH ?? '/usr/bin:/bin'].join(delimiter),
        PREFLIGHT_CALL_LOG: callLog,
        ACE_LOCAL_KUBECONFIG: kubeconfig,
        ACE_AGENT_GATEWAY_BASE_URL: 'http://127.0.0.1:8080/chatgpt_passthrough/backend-api/codex',
        HERMES_CODEX_BASE_URL: 'http://127.0.0.1:8080/chatgpt_passthrough/backend-api/codex',
        HERMES_HOME: temporary,
        HERMES_AUTH_JSON_PATH: join(temporary, 'auth.json'),
        HOME: temporary,
      },
    });
    const readResult = async (result: ReturnType<typeof invoke>, output: string) => {
      assert.equal(result.status, 2, result.stderr);
      return {
        manifest: JSON.parse(await readFile(join(output, 'manifest.json'), 'utf8')) as {
          readonly scope: string;
          readonly status: string;
          readonly checks: Readonly<Record<string, { readonly status: string }>>;
        },
        summary: JSON.parse(result.stdout.trim().split(/\\r?\\n/u).at(-1) ?? '{}') as {
          readonly blocked: readonly string[];
        },
      };
    };

    const localOutput = join(temporary, 'local-output');
    const local = await readResult(invoke('local-agent-loop', localOutput), localOutput);
    assert.equal(local.manifest.scope, 'local-agent-loop');
    assert.equal(local.manifest.checks.k3sGateway?.status, 'ready');
    assert.equal(local.manifest.checks.bifrostEndpoint?.status, 'not_ready');
    assert.equal(local.manifest.checks.bifrostHealth?.status, 'not_required');
    assert.equal(local.summary.blocked.includes('harbor'), false);
    assert.equal(local.summary.blocked.includes('docker'), false);
    assert.equal(local.summary.blocked.includes('harborJobs'), false);
    assert.equal(local.summary.blocked.includes('harborDatasetPinned'), false);
    assert.equal(local.summary.blocked.includes('taskVerifier'), false);
    assert.equal(local.summary.blocked.includes('taskRuntimeProbe'), false);

    const pairedOutput = join(temporary, 'paired-output');
    const paired = await readResult(invoke('paired-harbor-benchmark', pairedOutput), pairedOutput);
    assert.equal(paired.manifest.scope, 'paired-harbor-benchmark');
    assert.ok(paired.summary.blocked.includes('harborJobs'));
    assert.ok(paired.summary.blocked.includes('harborDatasetPinned'));
    assert.ok(paired.summary.blocked.includes('experimentBinding'));
    assert.equal(paired.summary.blocked.includes('harbor'), false);
    assert.equal(paired.summary.blocked.includes('docker'), false);
    assert.equal(paired.summary.blocked.includes('astGrep'), false);
    assert.equal(paired.summary.blocked.includes('typescriptLanguageServer'), false);
    assert.equal(paired.summary.blocked.includes('aceRuntimeBundle'), false);
    assert.equal(paired.manifest.checks.aceRuntimeBundle, undefined);
    assert.equal(paired.summary.blocked.includes('nativeTaskProjection'), false);
    assert.equal(paired.summary.blocked.includes('agentRuntimeDigest'), false);
    assert.equal(paired.summary.blocked.includes('taskRuntimeProbe'), false);

    const malformedJob = join(temporary, 'malformed.json');
    await writeFile(malformedJob, '{ invalid json');
    const invalidOutput = join(temporary, 'invalid-job-output');
    const invalid = await readResult(invoke('paired-harbor-benchmark', invalidOutput,
      ['--native-job', malformedJob, '--cbm-job', malformedJob]), invalidOutput);
    assert.equal(invalid.manifest.status, 'BLOCKED');
    assert.equal(invalid.manifest.checks.harborJobs?.status, 'not_ready');
    assert.equal(invalid.manifest.checks.taskVerifier?.status, 'not_ready');
    assert.ok(invalid.summary.blocked.includes('taskVerifier'));

    const sourceCommitResult = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' });
    assert.equal(sourceCommitResult.status, 0, sourceCommitResult.stderr);
    const currentSourceCommit = sourceCommitResult.stdout.trim();
    const runnerInputs = JSON.parse(await readFile('infra/k8s/harbor-sandbox/runner-image-inputs.json', 'utf8')) as {
      readonly harborRevision: string;
    };
    const endpointIdentity = 'd'.repeat(64);
    const baselineAgent = {
      import_path: feedbackHermesAgentImportPath,
      model_name: 'openai-codex/gpt-6-luna',
      kwargs: {
        version: feedbackHermesVersion,
        reasoning_effort: 'xhigh',
        bifrost_endpoint_sha256: endpointIdentity,
        ace_context_enabled: false,
        cbm_native: { enabled: false },
      },
    };
    const baselineJob = {
      tasks: [{ path: '/frozen/trpc-d1' }],
      agents: [baselineAgent],
      skip_credential_checks: true,
      n_concurrent_trials: 1,
      n_attempts: 1,
      environment: {
        type: 'kubernetes',
        force_build: false,
        delete: true,
        kwargs: {
          namespace: 'ace-harbor-cbm-test',
          image_mode: 'prebuilt',
          image_builder: 'none',
          image_pull_policy: 'Never',
          compose_strategy: 'pods',
          service_account: 'ace-harbor-task',
          automount_service_account_token: false,
        },
      },
    };
    const treatmentJob = {
      ...baselineJob,
      agents: [{
        ...baselineAgent,
        kwargs: {
          ...baselineAgent.kwargs,
          cbm_native: {
            enabled: true,
            version: '0.12.1',
            binary_sha256: '77745491f0a9c346d6da23eed4d92b5feaa31a27a883c9faa4fa9f47c8183705',
            project_name: 'workspace-trpc',
            workspace_root: '/workspace/trpc',
            source_commit: 'a'.repeat(40),
            representative_symbol: 'initTRPC',
          },
        },
      }],
    };
    const baselineJobPath = join(temporary, 'matched-baseline.json');
    const cbmJobPath = join(temporary, 'matched-cbm.json');
    const runnerManifestPath = join(temporary, 'runner-manifest.json');
    await writeFile(baselineJobPath, JSON.stringify(baselineJob));
    await writeFile(cbmJobPath, JSON.stringify(treatmentJob));
    const fileSha256 = async (path: string) => createHash('sha256').update(await readFile(path)).digest('hex');
    await writeFile(runnerManifestPath, JSON.stringify({
      schemaVersion: 1,
      aceSourceCommit: currentSourceCommit,
      harborRevision: runnerInputs.harborRevision,
      codebaseMemoryVersion: '0.12.1',
      nativeBinarySha256: '77745491f0a9c346d6da23eed4d92b5feaa31a27a883c9faa4fa9f47c8183705',
      agentAdapterSha256: await fileSha256('scripts/harbor_hermes_codex_oauth.py'),
      activationHelperSha256: await fileSha256('scripts/activate_harbor_native_cbm.py'),
      nativeBootstrapSha256: await fileSha256('integrations/hermes/ace-workspace-routing/native_bootstrap.py'),
      manifestDigest: `sha256:${'b'.repeat(64)}`,
    }));
    const taskManifestPath = join(temporary, 'cbm-task-manifest.json');
    await writeFile(taskManifestPath, JSON.stringify({
      schemaVersion: 1,
      selection: 'smoke',
      dataset: { id: 'upstream/codebase-memory-typescript', revision: 'a'.repeat(40), rawSha256: 'd'.repeat(64) },
      tasks: [{
        id: 'D1',
        sourceRevision: 'a'.repeat(40),
        sourceDigest: 'b'.repeat(64),
        taskDigest: 'c'.repeat(64),
      }],
      holdout: [],
    }));
    await writeFile(join(temporary, 'auth.json'), validAuth);
    const treatmentManifest = join(temporary, 'cbm-treatments.json');
    await writeFile(treatmentManifest, JSON.stringify({
      schemaVersion: 1,
      baseline: { schemaVersion: 1, arm: 'baseline', sharedRuntimeSha256: '1'.repeat(64), profileConfigSha256: '2'.repeat(64), nativeCbm: null },
      originalNativeCbm: { schemaVersion: 1, arm: 'original-native-cbm', sharedRuntimeSha256: '1'.repeat(64), profileConfigSha256: '3'.repeat(64),
        nativeCbm: { binarySha256: treatmentJob.agents[0]!.kwargs.cbm_native.binary_sha256,
          skillSha256: '5'.repeat(64), hookSha256: '6'.repeat(64), toolIds: ['cbm.search_graph'] } },
    }));
    const matchedOutput = join(temporary, 'matched-output');
    const matched = await readResult(invoke('paired-harbor-benchmark', matchedOutput, [
      '--native-job', baselineJobPath,
      '--cbm-job', cbmJobPath,
      '--cbm-treatment-manifest', treatmentManifest,
      '--harbor-runner-manifest', runnerManifestPath,
      '--task-manifest', taskManifestPath,
    ]), matchedOutput);
    assert.equal(matched.manifest.checks.harborJobs?.status, 'ready');
    assert.equal(matched.manifest.checks.harborTreatmentDeclaration?.status, 'ready');
    assert.equal(matched.manifest.checks.cbmNativeRuntime?.status, 'ready');
    assert.equal(matched.manifest.checks.cbmDatasetBinding?.status, 'ready');
    assert.equal(matched.manifest.checks.hermesCodexAuth?.status, 'ready');
    assert.equal(matched.manifest.status, 'BLOCKED');
    assert.equal(matched.manifest.checks.taskVerifier?.status, 'not_ready');

    const wrongScope = invoke('local-agent-loop', join(temporary, 'wrong-scope-output'),
      ['--native-job', malformedJob]);
    assert.notEqual(wrongScope.status, 0);
    assert.match(wrongScope.stderr, /Paired Harbor inputs require --paired-harbor/u);
    assert.equal(await readFile(callLog, 'utf8').catch(() => ''), '');

    const pkg = JSON.parse(await readFile('package.json', 'utf8')) as { scripts: Record<string, string> };
    assert.equal(pkg.scripts['preflight:feedback-loop'], 'tsx scripts/feedback-loop-preflight.ts');
    assert.equal(pkg.scripts['preflight:paired-harbor'], 'tsx scripts/feedback-loop-preflight.ts --paired-harbor');
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test('ready paired Harbor preflight publishes the validated native CBM runtime identity', async () => {
  const repositoryRoot = process.cwd();
  const cacheRoot = join(repositoryRoot, '.cache');
  await mkdir(cacheRoot, { recursive: true });
  const temporary = await mkdtemp(join(cacheRoot, 'ace-feedback-preflight-ready-'));
  try {
    const checkout = join(temporary, 'checkout');
    const cloned = spawnSync('git', ['clone', '--shared', '--no-checkout', repositoryRoot, checkout], { encoding: 'utf8' });
    assert.equal(cloned.status, 0, cloned.stderr || cloned.stdout);
    const sourceCommit = spawnSync('git', ['-C', checkout, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
    const checkedOut = spawnSync('git', ['-C', checkout, 'checkout', '--detach', sourceCommit], { encoding: 'utf8' });
    assert.equal(checkedOut.status, 0, checkedOut.stderr || checkedOut.stdout);
    // This is a preflight contract fixture, not a compiled-runtime or live-agent test.
    // Bind synthetic executable bytes to actual fixture checkout files instead of
    // assuming an unrelated prior build of dist exists (or matches this HEAD).
    const digest = (bytes: string | Buffer): string => createHash('sha256').update(bytes).digest('hex');
    const tracked = spawnSync('git', ['-C', checkout, 'ls-files', '-z'], { encoding: 'utf8' });
    assert.equal(tracked.status, 0, tracked.stderr);
    const sourceFiles = await Promise.all(tracked.stdout.split('\0').filter(runtimeRelevantPath).map(async (path) => {
      const bytes = await readFile(join(checkout, path));
      return { path, sha256: digest(bytes), sizeBytes: bytes.byteLength };
    }));
    const pkg = JSON.parse(await readFile(join(checkout, 'package.json'), 'utf8')) as {
      name: string; version: string; devDependencies: Record<string, string>;
    };
    const typescript = /^npm:typescript@(7\.\d+\.\d+)$/u.exec(pkg.devDependencies['typescript-native'] ?? '')?.[1];
    assert.ok(typescript);
    const executable = '// Synthetic preflight contract fixture; never executed.\n';
    const executableSha256 = digest(executable);
    const sourceManifestSha256 = digest(sourceManifestBytes(sourceFiles));
    const runtimeId = 'ace-harbor-runtime-v1';
    const bundleManifestSha256 = digest(JSON.stringify({
      runtimeId, sourceCommit, sourceManifestSha256, executableSha256,
      packageLockSha256: digest(await readFile(join(checkout, 'package-lock.json'))),
    }, null, 2) + '\n');
    await mkdir(join(checkout, 'dist/bin'), { recursive: true });
    await writeFile(join(checkout, 'dist/bin/ace-runtime.js'), executable);
    await writeFile(join(checkout, 'dist/runtime-provenance.json'), JSON.stringify({
      schemaVersion: 3, runtimeId, executablePath: 'dist/bin/ace-runtime.js',
      executableSha256, sourceCommit, sourceCleanAtBuild: true, dirtyRelevantPaths: [],
      sourceManifestSha256, sourceFiles, bundleManifestSha256,
      buildRuntime: { acePackage: `${pkg.name}@${pkg.version}`, node: process.version, typescript },
      supportedNodeVersions: [process.version],
    }));
    const clean = spawnSync('git', ['-C', checkout, 'status', '--porcelain=v1', '--untracked-files=all'], { encoding: 'utf8' });
    assert.equal(clean.status, 0, clean.stderr || clean.stdout);
    assert.equal(clean.stdout.trim(), '');

    const taskSourceRoot = join(temporary, 'task-source-root');
    const task = join(taskSourceRoot, 'task');
    await mkdir(task, { recursive: true });
    await writeFile(join(task, 'task.toml'), '[verifier.env]\n');
    const authPath = join(temporary, 'auth.json');
    await writeFile(authPath, validAuth);
    const kubeconfig = join(temporary, 'kubeconfig');
    await writeFile(kubeconfig, 'test-only placeholder\n');
    const bin = join(temporary, 'bin');
    await mkdir(bin);
    const kubectl = join(bin, 'kubectl');
    await writeFile(kubectl, '#!/bin/sh\nprintf "%s" \'{"status":{"phase":"Running","containerStatuses":[{"name":"bifrost","ready":true},{"name":"ace-context","ready":true}]}}\'\n');
    await chmod(kubectl, 0o755);

    const endpoint = 'http://127.0.0.1:8080/chatgpt_passthrough/backend-api/codex';
    const endpointSha256 = createHash('sha256').update(endpoint).digest('hex');
    const tRPCRevision = '05ad118fd697c28a596690cb6b071b6d5cb6dbd5';
    const tRPCDigest = 'b'.repeat(64);
    const taskDigest = 'c'.repeat(64);
    const taskManifest = {
      schemaVersion: 1,
      selection: 'smoke',
      dataset: { id: 'upstream/codebase-memory-typescript', revision: 'a7158ac2f48ca646b4527341b76f930f2aeff87e', rawSha256: 'd'.repeat(64) },
      tasks: [{ id: 'D1', sourceRevision: tRPCRevision, sourceDigest: tRPCDigest, taskDigest, taskPath: 'task' }],
      holdout: [],
    };
    const taskManifestBytes = `${JSON.stringify(taskManifest, null, 2)}\n`;
    const taskManifestPath = join(temporary, 'tasks.json');
    await writeFile(taskManifestPath, taskManifestBytes);
    const taskManifestSha256 = createHash('sha256').update(taskManifestBytes).digest('hex');
    const nativeCbm = {
      enabled: true,
      version: '0.12.1',
      binary_sha256: '77745491f0a9c346d6da23eed4d92b5feaa31a27a883c9faa4fa9f47c8183705',
      project_name: 'workspace-trpc',
      workspace_root: '/workspace/trpc',
      source_commit: tRPCRevision,
      representative_symbol: 'initTRPC',
    };
    const commonAgent = {
      import_path: feedbackHermesAgentImportPath,
      model_name: 'openai-codex/gpt-6-luna',
      env: { ACE_AGENT_GATEWAY_BASE_URL: endpoint, ACE_AGENT_GATEWAY_ALLOWED_HOSTS: '127.0.0.1' },
      kwargs: {
        version: feedbackHermesVersion,
        reasoning_effort: 'xhigh',
        bifrost_endpoint_sha256: endpointSha256,
        ace_context_enabled: false,
      },
    };
    const commonJob = {
      tasks: [{ path: '/work/task' }],
      skip_credential_checks: true,
      n_concurrent_trials: 1,
      n_attempts: 1,
      environment: {
        type: 'kubernetes',
        force_build: false,
        delete: true,
        kwargs: {
          namespace: 'ace-harbor-cbm-test',
          image_mode: 'prebuilt',
          image_builder: 'none',
          image_pull_policy: 'Never',
          compose_strategy: 'pods',
          service_account: 'ace-harbor-task',
          automount_service_account_token: false,
        },
      },
    };
    const baselineJob = {
      ...commonJob,
      agents: [{ ...commonAgent, kwargs: { ...commonAgent.kwargs, cbm_native: { enabled: false } } }],
    };
    const cbmJob = {
      ...commonJob,
      agents: [{ ...commonAgent, kwargs: { ...commonAgent.kwargs, cbm_native: nativeCbm } }],
    };
    const baselineJobPath = join(temporary, 'baseline-job.json');
    const cbmJobPath = join(temporary, 'cbm-job.json');
    await writeFile(baselineJobPath, JSON.stringify(baselineJob));
    await writeFile(cbmJobPath, JSON.stringify(cbmJob));
    const sha256File = async (relativePath: string): Promise<string> =>
      createHash('sha256').update(await readFile(join(checkout, relativePath))).digest('hex');
    const runnerInputs = JSON.parse(await readFile(join(checkout, 'infra/k8s/harbor-sandbox/runner-image-inputs.json'), 'utf8')) as { harborRevision: string };
    const runnerManifest = {
      schemaVersion: 1,
      aceSourceCommit: sourceCommit,
      harborRevision: runnerInputs.harborRevision,
      codebaseMemoryVersion: '0.12.1',
      nativeBinarySha256: nativeCbm.binary_sha256,
      agentAdapterSha256: await sha256File('scripts/harbor_hermes_codex_oauth.py'),
      activationHelperSha256: await sha256File('scripts/activate_harbor_native_cbm.py'),
      nativeBootstrapSha256: await sha256File('integrations/hermes/ace-workspace-routing/native_bootstrap.py'),
      manifestDigest: 'sha256:' + 'e'.repeat(64),
    };
    const runnerManifestPath = join(temporary, 'runner-manifest.json');
    await writeFile(runnerManifestPath, JSON.stringify(runnerManifest));
    const adapterSha256 = await sha256File('scripts/harbor_hermes_codex_oauth.py');
    const experiment = {
      schemaVersion: 1,
      runId: 'preflight-ready-cbm-d1',
      sourceCommit,
      taskManifestSha256,
      agent: 'hermes',
      agentVersion: feedbackHermesVersion,
      model: 'openai-codex/gpt-6-luna',
      reasoningEffort: 'xhigh',
      bifrostEndpointSha256: endpointSha256,
      harborVersion: '0.27.0',
      taskImages: [{ reference: 'docker.io/library/ace-cbm-trpc-task', digest: 'sha256:' + 'f'.repeat(64) }],
      agentAdapterSha256: adapterSha256,
      seed: 'preflight-contract',
      mode: 'cold',
      nConcurrentTrials: 1,
      nAttempts: 1,
      authenticationRoute: hermesCodexAuthenticationRoute,
    };
    const experimentPath = join(temporary, 'experiment.json');
    await writeFile(experimentPath, JSON.stringify(experiment));
    const output = join(temporary, 'output');
    const childEnv: NodeJS.ProcessEnv = {
      PATH: [bin, dirname(process.execPath), process.env.PATH ?? '/usr/bin:/bin'].join(delimiter),
      ACE_LOCAL_KUBECONFIG: kubeconfig,
      ACE_AGENT_GATEWAY_BASE_URL: endpoint,
      ACE_AGENT_GATEWAY_ALLOWED_HOSTS: '127.0.0.1',
      HERMES_AUTH_JSON_PATH: authPath,
      HOME: temporary,
    };
    const preflight = spawnSync(process.execPath, [
      '--import', 'tsx', join(repositoryRoot, 'scripts/feedback-loop-preflight.ts'),
      '--paired-harbor', '--output', output,
      '--task-manifest', taskManifestPath,
      '--task-source-root', taskSourceRoot,
      '--native-job', baselineJobPath,
      '--cbm-job', cbmJobPath,
      '--harbor-runner-manifest', runnerManifestPath,
      '--experiment-manifest', experimentPath,
    ], { cwd: checkout, encoding: 'utf8', env: childEnv });
    assert.equal(preflight.status, 0, preflight.stderr || preflight.stdout);
    const manifest = JSON.parse(await readFile(join(output, 'manifest.json'), 'utf8')) as {
      status: string;
      runtime?: { nativeCbm?: { enabled: boolean }; taskRuntime?: { type: string }; mode?: string };
    };
    assert.equal(manifest.status, 'READY');
    assert.equal(manifest.runtime?.nativeCbm?.enabled, true);
    assert.equal(manifest.runtime?.taskRuntime?.type, 'kubernetes');
    assert.equal(manifest.runtime?.mode, 'cold');

    const outsideTask = join(temporary, 'outside-task');
    await mkdir(outsideTask);
    await writeFile(join(outsideTask, 'task.toml'), '[verifier.env]\n');
    // A canonical in-root task directory can still contain an escaping leaf.
    const taskTomlPath = join(task, 'task.toml');
    await rm(taskTomlPath);
    await symlink(join(outsideTask, 'task.toml'), taskTomlPath);
    const leafOutput = join(temporary, 'output-leaf-escape');
    const leafPreflight = spawnSync(process.execPath, [
      '--import', 'tsx', join(repositoryRoot, 'scripts/feedback-loop-preflight.ts'),
      '--paired-harbor', '--output', leafOutput,
      '--task-manifest', taskManifestPath,
      '--task-source-root', taskSourceRoot,
      '--native-job', baselineJobPath,
      '--cbm-job', cbmJobPath,
      '--harbor-runner-manifest', runnerManifestPath,
      '--experiment-manifest', experimentPath,
    ], { cwd: checkout, encoding: 'utf8', env: childEnv });
    assert.equal(leafPreflight.status, 2, leafPreflight.stderr || leafPreflight.stdout);
    const leafResult = JSON.parse(await readFile(join(leafOutput, 'manifest.json'), 'utf8')) as {
      checks?: Record<string, { status?: string; reason?: string }>;
    };
    assert.equal(leafResult.checks?.taskVerifier?.status, 'not_ready');
    assert.match(leafResult.checks?.taskVerifier?.reason ?? '', /regular task\.toml/u);
    await rm(taskTomlPath);
    await writeFile(taskTomlPath, '[verifier.env]\n');

    await symlink(outsideTask, join(taskSourceRoot, 'escape'), 'dir');
    const escapedTaskManifest = {
      ...taskManifest,
      tasks: [{ ...taskManifest.tasks[0], taskPath: 'escape' }],
    };
    const escapedTaskManifestBytes = JSON.stringify(escapedTaskManifest, null, 2);
    const escapedTaskManifestPath = join(temporary, 'tasks-escape.json');
    await writeFile(escapedTaskManifestPath, escapedTaskManifestBytes);
    const escapedExperimentPath = join(temporary, 'experiment-escape.json');
    await writeFile(escapedExperimentPath, JSON.stringify({
      ...experiment,
      taskManifestSha256: createHash('sha256').update(escapedTaskManifestBytes).digest('hex'),
    }));
    const escapedOutput = join(temporary, 'output-escape');
    const escapedPreflight = spawnSync(process.execPath, [
      '--import', 'tsx', join(repositoryRoot, 'scripts/feedback-loop-preflight.ts'),
      '--paired-harbor', '--output', escapedOutput,
      '--task-manifest', escapedTaskManifestPath,
      '--task-source-root', taskSourceRoot,
      '--native-job', baselineJobPath,
      '--cbm-job', cbmJobPath,
      '--harbor-runner-manifest', runnerManifestPath,
      '--experiment-manifest', escapedExperimentPath,
    ], { cwd: checkout, encoding: 'utf8', env: childEnv });
    assert.equal(escapedPreflight.status, 2, escapedPreflight.stderr || escapedPreflight.stdout);
    const escapedResult = JSON.parse(await readFile(join(escapedOutput, 'manifest.json'), 'utf8')) as {
      checks?: Record<string, { status?: string; reason?: string }>;
    };
    assert.equal(escapedResult.checks?.taskVerifier?.status, 'not_ready');
    assert.match(escapedResult.checks?.taskVerifier?.reason ?? '', /escapes the configured task root/u);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});
