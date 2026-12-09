#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, linkSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { selectPendingImages } from '../../scripts/deployment-plan.mjs';

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const readJson = (relativePath) => JSON.parse(readFileSync(resolve(root, relativePath), 'utf8'));
const deploymentTargets = readJson('infra/deployment/deployment-targets.json');
const impactConfig = readJson('infra/release/deployment-impact.json');
const imageBuildInputs = readJson('infra/release/image-build-inputs.json');
const allowedImpacts = new Set(['none', 'infrastructure', 'business-logic', 'both']);
const resolveTarget = (targetKey) => {
  if (typeof targetKey !== 'string' || !Object.hasOwn(deploymentTargets.targets, targetKey)) throw new Error(`unknown deployment target: ${targetKey}`);
  const target = deploymentTargets.targets[targetKey];
  if (!Object.hasOwn(deploymentTargets.strategies, target.strategy)) throw new Error(`unknown deployment strategy for target: ${targetKey}`);
  return { targetKey, ...target };
};
const parseVersion = (value) => {
  if (typeof value !== 'string' || !/^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/u.test(value)) {
    throw new TypeError('invalid deployment version; expected major.infra.logic');
  }
  const [major, infrastructure, logic] = value.split('.').map(Number);
  if (![major, infrastructure, logic].every(Number.isSafeInteger)) throw new TypeError('deployment version counter is out of range');
  return { major, infrastructure, logic };
};

const pathMatches = (path, rulePath) => rulePath.endsWith('/') ? path.startsWith(rulePath) : path === rulePath;
const explicitImpact = (path) => {
  const matches = impactConfig.rules.filter((rule) => pathMatches(path, rule.path));
  if (matches.length > 0) {
    const mostSpecific = Math.max(...matches.map((rule) => rule.path.length));
    const impacts = new Set(matches.filter((rule) => rule.path.length === mostSpecific).map((rule) => rule.impact));
    if (impacts.size !== 1) throw new Error(`ambiguous deployment impact rules for path: ${path}`);
    const [impact] = impacts;
    if (!allowedImpacts.has(impact)) throw new Error(`invalid deployment impact rule for path: ${path}`);
    return impact;
  }

  const componentInputs = Object.entries(imageBuildInputs.images).flatMap(([component, inputs]) => inputs
    .filter((input) => pathMatches(path, input) && !imageBuildInputs.imageExclusions[component].includes(path)));
  if (componentInputs.length > 0) return 'business-logic';
  if (imageBuildInputs.nonImageInputs.some((input) => pathMatches(path, input))) return 'none';
  throw new Error(`unclassified deployment impact path: ${path}`);
};

export const classifyDeploymentImpact = (changedPaths) => {
  if (!Array.isArray(changedPaths) || changedPaths.some((path) => typeof path !== 'string' || path.length === 0 || path.startsWith('/'))) {
    throw new TypeError('changed paths must be non-empty repository-relative strings');
  }
  const impacts = new Set(changedPaths.map(explicitImpact));
  const infrastructure = impacts.has('infrastructure');
  const logic = impacts.has('business-logic');
  if (infrastructure && logic) return 'both';
  if (infrastructure) return 'infrastructure';
  if (logic) return 'business-logic';
  return 'none';
};

export const calculateNextDeploymentVersion = (currentVersion, impact, requestedMajor = undefined) => {
  const current = parseVersion(currentVersion);
  if (!allowedImpacts.has(impact)) throw new TypeError('invalid deployment impact');
  if (requestedMajor !== undefined) {
    if (!Number.isSafeInteger(requestedMajor) || requestedMajor < current.major) throw new TypeError('major version must not decrease');
    if (requestedMajor > current.major) return `${requestedMajor}.0.0`;
  }
  if (impact === 'none') return currentVersion;
  const infrastructure = current.infrastructure + (impact === 'infrastructure' || impact === 'both' ? 1 : 0);
  const logic = current.logic + (impact === 'business-logic' || impact === 'both' ? 1 : 0);
  return `${current.major}.${infrastructure}.${logic}`;
};

const validateReleaseState = (state) => {
  if (state === null || typeof state !== 'object' || Array.isArray(state) || state.schemaVersion !== 1
    || typeof state.targetKey !== 'string' || !Array.isArray(state.failedVersions)) {
    throw new TypeError('invalid deployment release state');
  }
  const target = resolveTarget(state.targetKey);
  if (target.releaseBundle === undefined) {
    throw new Error(`unknown deployment release-state target: ${state.targetKey}`);
  }
  const highest = parseVersion(state.highestAssignedVersion);
  if (state.lastSourceSha !== null && state.lastSourceSha !== undefined && !isGitSha(state.lastSourceSha)) {
    throw new TypeError('deployment release state source SHA is invalid');
  }
  for (const field of ['activeVersion', 'stableVersion']) {
    if (state[field] !== null) {
      const current = parseVersion(state[field]);
      if (current.major > highest.major || (current.major === highest.major
        && (current.infrastructure > highest.infrastructure || (current.infrastructure === highest.infrastructure && current.logic > highest.logic)))) {
        throw new Error(`${field} exceeds the highest assigned deployment version`);
      }
    }
  }
  if (new Set(state.failedVersions).size !== state.failedVersions.length) throw new Error('failed deployment versions must be unique');
  for (const version of state.failedVersions) parseVersion(version);
  const rejectedSources = state.rejectedSources ?? {};
  if (rejectedSources === null || typeof rejectedSources !== 'object' || Array.isArray(rejectedSources)) throw new TypeError('rejected deployment sources are invalid');
  for (const [component, sourceSha] of Object.entries(rejectedSources)) {
    if (!['ace', 'bifrost'].includes(component) || !isGitSha(sourceSha) || /^0{40}$/u.test(sourceSha)) {
      throw new TypeError(`rejected deployment source is invalid for ${component}`);
    }
  }
  return state;
};

export const validateDeploymentReleaseState = (state) => validateReleaseState(state) === state;

export const createInitialReleaseState = (targetKey) => {
  const target = resolveTarget(targetKey);
  const initialVersion = target.releaseBundle?.initialVersion;
  const policy = readJson(target.releaseBundle.versionPolicyFile);
  parseVersion(initialVersion);
  if (policy.schemaVersion !== 1 || !Number.isSafeInteger(policy.major) || policy.major < 0 || !isGitSha(policy.initialSourceSha)) {
    throw new Error('deployment version policy is invalid');
  }
  return {
    schemaVersion: 1,
    targetKey,
    highestAssignedVersion: initialVersion,
    activeVersion: null,
    stableVersion: null,
    failedVersions: [],
    rejectedSources: {},
    lastSourceSha: policy.initialSourceSha,
  };
};

export const allocateDeploymentVersion = (state, impact, requestedMajor = undefined, promotedSources = {}, sourceMainSha = undefined) => {
  validateReleaseState(state);
  if (impact === 'none') throw new Error('no deployment version is allocated for no-impact changes');
  if (sourceMainSha !== undefined && !isGitSha(sourceMainSha)) throw new TypeError('release source must be an exact Git SHA');
  const version = calculateNextDeploymentVersion(state.highestAssignedVersion, impact, requestedMajor);
  if (promotedSources === null || typeof promotedSources !== 'object' || Array.isArray(promotedSources)) {
    throw new TypeError('promoted source identities must be an object');
  }
  const rejectedSources = { ...(state.rejectedSources ?? {}) };
  for (const [component, sourceSha] of Object.entries(promotedSources)) {
    if (!['ace', 'bifrost'].includes(component) || !isGitSha(sourceSha) || /^0{40}$/u.test(sourceSha)) {
      throw new TypeError(`promoted source SHA is invalid for ${component}`);
    }
    delete rejectedSources[component];
  }
  return {
    version,
    state: { ...state, highestAssignedVersion: version, activeVersion: version, rejectedSources, ...(sourceMainSha === undefined ? {} : { lastSourceSha: sourceMainSha }) },
  };
};

export const assertDeploymentEvidenceBase = (expected, observed) => {
  if (!isGitSha(expected) || observed !== expected) {
    throw new DeploymentInspectionBlocked('main advanced during E2E; refusing to publish stale evidence');
  }
};

