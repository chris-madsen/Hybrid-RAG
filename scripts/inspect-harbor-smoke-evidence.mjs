#!/usr/bin/env node
// Read-only single-trial diagnostics. This is not a startup or production gate.
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readSync, readdirSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { summarizeHermesSessionExport } from './real-provider-evidence.mjs';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
const json = bytes => JSON.parse(bytes.toString('utf8'));
const base = {
  schemaVersion: 1, evidenceKind: 'local-artifact-diagnostics-unattested',
  status: 'BLOCKED', taskQuality: 'NOT_RUN',
  nativeActivation: 'NOT_RUN', nativeToolVisibility: 'NOT_RUN',
  nativeExecutionAttribution: 'UNKNOWN', providerDelivery: 'UNKNOWN',
  physicalProviderUsage: 'UNKNOWN', fiveXClaimAllowed: false,
};

export function assessSmokeEvidence(manifest, jobBytes, taskBytes, trial) {
  const report = { ...base };
  try {
    const job = json(jobBytes), task = json(taskBytes);
    const agent = job.agents?.[0], cbm = agent?.kwargs?.cbm_native;
    if (manifest.schemaVersion !== 1 || manifest.purpose !== 'harbor-native-cbm-live-smoke'
      || manifest.executedArm !== 'ace_optional' || sha256(jobBytes) !== manifest.jobConfigSha256
      || sha256(taskBytes) !== manifest.taskManifestSha256
      || task.purpose !== manifest.purpose || task.taskId !== manifest.questionId
      || task.source?.revision !== manifest.taskSourceRevision
      || task.source?.tree !== manifest.taskSourceTree
      || task.taskImage !== manifest.taskImage
      || job.tasks?.length !== 1 || job.agents?.length !== 1 || job.n_attempts !== 1
      || job.tasks[0]?.path !== manifest.taskPath || agent.model_name !== manifest.model
      || agent.kwargs?.bifrost_endpoint_sha256 !== manifest.gatewayEndpointSha256
      || agent.kwargs?.reasoning_effort !== manifest.reasoningEffort
      || job.environment?.kwargs?.namespace !== manifest.taskNamespace
      || agent.import_path !== 'scripts.harbor_hermes_codex_oauth:HermesCodexOAuth'
      || cbm?.enabled !== true || cbm.source_commit !== manifest.taskSourceRevision
      || !digest(cbm.binary_sha256) || typeof cbm.workspace_root !== 'string'
      || !isDeepStrictEqual(task.nativeCbm, {
        version: cbm.version, binarySha256: cbm.binary_sha256, projectName: cbm.project_name,
        workspaceRoot: cbm.workspace_root, sourceCommit: cbm.source_commit,
        representativeSymbol: cbm.representative_symbol,
      })) return { ...report, reason: 'CONFIG_BINDING_INVALID' };

    const result = trial.result;
    if (!result || result.trial_name !== trial.name || typeof result.finished_at !== 'string'
      || !Number.isFinite(Date.parse(result.finished_at))
      || result.config?.task?.path !== manifest.taskPath
      || result.config?.agent?.import_path !== agent.import_path
      || result.config?.agent?.model_name !== agent.model_name
      || !isDeepStrictEqual(result.config?.agent?.kwargs, agent.kwargs)
      || result.config?.environment?.kwargs?.namespace !== manifest.taskNamespace
      || !Object.hasOwn(result, 'exception_info')) {
      return { ...report, reason: 'RESULT_BINDING_INVALID' };
    }
    const reward = result.verifier_result?.rewards?.reward;
    report.taskQuality = result.exception_info !== null ? 'FAILED'
      : result.reward_valid !== true || !Number.isFinite(reward) ? 'BLOCKED'
        : reward === 1 ? 'PASSED' : 'FAILED';

    const receipt = trial.activation;
    if (receipt !== undefined) {
      const expected = {
        schemaVersion: 1, status: 'READY', integration: 'upstream-native-hermes',
        version: cbm.version, binarySha256: cbm.binary_sha256, projectName: cbm.project_name,
        sourceCommit: cbm.source_commit, representativeSymbol: cbm.representative_symbol,
        representativeQuery: 'PASS', indexStatus: 'ready', diagnosticsEnabled: true,
        upstreamSkillPresent: true, upstreamHookApproved: true,
        workspaceRootSha256: sha256(cbm.workspace_root),
      };
      report.nativeActivation = receipt && Object.entries(expected).every(([key, value]) => receipt[key] === value)
        && ['indexResponseSha256', 'statusResponseSha256', 'representativeResponseSha256'].every(key => digest(receipt[key]))
        && Array.isArray(receipt.nativeTools) && receipt.nativeTools.length > 0
        && receipt.nativeTools.every(name => typeof name === 'string' && /^[A-Za-z0-9_]+$/u.test(name))
        ? 'RECEIPT_MATCHED' : 'BLOCKED';
    }
    if (trial.sessionBytes !== undefined) {
      try {
        const summary = summarizeHermesSessionExport(trial.sessionBytes);
        const view = summary.nativeVisibility;
        report.nativeNamedCalls = view.nativeToolCallCount;
        const visible = view.namedNativeCalls.filter(call => call.resultVisible
          && report.nativeActivation === 'RECEIPT_MATCHED' && receipt.nativeTools.includes(call.toolName));
        report.nativeNamedCallsWithVisibleResult = visible.length;
        report.nativeToolVisibility = summary.toolLoopStatus === 'complete'
          && summary.hiddenProviderState !== 'present' && view.namesComplete && visible.length > 0
          ? 'OBSERVED_UNATTESTED' : 'BLOCKED';
      } catch {
        report.nativeToolVisibility = 'BLOCKED';
      }
    }
    report.status = report.taskQuality === 'FAILED' ? 'FAILED'
      : report.taskQuality === 'PASSED' && report.nativeActivation === 'RECEIPT_MATCHED'
        && report.nativeToolVisibility === 'OBSERVED_UNATTESTED' ? 'CANDIDATE' : 'BLOCKED';
    return report;
  } catch {
    return { ...report, reason: 'EVIDENCE_INVALID' };
  }
}

