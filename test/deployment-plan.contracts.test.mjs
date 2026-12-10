import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const runPlan = (...args) => spawnSync(process.execPath, ['scripts/deployment-plan.mjs', ...args], {
  encoding: 'utf8',
});

test('PR CI selects bounded contracts for local and Harbor manifests; Flux rendering is full-only', () => {
  const workflow = readFileSync('.github/workflows/ace-contracts.yml', 'utf8');
  const caseBranch = workflow.match(
    /^\s{14}(infra\/k8s\/ace-local\/\*\|infra\/k8s\/harbor-sandbox\/\*\|infra\/k8s\/app-template\.oci-ref\|test\/flux-manifests\.sh\|test\/flux-obsolete-source-cleanup\.sh\))\n\s+#[^\n]*\n\s+#[^\n]*\n\s+node=true; local_environment=true ;;/mu,
  );
  assert.ok(caseBranch, 'Flux-rendered manifests must opt into bounded deployment contracts');
  for (const fragment of [
    'infra/k8s/ace-local/*',
    'infra/k8s/harbor-sandbox/*',
    'infra/k8s/app-template.oci-ref',
    'test/flux-manifests.sh',
    'test/flux-obsolete-source-cleanup.sh',
  ]) assert.ok(caseBranch[1].includes(fragment), fragment);
  assert.ok(workflow.includes("- name: Render Flux target manifests without applying them to a cluster\n        if: github.event_name == 'schedule' || github.event_name == 'workflow_dispatch'"));
  assert.ok(workflow.includes('ACE_TEST_HELM_RENDER: "0"'), 'PR verification must not fetch/render Helm charts');
  assert.ok(workflow.includes('nix develop .#default --no-write-lock-file --command bash test/flux-manifests.sh'));
  // Validate Bash's actual case-glob semantics, including nested Helm files.
  // A text-only assertion of the source patterns would not prove they match.
  for (const path of [
    'infra/k8s/ace-local/flux/helmreleases.yaml',
    'infra/k8s/harbor-sandbox/runs/r25/run-manifest.json',
    'infra/k8s/app-template.oci-ref',
    'test/flux-manifests.sh',
    'test/flux-obsolete-source-cleanup.sh',
  ]) {
    const matched = spawnSync('bash', ['-c',
      'case "$1" in ' + caseBranch[1] + ' exit 0 ;; *) exit 1 ;; esac', '--', path]);
    assert.equal(matched.status, 0, path);
  }
  const unrelated = spawnSync('bash', ['-c',
    'case "$1" in ' + caseBranch[1] + ' exit 0 ;; *) exit 1 ;; esac', '--', 'docs/readme.md']);
  assert.equal(unrelated.status, 1, 'documentation must not trigger deployment contracts');
});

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