export const recordDeploymentE2ePass = (state, version) => {
  validateReleaseState(state);
  parseVersion(version);
  if (state.activeVersion !== version) throw new Error('E2E result does not match the active deployment version');
  if (state.failedVersions.includes(version)) throw new Error('failed deployment version cannot become stable; promote a new bundle');
  return { ...state, stableVersion: version };
};

export const recordDeploymentE2eFailure = (state, version, failedSources = {}) => {
  validateReleaseState(state);
  parseVersion(version);
  if (state.activeVersion !== version) throw new Error('E2E result does not match the active deployment version');
  if (failedSources === null || typeof failedSources !== 'object' || Array.isArray(failedSources)) throw new TypeError('failed source identities are invalid');
  const rejectedSources = { ...(state.rejectedSources ?? {}) };
  for (const [component, sourceSha] of Object.entries(failedSources)) {
    if (!['ace', 'bifrost'].includes(component) || !isGitSha(sourceSha) || /^0{40}$/u.test(sourceSha)) {
      throw new TypeError(`failed source SHA is invalid for ${component}`);
    }
    rejectedSources[component] = sourceSha;
  }
  if (state.failedVersions.includes(version)) return { ...state, rejectedSources };
  return { ...state, failedVersions: [...state.failedVersions, version], rejectedSources };
};

export const rollbackStateToStable = (state, failedVersion) => {
  validateReleaseState(state);
  if (state.activeVersion !== failedVersion || !state.failedVersions.includes(failedVersion)) {
    throw new Error('rollback requires the active failed deployment version');
  }
  if (state.stableVersion === null || state.failedVersions.includes(state.stableVersion)) {
    throw new Error('no stable deployment version exists that has not failed; refusing an unverified rollback');
  }
  return { ...state, activeVersion: state.stableVersion };
};

export const parseDeploymentImpactDeclaration = (body) => {
  if (typeof body !== 'string') throw new TypeError('pull request body is required');
  const impactLines = [...body.matchAll(/^Deployment impact: ([^\r\n]+)$/gmu)];
  const majorLines = [...body.matchAll(/^Major version: (unchanged|(?:0|[1-9][0-9]*))$/gmu)];
  if (impactLines.length !== 1) throw new Error('pull request body must declare exactly one Deployment impact');
  if (majorLines.length !== 1) throw new Error('pull request body must declare exactly one Major version field');
  const impact = impactLines[0][1];
  if (!new Set([...allowedImpacts, 'release-promotion', 'rollback']).has(impact)) throw new TypeError('invalid deployment impact');
  const majorVersion = majorLines[0][1] === 'unchanged' ? null : Number(majorLines[0][1]);
  if (majorVersion !== null && !Number.isSafeInteger(majorVersion)) throw new TypeError('major deployment version is out of range');
  return { impact, majorVersion };
};

export const validateDeploymentImpactDeclaration = (body, expectedImpact) => {
  if (!new Set([...allowedImpacts, 'release-promotion', 'rollback']).has(expectedImpact)) {
    throw new TypeError('invalid expected deployment impact');
  }
  const declaration = parseDeploymentImpactDeclaration(body);
  if (declaration.impact !== expectedImpact) {
    throw new Error(`declared deployment impact ${declaration.impact} does not match changed paths (${expectedImpact})`);
  }
  return declaration;
};

const targetReleasePaths = (targetKey) => {
  const target = resolveTarget(targetKey);
  if (target.releaseBundle === undefined) {
    throw new Error(`unknown deployment release target: ${targetKey}`);
  }
  return {
    digestFile: target.digestFile,
    state: target.releaseBundle.stateFile,
    policy: target.releaseBundle.versionPolicyFile,
    manifestDirectory: target.releaseBundle.manifestDirectory,
    paths: new Set([
      target.digestFile,
      `${target.clusterPath}/`,
      `${target.infrastructurePath}/`,
      `${target.secretsPath}/`,
      `${target.workloadPath}/`,
      'infra/k8s/app-template.oci-ref',
      'infra/deployment/platform-runtime.json',
      target.releaseBundle.stateFile,
      target.releaseBundle.versionPolicyFile,
      `${target.releaseBundle.manifestDirectory}/`,
      `${target.releaseBundle.resultDirectory}/`,
    ]),
  };
};

const matchesTargetReleasePath = (path, targetPath) => targetPath.endsWith('/') ? path.startsWith(targetPath) : path === targetPath;
const isGeneratedBundlePath = (path, targetKey) => {
  const release = targetReleasePaths(targetKey);
  return path === release.digestFile || path === release.state || path === 'infra/deployment/platform-runtime.json'
    || path.startsWith(`${release.manifestDirectory}/`);
};
const isGeneratedReleasePath = (path, targetKey) => {
  const release = targetReleasePaths(targetKey);
  return (path === release.digestFile || path === release.state || path.startsWith(`${release.manifestDirectory}/`))
    || path.startsWith(`${resolveTarget(targetKey).releaseBundle.resultDirectory}/`);
};
const isRollbackConfigurationPath = (path, targetKey) => resolveTarget(targetKey).releaseBundle.configurationPaths
  .some((targetPath) => matchesTargetReleasePath(path, targetPath));
const isRollbackPath = (path, targetKey, configurationPaths) => targetReleasePaths(targetKey).paths.has(path)
  || [...targetReleasePaths(targetKey).paths].some((targetPath) => matchesTargetReleasePath(path, targetPath))
  || configurationPaths.some((targetPath) => matchesTargetReleasePath(path, targetPath));

export const validateDeploymentPullRequest = (body, changedPaths, headRef, { targetKey = 'local-k3s', baseMajor, headMajor, rollbackConfigurationPaths } = {}) => {
  if (!Array.isArray(changedPaths) || changedPaths.length === 0 || typeof headRef !== 'string') {
    throw new TypeError('pull request path and branch identity are required');
  }
  const declaration = parseDeploymentImpactDeclaration(body);
  const releasePaths = targetReleasePaths(targetKey);
  if (headRef.startsWith('automation/image-digests-') || headRef.startsWith('automation/deployment-promotion-')) {
    if (declaration.impact !== 'release-promotion' || declaration.majorVersion !== null
      || changedPaths.some((path) => !isGeneratedBundlePath(path, targetKey))) {
      throw new Error('release-promotion PR must declare release-promotion and change only generated deployment paths');
    }
    return { operation: 'release-promotion', ...declaration };
  }
  if (headRef.startsWith('automation/deployment-rollback-')) {
    if (declaration.impact !== 'rollback' || declaration.majorVersion !== null
      || changedPaths.some((path) => !isRollbackPath(path, targetKey,
        rollbackConfigurationPaths ?? resolveTarget(targetKey).releaseBundle.configurationPaths))) {
      throw new Error('rollback PR must declare rollback and change only target deployment paths');
    }
    return { operation: 'rollback', ...declaration };
  }
  if (headRef.startsWith('automation/deployment-e2e-')) {
    const resultDirectory = `${resolveTarget(targetKey).releaseBundle.resultDirectory}/`;
    const allowed = new Set([releasePaths.state]);
    if (declaration.impact !== 'none' || declaration.majorVersion !== null
      || changedPaths.some((path) => !allowed.has(path) && !path.startsWith(resultDirectory))) {
      throw new Error('deployment E2E result PR must declare none and change only release state/result evidence');
    }
    return { operation: 'deployment-e2e-result', ...declaration };
  }
  if (!allowedImpacts.has(declaration.impact)) throw new Error('source PR must declare a standard deployment impact');
  if (changedPaths.some((path) => isGeneratedReleasePath(path, targetKey))) {
    throw new Error('active release manifests and digest pointers are updated only by the protected release automation');
  }
  const expectedImpact = classifyDeploymentImpact(changedPaths);
  if (declaration.impact !== expectedImpact) {
    throw new Error(`declared deployment impact ${declaration.impact} does not match changed paths (${expectedImpact})`);
  }
  const majorPolicyChanged = changedPaths.includes(releasePaths.policy);
  if (!majorPolicyChanged && declaration.majorVersion !== null) {
    throw new Error('Major version declaration requires a version-policy.json change');
  }
  if (majorPolicyChanged) {
    if (baseMajor === null && headMajor === 0 && declaration.majorVersion === null) {
      // The first release-policy file establishes the owner-selected zero major;
      // it is not a major-version increment.
    } else if (!Number.isSafeInteger(baseMajor) || !Number.isSafeInteger(headMajor)
      || headMajor <= baseMajor || declaration.majorVersion !== headMajor) {
      throw new Error('Major version declaration must match a version-policy.json increase');
    }
  }
  return { operation: 'source', ...declaration, expectedImpact };
};

