// Offline C08 regression for the retired projection entrypoint and the real baseline/CBM Harbor preflight.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { assertLoopbackOnlyNetworkNamespace } from './network-namespace-evidence.mjs';

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
assertLoopbackOnlyNetworkNamespace();
const root = resolve(import.meta.dirname, '..');
const scratch = mkdtempSync(join(tmpdir(), 'ace-cbm-harbor-preflight-'));
try {
  const env = { PATH: process.env.PATH, HOME: scratch };
  const run = (script, args) => spawnSync(process.execPath, ['--import', 'tsx', join(root, script), ...args],
    { cwd: root, env, encoding: 'utf8', timeout: 60000 });
  const resultPath = join(scratch, 'retired-output');
  const retired = run('scripts/run-native-retrieval-holdout.ts',
    [join(scratch, 'missing-holdout'), join(scratch, 'missing-manifest'), 'fixture', scratch, resultPath]);
  assert.equal(retired.status, 1, retired.stderr);
  assert.match(retired.stderr, /RETIRED_NATIVE_PROJECTION_HOLDOUT/u);
  assert.equal(existsSync(resultPath), false, 'retired collector must not publish evidence');

  const endpoint = 'http://127.0.0.1:8765/chatgpt_passthrough/backend-api/codex';
  const base = {
    import_path: 'scripts.harbor_hermes_codex_oauth:HermesCodexOAuth',
    model_name: 'openai-codex/gpt-6-luna',
    kwargs: {
      version: 'v0.22.3',
      reasoning_effort: 'medium',
      bifrost_endpoint_sha256: sha256(Buffer.from(endpoint)),
      ace_context_enabled: false,
    },
  };
  const job = (enabled) => ({
    tasks: [{ path: join(scratch, 'frozen', 'trpc-05ad118') }],
    agents: [{
      ...base,
      kwargs: {
        ...base.kwargs,
        cbm_native: enabled ? {
          enabled: true,
          version: '0.12.1',
          binary_sha256: '77745491f0a9c346d6da23eed4d92b5feaa31a27a883c9faa4fa9f47c8183705',
          project_name: 'trpc-05ad118',
          workspace_root: '/workspace/trpc',
          source_commit: 'a'.repeat(40),
          representative_symbol: 'initTRPC',
        } : { enabled: false },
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
        image_pull_policy: 'Never',
        compose_strategy: 'pods',
        service_account: 'ace-harbor-task',
        automount_service_account_token: false,
      },
    },
  });
  const baselinePath = join(scratch, 'baseline.json');
  const cbmPath = join(scratch, 'cbm.json');
  const runnerManifestPath = join(scratch, 'runner-inputs.json');
  writeFileSync(baselinePath, JSON.stringify(job(false)));
  writeFileSync(cbmPath, JSON.stringify(job(true)));
  const taskManifestPath = join(scratch, 'task-manifest.json');
  writeFileSync(taskManifestPath, JSON.stringify({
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
  const harborInputs = JSON.parse(readFileSync(join(root, 'infra/k8s/harbor-sandbox/runner-image-inputs.json'), 'utf8'));
  const currentSourceCommit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  writeFileSync(runnerManifestPath, JSON.stringify({
    schemaVersion: 1,
    aceSourceCommit: currentSourceCommit,
    harborRevision: harborInputs.harborRevision,
    codebaseMemoryVersion: '0.12.1',
    nativeBinarySha256: '77745491f0a9c346d6da23eed4d92b5feaa31a27a883c9faa4fa9f47c8183705',
    agentAdapterSha256: sha256(readFileSync(join(root, 'scripts/harbor_hermes_codex_oauth.py'))),
    activationHelperSha256: sha256(readFileSync(join(root, 'scripts/activate_harbor_native_cbm.py'))),
    nativeBootstrapSha256: sha256(readFileSync(join(root, 'integrations/hermes/ace-workspace-routing/native_bootstrap.py'))),
    manifestDigest: `sha256:${'b'.repeat(64)}`,
  }));
  const output = join(scratch, 'preflight');
  const pair = run('scripts/feedback-loop-preflight.ts', [
    '--paired-harbor', '--native-job', baselinePath, '--cbm-job', cbmPath,
    '--harbor-runner-manifest', runnerManifestPath, '--task-manifest', taskManifestPath, '--output', output,
  ]);
  assert.equal(pair.status, 2, pair.stderr);
  const manifest = JSON.parse(readFileSync(join(output, 'manifest.json'), 'utf8'));
  assert.equal(manifest.status, 'BLOCKED', 'dirty source and missing task inputs still block the run');
  assert.equal(manifest.checks.harborJobs.status, 'ready');
  assert.equal(manifest.checks.cbmNativeRuntime.status, 'ready');
  assert.equal(manifest.checks.cbmDatasetBinding.status, 'ready');
  assert.equal(manifest.checks.taskVerifier.status, 'not_ready');
  assert.equal(manifest.runtime, undefined, 'no complete paired runtime without frozen experiment inputs');

  writeFileSync(cbmPath, JSON.stringify(job(false)));
  const identicalOutput = join(scratch, 'identical-preflight');
  const identical = run('scripts/feedback-loop-preflight.ts', [
    '--paired-harbor', '--native-job', baselinePath, '--cbm-job', cbmPath,
    '--harbor-runner-manifest', runnerManifestPath, '--task-manifest', taskManifestPath, '--output', identicalOutput,
  ]);
  assert.equal(identical.status, 2);
  const identicalManifest = JSON.parse(readFileSync(join(identicalOutput, 'manifest.json'), 'utf8'));
  assert.equal(identicalManifest.checks.harborJobs.status, 'not_ready');
  assert.match(identicalManifest.checks.harborJobs.reason, /treatment must explicitly enable/u);
  assert.ok(identicalManifest.requiredChecks.includes('cbmNativeRuntime'));
  console.log(JSON.stringify({ retiredProjectionRejected: true, matchedNativeCbmTreatmentAccepted: true,
    identicalTreatmentsRejected: true, providerEgress: 'NOT_RUN' }));
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
