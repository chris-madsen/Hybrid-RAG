#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInstallationToken, readGitHubAppPrivateKey } from './github-app-auth.mjs';
import { calculateDeploymentConfigSnapshotAtCommit, recordDeploymentE2eFailure, recordDeploymentE2ePass, rollbackStateToStable, validateActiveDeploymentBundle, validateDeploymentBundle, validateDeployedBundleSnapshot, hasPinnedFluxControllerIdentity, observeOciChartBinding, DeploymentInspectionBlocked, requireContainerdInspection, requireReadOnlyInspection, requirePrivateKubeconfig, restoreDeploymentBundleConfiguration, sourceContainsDeploymentRevisions, assertDeploymentEvidenceBase } from './deployment-release.mjs';
import { assertRuntimeIdentityStable, inspectProtectedPullRequest } from './protected-pr-contract.mjs';

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const targetKey = 'local-k3s';
const target = JSON.parse(readFileSync(resolve(root, 'infra/deployment/deployment-targets.json'), 'utf8')).targets[targetKey];
const fail = (message) => { throw new Error(message); };
const run = (binary, args, options = {}) => {
  const result = spawnSync(binary, args, { cwd: root, encoding: 'utf8', windowsHide: true, ...options });
  if (result.status !== 0) fail(`${binary} ${args[0] ?? ''} failed: ${(result.stderr || result.stdout || '').trim().slice(0, 1000)}`);
  return result.stdout.trim();
};
const runBytes = (binary, args, options = {}) => {
  const result = spawnSync(binary, args, { cwd: root, windowsHide: true, ...options });
  if (result.status !== 0) fail(`${binary} ${args[0] ?? ''} failed: ${String(result.stderr ?? '').slice(0, 1000)}`);
  return Buffer.from(result.stdout);
};
const git = (...args) => run('git', args);
const kubectl = (...args) => requireReadOnlyInspection('Kubernetes API inspection', () =>
  run(process.env.ACE_KUBECTL ?? 'kubectl', ['--kubeconfig', process.env.KUBECONFIG ?? `${process.env.HOME}/.config/ace/local-kubeconfig`, ...args]));
const json = (value, label) => { try { return JSON.parse(value); } catch { fail(`${label} did not return valid JSON`); } };
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const conditionReady = (resource) => resource?.status?.conditions?.some((condition) => condition.type === 'Ready' && condition.status === 'True') === true;
const revisionSha = (revision) => typeof revision === 'string' ? revision.match(/[a-f0-9]{40}/u)?.[0] ?? null : null;
const identitySnapshot = (snapshot) => ({
  deploymentVersion: snapshot.deploymentVersion,
  gitopsConfigSha256: snapshot.gitopsConfigSha256,
  fluxRevision: snapshot.fluxGitRepository.revision,
  chartArtifacts: [...snapshot.chartArtifacts].sort((a, b) => a.name.localeCompare(b.name)),
  platform: snapshot.platform,
  containers: snapshot.containers.map(({ name, namespace, pod, container, ready, imageRef, imageID, repoDigests, phase, restartCount, reason }) => ({
    name, namespace, pod, container, ready, imageRef, imageID, repoDigests: [...repoDigests].sort(), phase, restartCount, reason }))
    .sort((a, b) => `${a.namespace}/${a.pod}/${a.container}`.localeCompare(`${b.namespace}/${b.pod}/${b.container}`)),
  fluxControllers: snapshot.fluxControllers.map((controller) => ({ ...controller, repoDigests: [...controller.repoDigests].sort() }))
    .sort((a, b) => a.name.localeCompare(b.name)),
});