const readMajorAtCommit = (targetKey, commit) => {
  if (!isGitSha(commit)) throw new TypeError('exact PR base/head commit is required');
  const policyPath = targetReleasePaths(targetKey).policy;
  const exists = spawnSync('git', ['cat-file', '-e', `${commit}:${policyPath}`], { cwd: root, stdio: 'ignore' });
  if (exists.status !== 0) return null;
  const source = execFileSync('git', ['show', `${commit}:${policyPath}`], { cwd: root, encoding: 'utf8' });
  const policy = JSON.parse(source);
  if (policy.schemaVersion !== 1 || !Number.isSafeInteger(policy.major) || policy.major < 0) {
    throw new Error('version-policy.json is invalid');
  }
  return policy.major;
};

export const validatePullRequestImpactFromGit = ({ body, baseSha, headSha, headRef, targetKey = 'local-k3s' }) => {
  if (!isGitSha(baseSha) || !isGitSha(headSha)) throw new TypeError('exact PR base/head commits are required');
  const changedPaths = execFileSync('git', ['diff', '--no-renames', '--name-only', '-z', baseSha, headSha, '--'], {
    cwd: root,
    encoding: 'utf8',
  }).split('\0').filter(Boolean);
  if (changedPaths.length === 0) throw new Error('PR has no changed paths');
  const majorChanged = changedPaths.includes(targetReleasePaths(targetKey).policy);
  const majors = majorChanged ? { baseMajor: readMajorAtCommit(targetKey, baseSha), headMajor: readMajorAtCommit(targetKey, headSha) } : {};
  // A rollback may restore an older policy that predates a newly tracked
  // config file. Scope its changes using the trusted base policy.
  const rollbackConfigurationPaths = headRef.startsWith('automation/deployment-rollback-')
    ? JSON.parse(execFileSync('git', ['show', `${baseSha}:infra/deployment/deployment-targets.json`], { cwd: root, encoding: 'utf8' }))
      .targets[targetKey].releaseBundle.configurationPaths
    : undefined;
  return validateDeploymentPullRequest(body, changedPaths, headRef, { ...majors, targetKey, rollbackConfigurationPaths });
};

const isGitSha = (value) => typeof value === 'string' && /^[a-f0-9]{40}$/u.test(value);
const isDigest = (value) => typeof value === 'string' && /^sha256:[a-f0-9]{64}$/u.test(value);
const isDigestReference = (value) => typeof value === 'string' && /^[a-z0-9][a-z0-9./:_-]*@sha256:[a-f0-9]{64}$/u.test(value);
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
export const normalizeDeploymentConfigBytes = (bytes) => Buffer.from(bytes.toString('utf8').replace(/\r\n/gu, '\n'), 'utf8');

export const deploymentConfigDigestForFiles = (files) => {
  if (!Array.isArray(files) || files.length === 0) throw new TypeError('deployment configuration file manifest is required');
  const sorted = [...files].sort((a, b) => a.path.localeCompare(b.path));
  if (new Set(sorted.map((file) => file.path)).size !== sorted.length) throw new Error('deployment configuration file manifest has duplicate paths');
  const hash = createHash('sha256');
  for (const file of sorted) {
    if (typeof file.path !== 'string' || file.path.startsWith('/') || file.path.split(/[\\/]/u).includes('..')
      || !/^[a-f0-9]{64}$/u.test(file.sha256 ?? '')) throw new TypeError('invalid deployment configuration file identity');
    hash.update(file.path);
    hash.update('\0');
    hash.update(file.sha256);
    hash.update('\0');
  }
  return hash.digest('hex');
};

const uniqueYamlScalar = (source, key) => {
  const marker = new RegExp(`^[ \\t]*${key}:[ \\t]*"?([^"\\r\\n]+)"?[ \\t]*$`, 'gmu');
  const values = [...source.matchAll(marker)].map((match) => match[1]);
  if (values.length !== 1) throw new Error(`expected exactly one YAML value for ${key}`);
  return values[0];
};

const uniqueSourceSha = (source, key) => {
  if (!/^[A-Z][A-Z0-9_]*$/u.test(key)) throw new TypeError('invalid source SHA marker name');
  const marker = new RegExp(`^[ \\t]*${key}:[ \\t]*"([a-f0-9]{40})"[ \\t]*$`, 'gmu');
  const values = [...source.matchAll(marker)].map((match) => match[1]);
  if (values.length !== 1 || /^0{40}$/u.test(values[0] ?? '')) throw new Error(`expected exactly one promoted source SHA for ${key}`);
  return values[0];
};

const ociChartIdentity = (source, name) => {
  const documents = source.split(/^---[ \t]*$/mu);
  const document = documents.find((item) => item.includes('kind: OCIRepository')
    && new RegExp(`^[ \t]*name:[ \t]*${name}[ \t]*$`, 'mu').test(item));
  if (document === undefined) throw new Error(`missing OCIRepository chart source ${name}`);
  const url = uniqueYamlScalar(document, 'url');
  const digest = uniqueYamlScalar(document, 'digest');
  const version = document.match(/^[ \t]*ace\.local\/chart-version:[ \t]*"?([0-9]+\.[0-9]+\.[0-9]+)"?[ \t]*$/mu)?.[1];
  if (!url.startsWith('oci://') || !/^sha256:[a-f0-9]{64}$/u.test(digest) || version === undefined) {
    throw new Error(`OCI chart source ${name} requires an exact URL, digest and version`);
  }
  return { sourceName: name, version, reference: `${url}@${digest}` };
};

const fileAtWorkspace = (relativePath) => {
  if (relativePath.startsWith('/') || relativePath.split(/[\\/]/u).includes('..')) throw new Error('deployment config path escapes repository root');
  const path = resolve(root, relativePath);
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`deployment config is not a regular file: ${relativePath}`);
  return readFileSync(path);
};

export const calculateDeploymentConfigSnapshot = (targetKey) => {
  const target = resolveTarget(targetKey);
  const paths = target.releaseBundle.configurationPaths;
  if (!Array.isArray(paths) || paths.length === 0) throw new Error(`deployment target ${targetKey} has no configuration paths`);
  const tracked = execFileSync('git', ['ls-files', '-z', '--', ...paths], { cwd: root }).toString('utf8').split('\0').filter(Boolean).sort();
  if (tracked.length === 0) throw new Error(`deployment target ${targetKey} has no tracked configuration files`);
  const files = [];
  for (const relativePath of tracked) {
    const bytes = normalizeDeploymentConfigBytes(fileAtWorkspace(relativePath));
    const fileSha256 = sha256(bytes);
    files.push({ path: relativePath, sha256: fileSha256 });
  }
  return { sha256: deploymentConfigDigestForFiles(files), files };
};

export const calculateDeploymentConfigSnapshotAtCommit = (targetKey, sourceCommit) => {
  if (!isGitSha(sourceCommit)) throw new TypeError('configuration source must be an exact Git SHA');
  // Historical fingerprints use the policy committed with that source,
  // not today's allowlist (which may have gained new host inputs).
  const historical = JSON.parse(execFileSync('git', ['show', `${sourceCommit}:infra/deployment/deployment-targets.json`], { cwd: root, encoding: 'utf8' }));
  let paths = historical.targets?.[targetKey]?.releaseBundle?.configurationPaths;
  if (!Array.isArray(paths) || paths.length === 0) {
    // The initial bootstrap source predates the policy itself. Reuse its
    // immutable recorded path manifest, never the expanded current policy.
    const target = resolveTarget(targetKey);
    const baseline = readJson(target.releaseBundle.bootstrapBaselineFile);
    validateDeploymentBootstrapBaseline(baseline, targetKey);
    if (baseline.sourceCommit !== sourceCommit) throw new Error('historical configuration policy is unavailable');
    paths = baseline.configurationFiles.map((file) => file.path);
  }
  const tracked = execFileSync('git', ['ls-tree', '-r', '--name-only', '-z', sourceCommit, '--', ...paths], { cwd: root })
    .toString('utf8').split('\0').filter(Boolean).sort();
  if (tracked.length === 0) throw new Error(`deployment target ${targetKey} has no configuration files at baseline commit`);
  const files = tracked.map((relativePath) => {
    const bytes = normalizeDeploymentConfigBytes(execFileSync('git', ['show', `${sourceCommit}:${relativePath}`], { cwd: root, maxBuffer: 8 * 1024 * 1024 }));
    return { path: relativePath, sha256: sha256(bytes) };
  });
  return { sha256: deploymentConfigDigestForFiles(files), files };
};

