import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const runPlan = (...args) => spawnSync(process.execPath, ['scripts/deployment-plan.mjs', ...args], {
  encoding: 'utf8',
});

const placeholderDeploymentSource = (target) => {
  const zeroDigest = 'sha256:' + '0'.repeat(64);
  const zeroSourceSha = '0'.repeat(40);
  const sourceVariable = (digestVariable) => digestVariable.replace(/_DIGEST$/u, '_SOURCE_SHA');

  return [
    `${target.imageDigestVariables.ace}: "${zeroDigest}"`,
    `${target.imageDigestVariables.bifrost}: "${zeroDigest}"`,
    `${sourceVariable(target.imageDigestVariables.ace)}: "${zeroSourceSha}"`,
    `${sourceVariable(target.imageDigestVariables.bifrost)}: "${zeroSourceSha}"`,
  ].join('\n') + '\n';
};

test('documentation-only changes select no application images', () => {
  const result = runPlan('select-images', '--changed-paths-json', JSON.stringify([
    'README.md',
    'docs/operations/local-ubuntu-nix.md',
    'infra/k8s/ace-local/kustomization.yaml',
    'infra/k8s/ace-local/flux/helmreleases.yaml',
  ]));

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { images: [] });
});

test('unclassified changed paths block image publication instead of silently skipping it', () => {
  const result = runPlan('select-images', '--changed-paths-json', JSON.stringify([
    'new-runtime-component/entrypoint.ts',
  ]));

  assert.equal(result.status, 2);
  assert.match(result.stderr, /unclassified changed path/u);
});

test('BifrГ¶st image inputs do not rebuild ACE', () => {
  const result = runPlan('select-images', '--changed-paths-json', JSON.stringify([
    'infra/k8s/ace-local/Dockerfile.bifrost',
  ]));

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { images: ['bifrost'] });
});

test('ACE source identity changes rebuild both coupled images', () => {
  const result = runPlan('select-images', '--changed-paths-json', JSON.stringify([
    'src/application/runtime-provenance.ts',
  ]));

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { images: ['ace', 'bifrost'] });
});

test('the local target resolves through a named strategy', () => {
  const result = runPlan('resolve-target', 'local-k3s');

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    targetKey: 'local-k3s',
    strategy: 'flux-kustomize',
    strategyKind: 'flux-kustomize',
    clusterPath: 'infra/k8s/flux/clusters/local-k3s',
    infrastructurePath: 'infra/k8s/flux/infrastructure/local-k3s',
    secretsPath: 'infra/k8s/flux/secrets/local-k3s',
    workloadPath: 'infra/k8s/ace-local',
    digestFile: 'infra/k8s/flux/clusters/local-k3s/apps.yaml',
    imageDigestVariables: { ace: 'ACE_IMAGE_DIGEST', bifrost: 'BIFROST_IMAGE_DIGEST' },
    platform: 'linux/amd64',
    workspaceAccess: 'read-only-host-path',
    openbaoApiAddress: 'http://127.0.0.1:8200',
    kubernetesApiAddress: 'https://127.0.0.1:6443',
  });
});

test('an unregistered deployment target fails closed', () => {
  const result = runPlan('resolve-target', 'unregistered-target');

  assert.equal(result.status, 2);
  assert.match(result.stderr, /unknown deployment target/u);
});

test('digest promotion updates only the selected deployment variable', async () => {
  const deploymentPlan = await import('../scripts/deployment-plan.mjs');
  const before = [
    'ACE_IMAGE_DIGEST: "sha256:' + '0'.repeat(64) + '"',
    'BIFROST_IMAGE_DIGEST: "sha256:' + '1'.repeat(64) + '"',
  ].join('\n') + '\n';

  const after = deploymentPlan.updateDigestVariable(before, 'ACE_IMAGE_DIGEST', 'sha256:' + 'a'.repeat(64));

  assert.equal(after, [
    'ACE_IMAGE_DIGEST: "sha256:' + 'a'.repeat(64) + '"',
    'BIFROST_IMAGE_DIGEST: "sha256:' + '1'.repeat(64) + '"',
  ].join('\n') + '\n');
});

test('digest promotion rejects malformed digests and non-unique markers', async () => {
  const deploymentPlan = await import('../scripts/deployment-plan.mjs');
  const source = 'ACE_IMAGE_DIGEST: "sha256:' + '0'.repeat(64) + '"\n';

  assert.throws(() => deploymentPlan.updateDigestVariable(source, 'ACE_IMAGE_DIGEST', 'latest'), /invalid image digest/u);
  assert.throws(() => deploymentPlan.updateDigestVariable(source + source, 'ACE_IMAGE_DIGEST', 'sha256:' + 'a'.repeat(64)), /expected exactly one image digest marker/u);
});

