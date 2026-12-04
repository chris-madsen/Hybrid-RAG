// Offline negative regression for the retired projection entrypoint and
// the actual paired Harbor preflight. This is not a native-agent benchmark.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { assertLoopbackOnlyNetworkNamespace } from './network-namespace-evidence.mjs';

assertLoopbackOnlyNetworkNamespace();
const root = resolve(import.meta.dirname, '..');
const scratch = mkdtempSync(join(tmpdir(), 'ace-retired-holdout-'));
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
  // A structurally valid legacy pair would previously have passed job identity
  // checks even though both arms activated the same agent configuration.
  const endpoint = 'http://127.0.0.1:8765/chatgpt_passthrough/backend-api/codex';
  const job = {
    agents: [{ import_path: 'scripts.harbor_hermes_codex_oauth:HermesCodexOAuth',
      model_name: 'openai-codex/test-model', kwargs: { version: 'v0.22.3', reasoning_effort: 'high',
        bifrost_endpoint_sha256: createHash('sha256').update(endpoint).digest('hex'),
        ace_context_enabled: false } }],
    tasks: [{ path: join(scratch, 'unused-task') }], n_concurrent_trials: 1, n_attempts: 1,
  };
  const a = join(scratch, 'a.json'), b = join(scratch, 'b.json');
  writeFileSync(a, JSON.stringify(job)); writeFileSync(b, JSON.stringify(job));
  const output = join(scratch, 'preflight');
  const pair = run('scripts/feedback-loop-preflight.ts',
    ['--paired-harbor', '--native-job', a, '--ace-job', b, '--output', output]);
  assert.equal(pair.status, 2, pair.stderr);
  const manifest = JSON.parse(readFileSync(join(output, 'manifest.json'), 'utf8'));
  assert.equal(manifest.status, 'BLOCKED');
  assert.equal(manifest.checks.harborJobs.status, 'not_ready');
  assert.match(manifest.checks.harborJobs.reason, /NCBM-A10:.*distinct baseline and upstream-native CBM treatments/u);
  assert.ok(manifest.requiredChecks.includes('harborJobs'));
  assert.equal(manifest.checks.taskVerifier.status, 'not_ready');
  assert.equal(manifest.runtime, undefined, 'no authorized runtime from identical treatments');
  console.log(JSON.stringify({ retiredProjectionRejected: true, identicalTreatmentsRejected: true,
    nativeAgentHoldoutAcceptance: 'BLOCKED', providerEgress: 'NOT_RUN' }));
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