export const createDeploymentBootstrapBaseline = (targetKey, sourceCommit) => {
  const snapshot = calculateDeploymentConfigSnapshotAtCommit(targetKey, sourceCommit);
  return { schemaVersion: 1, targetKey, sourceCommit, gitopsConfigSha256: snapshot.sha256, configurationFiles: snapshot.files };
};

export const validateDeploymentBootstrapBaseline = (baseline, targetKey = baseline?.targetKey) => {
  const target = resolveTarget(targetKey);
  if (baseline === null || typeof baseline !== 'object' || Array.isArray(baseline) || baseline.schemaVersion !== 1
    || baseline.targetKey !== targetKey || !isGitSha(baseline.sourceCommit)
    || !/^[a-f0-9]{64}$/u.test(baseline.gitopsConfigSha256 ?? '')
    || !Array.isArray(baseline.configurationFiles)
    || deploymentConfigDigestForFiles(baseline.configurationFiles) !== baseline.gitopsConfigSha256) {
    throw new TypeError('invalid deployment bootstrap baseline');
  }
  if (target.releaseBundle === undefined) throw new Error(`target ${targetKey} does not define a release bundle`);
  return true;
};

export const calculateDeploymentConfigDigest = (targetKey) => calculateDeploymentConfigSnapshot(targetKey).sha256;