test('release metadata, PR policy and E2E tooling do not rebuild runtime images', async () => {
  const { selectImageTargets } = await import('../scripts/deployment-plan.mjs');
  assert.deepEqual(selectImageTargets([
    'infra/release/deployment-impact.json',
    'infra/deployment/deployment-release.mjs',
    'infra/deployment/github-app-auth.mjs',
    '.github/PULL_REQUEST_TEMPLATE.md',
    'test/deployment-release.contracts.test.mjs',
  ]), []);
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

test('host Nix service edits do not rebuild BifrГ¶st; the isolated pinned build shell does', () => {
  assert.deepEqual(JSON.parse(runPlan('select-images', '--changed-paths-json', JSON.stringify(['nix/local-environment.nix'])).stdout), { images: ['ace'] });
  assert.deepEqual(JSON.parse(runPlan('select-images', '--changed-paths-json', JSON.stringify(['nix/codebase-memory.nix'])).stdout), { images: ['ace'] });
  assert.deepEqual(JSON.parse(runPlan('select-images', '--changed-paths-json', JSON.stringify(['flake.lock'])).stdout), { images: ['ace', 'bifrost'] });
  assert.deepEqual(JSON.parse(runPlan('select-images', '--changed-paths-json', JSON.stringify(['nix/bifrost-build.nix'])).stdout), { images: ['bifrost'] });
});

test('host OpenBao helper changes do not rebuild the BifrГ¶st image', () => {
  assert.deepEqual(JSON.parse(runPlan('select-images', '--changed-paths-json', JSON.stringify(['scripts/openbao-host-manager.sh'])).stdout), { images: ['ace'] });
});

test('ordinary TypeScript runtime changes rebuild ACE only', async () => {
  const { selectImageTargets } = await import('../scripts/deployment-plan.mjs');
  for (const path of ['src/application/runtime-provenance.ts', 'src/domain/sensitive-text.ts', 'src/new-runtime.ts']) {
    assert.deepEqual(selectImageTargets([path]), ['ace'], path);
  }
});

test('shared wire contracts and build recipe changes rebuild both images', async () => {
  const { selectImageTargets } = await import('../scripts/deployment-plan.mjs');
  for (const path of [
    'src/generated/ace-context/v3/types.gen.ts', 'src/transport/context-rpc-http.ts',
    'src/domain/gateway-request-binding.ts', 'typespec/context-v3.tsp',
    'typespec/generated/schema/ProjectionRequest.json', '.github/workflows/ace-gitops-images.yml',
    'integrations/bifrost/ace-connector/plugin/main.go',
  ]) assert.deepEqual(selectImageTargets([path]), ['ace', 'bifrost'], path);
});

test('CI-only scripts do not trigger builds but runtime scripts still do', async () => {
  const { selectImageTargets } = await import('../scripts/deployment-plan.mjs');
  for (const path of [
    'scripts/deployment-plan.mjs', 'scripts/ghcr-retention.mjs', 'scripts/run-affected-tests.mjs',
  ]) {
    assert.deepEqual(selectImageTargets([path]), [], path);
    assert.deepEqual(selectImageTargets([path + '.new']), ['ace'], path);
  }
  assert.deepEqual(selectImageTargets(['scripts/generate-runtime-provenance.mjs']), ['ace']);
  assert.deepEqual(selectImageTargets(['scripts/build-bifrost-subscriber-server.sh']), ['ace', 'bifrost']);
  assert.deepEqual(selectImageTargets(['scripts/deployment-plan.mjs', 'src/domain/sensitive-text.ts']), ['ace']);
  assert.deepEqual(selectImageTargets(['src/domain/sensitive-text.ts', 'infra/k8s/ace-local/Dockerfile.bifrost']), ['ace', 'bifrost']);
  assert.throws(() => selectImageTargets(['scripts/deployment-plan.mjs', 'unclassified/new']), /unclassified changed path/u);
});

test('every tracked repository path is classified', async () => {
  const { selectImageTargets } = await import('../scripts/deployment-plan.mjs');
  const result = spawnSync('git', ['ls-files', '-z'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotThrow(() => selectImageTargets(result.stdout.split('\0').filter(Boolean)));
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
    releaseBundle: {
      manifestDirectory: 'infra/deployment/releases/local-k3s/versions',
      stateFile: 'infra/deployment/releases/local-k3s/state.json',
      resultDirectory: 'infra/deployment/releases/local-k3s/e2e-results',
      bootstrapBaselineFile: 'infra/deployment/releases/local-k3s/bootstrap-baseline.json',
      versionPolicyFile: 'infra/deployment/releases/local-k3s/version-policy.json',
      initialVersion: '0.0.0',
      versionVariable: 'ACE_DEPLOYMENT_VERSION',
      configurationPaths: [
        'infra/k8s/flux/clusters/local-k3s/namespace.yaml',
        'infra/k8s/flux/clusters/local-k3s/deployment-owner.yaml',
        'infra/k8s/flux/clusters/local-k3s/sources.yaml',
        'infra/k8s/flux/clusters/local-k3s/kustomizations.yaml',
        'infra/k8s/flux/clusters/local-k3s/flux-system/',
        'infra/k8s/flux/infrastructure/local-k3s/',
        'infra/k8s/flux/secrets/local-k3s/',
        'infra/k8s/ace-local/',
        'infra/k8s/app-template.oci-ref',
        'infra/deployment/deployment-targets.json',
        'infra/deployment/release-automation-app.json',
        'infra/deployment/platform-runtime.json',
        'nix/local-environment.nix',
        'scripts/openbao-host-manager.sh',
        'scripts/bootstrap-openbao-local.sh',
        'scripts/openbao-local-root-token.sh',
        'scripts/bootstrap-flux-local.sh',
        'scripts/pin-flux-controller-images.mjs',
        'scripts/apply-source-controller-memory-policy.sh',
        'infra/k8s/flux/controller-image-pins.json',
        'infra/k8s/flux/clusters/local-k3s/source-controller-memory.yaml',
        'flake.nix',
        'flake.lock',
      ],
      requiredImages: ['ace', 'bifrost', 'falkordb', 'external-secrets'],
      requiredCharts: ['bifrost', 'app-template', 'external-secrets'],
      requiredWorkloads: ['ace-local-state', 'falkordb', 'bifrost'],
      requiredKustomizations: ['flux-system', 'ace-local-infrastructure', 'ace-local-secrets', 'ace-local-apps'],
      requiredHelmReleases: ['ace-local-state', 'falkordb', 'bifrost', 'external-secrets'],
    },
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

// Bootstrap fixtures are independent of mutable, promoted deployment state.
const unpublishedManifest = [
  'ACE_IMAGE_DIGEST: "sha256:' + '0'.repeat(64) + '"',
  'BIFROST_IMAGE_DIGEST: "sha256:' + '0'.repeat(64) + '"',
  'ACE_IMAGE_SOURCE_SHA: "' + '0'.repeat(40) + '"',
  'BIFROST_IMAGE_SOURCE_SHA: "' + '0'.repeat(40) + '"',
].join('\n') + '\n';

test('the local Flux target contains one independently updateable marker per image', async () => {
  const { updateDigestVariable, updateSourceVariable } = await import('../scripts/deployment-plan.mjs');
  const targetConfig = JSON.parse(readFileSync('infra/deployment/deployment-targets.json', 'utf8'));
  const target = targetConfig.targets['local-k3s'];
  const source = readFileSync(target.digestFile, 'utf8');
  for (const [image, variable] of Object.entries(target.imageDigestVariables)) {
    const sourceVariable = variable.replace('_DIGEST', '_SOURCE_SHA');
    const digestMarker = new RegExp('^([ \\t]*' + variable + ': *)"sha256:([a-f0-9]{64})" *$', 'gmu');
    const sourceMarker = new RegExp('^([ \\t]*' + sourceVariable + ': *)"([a-f0-9]{40})" *$', 'gmu');
    const digests = [...source.matchAll(digestMarker)];
    const sources = [...source.matchAll(sourceMarker)];
    assert.equal(digests.length, 1, image);
    assert.equal(sources.length, 1, image);
    assert.equal(/^0{64}$/u.test(digests[0][2]), /^0{40}$/u.test(sources[0][2]), 'digest and source must be promoted together');
    const digest = 'sha256:' + (digests[0][2] === 'a'.repeat(64) ? 'b' : 'a').repeat(64);
    const sha = (sources[0][2] === 'a'.repeat(40) ? 'b' : 'a').repeat(40);
    const updated = updateSourceVariable(updateDigestVariable(source, variable, digest), sourceVariable, sha);
    assert.notEqual(updated, source);
    assert.equal(updated, source.replace(digestMarker, (_, prefix) => prefix + '"' + digest + '"')
      .replace(sourceMarker, (_, prefix) => prefix + '"' + sha + '"'));
  }
});

test('Flux bootstrap rejects unpublished or placeholder image digests', async () => {
  const { validateImageDigests, updateDigestVariable } = await import('../scripts/deployment-plan.mjs');
  const aceDigest = 'sha256:' + 'a'.repeat(64);
  const bifrostDigest = 'sha256:' + 'b'.repeat(64);
  assert.throws(() => validateImageDigests('local-k3s', unpublishedManifest), /ACE image digest is not publishable/u);
  const aceUpdated = updateDigestVariable(unpublishedManifest, 'ACE_IMAGE_DIGEST', aceDigest);
  assert.throws(() => validateImageDigests('local-k3s', aceUpdated), /BIFROST image digest is not publishable/u);
  const bothUpdated = updateDigestVariable(aceUpdated, 'BIFROST_IMAGE_DIGEST', bifrostDigest);
  assert.deepEqual(validateImageDigests('local-k3s', bothUpdated), { ace: aceDigest, bifrost: bifrostDigest });
});

test('pending selection catches up failed builds, preserves separate component sources, and ignores empty diffs', async () => {
  const { selectPendingImages, selectImageTargets, updateSourceVariable } = await import('../scripts/deployment-plan.mjs');
  const source = unpublishedManifest;
  assert.deepEqual(selectPendingImages('local-k3s', source, () => { throw new Error('first publication needs no old source'); }), ['ace', 'bifrost']);
  const ace = 'a'.repeat(40);
  const bifrost = 'b'.repeat(40);
  const partial = updateSourceVariable(source, 'ACE_IMAGE_SOURCE_SHA', ace);
  assert.deepEqual(selectPendingImages('local-k3s', partial, (base) => { assert.equal(base, ace); return []; }), ['bifrost']);
  const promoted = updateSourceVariable(partial, 'BIFROST_IMAGE_SOURCE_SHA', bifrost);
  assert.deepEqual(selectPendingImages('local-k3s', promoted, (base) => base === ace ? [] : ['infra/k8s/ace-local/Dockerfile.bifrost']), ['bifrost']);
  assert.deepEqual(selectPendingImages('local-k3s', promoted, (base) => base === ace ? ['src/domain/sensitive-text.ts'] : []), ['ace']);
  assert.deepEqual(selectPendingImages('local-k3s', promoted, () => ['scripts/ghcr-retention.mjs']), []);
  assert.deepEqual(selectPendingImages('local-k3s', promoted, () => []), []);
  const rejectedAceSource = 'c'.repeat(40);
  const currentHead = 'd'.repeat(40);
  const afterRollback = (base) => base === ace ? ['src/domain/sensitive-text.ts', 'docs/rollback.md']
    : base === rejectedAceSource ? ['docs/rollback.md'] : [];
  assert.deepEqual(selectPendingImages('local-k3s', promoted, afterRollback, { ace: rejectedAceSource }), []);
  assert.deepEqual(selectPendingImages('local-k3s', promoted, (base) => base === ace ? ['src/domain/sensitive-text.ts', 'docs/rollback.md']
    : base === rejectedAceSource ? ['src/domain/sensitive-text.ts'] : [], { ace: rejectedAceSource }), ['ace']);
  assert.throws(() => selectPendingImages('local-k3s', promoted, () => [], { ace: 'not-a-commit' }), /invalid rejected source SHA/u);
  assert.match(currentHead, /^[a-f0-9]{40}$/u);
  assert.deepEqual(selectImageTargets([]), []);
  assert.throws(() => updateSourceVariable(promoted, 'ACE_IMAGE_SOURCE_SHA', '0'.repeat(40)), /invalid image source SHA/u);
  assert.throws(() => updateSourceVariable(promoted + promoted, 'ACE_IMAGE_SOURCE_SHA', ace), /missing or duplicate/u);
});

test('prototype names do not resolve as deployment targets', async () => {
  const { resolveDeploymentTarget } = await import('../scripts/deployment-plan.mjs');
  for (const key of ['constructor', '__proto__', 'toString']) assert.throws(() => resolveDeploymentTarget(key), /unknown deployment target/u);
});
