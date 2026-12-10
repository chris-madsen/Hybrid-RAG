#!/usr/bin/env node
// Git-only release visibility; never contacts Kubernetes, OpenBao or providers.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateDeploymentReleaseState } from '../deployment-release.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const sha256 = (value) => createHash('sha256').update(value, 'utf8').digest('hex');
const isSha = (value) => typeof value === 'string' && /^[a-f0-9]{40}$/u.test(value);
const isDigest = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
const readJson = (text, label) => {
  if (typeof text !== 'string') throw new TypeError(label + ' must be UTF-8 text');
  const value = JSON.parse(text);
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(label + ' must be a JSON object');
  }
  return value;
};

export const parseHarborRunQueue = (text) => {
  if (typeof text !== 'string') throw new TypeError('Harbor queue must be YAML text');
  const lines = text.split(/\r?\n/u)
    .map((line) => line.replace(/\s+$/u, ''))
    .filter((line) => line !== '' && !/^\s*#/u.test(line));
  if (!lines.includes('kind: Kustomization') || !lines.some((line) => /^apiVersion: kustomize.config.k8s.io\//u.test(line))) {
    throw new Error('Harbor queue is not an explicit Kustomization');
  }
  if (lines.includes('resources: []')) {
    if (lines.includes('resources:')) throw new Error('Duplicate Harbor queue resources');
    return [];
  }
  const i = lines.indexOf('resources:');
  if (i < 0 || lines.indexOf('resources:', i + 1) >= 0) throw new Error('Harbor queue resources must be unique');
  const resources = lines.slice(i + 1);
  if (resources.length > 1) throw new Error('More than one Harbor run is queued');
  return resources.map((line) => {
    const match = /^  - ([a-z0-9](?:[a-z0-9-]*[a-z0-9])?)$/u.exec(line);
    if (!match) throw new Error('Ambiguous Harbor queue entry');
    return match[1];
  });
};

export const buildGitReleaseVisibility = ({
  repositoryCommit, releaseStateText, platformRuntimeText, harborQueueText,
  runManifestText = null, stableReports = [],
}) => {
  if (!isSha(repositoryCommit)) throw new TypeError('Exact Git commit SHA is required');
  const release = readJson(releaseStateText, 'release state');
  validateDeploymentReleaseState(release);
  const platform = readJson(platformRuntimeText, 'platform runtime');
  if (platform.schemaVersion !== 1
    || ![platform.k3sVersion, platform.openbaoVersion, platform.fluxVersion].every(
      (value) => typeof value === 'string' && value.trim() !== '',
    )) throw new TypeError('Incomplete desired platform runtime');
  const queuedRuns = parseHarborRunQueue(harborQueueText);
  let queued = null;
  if (queuedRuns.length === 1) {
    const manifest = readJson(runManifestText, 'queued Harbor run manifest');
    const cohort = manifest.purpose === 'harbor-native-cbm-medium-cohort';
    const jobIdentity = cohort
      ? [manifest.orderSha256, manifest.driverSha256, manifest.taskManifestSha256,
        manifest.preregistrationSha256, manifest.runnerInputsSha256, manifest.taskImageInputsSha256]
        .every(isDigest) && isSha(manifest.nativeCbmSourceCommit)
      : isDigest(manifest.jobConfigSha256);
    if (manifest.schemaVersion !== 1 || manifest.runId !== queuedRuns[0]
      || !isSha(manifest.sourceCommit) || !jobIdentity
      || !isDigest(manifest.taskArchiveSha256)
      || !/^ghcr\.io\/[^@\s]+@sha256:[a-f0-9]{64}$/u.test(manifest.runnerImage ?? '')
      || !/^ghcr\.io\/[^@\s]+@sha256:[a-f0-9]{64}$/u.test(manifest.taskImage ?? '')) {
      throw new Error('Queued Harbor manifest is missing pinned identities');
    }
    queued = {
      runId: manifest.runId,
      sourceCommit: manifest.sourceCommit,
      manifestSha256: sha256(runManifestText),
      runnerImage: manifest.runnerImage,
      taskImage: manifest.taskImage,
    };
  } else if (runManifestText !== null) {
    throw new Error('Unqueued Harbor run manifest must not be used as evidence');
  }
  if (!Array.isArray(stableReports)) throw new TypeError('Stable E2E records must be an array');
  const recordedStablePass = release.stableVersion !== null && stableReports.some((entry) => {
    const item = entry?.value;
    return item?.schemaVersion === 1
      && item.result === 'passed'
      && item.version === release.stableVersion
      && isSha(item.sourceMainSha)
      && isDigest(item.gitopsConfigSha256)
      && item.suite === 'deployment-smoke';
  });
  return {
    schemaVersion: 1,
    scope: 'repository-desired-state-only',
    repositoryCommit,
    ace: {
      target: release.targetKey,
      activeVersionInGit: release.activeVersion,
      stableVersionInGit: release.stableVersion,
      lastReleaseSourceCommit: release.lastSourceSha,
      recordedHistoricalStableSmoke: recordedStablePass,
      activeVersionAcceptance: release.activeVersion !== null
        && release.activeVersion === release.stableVersion && recordedStablePass
        ? 'RECORDED_HISTORICAL_PASS_ONLY'
        : 'NOT_VERIFIED',
      currentlyDeployedVersion: 'UNKNOWN',
      liveE2e: 'UNKNOWN',
    },
    platform: {
      desiredConfigSha256: sha256(platformRuntimeText),
      desiredVersions: {
        k3s: platform.k3sVersion,
        openbao: platform.openbaoVersion,
        flux: platform.fluxVersion,
      },
      liveReadiness: 'UNKNOWN',
      observedImageDigests: 'UNKNOWN',
      backupRestoreAcceptance: 'UNKNOWN',
    },
    harbor: {
      queueConfigSha256: sha256(harborQueueText),
      queuedRun: queued,
      queuedInGit: queued !== null,
      observedRunStatus: 'UNKNOWN',
      nativeCbmIndexAndSearch: 'UNKNOWN',
      providerWireDelivery: 'UNKNOWN',
      physicalTokenUsage: 'UNKNOWN',
      quality: 'UNKNOWN',
      leaseCleanup: 'UNKNOWN',
      confirmedFiveXSavings: 'UNKNOWN',
    },
    decision: {
      ownerHostAcceptance: 'NOT_VERIFIED',
      liveOrBillableRunAuthorized: false,
      sourceOnlyReportCannotAuthorizeDeployment: true,
    },
  };
};

export const readGitReleaseVisibility = (workspaceRoot = root) => {
  const relative = (path) => readFileSync(join(workspaceRoot, path), 'utf8');
  const releaseStateText = relative('infra/deployment/releases/local-k3s/state.json');
  const platformRuntimeText = relative('infra/deployment/platform-runtime.json');
  const harborQueueText = relative('infra/k8s/harbor-sandbox/runs/kustomization.yaml');
  const queue = parseHarborRunQueue(harborQueueText);
  const runManifestText = queue.length === 1
    ? relative('infra/k8s/harbor-sandbox/runs/' + queue[0] + '/run-manifest.json')
    : null;
  const evidenceDir = join(workspaceRoot, 'infra/deployment/releases/local-k3s/e2e-results');
  const stableReports = readdirSync(evidenceDir).filter((file) => /^\d+\.\d+\.\d+-passed-\d+\.json$/u.test(file))
    .map((file) => ({ file, value: readJson(readFileSync(join(evidenceDir, file), 'utf8'), file) }));
  const repositoryCommit = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: workspaceRoot, encoding: 'utf8',
  }).trim();
  return buildGitReleaseVisibility({
    repositoryCommit, releaseStateText, platformRuntimeText, harborQueueText,
    runManifestText, stableReports,
  });
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 2) throw new Error('Read-only usage: node infra/deployment/releases/release-visibility.mjs');
  process.stdout.write(JSON.stringify(readGitReleaseVisibility(), null, 2) + '\n');
}
