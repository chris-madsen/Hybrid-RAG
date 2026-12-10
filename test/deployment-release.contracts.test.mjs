import assert from 'node:assert/strict';
import { existsSync, readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, chmodSync, symlinkSync, linkSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import {
  calculateNextDeploymentVersion,
  createDeploymentBootstrapBaseline,
  deploymentConfigDigestForFiles,
  normalizeDeploymentConfigBytes,
  classifyDeploymentImpact,
  allocateDeploymentVersion,
  createInitialReleaseState,
  buildDeploymentBundleFromWorkspace,
  buildFluxControllerIdentity,
  hasPinnedFluxControllerIdentity,
  parseDeploymentImpactDeclaration,
  planDeploymentCandidate,
  recordDeploymentE2eFailure,
  recordDeploymentE2ePass,
  rollbackStateToStable,
  updateDeploymentVersionVariable,
  validateDeploymentImpactDeclaration,
  validateDeploymentPullRequest,
  validateDeploymentBundle,
  validateDeploymentBootstrapBaseline,
  validateDeployedBundleSnapshot,
  observeOciChartBinding,
  restoreDeploymentBundleConfiguration,
  sourceContainsDeploymentRevisions,
  assertDeploymentEvidenceBase,
  canonicalImageDigestReference,
  requireContainerdInspection,
  requireReadOnlyInspection,
  requirePrivateKubeconfig,
  DeploymentInspectionBlocked,
  validateDeploymentReleaseState,
} from '../infra/deployment/deployment-release.mjs';
import { verifyReleaseAggregateArtifactBytes } from '../scripts/release-external-artifacts.mjs';
import { buildGitReleaseVisibility, parseHarborRunQueue, readGitReleaseVisibility }
  from '../infra/deployment/releases/release-visibility.mjs';

const sha = (character) => character.repeat(40);
const digest = (character) => `sha256:${character.repeat(64)}`;
const fluxNames = ['helm-controller', 'kustomize-controller', 'notification-controller', 'source-controller'];
const fluxTags = fluxNames.map((name) => `ghcr.io/fluxcd/${name}:v1.0.0`);
const pinnedFlux = {
  fluxControllerImages: fluxTags.map((tag, index) => `${tag}@${digest(String(index + 1))}`),
  fluxControllerPlatformManifests: fluxNames.map((name, index) => `ghcr.io/fluxcd/${name}@${digest(String(index + 5))}`),
};

test('deployment impact derives all changed categories and treats docs/tests as no deployment impact', () => {
  assert.equal(classifyDeploymentImpact([]), 'none');
  assert.equal(classifyDeploymentImpact(['docs/operations/gitops-deployment.md', 'test/example.test.ts']), 'none');
  assert.equal(classifyDeploymentImpact(['src/application/ace-runtime.ts']), 'business-logic');
  assert.equal(classifyDeploymentImpact(['infra/k8s/flux/clusters/local-k3s/sources.yaml']), 'infrastructure');
  assert.equal(classifyDeploymentImpact(['src/application/ace-runtime.ts', 'infra/k8s/flux/clusters/local-k3s/sources.yaml']), 'both');
  assert.equal(classifyDeploymentImpact(['package-lock.json']), 'infrastructure');
  assert.equal(classifyDeploymentImpact(['scripts/openbao-local-root-token.sh']), 'infrastructure');
  assert.equal(classifyDeploymentImpact(['scripts/apply-source-controller-memory-policy.sh']), 'infrastructure');
  assert.equal(classifyDeploymentImpact(['scripts/cleanup-legacy-flux-chart-gitrepositories.sh']), 'infrastructure');
});

test('unclassified paths fail closed instead of silently assigning a deployment impact', () => {
  assert.throws(() => classifyDeploymentImpact(['new-runtime-tree/entry.ts']), /unclassified deployment impact/u);
});

test('every tracked repository path has an explicit deployment impact category', () => {
  const result = spawnSync('git', ['ls-files', '-z'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  for (const path of result.stdout.split('\0').filter(Boolean)) assert.doesNotThrow(() => classifyDeploymentImpact([path]), path);
});

test('deployment version counters advance by impact, keep failed numbers consumed, and reset on major', () => {
  assert.equal(calculateNextDeploymentVersion('0.23.44', 'none'), '0.23.44');
  assert.equal(calculateNextDeploymentVersion('0.23.44', 'infrastructure'), '0.24.44');
  assert.equal(calculateNextDeploymentVersion('0.23.44', 'business-logic'), '0.23.45');
  assert.equal(calculateNextDeploymentVersion('0.23.44', 'both'), '0.24.45');
  assert.equal(calculateNextDeploymentVersion('0.0.0', 'infrastructure'), '0.1.0');
  assert.equal(calculateNextDeploymentVersion('0.23.44', 'business-logic', 1), '1.0.0');
  assert.equal(calculateNextDeploymentVersion('1.0.0', 'infrastructure', 1), '1.1.0');
  assert.throws(() => calculateNextDeploymentVersion('1.0.0', 'none', 0), /major version must not decrease/u);
  assert.throws(() => calculateNextDeploymentVersion('0.023.44', 'business-logic'), /invalid deployment version/u);
});

test('deployment configuration fingerprints are stable across Windows CRLF and Git LF checkout bytes', () => {
  assert.deepEqual(normalizeDeploymentConfigBytes(Buffer.from('apiVersion: v1\r\nkind: ConfigMap\r\n', 'utf8')), Buffer.from('apiVersion: v1\nkind: ConfigMap\n', 'utf8'));
});

test('release promotion updates exactly one active deployment version marker', () => {
  const source = 'ACE_DEPLOYMENT_VERSION: "0.0.0"\nOTHER_VERSION: "1.2.3"\n';
  assert.equal(updateDeploymentVersionVariable(source, '0.23.44'), 'ACE_DEPLOYMENT_VERSION: "0.23.44"\nOTHER_VERSION: "1.2.3"\n');
  assert.equal(updateDeploymentVersionVariable('      ACE_LOCAL_IMAGE_TAG: flux-managed\n', '0.23.44'), '      ACE_LOCAL_IMAGE_TAG: flux-managed\n      ACE_DEPLOYMENT_VERSION: "0.23.44"\n');
  assert.throws(() => updateDeploymentVersionVariable(source + source, '0.23.44'), /at most one/u);
  assert.throws(() => updateDeploymentVersionVariable(source, '00.23.44'), /invalid deployment version/u);
});

test('release state advances stable only on E2E pass and never reuses a failed candidate', () => {
  const baseline = {
    schemaVersion: 1,
    targetKey: 'local-k3s',
    highestAssignedVersion: '0.23.43',
    activeVersion: '0.23.43',
    stableVersion: '0.23.43',
    failedVersions: [],
    rejectedSources: {},
  };
  const candidate = allocateDeploymentVersion(baseline, 'business-logic');
  assert.equal(candidate.version, '0.23.44');
  assert.equal(candidate.state.stableVersion, '0.23.43');

  const failed = recordDeploymentE2eFailure(candidate.state, candidate.version, { ace: sha('c') });
  assert.deepEqual(failed.failedVersions, ['0.23.44']);
  assert.deepEqual(failed.rejectedSources, { ace: sha('c') });
  assert.throws(() => recordDeploymentE2ePass(failed, candidate.version), /failed deployment version cannot become stable/u);
  const failedStable = recordDeploymentE2eFailure(baseline, baseline.activeVersion);
  assert.throws(() => rollbackStateToStable(failedStable, baseline.activeVersion), /no stable deployment version exists/u);
  const rolledBack = rollbackStateToStable(failed, '0.23.44');
  assert.equal(rolledBack.activeVersion, '0.23.43');
  assert.equal(rolledBack.highestAssignedVersion, '0.23.44');
  const fixed = allocateDeploymentVersion(rolledBack, 'business-logic', undefined, { ace: sha('d') });
  assert.equal(fixed.version, '0.23.45');
  assert.deepEqual(fixed.state.rejectedSources, {});

  const empty = { ...baseline, stableVersion: null, activeVersion: null };
  const firstCandidate = allocateDeploymentVersion(empty, 'infrastructure');
  const firstFailure = recordDeploymentE2eFailure(firstCandidate.state, firstCandidate.version, { bifrost: sha('e') });
  assert.throws(() => rollbackStateToStable(firstFailure, firstCandidate.version), /no stable deployment version/u);
  const passed = recordDeploymentE2ePass(candidate.state, candidate.version);
  assert.equal(passed.stableVersion, '0.23.44');
});

test('initial local release state has no fabricated stable bundle and App auth stays least-privilege', () => {
  const state = createInitialReleaseState('local-k3s');
  const app = JSON.parse(readFileSync('infra/deployment/release-automation-app.json', 'utf8'));
  assert.equal(validateDeploymentReleaseState(state), true);
  assert.equal(state.highestAssignedVersion, '0.0.0');
  assert.equal(state.lastSourceSha, 'd474ec70e33978276de32ada2523337b4300238c');
  assert.equal(state.stableVersion, null);
  assert.equal(state.activeVersion, null);
  assert.deepEqual(app.permissions, { contents: 'write', pull_requests: 'write', checks: 'read' });
  assert.equal(app.repository, 'Hybrid-RAG');
});

test('PR declaration is a single explicit impact plus an optional owner-set major', () => {
  assert.deepEqual(parseDeploymentImpactDeclaration('Deployment impact: business-logic\nMajor version: unchanged'), {
    impact: 'business-logic',
    majorVersion: null,
  });
  assert.deepEqual(parseDeploymentImpactDeclaration('Deployment impact: both\nMajor version: 1'), {
    impact: 'both',
    majorVersion: 1,
  });
  assert.throws(() => parseDeploymentImpactDeclaration('Deployment impact: none\nDeployment impact: both'), /exactly one/u);
  assert.throws(() => parseDeploymentImpactDeclaration('Deployment impact: vague\nMajor version: unchanged'), /invalid deployment impact/u);
  assert.throws(() => parseDeploymentImpactDeclaration('Deployment impact: none'), /Major version/u);
});

test('PR declaration must match the source or generated release impact', () => {
  const body = 'Deployment impact: infrastructure\nMajor version: unchanged';
  assert.deepEqual(validateDeploymentImpactDeclaration(body, 'infrastructure'), { impact: 'infrastructure', majorVersion: null });
  assert.throws(() => validateDeploymentImpactDeclaration(body, 'business-logic'), /does not match changed paths/u);
  assert.equal(validateDeploymentImpactDeclaration('Deployment impact: release-promotion\nMajor version: unchanged', 'release-promotion').impact, 'release-promotion');
});

test('PR impact gate checks human source changes and permits only bounded bot promotion/rollback paths', () => {
  const logicBody = 'Deployment impact: business-logic\nMajor version: unchanged';
  assert.deepEqual(validateDeploymentPullRequest(logicBody, ['src/application/runtime.ts'], 'feature/runtime-change'), {
    operation: 'source', impact: 'business-logic', majorVersion: null, expectedImpact: 'business-logic',
  });
  assert.equal(validateDeploymentPullRequest('Deployment impact: none\nMajor version: unchanged', ['infra/deployment/e2e-gitops-local.mjs'], 'feature/e2e-tooling').impact, 'none');
  assert.throws(() => validateDeploymentPullRequest('Deployment impact: none\nMajor version: unchanged', ['src/application/runtime.ts'], 'feature/runtime-change'), /does not match changed paths/u);
  assert.throws(() => validateDeploymentPullRequest('Deployment impact: infrastructure\nMajor version: unchanged', ['infra/k8s/flux/clusters/local-k3s/apps.yaml'], 'manual-digest-change'), /protected release automation/u);

  const promotionBody = 'Deployment impact: release-promotion\nMajor version: unchanged';
  assert.equal(validateDeploymentPullRequest(promotionBody, [
    'infra/k8s/flux/clusters/local-k3s/apps.yaml',
    'infra/deployment/releases/local-k3s/versions/0.23.44.json',
  ], 'automation/image-digests-123-1').operation, 'release-promotion');
  assert.throws(() => validateDeploymentPullRequest(promotionBody, [
    'infra/k8s/flux/clusters/local-k3s/apps.yaml',
    'src/application/runtime.ts',
  ], 'automation/image-digests-123-1'), /generated deployment paths/u);

  const majorBody = 'Deployment impact: both\nMajor version: 1';
  assert.equal(validateDeploymentPullRequest(majorBody, [
    'src/application/runtime.ts',
    'infra/deployment/releases/local-k3s/version-policy.json',
  ], 'feature/major-release', { baseMajor: 0, headMajor: 1 }).majorVersion, 1);
  assert.throws(() => validateDeploymentPullRequest(majorBody, [
    'src/application/runtime.ts',
    'infra/deployment/releases/local-k3s/version-policy.json',
  ], 'feature/major-release', { baseMajor: 0, headMajor: 2 }), /must match a version-policy.json increase/u);
  assert.equal(validateDeploymentPullRequest('Deployment impact: infrastructure\nMajor version: unchanged', [
    'infra/deployment/releases/local-k3s/version-policy.json',
  ], 'feature/initialize-release-policy', { baseMajor: null, headMajor: 0 }).majorVersion, null);

  const rollbackBody = 'Deployment impact: rollback\nMajor version: unchanged';
  assert.equal(validateDeploymentPullRequest(rollbackBody, [
    'infra/k8s/flux/clusters/local-k3s/apps.yaml',
    'infra/deployment/releases/local-k3s/state.json',
  ], 'automation/deployment-rollback-0.23.43').operation, 'rollback');
  assert.equal(validateDeploymentPullRequest(rollbackBody, [
    'scripts/openbao-local-root-token.sh', 'nix/local-environment.nix', 'infra/deployment/deployment-targets.json',
  ], 'automation/deployment-rollback-0.23.43').operation, 'rollback');
  assert.throws(() => validateDeploymentPullRequest(rollbackBody, [
    'scripts/harbor_hermes_codex_oauth.py',
  ], 'automation/deployment-rollback-0.23.43'), /only target deployment paths/u);

  assert.equal(validateDeploymentPullRequest('Deployment impact: none\nMajor version: unchanged', [
    'infra/deployment/releases/local-k3s/state.json',
    'infra/deployment/releases/local-k3s/e2e-results/0.23.44-passed-1.json',
  ], 'automation/deployment-e2e-passed-0-23-44').operation, 'deployment-e2e-result');
  assert.throws(() => validateDeploymentPullRequest('Deployment impact: none\nMajor version: unchanged', [
    'src/application/runtime.ts',
    'infra/deployment/releases/local-k3s/e2e-results/0.23.44-passed-1.json',
  ], 'automation/deployment-e2e-passed-0-23-44'), /only release state\/result evidence/u);
});

test('bundle validation binds exact source, image and chart artifacts to one target version', () => {
  const configurationFiles = [{ path: 'infra/k8s/flux/clusters/local-k3s/sources.yaml', sha256: 'b'.repeat(64) }];
  const bundle = {
    schemaVersion: 1,
    targetKey: 'local-k3s',
    version: '0.23.44',
    impact: 'business-logic',
    sourceMainSha: sha('a'),
    selectedImages: ['ace'],
    gitopsConfigSha256: deploymentConfigDigestForFiles(configurationFiles),
    configurationFiles,
    images: [
      { name: 'ace', reference: `ghcr.io/chris-madsen/hybrid-rag-ace@${digest('c')}`, sourceSha: sha('d') },
      { name: 'bifrost', reference: `ghcr.io/chris-madsen/hybrid-rag-bifrost@${digest('e')}`, sourceSha: sha('f') },
      { name: 'falkordb', reference: `ghcr.io/falkordb/falkordb@${digest('1')}` },
      { name: 'external-secrets', reference: `ghcr.io/external-secrets/external-secrets@${digest('3')}` },
    ],
    charts: [
      { name: 'bifrost', sourceCommit: sha('8') },
      { name: 'app-template', reference: `oci://ghcr.io/bjw-s-labs/helm/app-template@${digest('9')}` },
      { name: 'external-secrets', sourceCommit: sha('1') },
    ],
    platform: { targetPlatform: 'linux/amd64', nixFlakeLockSha256: '9'.repeat(64), runtimeVersions: { k3sVersion: '1.37.2+k3s1', openbaoVersion: '2.5.0', fluxVersion: '2.6.4' }, fluxControllerImages: fluxTags },
  };
  assert.equal(validateDeploymentBundle(bundle), true);
  assert.throws(() => validateDeploymentBundle({ ...bundle, images: bundle.images.map((image) => image.name === 'ace' ? { ...image, reference: 'ghcr.io/chris-madsen/hybrid-rag-ace:latest' } : image) }), /immutable digest/u);
  assert.throws(() => validateDeploymentBundle({ ...bundle, charts: bundle.charts.map((chart) => chart.name === 'bifrost' ? { ...chart, sourceCommit: 'main' } : chart) }), /exact commit/u);
  assert.throws(() => validateDeploymentBundle({ ...bundle, images: bundle.images.filter((image) => image.name !== 'falkordb') }), /target image set is incomplete/u);
});

test('workspace bundle is built from digest-pinned images and exact chart revisions', () => {
  const sourceMainSha = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
  const bundle = buildDeploymentBundleFromWorkspace({
    targetKey: 'local-k3s',
    version: '0.0.0',
    impact: 'none',
    sourceMainSha,
  });
  const appConfig = readFileSync('infra/k8s/flux/clusters/local-k3s/apps.yaml', 'utf8');
  const sourceMarker = (name) => appConfig.match(new RegExp(`^\\s*${name}:\\s*[\"']?([a-f0-9]{40})`, 'mu'))?.[1];
  assert.equal(validateDeploymentBundle(bundle), true);
  assert.equal(bundle.images.find((image) => image.name === 'ace').sourceSha, sourceMarker('ACE_IMAGE_SOURCE_SHA'));
  assert.equal(bundle.images.find((image) => image.name === 'bifrost').sourceSha, sourceMarker('BIFROST_IMAGE_SOURCE_SHA'));
  const externalSecretsValues = readFileSync('infra/k8s/flux/infrastructure/local-k3s/external-secrets.yaml', 'utf8');
  const readinessProbe = externalSecretsValues.match(/readinessProbe:[\s\S]*?(?=\n  postRenderers:)/u)?.[0];
  assert.ok(readinessProbe);
  assert.match(readinessProbe, /host: 127\.0\.0\.1[\s\S]*?port: live/u);
  assert.doesNotMatch(readinessProbe, /address:/u);
  const livenessProbe = externalSecretsValues.match(/livenessProbe:[\s\S]*?(?=\n    readinessProbe:)/u)?.[0];
  assert.ok(livenessProbe);
  assert.match(livenessProbe, /address: 127\.0\.0\.1[\s\S]*?httpGet:\s*\n\s*host: 127\.0\.0\.1[\s\S]*?path: \/healthz/u);
  assert.ok(bundle.configurationFiles.some((file) => file.path === 'scripts/openbao-local-root-token.sh'));
  const pins = JSON.parse(readFileSync('infra/k8s/flux/controller-image-pins.json', 'utf8'));
  const runtime = JSON.parse(readFileSync('infra/deployment/platform-runtime.json', 'utf8'));
  assert.equal(hasPinnedFluxControllerIdentity(bundle), true);
  assert.deepEqual(bundle.platform.fluxControllerImages, pins.controllers.map((pin) => pin.tag + '@' + pin.indexDigest));
  assert.deepEqual(bundle.platform.fluxControllerPlatformManifests, pins.controllers.map((pin) => 'ghcr.io/fluxcd/' + pin.name + '@' + pin.amd64ManifestDigest));
  for (const path of ['infra/k8s/flux/controller-image-pins.json', 'infra/k8s/flux/clusters/local-k3s/source-controller-memory.yaml',
    'scripts/pin-flux-controller-images.mjs', 'scripts/apply-source-controller-memory-policy.sh']) {
    assert.ok(bundle.configurationFiles.some((file) => file.path === path), path);
  }
  assert.throws(() => buildFluxControllerIdentity(runtime, { ...pins, platform: 'linux/arm64' }, 'linux/amd64'), /pins are invalid/u);
  assert.throws(() => buildFluxControllerIdentity(runtime, { ...pins, controllers: pins.controllers.map((pin, index) => index === 0 ? pins.controllers[1] : pin) }, 'linux/amd64'), /duplicated/u);
  assert.throws(() => buildFluxControllerIdentity(runtime, { ...pins, controllers: pins.controllers.map((pin, index) => index === 0 ? { ...pin, tag: pin.tag + '-wrong' } : pin) }, 'linux/amd64'), /pins are invalid/u);
  assert.ok(externalSecretsValues.includes('    strategy:\n      type: RollingUpdate\n      rollingUpdate:\n        maxSurge: 0\n        maxUnavailable: 1'), 'host-networked controller rollout must release its host ports before replacement');
  assert.equal((externalSecretsValues.match(/^[ \t]*rollingUpdate:/gmu) ?? []).length, 1, 'External Secrets must declare one valid rollingUpdate strategy');
  assert.deepEqual(bundle.charts.find((chart) => chart.name === 'bifrost'), { name: 'bifrost', sourceName: 'bifrost-chart', version: '2.1.49', reference: 'oci://ghcr.io/maximhq/helm-charts/bifrost@sha256:01e66778169d5e3dfc97ca5c0680b8ba22bc3b3f6c506a6b50d9d00df2c32c86' });
  assert.deepEqual(bundle.charts.find((chart) => chart.name === 'app-template'), { name: 'app-template', sourceName: 'app-template', version: '4.5.0', reference: 'oci://ghcr.io/bjw-s-labs/helm/app-template@sha256:1a39cfda7c319682a75f6aa59769327b9d0224e364f822d058d24874fcae4822' });
  const chartSources = readFileSync('infra/k8s/flux/clusters/local-k3s/sources.yaml', 'utf8');
  assert.ok(chartSources.includes('name: bifrost-chart') && chartSources.includes('ace.local/chart-version: \"2.1.49\"') && chartSources.includes('digest: sha256:01e66778169d5e3dfc97ca5c0680b8ba22bc3b3f6c506a6b50d9d00df2c32c86'));
  assert.ok(chartSources.includes('name: app-template') && chartSources.includes('ace.local/chart-version: \"4.5.0\"'));
  assert.ok(chartSources.includes('name: external-secrets-chart') && chartSources.includes('digest: sha256:839666a0c7dd395b4c6bdc616e31b3a839407afbedf33620696578ab6f2268cb'));
  assert.equal(bundle.charts.find((chart) => chart.name === 'app-template').reference, 'oci://ghcr.io/bjw-s-labs/helm/app-template@sha256:1a39cfda7c319682a75f6aa59769327b9d0224e364f822d058d24874fcae4822');
});

test('bootstrap baseline records immutable deployment configuration at its exact starting commit', () => {
  const baseline = createDeploymentBootstrapBaseline('local-k3s', 'd474ec70e33978276de32ada2523337b4300238c');
  assert.equal(validateDeploymentBootstrapBaseline(baseline), true);
  assert.equal(baseline.sourceCommit, 'd474ec70e33978276de32ada2523337b4300238c');
  assert.ok(baseline.configurationFiles.length > 10);
  const recorded = JSON.parse(readFileSync('infra/deployment/releases/local-k3s/bootstrap-baseline.json', 'utf8'));
  assert.equal(baseline.gitopsConfigSha256, recorded.gitopsConfigSha256);
  assert.deepEqual(baseline.configurationFiles, recorded.configurationFiles);
  assert.ok(!baseline.configurationFiles.some((file) => file.path === 'scripts/openbao-local-root-token.sh'));
});

test('candidate planning reflects the exact active state without inventing a stable release', () => {
  const sourceMainSha = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
  const statePath = 'infra/deployment/releases/local-k3s/state.json';
  const state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : createInitialReleaseState('local-k3s');
  const candidate = planDeploymentCandidate({ targetKey: 'local-k3s', sourceMainSha });
  assert.equal(candidate.sourceMainSha, sourceMainSha);
  assert.equal(candidate.currentVersion, state.activeVersion);
  assert.equal(candidate.stableVersion, state.stableVersion);
  if (state.stableVersion === null) assert.equal(candidate.stableVersion, null);
  if (candidate.impact === 'none') assert.equal(candidate.version, null);
  else assert.match(candidate.version, /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/u);
});

test('live E2E snapshot must match release, Flux, Helm, charts and containerd image digests', () => {
  const configurationFiles = [{ path: 'infra/k8s/flux/clusters/local-k3s/sources.yaml', sha256: 'b'.repeat(64) }];
  const bundle = {
    schemaVersion: 1,
    targetKey: 'local-k3s',
    version: '0.23.44',
    impact: 'business-logic',
    sourceMainSha: sha('a'),
    selectedImages: ['ace'],
    gitopsConfigSha256: deploymentConfigDigestForFiles(configurationFiles),
    configurationFiles,
    images: ['ace', 'bifrost', 'falkordb', 'external-secrets']
      .map((name, index) => ({ name, reference: name === 'falkordb' ? `falkordb/falkordb@${digest(String(index + 1))}` : `ghcr.io/ace/${name}@${digest(String(index + 1))}`, ...(name === 'ace' || name === 'bifrost' ? { sourceSha: sha(String(index + 2)) } : {}) })),
    charts: [
      { name: 'bifrost', sourceName: 'bifrost-chart', version: '2.1.49', reference: `oci://ghcr.io/maximhq/helm-charts/bifrost@${digest('c')}` },
      { name: 'app-template', sourceName: 'app-template', version: '4.5.0', reference: `oci://ghcr.io/bjw-s-labs/helm/app-template@${digest('d')}` },
      { name: 'external-secrets', sourceName: 'external-secrets-chart', version: '2.15.0', reference: `oci://ghcr.io/external-secrets/charts/external-secrets@${digest('e')}` },
    ],
    platform: { targetPlatform: 'linux/amd64', nixFlakeLockSha256: '9'.repeat(64), runtimeVersions: { k3sVersion: '1.37.2+k3s1', openbaoVersion: '2.5.0', fluxVersion: '2.6.4' }, ...pinnedFlux },
  };
  const snapshot = {
    deploymentVersion: '0.23.44',
    gitopsConfigSha256: bundle.gitopsConfigSha256,
    fluxGitRepository: { ready: true, sourceSha: sha('a'), containsBundleCommit: true },
    kustomizations: ['flux-system', 'ace-local-infrastructure', 'ace-local-secrets', 'ace-local-apps'].map((name) => ({ name, ready: true })),
    helmReleases: ['ace-local-state', 'falkordb', 'bifrost', 'external-secrets'].map((name) => ({ name, ready: true })),
    chartArtifacts: [
      { name: 'bifrost', sourceName: 'bifrost-chart', version: '2.1.49', reference: `oci://ghcr.io/maximhq/helm-charts/bifrost@${digest('c')}`, artifactRevision: digest('c') },
      { name: 'app-template', sourceName: 'app-template', version: '4.5.0', reference: `oci://ghcr.io/bjw-s-labs/helm/app-template@${digest('d')}`, artifactRevision: digest('d') },
      { name: 'external-secrets', sourceName: 'external-secrets-chart', version: '2.15.0', reference: `oci://ghcr.io/external-secrets/charts/external-secrets@${digest('e')}`, artifactRevision: digest('e') },
    ],
    fluxControllers: bundle.platform.fluxControllerImages.map((imageRef, index) => ({ name: fluxNames[index], ready: true, imageRef, imageID: `containerd://flux-${index}`, repoDigests: [bundle.platform.fluxControllerPlatformManifests[index]] })),
    platform: { targetPlatform: 'linux/amd64', nixFlakeLockSha256: '9'.repeat(64), runtimeVersions: { k3sVersion: '1.37.2+k3s1', openbaoVersion: '2.5.0', fluxVersion: '2.6.4' } },
    containers: bundle.images.map((image, index) => ({
      name: image.name,
      ready: true,
      imageRef: image.name === 'falkordb' ? `falkordb/falkordb:v4.20.4-alpine@${digest(String(index + 1))}` : image.reference,
      imageID: `containerd://config-${index}`,
      repoDigests: [image.name === 'falkordb' ? `docker.io/${image.reference}` : image.reference],
    })),
  };
  assert.equal(validateDeploymentBundle(bundle), true);
  assert.equal(validateDeployedBundleSnapshot(bundle, snapshot), true);
  // Containerd can expose the exact pinned multiarch index or selected platform manifest.
  const indexEvidence = { ...snapshot, fluxControllers: snapshot.fluxControllers.map((controller) => ({
    ...controller, repoDigests: [canonicalImageDigestReference(controller.imageRef)],
  })) };
  assert.equal(validateDeployedBundleSnapshot(bundle, indexEvidence), true);
  const oldPlatform = { ...bundle.platform, fluxControllerImages: fluxTags };
  delete oldPlatform.fluxControllerPlatformManifests;
  const legacy = { ...bundle, platform: oldPlatform };
  assert.equal(validateDeploymentBundle(legacy), true);
  assert.equal(hasPinnedFluxControllerIdentity(legacy), false);
  assert.throws(() => validateDeployedBundleSnapshot(legacy, snapshot), DeploymentInspectionBlocked);
  assert.throws(() => validateDeploymentBundle({ ...bundle, platform: { ...bundle.platform, fluxControllerPlatformManifests: undefined } }), /exact target platform identity/u);
  for (const changes of [
    { repoDigests: [] },
    { repoDigests: ['ghcr.io/fluxcd/helm-controller@' + digest('f')] },
    { repoDigests: ['ghcr.io/other/helm-controller@' + digest('5')] },
    { imageRef: fluxTags[0] },
    { imageRef: fluxTags[0] + '@' + digest('f') },
    { name: fluxNames[1] },
  ]) {
    const changed = { ...snapshot, fluxControllers: snapshot.fluxControllers.map((controller, index) => index === 0 ? { ...controller, ...changes } : controller) };
    assert.throws(() => validateDeployedBundleSnapshot(bundle, changed), /Flux controller runtime identity mismatch/u);
  }
  const checkout = mkdtempSync(join(tmpdir(), 'ace-rollback-contract-'));
  try {
    const git = (...args) => {
      const result = spawnSync('git', args, { cwd: checkout, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim();
    };
    const put = (path, contents) => {
      const destination = join(checkout, path);
      mkdirSync(dirname(destination), { recursive: true });
      writeFileSync(destination, contents);
    };
    git('init', '-q');
    git('config', 'user.email', 'fixture@example.invalid');
    git('config', 'user.name', 'rollback fixture');
    const path = 'scripts/openbao-local-root-token.sh';
    const appsPath = 'infra/k8s/flux/clusters/local-k3s/apps.yaml';
    const apps = ['ACE_DEPLOYMENT_VERSION: "0.23.44"', 'ACE_ACE_IMAGE_REPOSITORY: ghcr.io/ace/ace',
      'ACE_BIFROST_IMAGE_REPOSITORY: ghcr.io/ace/bifrost', 'ACE_IMAGE_DIGEST: "' + digest('1') + '"',
      'BIFROST_IMAGE_DIGEST: "' + digest('2') + '"', 'ACE_IMAGE_SOURCE_SHA: "' + sha('2') + '"',
      'BIFROST_IMAGE_SOURCE_SHA: "' + sha('3') + '"'].join('\n') + '\n';
    const contents = 'stable recovery helper\n';
    const files = [{ path, sha256: createHash('sha256').update(contents).digest('hex') }];
    const stable = { ...bundle, configurationFiles: files, gitopsConfigSha256: deploymentConfigDigestForFiles(files) };
    put(path, contents); put(appsPath, apps);
    git('add', '.'); git('commit', '-qm', 'stable bundle');
    const manifestCommit = git('rev-parse', 'HEAD');
    put(path, 'failed helper\n'); put(appsPath, apps.replace('0.23.44', '0.23.45'));
    const added = 'infra/k8s/flux/infrastructure/local-k3s/new.yaml';
    put(added, 'new configuration\n'); git('add', '.'); git('commit', '-qm', 'failed bundle');
    const failedCommit = git('rev-parse', 'HEAD');
    const badFiles = [{ path, sha256: 'f'.repeat(64) }];
    assert.throws(() => restoreDeploymentBundleConfiguration({ checkout, manifestCommit, bundle: {
      ...stable, configurationFiles: badFiles, gitopsConfigSha256: deploymentConfigDigestForFiles(badFiles),
    } }), /stable configuration evidence does not match/u);
    assert.equal(readFileSync(join(checkout, path), 'utf8'), 'failed helper\n');
    restoreDeploymentBundleConfiguration({ checkout, manifestCommit, bundle: stable });
    assert.equal(readFileSync(join(checkout, path), 'utf8'), contents);
    assert.equal(readFileSync(join(checkout, appsPath), 'utf8'), apps);
    assert.equal(existsSync(join(checkout, added)), false);
    assert.match(git('diff', '--cached', '--name-only'), /apps\.yaml/u);
    git('commit', '-qm', 'rollback');
    const rollbackCommit = git('rev-parse', 'HEAD');
    assert.equal(sourceContainsDeploymentRevisions(failedCommit, [manifestCommit, rollbackCommit], checkout), false);
    assert.equal(sourceContainsDeploymentRevisions(rollbackCommit, [manifestCommit, rollbackCommit], checkout), true);
    assert.equal(sourceContainsDeploymentRevisions(rollbackCommit, [manifestCommit, 'f'.repeat(40)], checkout), false);
  } finally { rmSync(checkout, { recursive: true, force: true }); }
  // Preserve the main-branch Docker Hub case and reject another repository
  // even when it reports the very same digest.
  for (const reference of ['docker.io/other/falkordb@' + digest('3'), 'docker.io/falkordb/falkordb@' + digest('4')]) {
    const changed = { ...snapshot, containers: snapshot.containers.map((item) => item.name === 'falkordb'
      ? { ...item, repoDigests: [reference] } : item) };
    assert.throws(() => validateDeployedBundleSnapshot(bundle, changed), /containerd image digest mismatch: falkordb/u);
  }
  assert.throws(() => validateDeployedBundleSnapshot(bundle, { ...snapshot, deploymentVersion: '0.23.43' }), /requested deployment version is not active/u);
  assert.throws(() => validateDeployedBundleSnapshot(bundle, { ...snapshot, fluxGitRepository: { ...snapshot.fluxGitRepository, containsBundleCommit: false } }), /Flux source does not contain the bundle commit/u);
  assert.throws(() => validateDeployedBundleSnapshot(bundle, { ...snapshot, kustomizations: snapshot.kustomizations.map((item) => item.name === 'ace-local-apps' ? { ...item, ready: false } : item) }), /Flux Kustomization is not Ready/u);
  assert.throws(() => validateDeployedBundleSnapshot(bundle, { ...snapshot, chartArtifacts: snapshot.chartArtifacts.map((item) => item.name === 'bifrost' ? { ...item, artifactRevision: digest('f') } : item) }), /chart artifact revision mismatch/u);
  assert.throws(() => validateDeployedBundleSnapshot(bundle, { ...snapshot, chartArtifacts: snapshot.chartArtifacts.map((item) => item.name === 'external-secrets' ? { ...item, version: '2.14.0' } : item) }), /chart artifact revision mismatch/u);
  assert.throws(() => validateDeployedBundleSnapshot(bundle, { ...snapshot, fluxControllers: snapshot.fluxControllers.map((item) => item.name === 'source-controller' ? { ...item, imageID: '' } : item) }), /Flux controller runtime identity mismatch/u);
  assert.throws(() => validateDeployedBundleSnapshot(bundle, { ...snapshot, containers: snapshot.containers.map((item) => item.name === 'ace' ? { ...item, repoDigests: [] } : item) }), /containerd image digest mismatch/u);
  assert.throws(() => validateDeployedBundleSnapshot(bundle, { ...snapshot, gitopsConfigSha256: '0'.repeat(64) }), /GitOps configuration digest mismatch/u);
  assert.throws(() => validateDeployedBundleSnapshot(bundle, { ...snapshot, platform: { ...snapshot.platform, nixFlakeLockSha256: '0'.repeat(64) } }), /target platform version mismatch/u);
});

test('OCI chart evidence requires every namespaced HelmRelease to have deployed the exact digest', () => {
  const chartDigest = digest('c');
  const binding = { name: 'app-template', sourceName: 'app-template', releases: ['ace-local-state', 'falkordb'] };
  const ready = { observedGeneration: 2, conditions: [{ type: 'Ready', status: 'True', observedGeneration: 2 }] };
  const source = { kind: 'OCIRepository', metadata: { name: 'app-template', namespace: 'flux-system', generation: 2,
    annotations: { 'ace.local/chart-version': '4.5.0' } },
    spec: { url: 'oci://ghcr.io/bjw-s-labs/helm/app-template', ref: { digest: chartDigest } },
    status: { ...ready, artifact: { revision: chartDigest } } };
  const revision = '4.5.0+cccccccccccc';
  const releases = binding.releases.map((name) => ({
    metadata: { name, namespace: 'ace-local', generation: 2 },
    spec: { chartRef: { kind: 'OCIRepository', name: 'app-template', namespace: 'flux-system' } },
    status: { ...ready, lastAttemptedGeneration: 2, lastAttemptedRevision: revision,
      lastAttemptedRevisionDigest: chartDigest, history: [{ status: 'deployed', chartVersion: revision, ociDigest: chartDigest }] },
  }));
  assert.equal(observeOciChartBinding(binding, [source], releases).boundReleases.length, 2);
  for (const mutate of [
    (release) => { delete release.status.lastAttemptedRevision; },
    (release) => { release.status.lastAttemptedRevisionDigest = digest('d'); },
    (release) => { release.status.history[0].ociDigest = digest('d'); },
    (release) => { release.status.observedGeneration = 1; },
    (release) => { release.status.history[0].status = 'superseded'; },
  ]) {
    const changed = structuredClone(releases);
    mutate(changed[1]);
    assert.throws(() => observeOciChartBinding(binding, [source], changed), /has not deployed the pinned OCI artifact/u);
  }
  const wrongNamespace = structuredClone(releases);
  wrongNamespace[1].metadata.namespace = 'other';
  assert.throws(() => observeOciChartBinding(binding, [source], wrongNamespace), /binding is missing or ambiguous/u);
  const staleSource = structuredClone(source);
  staleSource.status.observedGeneration = 1;
  assert.throws(() => observeOciChartBinding(binding, [staleSource], releases), /not reconciled its current generation/u);
});

test('unavailable privileged image inspection is blocked, not a rejected source', () => {
  assert.deepEqual(requireContainerdInspection(() => ({ status: { repoDigests: ['fixture'] } })), { status: { repoDigests: ['fixture'] } });
  assert.throws(() => requireContainerdInspection(() => { throw new Error('sudo: interactive authentication is required'); }),
    DeploymentInspectionBlocked);
  assert.equal(canonicalImageDigestReference('registry.example:5000/org/image:tag@' + digest('a')),
    'registry.example:5000/org/image@' + digest('a'));
  assert.equal(canonicalImageDigestReference('falkordb/falkordb:latest'), null);
});

test('unavailable local deployment inspection blocks evidence instead of triggering rollback', () => {
  assert.equal(requireReadOnlyInspection('Kubernetes API', () => 3), 3);
  assert.throws(() => requireReadOnlyInspection('Kubernetes API', () => { throw new Error('connection refused'); }),
    DeploymentInspectionBlocked);
  const dir = mkdtempSync(join(tmpdir(), 'ace-kubeconfig-'));
  try {
    const path = join(dir, 'config');
    const unsafe = join(dir, 'unsafe');
    const symlink = join(dir, 'link');
    assert.throws(() => requirePrivateKubeconfig(join(dir, 'missing')), DeploymentInspectionBlocked);
    writeFileSync(path, 'apiVersion: v1\\n', { mode: 0o600 });
    assert.equal(requirePrivateKubeconfig(path), path);
    writeFileSync(unsafe, 'apiVersion: v1\\n');
    chmodSync(unsafe, 0o644);
    assert.throws(() => requirePrivateKubeconfig(unsafe), DeploymentInspectionBlocked);
    symlinkSync(path, symlink);
    assert.throws(() => requirePrivateKubeconfig(symlink), DeploymentInspectionBlocked);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('E2E publication rejects an advanced main even if release state is unchanged', () => {
  assert.doesNotThrow(() => assertDeploymentEvidenceBase(sha('a'), sha('a')));
  assert.throws(() => assertDeploymentEvidenceBase(sha('a'), sha('b')), DeploymentInspectionBlocked);
  assert.throws(() => assertDeploymentEvidenceBase(sha('a'), undefined), DeploymentInspectionBlocked);
});


const releaseVisibilityFixture = () => ({
  repositoryCommit: '1'.repeat(40),
  releaseStateText: JSON.stringify({
    schemaVersion: 1, targetKey: 'local-k3s', highestAssignedVersion: '0.22.6',
    activeVersion: '0.22.6', stableVersion: '0.18.4',
    failedVersions: [], rejectedSources: {}, lastSourceSha: '2'.repeat(40),
  }),
  platformRuntimeText: JSON.stringify({
    schemaVersion: 1, k3sVersion: '1.37.2+k3s1',
    openbaoVersion: '2.7.3', fluxVersion: '2.10.0',
    fluxControllerImages: [],
  }),
  harborQueueText: 'apiVersion: kustomize.config.k8s.io/v1beta1\nkind: Kustomization\nresources:\n  - r23\n',
  runManifestText: JSON.stringify({
    schemaVersion: 1, runId: 'r23', sourceCommit: '3'.repeat(40),
    jobConfigSha256: '4'.repeat(64), taskArchiveSha256: '5'.repeat(64),
    runnerImage: 'ghcr.io/chris-madsen/runner@sha256:' + '6'.repeat(64),
    taskImage: 'ghcr.io/chris-madsen/task@sha256:' + '7'.repeat(64),
  }),
  stableReports: [{
    file: '0.18.4-passed-123.json', value: {
      schemaVersion: 1, result: 'passed', version: '0.18.4', suite: 'deployment-smoke',
      sourceMainSha: '8'.repeat(40), gitopsConfigSha256: '9'.repeat(64),
    },
  }],
});

test('read-only visibility distinguishes active ACE, stable record, platform desired state and queued Harbor', () => {
  const view = buildGitReleaseVisibility(releaseVisibilityFixture());
  assert.equal(view.scope, 'repository-desired-state-only');
  assert.equal(view.ace.activeVersionInGit, '0.22.6');
  assert.equal(view.ace.stableVersionInGit, '0.18.4');
  assert.equal(view.ace.recordedHistoricalStableSmoke, true);
  assert.equal(view.ace.activeVersionAcceptance, 'NOT_VERIFIED');
  assert.equal(view.ace.liveE2e, 'UNKNOWN');
  assert.equal(view.ace.currentlyDeployedVersion, 'UNKNOWN');
  assert.equal(view.platform.liveReadiness, 'UNKNOWN');
  assert.equal(view.platform.observedImageDigests, 'UNKNOWN');
  assert.match(view.platform.desiredConfigSha256, /^[a-f0-9]{64}$/u);
  assert.equal(view.harbor.queuedRun.runId, 'r23');
  assert.equal(view.harbor.queuedRun.sourceCommit, '3'.repeat(40));
  assert.equal(view.harbor.observedRunStatus, 'UNKNOWN');
  assert.equal(view.harbor.nativeCbmIndexAndSearch, 'UNKNOWN');
  assert.equal(view.harbor.providerWireDelivery, 'UNKNOWN');
  assert.equal(view.harbor.physicalTokenUsage, 'UNKNOWN');
  assert.equal(view.harbor.confirmedFiveXSavings, 'UNKNOWN');
  assert.equal(view.decision.liveOrBillableRunAuthorized, false);
});

test('recorded historical E2E success is not a current-cluster PASS, even at matching active version', () => {
  const fixture = releaseVisibilityFixture();
  const state = JSON.parse(fixture.releaseStateText);
  state.activeVersion = state.stableVersion;
  const report = buildGitReleaseVisibility({ ...fixture, releaseStateText: JSON.stringify(state) });
  assert.equal(report.ace.activeVersionAcceptance, 'RECORDED_HISTORICAL_PASS_ONLY');
  assert.equal(report.ace.currentlyDeployedVersion, 'UNKNOWN');
  assert.equal(report.ace.liveE2e, 'UNKNOWN');
  assert.equal(report.decision.liveOrBillableRunAuthorized, false);

  const fake = releaseVisibilityFixture();
  fake.stableReports[0].value.version = '0.10.0';
  const notAccepted = buildGitReleaseVisibility(fake);
  assert.equal(notAccepted.ace.recordedHistoricalStableSmoke, false);
  assert.equal(notAccepted.ace.activeVersionAcceptance, 'NOT_VERIFIED');
});

test('Harbor queue is frozen to at most one run, with exact manifest and OCI digests', () => {
  const fixture = releaseVisibilityFixture();
  assert.deepEqual(parseHarborRunQueue('apiVersion: kustomize.config.k8s.io/v1beta1\nkind: Kustomization\nresources: []\n'), []);
  assert.throws(() => buildGitReleaseVisibility({
    ...fixture,
    harborQueueText: 'apiVersion: kustomize.config.k8s.io/v1beta1\nkind: Kustomization\nresources:\n  - r23\n  - r24\n',
  }), /More than one/);
  const mismatch = JSON.parse(fixture.runManifestText);
  mismatch.runId = 'r24';
  assert.throws(() => buildGitReleaseVisibility({
    ...fixture, runManifestText: JSON.stringify(mismatch),
  }), /missing pinned identities/);
  mismatch.runId = 'r23';
  mismatch.runnerImage = 'ghcr.io/chris-madsen/runner:latest';
  assert.throws(() => buildGitReleaseVisibility({
    ...fixture, runManifestText: JSON.stringify(mismatch),
  }), /missing pinned identities/);
  assert.throws(() => buildGitReleaseVisibility({
    ...fixture, harborQueueText: 'apiVersion: kustomize.config.k8s.io/v1beta1\nkind: Kustomization\nresources: []\n',
  }), /Unqueued Harbor run manifest/);
});

test('serial Harbor cohort visibility requires its own frozen job order and paired image identities', () => {
  const fixture = releaseVisibilityFixture();
  const manifest = JSON.parse(fixture.runManifestText);
  delete manifest.jobConfigSha256;
  manifest.purpose = 'harbor-native-cbm-medium-cohort';
  const digestFields = ['orderSha256', 'driverSha256', 'taskManifestSha256',
    'preregistrationSha256', 'runnerInputsSha256', 'taskImageInputsSha256'];
  for (const field of digestFields) manifest[field] = 'a'.repeat(64);
  manifest.nativeCbmSourceCommit = 'b'.repeat(40);
  const report = buildGitReleaseVisibility({ ...fixture, runManifestText: JSON.stringify(manifest) });
  assert.equal(report.harbor.queuedRun.runId, manifest.runId);
  assert.equal(report.harbor.observedRunStatus, 'UNKNOWN');
  assert.equal(report.decision.liveOrBillableRunAuthorized, false);
  for (const field of [...digestFields, 'nativeCbmSourceCommit']) {
    const incomplete = { ...manifest, jobConfigSha256: 'c'.repeat(64) };
    delete incomplete[field];
    assert.throws(() => buildGitReleaseVisibility({ ...fixture, runManifestText: JSON.stringify(incomplete) }),
      /missing pinned identities/);
  }
});

test('release visibility reads the real Git tree without probing or authorizing the owner host', () => {
  const report = readGitReleaseVisibility();
  assert.match(report.repositoryCommit, /^[a-f0-9]{40}$/u);
  assert.equal(report.ace.target, 'local-k3s');
  assert.equal(report.platform.liveReadiness, 'UNKNOWN');
  assert.equal(report.harbor.providerWireDelivery, 'UNKNOWN');
  assert.equal(report.harbor.confirmedFiveXSavings, 'UNKNOWN');
  assert.equal(report.decision.liveOrBillableRunAuthorized, false);
});


test('release preflight independently hashes OPS/K3S evidence, not reported hash strings', async () => {
  const repositoryRoot = mkdtempSync(join(tmpdir(), 'ace-release-external-'));
  const sha256Of = (value) => createHash('sha256').update(value).digest('hex');
  try {
    mkdirSync(join(repositoryRoot, 'evidence'));
    const bytes = Buffer.from([0, 255, 7, 42, 3]);
    const artifactPath = 'evidence/ops01.bin';
    writeFileSync(join(repositoryRoot, artifactPath), bytes);
    const rawPath = 'evidence/raw-run.json';
    const raw = Buffer.from('{"schemaVersion":1,"result":"saved"}\n');
    writeFileSync(join(repositoryRoot, rawPath), raw);
    const check = {
      id: 'OPS-01', verdict: 'PASS',
      artifacts: [{ path: artifactPath, sha256: sha256Of(bytes), kind: 'retained' }],
    };
    const report = { checks: [check], rawRun: { path: rawPath, sha256: sha256Of(raw) } };
    const good = await verifyReleaseAggregateArtifactBytes('backup-restore', report, repositoryRoot);
    assert.deepEqual(good, { checkedCount: 2, rawRunVerified: true });
    const goodK3s = await verifyReleaseAggregateArtifactBytes('k3s-worktree',
      { checks: [check] }, repositoryRoot);
    assert.deepEqual(goodK3s, { checkedCount: 1, rawRunVerified: false });

    // The JSON still states PASS but the underlying retained file changed.
    writeFileSync(join(repositoryRoot, artifactPath), 'replacement after acceptance');
    await assert.rejects(verifyReleaseAggregateArtifactBytes('backup-restore', report, repositoryRoot),
      /digest mismatch/u);
    writeFileSync(join(repositoryRoot, artifactPath), bytes);
    writeFileSync(join(repositoryRoot, rawPath), 'substituted raw restore run');
    await assert.rejects(verifyReleaseAggregateArtifactBytes('backup-restore', report, repositoryRoot),
      /digest mismatch/u);
    await assert.rejects(verifyReleaseAggregateArtifactBytes('backup-restore',
      { checks: [check] }, repositoryRoot), /invalid retained artifact reference/u);
  } finally { rmSync(repositoryRoot, { recursive: true, force: true }); }
});

test('release external evidence rejects path traversal, symlinks and reused proof', async () => {
  const repositoryRoot = mkdtempSync(join(tmpdir(), 'ace-release-evidence-paths-'));
  try {
    mkdirSync(join(repositoryRoot, 'proof'));
    const relativePath = 'proof/pass.json';
    const bytes = Buffer.from('{"verified":true}\n');
    const hash = createHash('sha256').update(bytes).digest('hex');
    writeFileSync(join(repositoryRoot, relativePath), bytes);
    const entry = { path: relativePath, sha256: hash, kind: 'retained' };
    const wrap = (artifacts) => ({ checks: [{ id: 'K3S-01', verdict: 'PASS', artifacts }] });
    await assert.rejects(verifyReleaseAggregateArtifactBytes('k3s-worktree',
      wrap([{ ...entry, path: '../escape' }]), repositoryRoot), /invalid retained artifact reference/u);
    await assert.rejects(verifyReleaseAggregateArtifactBytes('k3s-worktree',
      wrap([{ ...entry, path: '/etc/passwd' }]), repositoryRoot), /invalid retained artifact reference/u);
    await assert.rejects(verifyReleaseAggregateArtifactBytes('k3s-worktree',
      wrap([entry, entry]), repositoryRoot), /repeated retained artifact path/u);
    const alias = 'proof/alternate-hardlink.json';
    linkSync(join(repositoryRoot, relativePath), join(repositoryRoot, alias));
    await assert.rejects(verifyReleaseAggregateArtifactBytes('k3s-worktree',
      wrap([entry, { ...entry, path: alias }]), repositoryRoot), /repeated retained artifact inode/u);
    const outside = join(repositoryRoot, 'external.bin');
    writeFileSync(outside, bytes);
    symlinkSync(outside, join(repositoryRoot, 'proof', 'link.json'));
    await assert.rejects(verifyReleaseAggregateArtifactBytes('k3s-worktree',
      wrap([{ ...entry, path: 'proof/link.json' }]), repositoryRoot));
  } finally { rmSync(repositoryRoot, { recursive: true, force: true }); }
});


test('stale automated deployment promotions are retired without bypassing protected main or touching an updated PR', () => {
  const workflow = readFileSync(new URL('../.github/workflows/ace-gitops-images.yml', import.meta.url), 'utf8');
  const step = workflow.slice(workflow.indexOf('      - name: Verify the exact promotion and merge through branch protection'));
  assert.ok(step.includes('gh pr checks "$PR_URL" --required --watch --fail-fast'));
  const checkAt = step.indexOf('if [[ "$(git rev-parse origin/main)" != "$PROMOTION_BASE" ]]');
  const closeAt = step.indexOf('gh pr close "$PR_URL" --comment');
  const mergeAt = step.indexOf('gh pr merge "$PR_URL" --squash --delete-branch --match-head-commit "$PROMOTION_HEAD"');
  assert.ok(checkAt >= 0 && closeAt > checkAt && mergeAt > closeAt);
  const guarded = step.slice(checkAt, mergeAt);
  assert.ok(guarded.includes('observed_head="$(gh pr view "$PR_URL" --json headRefOid --jq'));
  assert.ok(guarded.includes('if [[ "$observed_head" == "$PROMOTION_HEAD" ]]; then'));
  assert.ok(guarded.includes('exit 1'), 'stale promotion must fail even after successfully closing its PR');
  assert.ok(!guarded.includes('gh pr merge'), 'stale branch must not merge or rebase');
  assert.equal(step.split('gh pr close "$PR_URL" --comment').length - 1, 1, 'only a single head-pinned stale promotion can be closed');
  assert.ok(!guarded.includes('--delete-branch'), 'keep the immutable rejected branch available for audit');
});