export const updateDeploymentVersionVariable = (source, version) => {
  parseVersion(version);
  const marker = /^([ \t]*ACE_DEPLOYMENT_VERSION:[ \t]*)"(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)"([ \t]*(?:#.*)?)$/gmu;
  const matches = [...source.matchAll(marker)];
  if (matches.length === 1) return source.replace(marker, `$1"${version}"$2`);
  if (matches.length > 1) throw new Error('expected at most one ACE_DEPLOYMENT_VERSION marker');
  const imageTag = /^([ \t]*)(ACE_LOCAL_IMAGE_TAG:[ \t]*[^\r\n]+)(\r?)$/gmu;
  if ([...source.matchAll(imageTag)].length !== 1) throw new Error('cannot insert deployment version without a unique ACE_LOCAL_IMAGE_TAG marker');
  return source.replace(imageTag, (_, indent, line, cr) => `${indent}${line}${cr}\n${indent}ACE_DEPLOYMENT_VERSION: "${version}"`);
};

const fluxControllerNames = ['helm-controller', 'kustomize-controller', 'notification-controller', 'source-controller'];
const fluxControllerTag = /^ghcr\.io\/fluxcd\/([a-z-]+):v[0-9]+\.[0-9]+\.[0-9]+$/u;
const fluxControllerIndex = /^ghcr\.io\/fluxcd\/([a-z-]+):v[0-9]+\.[0-9]+\.[0-9]+@sha256:[a-f0-9]{64}$/u;
const fluxControllerManifest = /^ghcr\.io\/fluxcd\/([a-z-]+)@sha256:[a-f0-9]{64}$/u;
const hasExactFluxControllers = (references, pattern) => {
  if (!Array.isArray(references) || references.length !== fluxControllerNames.length) return false;
  const names = references.map((reference) => typeof reference === 'string' ? pattern.exec(reference)?.[1] : undefined);
  return fluxControllerNames.every((name) => names.includes(name));
};

export const buildFluxControllerIdentity = (runtime, pins, platform) => {
  if (pins?.schemaVersion !== 1 || pins.fluxVersion !== runtime.fluxVersion || pins.platform !== platform
    || platform !== 'linux/amd64' || !hasExactFluxControllers(runtime.fluxControllerImages, fluxControllerTag)
    || !Array.isArray(pins.controllers) || pins.controllers.length !== fluxControllerNames.length
    || pins.controllers.some((pin) => !pin || !fluxControllerNames.includes(pin.name)
      || fluxControllerTag.exec(pin.tag)?.[1] !== pin.name || !runtime.fluxControllerImages.includes(pin.tag)
      || !isDigest(pin.indexDigest) || !isDigest(pin.amd64ManifestDigest))) {
    throw new Error('deployment platform Flux controller pins are invalid or differ from the runtime descriptor');
  }
  const fluxControllerImages = pins.controllers.map((pin) => pin.tag + '@' + pin.indexDigest);
  const fluxControllerPlatformManifests = pins.controllers.map((pin) => 'ghcr.io/fluxcd/' + pin.name + '@' + pin.amd64ManifestDigest);
  if (!hasExactFluxControllers(fluxControllerImages, fluxControllerIndex)
    || !hasExactFluxControllers(fluxControllerPlatformManifests, fluxControllerManifest)) {
    throw new Error('deployment platform Flux controller pin inventory is incomplete or duplicated');
  }
  return { fluxControllerImages, fluxControllerPlatformManifests };
};

// Historical tag-only bundles remain readable, but cannot prove a new exact deployment.
export const hasPinnedFluxControllerIdentity = (bundle) => bundle?.platform?.targetPlatform === 'linux/amd64'
  && hasExactFluxControllers(bundle.platform.fluxControllerImages, fluxControllerIndex)
  && hasExactFluxControllers(bundle.platform.fluxControllerPlatformManifests, fluxControllerManifest);

export const buildDeploymentBundleFromWorkspace = ({ targetKey, version, impact, sourceMainSha, selectedImages = [] }) => {
  const target = resolveTarget(targetKey);
  parseVersion(version);
  if (!allowedImpacts.has(impact)) throw new TypeError('invalid deployment bundle impact');
  if (!isGitSha(sourceMainSha)) throw new TypeError('deployment bundle source must be an exact Git SHA');
  const appsPath = target.digestFile;
  const apps = fileAtWorkspace(appsPath).toString('utf8');
  const digests = {};
  for (const [image, variable] of Object.entries(target.imageDigestVariables)) {
    const digest = uniqueYamlScalar(apps, variable);
    if (!isDigest(digest) || /^sha256:0{64}$/u.test(digest)) throw new Error(`${image.toUpperCase()} image digest is not publishable`);
    digests[image] = digest;
  }
  const sourceFor = (name) => {
    const sourceName = target.imageDigestVariables[name].replace('_DIGEST', '_SOURCE_SHA');
    try { return uniqueSourceSha(apps, sourceName); }
    catch { throw new Error(`image ${name} has no promoted source SHA`); }
  };
  const aceRepository = uniqueYamlScalar(apps, 'ACE_ACE_IMAGE_REPOSITORY');
  const bifrostRepository = uniqueYamlScalar(apps, 'ACE_BIFROST_IMAGE_REPOSITORY');
  const falkordbValues = fileAtWorkspace('infra/k8s/ace-local/falkordb-values.yaml').toString('utf8');
  const falkordbRepository = uniqueYamlScalar(falkordbValues, 'repository');
  const falkordbDigest = uniqueYamlScalar(falkordbValues, 'digest');
  const externalSecretsValues = fileAtWorkspace('infra/k8s/flux/infrastructure/local-k3s/external-secrets.yaml').toString('utf8');
  const externalSecretsImage = [...externalSecretsValues.matchAll(/^[ \t]*newName:[ \t]*(\S+)[ \t]*\r?\n[ \t]*digest:[ \t]*(sha256:[a-f0-9]{64})[ \t]*$/gmu)];
  if (externalSecretsImage.length !== 1) throw new Error('expected one digest-pinned External Secrets image');
  const sources = fileAtWorkspace('infra/k8s/flux/clusters/local-k3s/sources.yaml').toString('utf8');
  const flakeLock = fileAtWorkspace('flake.lock');
  const lockHash = sha256(flakeLock);
  const runtimeVersions = readJson('infra/deployment/platform-runtime.json');
  if (runtimeVersions.schemaVersion !== 1 || ['k3sVersion', 'openbaoVersion', 'fluxVersion'].some((key) => typeof runtimeVersions[key] !== 'string' || runtimeVersions[key].length === 0)) {
    throw new Error('deployment platform runtime versions are incomplete');
  }
  const fluxIdentity = buildFluxControllerIdentity(runtimeVersions,
    readJson('infra/k8s/flux/controller-image-pins.json'), target.platform);
  const sourceController = fileAtWorkspace('infra/k8s/flux/clusters/local-k3s/source-controller-memory.yaml').toString('utf8');
  if (uniqueYamlScalar(sourceController, 'image') !== fluxIdentity.fluxControllerImages.find((reference) => fluxControllerIndex.exec(reference)?.[1] === 'source-controller')) {
    throw new Error('source-controller overlay does not match the reviewed Flux image pin');
  }
  if (!Array.isArray(selectedImages) || selectedImages.some((image) => !['ace', 'bifrost'].includes(image))
    || new Set(selectedImages).size !== selectedImages.length) throw new TypeError('selected image list is invalid');
  const bundle = {
    schemaVersion: 1,
    targetKey,
    version,
    impact,
    sourceMainSha,
    selectedImages: [...selectedImages].sort(),
    gitopsConfigSha256: calculateDeploymentConfigDigest(targetKey),
    configurationFiles: calculateDeploymentConfigSnapshot(targetKey).files,
    images: [
      { name: 'ace', reference: `${aceRepository}@${digests.ace}`, sourceSha: sourceFor('ace') },
      { name: 'bifrost', reference: `${bifrostRepository}@${digests.bifrost}`, sourceSha: sourceFor('bifrost') },
      { name: 'falkordb', reference: `${falkordbRepository}@${falkordbDigest}` },
      { name: 'external-secrets', reference: `${externalSecretsImage[0][1]}@${externalSecretsImage[0][2]}` },
    ],
    charts: [
      { name: 'bifrost', ...ociChartIdentity(sources, 'bifrost-chart') },
      { name: 'app-template', ...ociChartIdentity(sources, 'app-template') },
      { name: 'external-secrets', ...ociChartIdentity(sources, 'external-secrets-chart') },
    ],
    platform: { targetPlatform: target.platform, nixFlakeLockSha256: lockHash, runtimeVersions: { k3sVersion: runtimeVersions.k3sVersion, openbaoVersion: runtimeVersions.openbaoVersion, fluxVersion: runtimeVersions.fluxVersion }, ...fluxIdentity },
  };
  validateDeploymentBundle(bundle);
  return bundle;
};

const repositoryPath = (relativePath) => {
  if (typeof relativePath !== 'string' || relativePath.length === 0 || isAbsolute(relativePath) || relativePath.split(/[\\/]/u).includes('..')) {
    throw new TypeError('release output path must be repository-relative');
  }
  const absolute = resolve(root, relativePath);
  const fromRoot = relative(root, absolute);
  if (fromRoot.length === 0 || fromRoot === '..' || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot)) {
    throw new Error('release output path escapes repository root');
  }
  return absolute;
};

const ensureRepositoryDirectory = (absolutePath) => {
  const fromRoot = relative(root, absolutePath);
  if (fromRoot === '' || fromRoot === '.') return;
  let current = root;
  for (const segment of fromRoot.split(sep)) {
    current = resolve(current, segment);
    try {
      const stat = lstatSync(current);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('release output parent must not contain symlinks');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      mkdirSync(current, { mode: 0o755 });
    }
  }
};

const writeJsonAtomic = (relativePath, value, immutable = false) => {
  const destination = repositoryPath(relativePath);
  ensureRepositoryDirectory(dirname(destination));
  const content = `${JSON.stringify(value, null, 2)}\n`;
  if (existsSync(destination)) {
    const stat = lstatSync(destination);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('release output is not a regular file');
    const existing = readFileSync(destination, 'utf8');
    if (immutable) {
      if (existing === content) return false;
      throw new Error(`immutable deployment release already exists with different contents: ${relativePath}`);
    }
  } else if (immutable) {
    const temporary = `${destination}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
    writeFileSync(temporary, content, { encoding: 'utf8', flag: 'wx', mode: 0o644 });
    try {
      linkSync(temporary, destination);
      unlinkSync(temporary);
      return true;
    } catch (error) {
      rmSync(temporary, { force: true });
      if (error.code === 'EEXIST' && readFileSync(destination, 'utf8') === content) return false;
      throw error;
    }
  }
  const temporary = `${destination}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
  writeFileSync(temporary, content, { encoding: 'utf8', flag: 'wx', mode: 0o644 });
  try { renameSync(temporary, destination); }
  catch (error) { rmSync(temporary, { force: true }); throw error; }
  return true;
};

const writeTextAtomic = (relativePath, content) => {
  const destination = repositoryPath(relativePath);
  const stat = lstatSync(destination);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('deployment manifest is not a regular file');
  const temporary = `${destination}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
  writeFileSync(temporary, content, { encoding: 'utf8', flag: 'wx', mode: stat.mode & 0o777 });
  try { renameSync(temporary, destination); }
  catch (error) { rmSync(temporary, { force: true }); throw error; }
};

export const writeDeploymentBootstrapBaseline = (targetKey, sourceCommit) => {
  const target = resolveTarget(targetKey);
  const baseline = createDeploymentBootstrapBaseline(targetKey, sourceCommit);
  writeJsonAtomic(target.releaseBundle.bootstrapBaselineFile, baseline, true);
  return baseline;
};

const readDeploymentReleaseState = (targetKey) => {
  const target = resolveTarget(targetKey);
  const statePath = repositoryPath(target.releaseBundle.stateFile);
  const state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : createInitialReleaseState(targetKey);
  validateReleaseState(state);
  return state;
};

const gitPathsSince = (baseSha, headSha) => {
  if (!isGitSha(baseSha) || !isGitSha(headSha)) throw new TypeError('exact source SHAs are required for impact calculation');
  execFileSync('git', ['merge-base', '--is-ancestor', baseSha, headSha], { cwd: root, stdio: 'ignore' });
  return execFileSync('git', ['diff', '--no-renames', '--name-only', '-z', baseSha, headSha, '--'], { cwd: root })
    .toString('utf8').split('\0').filter(Boolean);
};

const mergeImpact = (impacts) => {
  const selected = new Set(impacts.filter((impact) => impact !== 'none'));
  if ([...selected].some((impact) => !allowedImpacts.has(impact))) throw new TypeError('invalid deployment impact input');
  const infrastructure = selected.has('infrastructure');
  const logic = selected.has('business-logic');
  if (infrastructure && logic) return 'both';
  if (infrastructure) return 'infrastructure';
  if (logic) return 'business-logic';
  return 'none';
};

const changedConfigurationPaths = (beforeFiles, afterFiles) => {
  const before = new Map(beforeFiles.map((file) => [file.path, file.sha256]));
  const after = new Map(afterFiles.map((file) => [file.path, file.sha256]));
  return [...new Set([...before.keys(), ...after.keys()])].filter((path) => before.get(path) !== after.get(path));
};

const activeBundle = (target, version) => {
  if (version === null) return null;
  const path = `${target.releaseBundle.manifestDirectory}/${version}.json`;
  const bundle = readJson(path);
  validateDeploymentBundle(bundle);
  if (bundle.version !== version || bundle.targetKey !== target.targetKey) throw new Error('active release manifest identity does not match release state');
  return bundle;
};

export const planDeploymentCandidate = ({ targetKey, sourceMainSha, manualImpact = undefined, forceImages = [] }) => {
  const target = resolveTarget(targetKey);
  if (!isGitSha(sourceMainSha)) throw new TypeError('release candidate source must be an exact Git SHA');
  if (!Array.isArray(forceImages) || forceImages.some((image) => !['ace', 'bifrost'].includes(image))) throw new TypeError('forced image selection is invalid');
  const state = readDeploymentReleaseState(targetKey);
  const apps = fileAtWorkspace(target.digestFile).toString('utf8');
  const pendingImages = selectPendingImages(targetKey, apps, (base) => gitPathsSince(base, sourceMainSha), state.rejectedSources ?? {});
  const selectedImages = [...new Set([...pendingImages, ...forceImages])].sort();
  const impacts = [];
  for (const image of selectedImages) {
    const sourceSha = state.rejectedSources?.[image]
      ?? uniqueSourceSha(apps, target.imageDigestVariables[image].replace('_DIGEST', '_SOURCE_SHA'));
    impacts.push(classifyDeploymentImpact(gitPathsSince(sourceSha, sourceMainSha)));
  }

  const currentConfig = calculateDeploymentConfigSnapshot(targetKey);
  const previousBundle = activeBundle(target, state.activeVersion);
  const baseline = previousBundle === null
    ? readJson(target.releaseBundle.bootstrapBaselineFile)
    : previousBundle;
  if (previousBundle === null) validateDeploymentBootstrapBaseline(baseline, targetKey);
  const changedConfigPaths = changedConfigurationPaths(baseline.configurationFiles, currentConfig.files);
  if (changedConfigPaths.length > 0) impacts.push(classifyDeploymentImpact(changedConfigPaths));
  let impact = mergeImpact(impacts);

  if (manualImpact !== undefined) {
    if (!new Set(['infrastructure', 'business-logic', 'both']).has(manualImpact)) throw new TypeError('manual deployment impact must be infrastructure, business-logic, or both');
    if (impact !== 'none' && impact !== manualImpact && manualImpact !== 'both') throw new Error('manual deployment impact does not match pending target inputs');
    impact = mergeImpact([impact, manualImpact]);
  }

  const policy = readJson(target.releaseBundle.versionPolicyFile);
  const currentMajor = parseVersion(state.highestAssignedVersion).major;
  if (!Number.isSafeInteger(policy.major) || policy.major < currentMajor) throw new Error('deployment major version cannot be downgraded');
  const requestedMajor = policy.major > currentMajor ? policy.major : undefined;
  const version = impact === 'none' ? null : calculateNextDeploymentVersion(state.highestAssignedVersion, impact, requestedMajor);
  return { targetKey, sourceMainSha, images: selectedImages, impact, version, currentVersion: state.activeVersion, stableVersion: state.stableVersion };
};

export const prepareDeploymentBundle = ({ targetKey, sourceMainSha, impact, selectedImages = [], requestedMajor = undefined }) => {
  const target = resolveTarget(targetKey);
  if (!Array.isArray(selectedImages) || selectedImages.some((image) => !['ace', 'bifrost'].includes(image))) {
    throw new TypeError('selected image list is invalid');
  }
  const state = readDeploymentReleaseState(targetKey);
  const policy = readJson(target.releaseBundle.versionPolicyFile);
  if (policy.major < parseVersion(state.highestAssignedVersion).major) throw new Error('deployment major version cannot be downgraded');
  const major = requestedMajor ?? (policy.major > parseVersion(state.highestAssignedVersion).major ? policy.major : undefined);
  const allocation = allocateDeploymentVersion(state, impact, major, {}, sourceMainSha);
  const appsPath = target.digestFile;
  const apps = fileAtWorkspace(appsPath).toString('utf8');
  const updatedApps = updateDeploymentVersionVariable(apps, allocation.version);
  writeTextAtomic(appsPath, updatedApps);

  const bundle = buildDeploymentBundleFromWorkspace({ targetKey, version: allocation.version, impact, sourceMainSha, selectedImages });
  const manifestPath = `${target.releaseBundle.manifestDirectory}/${allocation.version}.json`;
  writeJsonAtomic(manifestPath, bundle, true);
  const promotedSources = Object.fromEntries(bundle.images
    .filter((image) => selectedImages.includes(image.name) && image.sourceSha !== undefined)
    .map((image) => [image.name, image.sourceSha]));
  const finalState = {
    ...allocation.state,
    rejectedSources: Object.fromEntries(Object.entries(allocation.state.rejectedSources ?? {})
      .filter(([component]) => !Object.hasOwn(promotedSources, component))),
  };
  writeJsonAtomic(target.releaseBundle.stateFile, finalState);
  return { version: allocation.version, impact, bundle, state: finalState, manifestPath };
};

// Restore the exact stable configuration and the separately generated image
// markers. Stage only the target's declared configuration paths; git restore
// also removes files added since the stable commit and preserves executable mode.
export const sourceContainsDeploymentRevisions = (source, requiredRevisions, checkout = root) => {
  return isGitSha(source) && requiredRevisions.length > 0
    && requiredRevisions.every((revision) => isGitSha(revision)
      && spawnSync('git', ['merge-base', '--is-ancestor', revision, source], { cwd: checkout, stdio: 'ignore' }).status === 0);
};

export const restoreDeploymentBundleConfiguration = ({ checkout, bundle, manifestCommit }) => {
  validateDeploymentBundle(bundle);
  if (!isGitSha(manifestCommit)) throw new TypeError('stable manifest commit must be exact');
  const target = resolveTarget(bundle.targetKey);
  const git = (...args) => execFileSync('git', args, { cwd: checkout, maxBuffer: 8 * 1024 * 1024 });
  const stableFiles = bundle.configurationFiles.map((file) => file.path);
  for (const file of bundle.configurationFiles) {
    if (!isRollbackConfigurationPath(file.path, bundle.targetKey)) throw new Error('stable configuration path is outside the current rollback policy: ' + file.path);
    if (sha256(normalizeDeploymentConfigBytes(git('show', manifestCommit + ':' + file.path))) !== file.sha256) {
      throw new Error('stable configuration evidence does not match ' + file.path);
    }
  }
  const apps = git('show', manifestCommit + ':' + target.digestFile).toString('utf8');
  assertBundleAppMarkers(target, bundle, apps);
  const tracked = git('ls-files', '-z', '--', ...target.releaseBundle.configurationPaths).toString('utf8').split('\0').filter(Boolean);
  const paths = [...new Set([...tracked, ...stableFiles, target.digestFile])].sort();
  git('--literal-pathspecs', 'restore', '--source=' + manifestCommit, '--staged', '--worktree', '--', ...paths);
  return paths;
};

const assertBundleAppMarkers = (target, bundle, apps) => {
  if (uniqueYamlScalar(apps, target.releaseBundle.versionVariable) !== bundle.version) {
    throw new Error('active deployment version marker does not match release state');
  }
  for (const image of bundle.images.filter((entry) => ['ace', 'bifrost'].includes(entry.name))) {
    const sourceVariable = target.imageDigestVariables[image.name].replace('_DIGEST', '_SOURCE_SHA');
    const repositoryVariable = image.name === 'ace' ? 'ACE_ACE_IMAGE_REPOSITORY' : 'ACE_BIFROST_IMAGE_REPOSITORY';
    if (uniqueYamlScalar(apps, repositoryVariable) !== image.reference.slice(0, image.reference.lastIndexOf('@'))
      || uniqueYamlScalar(apps, target.imageDigestVariables[image.name]) !== image.reference.slice(image.reference.lastIndexOf('@') + 1)
      || uniqueSourceSha(apps, sourceVariable) !== image.sourceSha) {
      throw new Error(`active ${image.name} digest/source marker differs from its release bundle`);
    }
  }
};

export const validateActiveDeploymentBundle = (targetKey) => {
  const target = resolveTarget(targetKey);
  const state = readDeploymentReleaseState(targetKey);
  if (state.activeVersion === null) throw new Error('deployment target has no promoted active release bundle');
  const bundle = activeBundle(target, state.activeVersion);
  const apps = fileAtWorkspace(target.digestFile).toString('utf8');
  assertBundleAppMarkers(target, bundle, apps);
  if (calculateDeploymentConfigDigest(targetKey) !== bundle.gitopsConfigSha256) {
    throw new Error('active deployment configuration has drifted from its bundle');
  }
  return { state, bundle };
};

export const validateDeploymentBundle = (bundle) => {
  if (bundle === null || typeof bundle !== 'object' || Array.isArray(bundle) || bundle.schemaVersion !== 1) {
    throw new TypeError('invalid deployment bundle schema');
  }
  const target = resolveTarget(bundle.targetKey);
  const bundlePolicy = target.releaseBundle;
  if (bundlePolicy === undefined || !Array.isArray(bundlePolicy.requiredImages) || !Array.isArray(bundlePolicy.requiredCharts)) {
    throw new Error(`deployment target ${bundle.targetKey} has no release bundle policy`);
  }
  parseVersion(bundle.version);
  if (!allowedImpacts.has(bundle.impact)) throw new TypeError('invalid deployment bundle impact');
  if (!isGitSha(bundle.sourceMainSha) || !/^[a-f0-9]{64}$/u.test(bundle.gitopsConfigSha256 ?? '')) {
    throw new TypeError('deployment bundle source/config identity is invalid');
  }
  if (!Array.isArray(bundle.selectedImages) || bundle.selectedImages.some((image) => !['ace', 'bifrost'].includes(image))
    || new Set(bundle.selectedImages).size !== bundle.selectedImages.length) throw new TypeError('deployment bundle selected image list is invalid');
  if (deploymentConfigDigestForFiles(bundle.configurationFiles) !== bundle.gitopsConfigSha256) {
    throw new Error('deployment bundle configuration digest does not match its file manifest');
  }
  if (!Array.isArray(bundle.images) || !Array.isArray(bundle.charts)) throw new TypeError('deployment bundle images and charts must be arrays');
  const imageNames = bundle.images.map((image) => image?.name);
  if (new Set(imageNames).size !== imageNames.length || bundlePolicy.requiredImages.some((name) => !imageNames.includes(name))
    || imageNames.some((name) => !bundlePolicy.requiredImages.includes(name))) {
    throw new Error('target image set is incomplete or contains duplicate names');
  }
  for (const image of bundle.images) {
    if (typeof image.name !== 'string' || !isDigestReference(image.reference)) throw new TypeError(`image ${image.name ?? '<unknown>'} is not pinned by immutable digest`);
    if ((image.name === 'ace' || image.name === 'bifrost') && !isGitSha(image.sourceSha)) {
      throw new TypeError(`image ${image.name} is missing its exact source SHA`);
    }
    if (image.sourceSha !== undefined && !isGitSha(image.sourceSha)) throw new TypeError(`image ${image.name} has an invalid source SHA`);
  }
  const chartNames = bundle.charts.map((chart) => chart?.name);
  if (new Set(chartNames).size !== chartNames.length || bundlePolicy.requiredCharts.some((name) => !chartNames.includes(name))
    || chartNames.some((name) => !bundlePolicy.requiredCharts.includes(name))) {
    throw new Error('target chart set is incomplete or contains duplicate names');
  }
  for (const chart of bundle.charts) {
    if (typeof chart.name !== 'string') throw new TypeError('deployment bundle chart name is invalid');
    if (chart.sourceCommit !== undefined && !isGitSha(chart.sourceCommit)) throw new TypeError(`chart ${chart.name} must use an exact commit`);
    if (chart.reference !== undefined && !isDigestReference(chart.reference.replace(/^oci:\/\//u, ''))) {
      throw new TypeError(`chart ${chart.name} must use an immutable digest reference`);
    }
    if (chart.sourceName !== undefined && !/^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/u.test(chart.sourceName)) {
      throw new TypeError(`chart ${chart.name} has an invalid source name`);
    }
    if (chart.version !== undefined && !/^[0-9]+\.[0-9]+\.[0-9]+$/u.test(chart.version)) {
      throw new TypeError(`chart ${chart.name} must declare an exact chart version`);
    }
    if (chart.sourceCommit === undefined && chart.reference === undefined) {
      throw new TypeError(`chart ${chart.name} has no immutable revision`);
    }
  }
  const platformVersions = bundle.platform;
  if (platformVersions === null || typeof platformVersions !== 'object'
    || !/^[a-z0-9]+\/[a-z0-9_]+$/u.test(platformVersions.targetPlatform ?? '')
    || !/^[a-f0-9]{64}$/u.test(platformVersions.nixFlakeLockSha256 ?? '')
    || platformVersions.runtimeVersions === null || typeof platformVersions.runtimeVersions !== 'object'
    || ['k3sVersion', 'openbaoVersion', 'fluxVersion'].some((key) => typeof platformVersions.runtimeVersions[key] !== 'string' || platformVersions.runtimeVersions[key].length === 0)
    || !(hasPinnedFluxControllerIdentity(bundle)
      || (platformVersions.fluxControllerPlatformManifests === undefined
        && hasExactFluxControllers(platformVersions.fluxControllerImages, fluxControllerTag)))) {
    throw new TypeError('deployment bundle is missing its exact target platform identity');
  }
  return true;
};

// Flux helm-controller v1.7.1 retains the OCI digest in both the last
// attempted revision and the deployed release history. A Ready source alone
// cannot prove that each consumer has reconciled that artifact.
export const observeOciChartBinding = ({ name, sourceName, releases }, repositories, helmReleases) => {
  const sources = repositories.filter((entry) => entry.kind === 'OCIRepository'
    && entry.metadata?.name === sourceName && entry.metadata?.namespace === 'flux-system');
  if (sources.length !== 1) throw new Error('OCI chart source is missing or ambiguous: ' + sourceName);
  const repository = sources[0];
  const version = repository.metadata.annotations?.['ace.local/chart-version'];
  const digest = repository.spec?.ref?.digest;
  const artifactRevision = repository.status?.artifact?.revision;
  if (typeof version !== 'string' || !/^[0-9]+\.[0-9]+\.[0-9]+$/u.test(version)
    || typeof digest !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(digest)
    || artifactRevision !== digest || typeof repository.spec?.url !== 'string') {
    throw new Error('OCI chart digest or version is not ready: ' + name);
  }
  const currentReady = (resource) => Number.isSafeInteger(resource.metadata?.generation)
    && resource.status?.observedGeneration === resource.metadata.generation
    && resource.status?.conditions?.some((condition) => condition.type === 'Ready'
      && condition.status === 'True' && condition.observedGeneration === resource.metadata.generation) === true;
  if (!currentReady(repository)) throw new Error('OCI chart source has not reconciled its current generation: ' + name);
  const boundReleases = releases.map((releaseName) => {
    const namespace = releaseName === 'external-secrets' ? 'external-secrets' : 'ace-local';
    const matches = helmReleases.filter((release) => release.metadata?.name === releaseName
      && release.metadata?.namespace === namespace);
    if (matches.length !== 1) throw new Error('HelmRelease chart binding is missing or ambiguous: ' + releaseName);
    const release = matches[0];
    const chart = release.spec?.chartRef;
    if (chart?.kind !== 'OCIRepository' || chart.name !== sourceName || chart.namespace !== 'flux-system') {
      throw new Error('HelmRelease does not use the pinned OCI source: ' + releaseName);
    }
    const status = release.status;
    const attempted = status?.lastAttemptedRevision;
    const deployed = status?.history?.filter((item) => item.status === 'deployed') ?? [];
    if (!currentReady(release) || status.lastAttemptedGeneration !== release.metadata.generation
      || status.lastAttemptedRevisionDigest !== digest
      || typeof attempted !== 'string' || attempted.split('+')[0] !== version
      || deployed.length !== 1 || deployed[0].ociDigest !== digest
      || deployed[0].chartVersion !== attempted) {
      throw new Error('HelmRelease has not deployed the pinned OCI artifact: ' + releaseName);
    }
    return { name: releaseName, namespace, revision: attempted, digest: deployed[0].ociDigest };
  });
  return { name, sourceName, version, reference: repository.spec.url + '@' + digest,
    artifactRevision, boundReleases };
};

export class DeploymentInspectionBlocked extends Error {
  constructor(message) {
    super(message);
    this.name = 'DeploymentInspectionBlocked';
  }
}

// Missing inspection evidence cannot justify a failed release or rollback.
export const requireReadOnlyInspection = (label, inspect) => {
  try {
    return inspect();
  } catch (error) {
    if (error instanceof DeploymentInspectionBlocked) throw error;
    throw new DeploymentInspectionBlocked(label + ' unavailable: ' + (error instanceof Error ? error.message : String(error)));
  }
};

export const requirePrivateKubeconfig = (path) => {
  const stat = requireReadOnlyInspection('ACE local kubeconfig', () => lstatSync(path));
  if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o777) !== 0o600
    || (typeof process.getuid === 'function' && stat.uid !== process.getuid())) {
    throw new DeploymentInspectionBlocked('ACE local kubeconfig is not an owner-private mode-0600 file');
  }
  return path;
};

export const requireContainerdInspection = (inspect) => requireReadOnlyInspection('containerd image inspection', inspect);

const requireReadyNames = (entries, names, description) => {
  if (!Array.isArray(entries)) throw new TypeError(`${description} snapshot must be an array`);
  const readyNames = new Set(entries.filter((entry) => entry?.ready === true && typeof entry.name === 'string').map((entry) => entry.name));
  const missing = names.filter((name) => !readyNames.has(name));
  if (missing.length > 0) throw new Error(`${description} is not Ready: ${missing.join(', ')}`);
};

export const canonicalImageDigestReference = (reference) => {
  if (!isDigestReference(reference)) return null;
  const digestSeparator = reference.lastIndexOf('@');
  if (digestSeparator < 1) return null;
  let repository = reference.slice(0, digestSeparator);
  const finalSlash = repository.lastIndexOf('/');
  const tagSeparator = repository.lastIndexOf(':');
  if (tagSeparator > finalSlash) repository = repository.slice(0, tagSeparator);
  const firstComponent = repository.split('/')[0];
  const hasRegistry = firstComponent.includes('.') || firstComponent.includes(':') || firstComponent === 'localhost';
  if (!hasRegistry) repository = repository.includes('/') ? `docker.io/${repository}` : `docker.io/library/${repository}`;
  return `${repository}${reference.slice(digestSeparator)}`;
};

export const validateDeployedBundleSnapshot = (bundle, snapshot) => {
  validateDeploymentBundle(bundle);
  if (!hasPinnedFluxControllerIdentity(bundle)) {
    throw new DeploymentInspectionBlocked('historical Flux tags cannot prove exact runtime identity; promote a digest-bound bundle');
  }
  if (snapshot === null || typeof snapshot !== 'object' || Array.isArray(snapshot)) throw new TypeError('deployment runtime snapshot is invalid');
  const target = readJson('infra/deployment/deployment-targets.json').targets[bundle.targetKey];
  const policy = target.releaseBundle;
  if (snapshot.deploymentVersion !== bundle.version) throw new Error('requested deployment version is not active');
  if (snapshot.gitopsConfigSha256 !== bundle.gitopsConfigSha256) throw new Error('GitOps configuration digest mismatch');
  if (snapshot.fluxGitRepository?.ready !== true || snapshot.fluxGitRepository?.containsBundleCommit !== true) {
    throw new Error('Flux source does not contain the bundle commit');
  }
  requireReadyNames(snapshot.kustomizations, policy.requiredKustomizations, 'Flux Kustomization');
  requireReadyNames(snapshot.helmReleases, policy.requiredHelmReleases, 'HelmRelease');

  if (!Array.isArray(snapshot.chartArtifacts)) throw new TypeError('chart artifact snapshot must be an array');
  const observedCharts = new Map(snapshot.chartArtifacts.map((chart) => [chart?.name, chart]));
  for (const expected of bundle.charts) {
    const observed = observedCharts.get(expected.name);
    if (observed === undefined
      || (expected.sourceCommit !== undefined && observed.sourceCommit !== expected.sourceCommit)
      || (expected.reference !== undefined && observed.reference !== expected.reference)
      || (expected.reference !== undefined && expected.reference.includes('@') && observed.artifactRevision !== expected.reference.split('@').at(-1))
      || (expected.sourceName !== undefined && observed.sourceName !== expected.sourceName)
      || (expected.version !== undefined && observed.version !== expected.version)) {
      throw new Error(`chart artifact revision mismatch: ${expected.name}`);
    }
  }

  if (snapshot.platform === null || typeof snapshot.platform !== 'object'
    || snapshot.platform.targetPlatform !== bundle.platform.targetPlatform
    || snapshot.platform.nixFlakeLockSha256 !== bundle.platform.nixFlakeLockSha256
    || snapshot.platform.runtimeVersions === null || typeof snapshot.platform.runtimeVersions !== 'object'
    || ['k3sVersion', 'openbaoVersion', 'fluxVersion'].some((key) => typeof snapshot.platform.runtimeVersions[key] !== 'string' || snapshot.platform.runtimeVersions[key] !== bundle.platform.runtimeVersions[key])) {
    throw new Error('target platform version mismatch');
  }
  const controllers = snapshot.fluxControllers;
  if (!Array.isArray(controllers) || controllers.length !== fluxControllerNames.length) {
    throw new Error('Flux controller runtime identity mismatch');
  }
  for (const name of fluxControllerNames) {
    const expectedIndex = bundle.platform.fluxControllerImages.find((reference) => fluxControllerIndex.exec(reference)?.[1] === name);
    const expectedManifest = bundle.platform.fluxControllerPlatformManifests.find((reference) => fluxControllerManifest.exec(reference)?.[1] === name);
    const matches = controllers.filter((controller) => controller?.name === name);
    const observed = matches[0];
    const expectedDigests = [canonicalImageDigestReference(expectedIndex), expectedManifest];
    if (matches.length !== 1 || observed.ready !== true || typeof observed.imageID !== 'string' || !observed.imageID
      || canonicalImageDigestReference(observed.imageRef) !== expectedDigests[0]
      || !Array.isArray(observed.repoDigests)
      || !observed.repoDigests.some((reference) => expectedDigests.includes(canonicalImageDigestReference(reference)))) {
      throw new Error('Flux controller runtime identity mismatch: ' + name);
    }
  }

  if (!Array.isArray(snapshot.containers)) throw new TypeError('runtime container snapshot must be an array');
  for (const expected of bundle.images) {
    const observed = snapshot.containers.filter((container) => container?.name === expected.name);
    const pinnedReference = canonicalImageDigestReference(expected.reference);
    if (observed.length === 0 || observed.some((container) => container.ready !== true
      || canonicalImageDigestReference(container.imageRef) !== pinnedReference || !Array.isArray(container.repoDigests)
      || !container.repoDigests.some((reference) => canonicalImageDigestReference(reference) === pinnedReference)
      || typeof container.imageID !== 'string' || container.imageID.length === 0)) {
      throw new Error(`containerd image digest mismatch: ${expected.name}`);
    }
  }
  if (snapshot.containers.some((container) => !policy.requiredImages.includes(container?.name))) {
    throw new Error('unregistered container image observed in target snapshot');
  }
  return true;
};

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [command, ...args] = process.argv.slice(2);
    let result;
    if (command === 'classify-impact' && args.length === 1) result = { impact: classifyDeploymentImpact(JSON.parse(args[0])) };
    else if (command === 'next-version' && (args.length === 2 || args.length === 3)) result = { version: calculateNextDeploymentVersion(args[0], args[1], args[2] === undefined ? undefined : Number(args[2])) };
    else if (command === 'validate-bundle' && args.length === 1) result = { valid: validateDeploymentBundle(JSON.parse(readFileSync(resolve(root, args[0]), 'utf8'))) };
    else if (command === 'create-bootstrap-baseline' && args.length === 2) result = writeDeploymentBootstrapBaseline(args[0], args[1]);
    else if (command === 'plan-candidate' && (args.length === 2 || args.length === 4)) {
      const manualImpact = args.length === 4 && args[2] === '--manual-impact' ? args[3] : undefined;
      if (args.length === 4 && manualImpact === undefined) throw new Error('invalid manual-impact option');
      result = planDeploymentCandidate({ targetKey: args[0], sourceMainSha: args[1], manualImpact, forceImages: manualImpact === undefined ? [] : ['ace', 'bifrost'] });
    }
    else if (command === 'validate-active' && args.length === 1) {
      const active = validateActiveDeploymentBundle(args[0]);
      result = { valid: true, targetKey: args[0], version: active.bundle.version, stableVersion: active.state.stableVersion };
    }
    else if (command === 'prepare-bundle' && (args.length === 4 || args.length === 5)) {
      if (args.length === 5 && args[3] !== '--images') throw new Error('invalid prepare-bundle option');
      const selectedImages = args.length === 5 ? JSON.parse(args[4]) : [];
      result = prepareDeploymentBundle({ targetKey: args[0], sourceMainSha: args[1], impact: args[2], selectedImages });
    }
    else if (command === 'validate-pr' && args.length === 3) {
      const bodyFile = resolve(root, args[2]);
      result = validatePullRequestImpactFromGit({ body: readFileSync(bodyFile, 'utf8'), baseSha: args[0], headSha: args[1], headRef: process.env.ACE_PR_HEAD_REF ?? '' });
    } else throw new Error('usage: deployment-release.mjs classify-impact <changed-paths-json> | next-version <current-version> <impact> [major] | validate-bundle <manifest-path> | create-bootstrap-baseline <target> <source-sha> | plan-candidate <target> <source-sha> [--manual-impact <impact>] | validate-active <target> | prepare-bundle <target> <source-sha> <impact> [--images <json>] | validate-pr <base-sha> <head-sha> <body-file>');
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : 'deployment release operation failed'}\n`);
    process.exitCode = 2;
  }
}