function bytes(path, optional = false) {
  if (typeof constants.O_NOFOLLOW !== 'number') throw new Error('O_NOFOLLOW unavailable');
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const before = fstatSync(fd);
    if (!before.isFile() || before.size > 64 * 1024 * 1024) throw new Error('Invalid evidence file');
    // Bound the read and check the same opened inode, not a pathname that
    // another process can replace between stat and read.
    const buffer = Buffer.alloc(before.size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const count = readSync(fd, buffer, offset, buffer.length - offset, offset);
      if (count === 0) break;
      offset += count;
    }
    const after = fstatSync(fd);
    if (offset !== before.size || before.size !== after.size
      || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) {
      throw new Error('Evidence file changed during read');
    }
    return buffer.subarray(0, offset);
  } catch (error) {
    if (optional && fd === undefined && error.code === 'ENOENT') return undefined;
    throw error;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
function inspect(configDir, outputDir) {
  const manifest = json(bytes(join(configDir, 'run-manifest.json')));
  const jobBytes = bytes(join(configDir, 'job.json'));
  const taskBytes = bytes(join(configDir, 'task-manifest.json'));
  const job = json(jobBytes);
  if (!/^[A-Za-z0-9._-]+$/u.test(job.job_name) || basename(resolve(outputDir)) !== job.job_name) {
    return { ...base, reason: 'JOB_OUTPUT_IDENTITY_INVALID' };
  }
  const trials = readdirSync(outputDir, { withFileTypes: true })
    .filter(entry => entry.isDirectory() || entry.isSymbolicLink());
  if (trials.length !== 1 || !trials[0].isDirectory() || !/^[A-Za-z0-9._-]+$/u.test(trials[0].name)) return { ...base, reason: 'TRIAL_COUNT_INVALID' };
  const path = join(outputDir, trials[0].name);
  const activation = bytes(join(path, 'agent', 'cbm-native-activation.json'), true);
  return assessSmokeEvidence(manifest, jobBytes, taskBytes, {
    name: trials[0].name, result: json(bytes(join(path, 'result.json'))),
    activation: activation === undefined ? undefined : json(activation),
    sessionBytes: bytes(join(path, 'agent', 'hermes-session.jsonl'), true),
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let report;
  try {
    if (process.argv.length !== 4) throw new Error('Explicit config and job output directories required');
    report = inspect(process.argv[2], process.argv[3]);
  } catch {
    report = { ...base, reason: 'EVIDENCE_UNAVAILABLE' };
  }
  process.stdout.write(JSON.stringify(report) + '\n');
  process.exitCode = report.status === 'CANDIDATE' ? 0 : report.status === 'FAILED' ? 1 : 2;
}