test('the local Flux target contains one independently updateable marker per image', async () => {
  const deploymentPlan = await import('../scripts/deployment-plan.mjs');
  const targetConfig = JSON.parse(readFileSync('infra/deployment/deployment-targets.json', 'utf8'));
  const target = targetConfig.targets['local-k3s'];
  const deployedSource = readFileSync(target.digestFile, 'utf8');
  for (const variableName of Object.values(target.imageDigestVariables)) {
    const marker = new RegExp(`^\\s*${variableName}:\\s*"sha256:[a-f0-9]{64}"`, 'gmu');
    assert.equal([...deployedSource.matchAll(marker)].length, 1, `${variableName} must occur exactly once`);
  }
  const source = placeholderDeploymentSource(target);
  const aceDigest = 'sha256:' + 'a'.repeat(64);
  const bifrostDigest = 'sha256:' + 'b'.repeat(64);

  const aceUpdated = deploymentPlan.updateDigestVariable(source, target.imageDigestVariables.ace, aceDigest);
  assert.match(aceUpdated, new RegExp(`ACE_IMAGE_DIGEST: "${aceDigest}"`, 'u'));
  assert.match(aceUpdated, /BIFROST_IMAGE_DIGEST: "sha256:0{64}"/u);
  const bothUpdated = deploymentPlan.updateDigestVariable(aceUpdated, target.imageDigestVariables.bifrost, bifrostDigest);
  assert.match(bothUpdated, new RegExp(`BIFROST_IMAGE_DIGEST: "${bifrostDigest}"`, 'u'));
});

test('Flux bootstrap rejects unpublished or placeholder image digests', async () => {
  const deploymentPlan = await import('../scripts/deployment-plan.mjs');
  const targetConfig = JSON.parse(readFileSync('infra/deployment/deployment-targets.json', 'utf8'));
  const target = targetConfig.targets['local-k3s'];
  const source = placeholderDeploymentSource(target);

  assert.throws(() => deploymentPlan.validateImageDigests('local-k3s', source), /ACE image digest is not publishable/u);
  const aceUpdated = deploymentPlan.updateDigestVariable(source, 'ACE_IMAGE_DIGEST', 'sha256:' + 'a'.repeat(64));
  const bothUpdated = deploymentPlan.updateDigestVariable(aceUpdated, 'BIFROST_IMAGE_DIGEST', 'sha256:' + 'b'.repeat(64));
  assert.deepEqual(deploymentPlan.validateImageDigests('local-k3s', bothUpdated), {
    ace: 'sha256:' + 'a'.repeat(64),
    bifrost: 'sha256:' + 'b'.repeat(64),
  });
});


test('pending selection catches up failed builds, preserves separate component sources, and ignores empty diffs', async () => {
  const { selectPendingImages, selectImageTargets, updateSourceVariable } = await import('../scripts/deployment-plan.mjs');
  const targetConfig = JSON.parse(readFileSync('infra/deployment/deployment-targets.json', 'utf8'));
  const target = targetConfig.targets['local-k3s'];
  const source = placeholderDeploymentSource(target);
  assert.deepEqual(selectPendingImages('local-k3s', source, () => { throw new Error('first publication needs no old source'); }), ['ace', 'bifrost']);
  const ace = 'a'.repeat(40);
  const bifrost = 'b'.repeat(40);
  const promoted = updateSourceVariable(updateSourceVariable(source, 'ACE_IMAGE_SOURCE_SHA', ace), 'BIFROST_IMAGE_SOURCE_SHA', bifrost);
  assert.deepEqual(selectPendingImages('local-k3s', promoted, (base) => base === ace ? [] : ['infra/k8s/ace-local/Dockerfile.bifrost']), ['bifrost']);
  assert.deepEqual(selectPendingImages('local-k3s', promoted, () => []), []);
  assert.deepEqual(selectImageTargets([]), []);
  assert.throws(() => updateSourceVariable(promoted, 'ACE_IMAGE_SOURCE_SHA', '0'.repeat(40)), /invalid image source SHA/u);
  assert.throws(() => updateSourceVariable(promoted + promoted, 'ACE_IMAGE_SOURCE_SHA', ace), /missing or duplicate/u);
});

test('prototype names do not resolve as deployment targets', async () => {
  const { resolveDeploymentTarget } = await import('../scripts/deployment-plan.mjs');
  for (const key of ['constructor', '__proto__', 'toString']) assert.throws(() => resolveDeploymentTarget(key), /unknown deployment target/u);
});