const inspectRepoDigests = (status) => {
  const imageId = status?.imageID?.replace(/^containerd:\/\//u, '');
  if (!imageId) return [];
  const inspected = requireContainerdInspection(() => {
    const k3sBinary = process.env.ACE_K3S ?? run('which', ['k3s']);
    return json(run('sudo', ['-n', k3sBinary, 'crictl', 'inspecti', imageId]), 'containerd image inspect');
  });
  return inspected.status?.repoDigests ?? [];
};

const targetSnapshot = (bundle, requiredRevision = bundle.sourceMainSha) => {
  const kubeconfig = process.env.KUBECONFIG ?? `${process.env.HOME}/.config/ace/local-kubeconfig`;
  requirePrivateKubeconfig(kubeconfig);
  const source = json(kubectl('get', 'gitrepository', 'hybrid-rag', '-n', 'flux-system', '-o', 'json'), 'Flux GitRepository');
  const fluxSourceSha = revisionSha(source.status?.artifact?.revision);
  const sourceAncestor = sourceContainsDeploymentRevisions(fluxSourceSha, [bundle.sourceMainSha, requiredRevision]);
  if (!fluxSourceSha) fail('Flux source revision is not an exact Git commit');
  const fluxConfig = calculateDeploymentConfigSnapshotAtCommit(targetKey, fluxSourceSha);
  const kustomizations = json(kubectl('get', 'kustomizations', '-n', 'flux-system', '-o', 'json'), 'Flux Kustomizations').items;
  const helmReleases = json(kubectl('get', 'helmreleases', '-A', '-o', 'json'), 'HelmReleases').items;
  const repositories = [
    ...json(kubectl('get', 'gitrepositories', '-n', 'flux-system', '-o', 'json'), 'Flux GitRepositories').items,
    ...json(kubectl('get', 'ocirepositories', '-n', 'flux-system', '-o', 'json'), 'Flux OCIRepositories').items,
  ];
  const fluxDeployments = json(kubectl('get', 'deployments', '-n', 'flux-system', '-o', 'json'), 'Flux controller deployments').items;
  const fluxPods = json(kubectl('get', 'pods', '-n', 'flux-system', '-o', 'json'), 'Flux controller pods').items;
  const fluxControllers = ['source-controller', 'kustomize-controller', 'helm-controller', 'notification-controller'].map((name) => {
    const deployment = fluxDeployments.find((entry) => entry.metadata.name === name);
    if (!deployment) fail(`Flux controller deployment is missing: ${name}`);
    const selector = deployment.spec.selector.matchLabels ?? {};
    const pods = fluxPods.filter((entry) => !entry.metadata.deletionTimestamp && Object.keys(selector).length > 0
      && Object.entries(selector).every(([key, value]) => entry.metadata.labels?.[key] === value));
    const pod = pods[0];
    const spec = deployment.spec.template.spec.containers?.[0];
    const podSpec = pod?.spec?.containers?.find((container) => container.name === spec?.name);
    const status = pod?.status?.containerStatuses?.find((container) => container.name === spec?.name);
    const ready = deployment.status?.observedGeneration === deployment.metadata.generation
      && deployment.status?.conditions?.some((condition) => condition.type === 'Available' && condition.status === 'True') === true
      && pods.length === 1 && pod?.status?.phase === 'Running' && podSpec?.image === spec?.image && status?.ready === true;
    return { name, ready, imageRef: podSpec?.image, imageID: status?.imageID ?? '', repoDigests: inspectRepoDigests(status) };
  });
  const resources = json(kubectl('get', 'pods', '-A', '-o', 'json'), 'Pods').items;
  const releaseNames = new Set(target.releaseBundle.requiredHelmReleases);
  const workloadPods = resources.filter((pod) => releaseNames.has(pod.metadata?.labels?.['app.kubernetes.io/instance'])
    && ['ace-local', 'external-secrets'].includes(pod.metadata?.namespace));
  const containers = workloadPods.flatMap((pod) => (pod.spec?.containers ?? []).map((spec) => {
    const status = pod.status?.containerStatuses?.find((container) => container.name === spec.name);
    const repoDigests = inspectRepoDigests(status);
    const registry = spec.image.includes('/') ? spec.image.split('/').slice(0, 2).join('/') : 'docker.io/library';
    const semanticName = registry.endsWith('/hybrid-rag-ace') || spec.image.includes('hybrid-rag-ace') ? 'ace'
      : registry.endsWith('/hybrid-rag-bifrost') || spec.image.includes('hybrid-rag-bifrost') ? 'bifrost'
        : spec.image.includes('falkordb') ? 'falkordb'
          : spec.image.includes('external-secrets') ? 'external-secrets' : null;
    if (semanticName === null) fail(`unregistered runtime container image: ${spec.image}`);
    return { name: semanticName, namespace: pod.metadata.namespace, pod: pod.metadata.name, container: spec.name,
      ready: status?.ready === true && !pod.metadata.deletionTimestamp, imageRef: spec.image, imageID: status?.imageID ?? '', repoDigests,
      phase: pod.status?.phase ?? 'Unknown', restartCount: status?.restartCount ?? 0,
      reason: status?.state?.waiting?.reason ?? status?.state?.terminated?.reason ?? (status ? null : 'MissingContainerStatus') };
  }));
  const chartBindings = [
    { name: 'app-template', sourceName: 'app-template', releases: ['ace-local-state', 'falkordb'] },
    { name: 'bifrost', sourceName: 'bifrost-chart', releases: ['bifrost'] },
    { name: 'external-secrets', sourceName: 'external-secrets-chart', releases: ['external-secrets'] },
  ];
  const charts = chartBindings.map((binding) => observeOciChartBinding(binding, repositories, helmReleases));
  const kubeNodes = json(kubectl('get', 'nodes', '-o', 'json'), 'Kubernetes nodes').items;
  const nodePlatforms = new Set(kubeNodes.map((node) => `${node.status?.nodeInfo?.operatingSystem}/${node.status?.nodeInfo?.architecture}`));
  if (nodePlatforms.size !== 1 || !nodePlatforms.has(bundle.platform.targetPlatform)) fail('local k3s node platform does not match the bundle');
  const nodeVersions = new Set(kubeNodes.map((node) => node.status?.nodeInfo?.kubeletVersion));
  if (nodeVersions.size !== 1 || kubeNodes.length === 0) fail('local k3s node runtime identity is missing or inconsistent');
  const versionAnnotations = new Set(helmReleases.filter((release) => ['ace-local-state', 'falkordb', 'bifrost'].includes(release.metadata.name))
    .map((release) => release.metadata.annotations?.['ace.local/deployment-version']).filter((value) => typeof value === 'string'));
  if (versionAnnotations.size !== 1) fail('Flux HelmRelease deployment version annotations are missing or inconsistent');
  const version = [...versionAnnotations][0];
  const actualK3s = [...nodeVersions][0].replace(/^v/u, '');
  const baoStatus = json(requireReadOnlyInspection('OpenBao status inspection', () =>
    run(process.env.ACE_BAO ?? 'bao', ['status', '-format=json'], {
      env: { ...process.env, BAO_ADDR: process.env.BAO_ADDR ?? target.openbaoApiAddress },
    })), 'OpenBao status');
  const baoVersion = baoStatus.version?.replace(/^v/u, '');
  const fluxVersion = requireReadOnlyInspection('Flux CLI inspection', () =>
    run(process.env.ACE_FLUX ?? 'flux', ['--version'])).match(/(?:flux version\s+)?v?([0-9]+\.[0-9]+\.[0-9]+(?:[-+][A-Za-z0-9.-]+)?)/u)?.[1];
  if (!baoVersion || !fluxVersion) fail('OpenBao or Flux runtime version could not be determined');
  const runtimeVersions = { k3sVersion: actualK3s, openbaoVersion: baoVersion, fluxVersion };
  return {
    deploymentVersion: version,
    gitopsConfigSha256: fluxConfig.sha256,
    fluxGitRepository: { ready: conditionReady(source), containsBundleCommit: sourceAncestor, revision: fluxSourceSha },
    kustomizations: kustomizations.map((resource) => ({ name: resource.metadata.name, ready: conditionReady(resource) })),
    helmReleases: helmReleases.filter((resource) => resource.metadata.namespace === 'ace-local' || resource.metadata.name === 'external-secrets')
      .map((resource) => ({ name: resource.metadata.name, ready: conditionReady(resource) })),
    chartArtifacts: charts,
    platform: { targetPlatform: [...nodePlatforms][0], nixFlakeLockSha256: sha256(runBytes('git', ['show', `${fluxSourceSha}:flake.lock`])), runtimeVersions },
    fluxControllers,
    containers,
    appMarker: version,
  };
};

const runSmokeSuite = () => {
  const pod = json(kubectl('get', 'pods', '-n', 'ace-local', '-l', 'app.kubernetes.io/instance=bifrost', '-o', 'json'), 'Bifröst pods').items
    .find((entry) => entry.status?.phase === 'Running' && entry.status?.containerStatuses?.some((container) => container.name === 'ace-context' && container.ready));
  if (!pod) fail('no Ready Bifröst pod has the ACE context sidecar');
  const probe = 'fetch("http://127.0.0.1:8765/internal/ace-context/v3/health",{headers:{Authorization:"Bearer "+process.env.ACE_CONTEXT_RPC_SHARED_SECRET},signal:AbortSignal.timeout(3000)}).then(async r=>{if(!r.ok)process.exitCode=1;const b=await r.json();if(b.schemaVersion!=="ace.context.v3")process.exitCode=1}).catch(()=>{process.exitCode=1})';
  run(process.env.ACE_KUBECTL ?? 'kubectl', ['--kubeconfig', process.env.KUBECONFIG ?? `${process.env.HOME}/.config/ace/local-kubeconfig`, 'exec', '-n', 'ace-local', pod.metadata.name, '-c', 'ace-context', '--', 'node', '-e', probe]);
};

const publishStateChange = async ({ state, priorState = state, bundle, result, startingMainSha, rollback = false }) => {
  const app = JSON.parse(readFileSync(resolve(root, 'infra/deployment/release-automation-app.json'), 'utf8'));
  const keyPath = process.env.ACE_GITHUB_APP_KEY_FILE ?? `/run/ace-openbao-agent-${process.env.USER}/github-app-private-key.pem`;
  const privateKey = readGitHubAppPrivateKey(keyPath);
  const { token } = await createInstallationToken({ appId: app.appId, privateKey, owner: app.owner, repository: app.repository });
  const temporary = resolve(tmpdir(), `ace-deployment-pr-${process.pid}-${Date.now()}`);
  mkdirSync(temporary, { recursive: false, mode: 0o700 });
  try {
    const checkout = resolve(temporary, 'checkout');
    run('git', ['clone', '--shared', '--no-checkout', root, checkout]);
    run('git', ['-C', checkout, 'remote', 'set-url', 'origin', `https://github.com/${app.owner}/${app.repository}.git`]);
    run('git', ['-C', checkout, 'fetch', '--no-tags', 'origin', 'main']);
    const baseSha = run('git', ['-C', checkout, 'rev-parse', 'origin/main']);
    assertDeploymentEvidenceBase(startingMainSha, baseSha);
    run('git', ['-C', checkout, 'checkout', '--detach', baseSha]);
    const baseState = JSON.parse(readFileSync(resolve(checkout, target.releaseBundle.stateFile), 'utf8'));
    if (JSON.stringify(baseState) !== JSON.stringify(priorState)) fail('main deployment release state changed during E2E');
    const branch = `automation/deployment-${rollback ? 'rollback' : `e2e-${result.result}`}-${result.version.replaceAll('.', '-')}-${Date.now()}`;
    run('git', ['-C', checkout, 'switch', '-c', branch]);

    let updatedState = state;
    if (rollback) {
      updatedState = rollbackStateToStable(updatedState, result.version);
      const stableManifest = `${target.releaseBundle.manifestDirectory}/${updatedState.stableVersion}.json`;
      const stableBundle = JSON.parse(readFileSync(resolve(checkout, stableManifest), 'utf8'));
      validateDeploymentBundle(stableBundle);
      if (!hasPinnedFluxControllerIdentity(stableBundle)) fail('automatic rollback requires a digest-bound stable Flux identity');
      const manifestCommit = run('git', ['-C', checkout, 'log', '--first-parent', '--diff-filter=A', '-1', '--format=%H', baseSha, '--', stableManifest]);
      if (!/^[a-f0-9]{40}$/u.test(manifestCommit)) fail('stable bundle manifest commit is not available on protected main history');
      const committedBundle = JSON.parse(run('git', ['-C', checkout, 'show', `${manifestCommit}:${stableManifest}`]));
      if (JSON.stringify(committedBundle) !== JSON.stringify(stableBundle)) fail('stable bundle manifest changed after promotion');
      restoreDeploymentBundleConfiguration({ checkout, bundle: stableBundle, manifestCommit });
    }
    const resultDirectory = resolve(checkout, target.releaseBundle.resultDirectory);
    mkdirSync(resultDirectory, { recursive: true });
    const resultFile = `${result.version}-${result.result}-${Date.now()}.json`;
    writeFileSync(resolve(resultDirectory, resultFile), `${JSON.stringify(result, null, 2)}\n`, { flag: 'wx' });
    writeFileSync(resolve(checkout, target.releaseBundle.stateFile), `${JSON.stringify(updatedState, null, 2)}\n`);
    if (rollback) run(process.execPath, [resolve(checkout, 'infra/deployment/deployment-release.mjs'), 'validate-active', targetKey], { cwd: checkout });
    run('git', ['-C', checkout, 'add', '--all', target.releaseBundle.stateFile, target.releaseBundle.resultDirectory]);
    run('git', ['-C', checkout, 'diff', '--cached', '--check']);
    run('git', ['-C', checkout, '-c', 'user.name=ace-cicd[bot]', '-c', 'user.email=ace-cicd[bot]@users.noreply.github.com', 'commit', '-m', rollback ? `chore(deploy): roll back failed bundle ${result.version}` : `chore(deploy): record deployment E2E ${result.result} ${result.version}`]);
    const headSha = run('git', ['-C', checkout, 'rev-parse', 'HEAD']);
    const askpass = resolve(temporary, 'askpass.sh');
    writeFileSync(askpass, '#!/bin/sh\ncase "$1" in *Username*) printf "%s\\n" x-access-token ;; *) printf "%s\\n" "$ACE_GIT_TOKEN" ;; esac\n', { mode: 0o700 });
    const gitEnv = { ...process.env, ACE_GIT_TOKEN: token, GIT_ASKPASS: askpass, GIT_TERMINAL_PROMPT: '0' };
    run('git', ['-C', checkout, 'push', 'origin', `HEAD:refs/heads/${branch}`], { env: gitEnv });
    if (!Array.isArray(app.requiredChecks) || app.requiredChecks.length === 0) fail('protected PR required-check baseline is not configured');
    const declaration = rollback ? 'rollback' : 'none';
    const title = rollback ? `chore(deploy): roll back failed bundle ${result.version}` : `chore(deploy): record ${result.result} deployment E2E ${result.version}`;
    const body = `${result.result === 'passed' ? 'Records exact-artifact local deployment E2E evidence and advances the stable release pointer.' : rollback ? 'Records the failed deployment evidence and restores the last stable bundle.' : 'Records the failed deployment; no eligible digest-bound stable bundle exists, so workloads are left untouched.'}\n\nDeployment impact: ${declaration}\nMajor version: unchanged\n\nExact source: ${result.sourceMainSha}\nBundle: ${result.version}\nConfig SHA-256: ${result.gitopsConfigSha256}`;
    const api = async (method, path, requestBody = undefined) => {
      let response;
      try {
        response = await fetch(`https://api.github.com${path}`, {
          method,
          headers: {
            accept: 'application/vnd.github+json',
            authorization: `Bearer ${token}`,
            'x-github-api-version': '2022-11-28',
            ...(requestBody === undefined ? {} : { 'content-type': 'application/json' }),
          },
          ...(requestBody === undefined ? {} : { body: JSON.stringify(requestBody) }),
          signal: AbortSignal.timeout(15_000),
        });
      } catch {
        fail(`GitHub ${method} request failed; deployment PR state was not confirmed`);
      }
      if (!response.ok) fail(`GitHub ${method} request failed with status ${response.status}`);
      try { return await response.json(); } catch { fail(`GitHub ${method} response was not valid JSON`); }
    };
    const pullRequest = await api('POST', `/repos/${app.owner}/${app.repository}/pulls`, {
      title, head: branch, base: 'main', body, maintainer_can_modify: false,
    });
    if (!Number.isSafeInteger(pullRequest.number) || typeof pullRequest.html_url !== 'string'
      || pullRequest.head?.sha !== headSha) fail('GitHub created a deployment PR with an unexpected identity');
    const prUrl = pullRequest.html_url;
    const deadline = Date.now() + 15 * 60_000;
    let passedChecks = false;
    while (Date.now() < deadline) {
      const currentPr = await api('GET', `/repos/${app.owner}/${app.repository}/pulls/${pullRequest.number}`);
      const currentHead = currentPr.head?.sha;
      if (currentPr.base?.ref !== 'main') fail('deployment result PR base changed away from protected main');
      run('git', ['-C', checkout, 'fetch', '--no-tags', 'origin', 'main']);
      const mainRef = await api('GET', `/repos/${app.owner}/${app.repository}/git/ref/heads/main`);
      const currentBase = mainRef.object?.sha;
      const response = await api('GET', `/repos/${app.owner}/${app.repository}/commits/${headSha}/check-runs?per_page=100`);
      if (!Array.isArray(response.check_runs)) fail('GitHub check-run response is malformed; leaving the deployment result PR open');
      const latestByName = new Map();
      for (const check of response.check_runs ?? []) {
        const previous = latestByName.get(check.name);
        if (previous === undefined || check.id > previous.id) latestByName.set(check.name, check);
      }
      const checks = [...latestByName.values()].map((check) => ({
        name: check.name,
        bucket: check.status !== 'completed' ? 'pending'
          : check.conclusion === 'success' ? 'pass'
            : check.conclusion === 'skipped' || check.conclusion === 'neutral' ? 'skipping'
              : check.conclusion === 'cancelled' ? 'cancel' : 'fail',
      }));
      if (inspectProtectedPullRequest({ expectedHead: headSha, currentHead, expectedBase: baseSha, currentBase, requiredChecks: app.requiredChecks, checks })) { passedChecks = true; break; }
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 5000));
    }
    if (!passedChecks) fail('required checks did not pass within 15 minutes; leaving the deployment result PR open');
    run('git', ['-C', checkout, 'fetch', '--no-tags', 'origin', 'main']);
    if (run('git', ['-C', checkout, 'rev-parse', 'origin/main']) !== baseSha) fail('main advanced during deployment result checks; leaving PR open');
    const merge = await api('PUT', `/repos/${app.owner}/${app.repository}/pulls/${pullRequest.number}/merge`, { sha: headSha, merge_method: 'squash' });
    if (merge.merged !== true || !/^[a-f0-9]{40}$/u.test(merge.sha ?? '')) fail('GitHub did not confirm the protected deployment PR merge identity');
    return { prUrl, state: updatedState, mergeSha: merge.sha };
  } finally {
    const remove = spawnSync(process.platform === 'win32' ? 'powershell.exe' : 'rm', process.platform === 'win32' ? ['-NoProfile', '-Command', `Remove-Item -LiteralPath '${temporary.replaceAll("'", "''")}' -Recurse -Force`] : ['-rf', '--', temporary], { cwd: root, encoding: 'utf8', windowsHide: true });
    if (remove.status !== 0) process.stderr.write('Temporary deployment PR checkout cleanup failed.\n');
  }
};

