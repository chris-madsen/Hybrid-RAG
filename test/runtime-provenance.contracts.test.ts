import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { isSourceAceRuntimeEntrypoint, verifyCompiledRuntimeProvenance } from '../src/application/runtime-provenance.js';
import {
  runtimeRelevantPath,
  sourceManifestBytes,
  validateRuntimeProvenance,
  type RuntimeProvenanceManifest,
  type RuntimeProvenanceObservation,
  type RuntimeIdentity,
  type RuntimeSourceManifestEntry,
} from '../src/domain/runtime-provenance.js';

const sourceManifestSha256 = (entries: readonly RuntimeSourceManifestEntry[]): string =>
  createHash('sha256').update(Buffer.from(sourceManifestBytes(entries), 'utf8')).digest('hex');

const runtime: RuntimeIdentity = {
  acePackage: 'ace-harness@0.1.0',
  node: 'v24.15.0',
  typescript: '7.0.2',
};
const sourceFiles: readonly RuntimeSourceManifestEntry[] = [{
  path: 'src/bin/ace-runtime.ts',
  sha256: 'a'.repeat(64),
  sizeBytes: 10,
}];
const base: RuntimeProvenanceManifest = {
  schemaVersion: 3,
  runtimeId: 'ace-harbor-runtime-v1',
  executablePath: 'dist/bin/ace-runtime.js',
  executableSha256: 'b'.repeat(64),
  sourceCommit: 'c'.repeat(40),
  sourceCleanAtBuild: true,
  dirtyRelevantPaths: [],
  sourceManifestSha256: sourceManifestSha256(sourceFiles),
  sourceFiles,
  buildRuntime: runtime,
  supportedNodeVersions: ['v18.19.0', 'v22.9.0', 'v22.23.4', 'v22.23.5', 'v24.15.0'],
  bundleManifestSha256: 'f'.repeat(64),
};
const observed: RuntimeProvenanceObservation = {
  runtimeRoot: '/repo',
  runtimeId: base.runtimeId,
  executableSha256: base.executableSha256,
  sourceCommit: base.sourceCommit,
  sourceCleanAtBuild: true,
  sourceManifestSha256: base.sourceManifestSha256,
  runtime,
};

test('compiled runtime under a checkout path containing src is not a source runtime', () => {
  assert.equal(
    isSourceAceRuntimeEntrypoint('/home/rdpadminuser/src/Hybrid-RAG', '/home/rdpadminuser/src/Hybrid-RAG/dist/bin/ace-runtime.js'),
    false,
  );
  assert.equal(isSourceAceRuntimeEntrypoint('/repo', '/repo/src/bin/ace-runtime.ts'), true);
  assert.equal(isSourceAceRuntimeEntrypoint('/repo', '/repo/src/other.ts'), false);
});

test('runtime provenance accepts a clean source and matching executable', () => {
  assert.deepEqual(validateRuntimeProvenance(base, observed, sourceManifestSha256), []);
});

test('pinned Harbor task image Node 22.23.4 is accepted at execution time', () => {
  const failures = validateRuntimeProvenance(base, {
    ...observed,
    runtime: { ...runtime, node: 'v22.23.4' },
  }, sourceManifestSha256);
  assert.deepEqual(failures, []);
});

test('tracked source changes invalidate the bound manifest', () => {
  const changedSource = [{ ...sourceFiles[0], sha256: 'd'.repeat(64) }];
  const failures = validateRuntimeProvenance(base, {
    ...observed,
    sourceCleanAtBuild: false,
    sourceManifestSha256: sourceManifestSha256(changedSource),
  }, sourceManifestSha256);
  assert.ok(failures.includes('source_worktree_dirty'));
  assert.ok(failures.includes('source_manifest_mismatch'));
});

test('relevant untracked source is not treated as an absent change', () => {
  assert.equal(runtimeRelevantPath('src/untracked-runtime.ts'), true);
  assert.equal(runtimeRelevantPath('docs/untracked-note.md'), false);
  const failures = validateRuntimeProvenance(base, { ...observed, sourceCleanAtBuild: false }, sourceManifestSha256);
  assert.ok(failures.includes('source_worktree_dirty'));
});

test('CI-only script exclusions agree with the image context and publication map', () => {
  const inputs = JSON.parse(readFileSync('infra/release/image-build-inputs.json', 'utf8')) as {
    imageExclusions: { ace: string[] };
  };
  const ignored = readFileSync('.dockerignore', 'utf8').split(/\r?\n/u);
  const excluded = [
    'scripts/deployment-plan.mjs', 'scripts/ghcr-retention.mjs', 'scripts/run-affected-tests.mjs',
  ];
  assert.deepEqual(inputs.imageExclusions.ace, excluded);
  for (const path of excluded) {
    assert.ok(ignored.includes(path), path);
    assert.equal(runtimeRelevantPath(path), false, path);
    assert.equal(runtimeRelevantPath(path + '.new'), true, 'exclusions must be exact');
  }
  assert.equal(runtimeRelevantPath('scripts/generate-runtime-provenance.mjs'), true);
  assert.equal(runtimeRelevantPath('scripts/new-runtime-script.mjs'), true);
});

test('stale or replaced dist executable fails the digest binding', () => {
  const failures = validateRuntimeProvenance(base, {
    ...observed,
    executableSha256: 'e'.repeat(64),
  }, sourceManifestSha256);
  assert.ok(failures.includes('executable_digest_mismatch'));
});

test('a relocated runtime root does not invalidate the logical bundle identity', () => {
  const failures = validateRuntimeProvenance(base, {
    ...observed,
    runtimeRoot: '/different-root',
  }, sourceManifestSha256);
  assert.deepEqual(failures, []);
});

test('unsupported execution Node is rejected independently of the build Node', () => {
  const failures = validateRuntimeProvenance(base, {
    ...observed,
    runtime: { ...runtime, node: 'v25.0.0' },
  }, sourceManifestSha256);
  assert.ok(failures.includes('unsupported_node_runtime'));
});

test('runtime identity mismatch is reported without requiring the build Node to match', () => {
  const failures = validateRuntimeProvenance(base, {
    ...observed,
    runtime: { ...runtime, node: 'v18.19.0', typescript: 'other' },
  }, sourceManifestSha256);
  assert.ok(failures.includes('runtime_identity_mismatch'));
  assert.ok(!failures.includes('unsupported_node_runtime'));
});

test('executing a binary from another checkout cannot reuse a clean manifest', async () => {
  const result = await verifyCompiledRuntimeProvenance(
    '/frozen-clean-checkout',
    '/different-runtime/dist/bin/ace-runtime.js',
  );
  assert.equal(result._tag, 'Err');
  if (result._tag === 'Err') {
    assert.equal(result.error.code, 'NOT_READY');
    assert.match(result.error.message, /executable path does not match/u);
  }
});

// The pinned local ACE image is distinct from the existing Harbor task image.
test('pinned local ACE image Node 22.23.5 is admitted', () => {
  assert.deepEqual(validateRuntimeProvenance(base, {
    ...observed, runtime: { ...runtime, node: 'v22.23.5' },
  }, sourceManifestSha256), []);
});