const main = async () => {
  const argv = process.argv.slice(2);
  const versionIndex = argv.indexOf('--version');
  const version = versionIndex >= 0 ? argv[versionIndex + 1] : undefined;
  if (!version || argv.filter((arg) => arg === '--version').length !== 1) fail('usage: e2e-gitops-local.mjs --version <major.infra.logic> [--suite deployment-smoke]');
  const suiteIndex = argv.indexOf('--suite');
  const suite = suiteIndex < 0 ? 'deployment-smoke' : argv[suiteIndex + 1];
  if (suite !== 'deployment-smoke' || argv.some((arg) => !['--version', version, '--suite', suite].includes(arg))) fail('only the built-in deployment-smoke suite is available');
  if (git('status', '--porcelain', '--untracked-files=all') !== '') fail('E2E requires a clean release checkout');
  if (git('branch', '--show-current') !== 'main') fail('E2E must run from the protected main branch');
  git('fetch', '--no-tags', 'origin', 'main');
  const startingMainSha = git('rev-parse', 'HEAD');
  if (git('rev-parse', 'origin/main') !== startingMainSha) fail('E2E checkout is not the current protected main head');
  const { state, bundle } = validateActiveDeploymentBundle(targetKey);
  if (state.activeVersion !== version) fail(`requested ${version}, but active release bundle is ${state.activeVersion}`);
  const startedAt = new Date();
  let observedBefore;
  let observedAfter;
  let e2eFailure;
  try {
    if (!hasPinnedFluxControllerIdentity(bundle)) throw new DeploymentInspectionBlocked('historical Flux tags cannot prove exact runtime identity; promote a digest-bound bundle');
    const before = targetSnapshot(bundle);
    observedBefore = identitySnapshot(before);
    validateDeployedBundleSnapshot(bundle, before);
    runSmokeSuite();
    const after = targetSnapshot(bundle);
    observedAfter = identitySnapshot(after);
    validateDeployedBundleSnapshot(bundle, after);
    assertRuntimeIdentityStable(identitySnapshot(before), identitySnapshot(after));
    git('fetch', '--no-tags', 'origin', 'main');
    assertDeploymentEvidenceBase(startingMainSha, git('rev-parse', 'origin/main'));
  } catch (error) {
    e2eFailure = error;
  }
  // Also bind failures: a stale failure must not reject images or roll back
  // a newer main even when the release-state JSON has not changed yet.
  try {
    git('fetch', '--no-tags', 'origin', 'main');
    assertDeploymentEvidenceBase(startingMainSha, git('rev-parse', 'origin/main'));
  } catch (error) {
    e2eFailure = error instanceof DeploymentInspectionBlocked ? error
      : new DeploymentInspectionBlocked('could not confirm current protected main after E2E');
  }
  if (e2eFailure === undefined) {
    const result = { schemaVersion: 1, result: 'passed', version, sourceMainSha: bundle.sourceMainSha, gitopsConfigSha256: bundle.gitopsConfigSha256, startedAt: startedAt.toISOString(), finishedAt: new Date().toISOString(), suite, observedBefore, observedAfter };
    const stableState = recordDeploymentE2ePass(state, version);
    await publishStateChange({ state: stableState, priorState: state, bundle, result, startingMainSha });
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return;
  }

  if (e2eFailure instanceof DeploymentInspectionBlocked) {
    // An unavailable inspection does not justify rejecting a source or
    // rolling back a deployment. Preserve the existing release state.
    process.stdout.write(JSON.stringify({
      schemaVersion: 1, result: 'blocked', version, sourceMainSha: bundle.sourceMainSha,
      gitopsConfigSha256: bundle.gitopsConfigSha256, startedAt: startedAt.toISOString(),
      finishedAt: new Date().toISOString(), suite, failure: e2eFailure.message,
      ...(observedBefore === undefined ? {} : { observedBefore }),
      ...(observedAfter === undefined ? {} : { observedAfter }),
    }) + '\n');
    process.exitCode = 2;
    return;
  }
  const failedSources = Object.fromEntries(bundle.images.filter((image) => bundle.selectedImages.includes(image.name)).map((image) => [image.name, image.sourceSha]));
  const failedState = recordDeploymentE2eFailure(state, version, failedSources);
  const result = { schemaVersion: 1, result: 'failed', version, sourceMainSha: bundle.sourceMainSha, gitopsConfigSha256: bundle.gitopsConfigSha256, startedAt: startedAt.toISOString(), finishedAt: new Date().toISOString(), suite, failure: e2eFailure.message, failedSources, ...(observedBefore === undefined ? {} : { observedBefore }), ...(observedAfter === undefined ? {} : { observedAfter }) };
  if (failedState.stableVersion === null || failedState.failedVersions.includes(failedState.stableVersion)) {
    await publishStateChange({ state: failedState, priorState: state, bundle, result, startingMainSha });
    fail(`E2E failed and no eligible stable bundle exists; recorded failure without changing workloads: ${e2eFailure.message}`);
  }
  const stableBundle = JSON.parse(readFileSync(resolve(root, target.releaseBundle.manifestDirectory, `${failedState.stableVersion}.json`), 'utf8'));
  validateDeploymentBundle(stableBundle);
  if (!hasPinnedFluxControllerIdentity(stableBundle)) {
    await publishStateChange({ state: failedState, priorState: state, bundle, result, startingMainSha });
    fail('E2E failed; historical stable bundle lacks immutable Flux identity. Failure recorded without automatic rollback; operator review required.');
  }
  const rollback = await publishStateChange({ state: failedState, priorState: state, bundle, result, startingMainSha, rollback: true });
  const deadline = Date.now() + 15 * 60_000;
  let restored = false;
  while (Date.now() < deadline) {
    try {
      // The rollback PR was published from a separate clone. Fetch its
      // protected merge revision into this read-only checkout before checking
      // Flux, and require Flux to have observed the rollback itself.
      git('fetch', '--no-tags', 'origin', 'main');
      const snapshot = targetSnapshot(stableBundle, rollback.mergeSha);
      validateDeployedBundleSnapshot(stableBundle, snapshot);
      restored = true;
      break;
    } catch { await new Promise((resolvePromise) => setTimeout(resolvePromise, 10_000)); }
  }
  if (!restored) fail(`rollback PR merged (${rollback.prUrl}), but Flux did not verify stable ${stableBundle.version} within 15 minutes`);
  fail(`E2E failed; rollback PR merged (${rollback.prUrl}) and stable ${stableBundle.version} was verified: ${e2eFailure.message}`);
};

main().catch((error) => {
  process.stderr.write(`GitOps deployment E2E failed: ${error.message}\n`);
  process.exitCode = 1;
});
