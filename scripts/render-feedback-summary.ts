import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import {
  observeFeedbackAcceptedTaskEconomics,
  validateFeedbackArtifactHashes,
  validateFeedbackExperimentManifest,
  validateFeedbackReport,
  validateFeedbackTaskManifest,
} from '../src/domain/feedback-loop-experiment.js';
import { assessHarborAcceptance } from '../src/domain/harbor-evaluation-policy.js';

type JsonObject = Readonly<Record<string, unknown>>;
const object = (value: unknown): JsonObject | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? value as JsonObject : undefined;
const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const costLabel = (value: unknown): string => {
  const cost = object(value);
  return (cost?.status === 'measured' || cost?.status === 'estimated')
    && typeof cost.amountUsd === 'number' && Number.isFinite(cost.amountUsd) && cost.amountUsd >= 0
    ? `${cost.amountUsd} USD (${cost.status})`
    : 'UNKNOWN';
};
const markdownCell = (value: unknown): string => {
  const text = value === null || value === undefined ? 'UNKNOWN' : String(value);
  return text.replaceAll('|', '\\|').replaceAll('\n', ' ');
};
const percentile = (values: readonly number[], quantile: number): number | null => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.max(0, Math.ceil(values.length * quantile) - 1)] ?? null;
};
const latencyLabel = (values: readonly (number | null)[]): string => {
  const known = values.filter((value): value is number => value !== null);
  return known.length === 0 ? 'UNKNOWN'
    : `n=${known.length}/${values.length}, p50=${percentile(known, 0.5)}ms, p95=${percentile(known, 0.95)}ms`;
};

const usage = (): never => {
  throw new Error('Usage: tsx scripts/render-feedback-summary.ts <feedback-run-directory> <benchmarks/reports/output.md>');
};

const main = async (): Promise<void> => {
  const [runDirectoryArg, outputArg, outputMode] = process.argv.slice(2);
  if (runDirectoryArg === undefined || outputArg === undefined) return usage();
  const runDirectory = resolve(runDirectoryArg);
  const outputPath = resolve(outputArg);
  const reportsRoot = resolve('benchmarks/reports');
  const outputRelative = relative(reportsRoot, outputPath);
  if (outputMode === '--external-output') {
    if (outputPath !== resolve(dirname(runDirectory), 'report.md')) {
      throw new Error('BLOCKED: external feedback report must be the sibling report.md of reconciled results');
    }
    const sourceRelation = relative(resolve('.'), outputPath);
    if (!isAbsolute(sourceRelation) && sourceRelation !== '..' && !sourceRelation.startsWith('../')) {
      throw new Error('BLOCKED: external feedback report must be outside the source checkout');
    }
  } else if (outputMode !== undefined || isAbsolute(outputRelative) || outputRelative === '..' || outputRelative.startsWith('../')) {
    throw new Error('BLOCKED: feedback summary must be written under benchmarks/reports');
  }
  const manifestBytes = await readFile(resolve(runDirectory, 'manifest.json'));
  const metricsBytes = await readFile(resolve(runDirectory, 'metrics.json'));
  const taskManifestBytes = await readFile(resolve(runDirectory, 'task-manifest.json'));
  const manifest = object(JSON.parse(manifestBytes.toString('utf8')) as unknown);
  const report = validateFeedbackReport(JSON.parse(metricsBytes.toString('utf8')) as unknown);
  const taskManifest = validateFeedbackTaskManifest(JSON.parse(taskManifestBytes.toString('utf8')) as unknown);
  if (manifest === undefined || report._tag === 'Err' || taskManifest._tag === 'Err') {
    const reason = report._tag === 'Err' ? report.error.message : taskManifest._tag === 'Err' ? taskManifest.error.message : '';
    throw new Error(`BLOCKED: feedback run manifest or metrics/task schema is invalid${reason.length === 0 ? '' : `: ${reason}`}`);
  }
  if (manifest.status === 'BLOCKED') throw new Error('BLOCKED: summaries cannot promote a blocked run');
  if (manifest.status !== report.value.status) throw new Error('BLOCKED: manifest status does not match reconciled metrics');
  if (manifest.metricsSha256 !== sha256(metricsBytes) || manifest.taskManifestSha256 !== sha256(taskManifestBytes)) {
    throw new Error('BLOCKED: feedback run hash links do not match raw metrics/task manifest bytes');
  }
  const experiment = validateFeedbackExperimentManifest(manifest.experiment);
  if (experiment._tag === 'Err') throw new Error(`BLOCKED: feedback experiment manifest is invalid: ${experiment.error.path}: ${experiment.error.message}`);
  const acceptanceMetadata = object(manifest.acceptance);
  const finalWireStatus = acceptanceMetadata?.finalWireEvidenceStatus;
  if (acceptanceMetadata !== undefined && finalWireStatus !== 'NOT_RUN' && finalWireStatus !== 'NOT_CERTIFIED'
    && finalWireStatus !== 'REAL_PROVIDER_CANDIDATE') {
    throw new Error('BLOCKED: acceptance manifest has an unsupported final-wire evidence status');
  }
  const finalWireEvidenceStatus = finalWireStatus === 'NOT_RUN' || finalWireStatus === 'NOT_CERTIFIED'
    || finalWireStatus === 'REAL_PROVIDER_CANDIDATE' ? finalWireStatus : 'NOT_RUN';
  const completedEvidenceStages = Array.isArray(acceptanceMetadata?.completedEvidenceStages)
    ? acceptanceMetadata.completedEvidenceStages as ('real-provider-tested' | 'agent-E2E-tested' | 'benchmark-evaluated' | 'owner-approved')[]
    : [];
  const externalCostTelemetry = acceptanceMetadata?.externalCostTelemetry === 'complete' ? 'complete' : 'unknown';
  const forcedToolUse = acceptanceMetadata?.forcedToolUse === 'not_forced' || acceptanceMetadata?.forcedToolUse === 'forced'
    ? acceptanceMetadata.forcedToolUse : 'unknown';
  const acceptanceStatus = assessHarborAcceptance({
    report: report.value,
    taskManifest: taskManifest.value,
    experimentManifest: experiment.value,
    taskManifestSha256: typeof manifest.taskManifestSha256 === 'string' ? manifest.taskManifestSha256 : '',
    finalWireEvidenceStatus,
    completedEvidenceStages,
    externalCostTelemetry,
    forcedToolUse,
  });
  const fiveXClaimAllowed = acceptanceStatus === 'measured-not-necessarily-5x'
    && report.value.tokenRatio !== null && report.value.tokenRatio >= 5;
  if (acceptanceMetadata?.status !== undefined && acceptanceMetadata.status !== acceptanceStatus) {
    throw new Error('BLOCKED: stored Harbor acceptance label does not match independently recomputed evidence');
  }
  if (acceptanceMetadata?.fiveXClaimAllowed !== undefined && acceptanceMetadata.fiveXClaimAllowed !== fiveXClaimAllowed) {
    throw new Error('BLOCKED: stored fivefold claim does not match independently recomputed evidence');
  }
  const artifacts = validateFeedbackArtifactHashes(manifest.rawArtifactHashes, 'manifest.rawArtifactHashes');
  if (artifacts._tag === 'Err') throw new Error(`BLOCKED: ${artifacts.error.path}: ${artifacts.error.message}`);
  for (const artifact of artifacts.value) {
    const artifactPath = resolve(runDirectory, artifact.path);
    const containment = relative(runDirectory, artifactPath);
    if (isAbsolute(containment) || containment === '..' || containment.startsWith('../')) throw new Error(`BLOCKED: raw artifact path escapes run directory: ${artifact.path}`);
    let bytes: Buffer;
    try {
      bytes = await readFile(artifactPath);
    } catch {
      throw new Error(`BLOCKED: raw artifact is missing: ${artifact.path}`);
    }
    if (sha256(bytes) !== artifact.sha256) throw new Error(`BLOCKED: raw artifact digest mismatch: ${artifact.path}`);
  }
  // This is a redacted diagnostic artifact only. Its contents cannot change
  // acceptance or replace the independent raw provider/host evidence.
  const sessionUsageArtifact = artifacts.value.find((entry) => entry.path === 'hermes-session-usage.json');
  const sessionUsage = sessionUsageArtifact === undefined ? undefined
    : object(JSON.parse(await readFile(resolve(runDirectory, sessionUsageArtifact.path), 'utf8')) as unknown);
  const sessionTrials: readonly unknown[] = Array.isArray(sessionUsage?.trials) ? sessionUsage.trials : [];
  const observedNativeFactCount = (arm: 'native' | 'ace_optional', field: string): number | null => {
    const rows = sessionTrials.map(object).filter((entry) => entry?.arm === arm);
    if (rows.length !== report.value.rows.length) return null;
    const counts = rows.map((row) => object(row?.nativeVisibility)?.[field]);
    if (counts.some((count) => typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0)) return null;
    return (counts as number[]).reduce((sum, count) => sum + count, 0);
  };
  const nativeFactLabel = (field: string): string =>
    `native=${observedNativeFactCount('native', field) ?? 'UNKNOWN'}; ACE=${observedNativeFactCount('ace_optional', field) ?? 'UNKNOWN'}`;
  const nativeResponsesEvidence = object(manifest.nativeResponsesEvidence);
  const costTelemetry = object(manifest.costTelemetry);
  const nonModelCosts = object(costTelemetry?.nonModelExternalAndInfrastructure);
  const totalExternalCosts = object(costTelemetry?.totalExternal);
  const nativeDurations = report.value.rows.map((row) => row.durationNativeMs);
  const aceDurations = report.value.rows.map((row) => row.durationAceMs);
  const trialCount = report.value.rows.length;
  const nativeFailures = report.value.rows.filter((row) => row.nativeQuality === 'fail').length;
  const aceFailures = report.value.rows.filter((row) => row.aceQuality === 'fail').length;
  const nativePartials = report.value.rows.filter((row) => row.nativeQuality === 'partial').length;
  const acePartials = report.value.rows.filter((row) => row.aceQuality === 'partial').length;
  const observedEconomics = observeFeedbackAcceptedTaskEconomics(report.value.rows);
  const lines = [
    '# ACE Harbor feedback summary',
    '',
    `- Run status: ${report.value.status}`,
    `- DBC-12 acceptance: ${acceptanceStatus}`,
    `- Fivefold claim: ${fiveXClaimAllowed ? 'ALLOWED by validated evidence' : 'NOT_ALLOWED'}`,
    `- Final-wire evidence: ${finalWireEvidenceStatus}`,
    `- Final-wire receipt count: ${nativeResponsesEvidence?.finalWireReceiptCount ?? 'UNKNOWN'}`,
    `- Stream receipt count: ${nativeResponsesEvidence?.streamReceiptCount ?? 'UNKNOWN'}`,
    `- Stream receipts with unknown usage: ${nativeResponsesEvidence?.unknownUsageReceipts ?? 'UNKNOWN'}`,
    `- Harbor agent-reported model-cost fields (not total external cost): native=${report.value.nativeCostUsd ?? 'UNKNOWN'} USD; ACE=${report.value.aceCostUsd ?? 'UNKNOWN'} USD`,
    `- Non-model external/infrastructure cost: ${costLabel(nonModelCosts)}`,
    `- Total external cost: ${costLabel(totalExternalCosts)}`,
    `- Paired trial denominator: ${trialCount}`,
    `- Recorded PASS counts (not independent grading attestation): native=${observedEconomics.native.acceptedTasks}; ACE=${observedEconomics.ace.acceptedTasks}`,
    `- Harbor-reported tokens per recorded PASS, including failed/partial trials: native=${observedEconomics.native.observedTokensPerAcceptedTask ?? 'UNKNOWN'}; ACE=${observedEconomics.ace.observedTokensPerAcceptedTask ?? 'UNKNOWN'}`,
    `- Observed accepted-task ratio: ${observedEconomics.observedRatio ?? 'UNKNOWN'} (diagnostic only; complete physical provider coverage UNKNOWN)`,
    `- Failed trials: native=${nativeFailures}; ACE=${aceFailures}`,
    `- Partial-quality trials: native=${nativePartials}; ACE=${acePartials}`,
    `- Full-session Hermes tool calls: native=${report.value.nativeToolCalls ?? 'UNKNOWN'}; ACE=${report.value.aceToolCalls ?? 'UNKNOWN'}`,
    `- Full-session Hermes tool results: native=${report.value.nativeToolResults ?? 'UNKNOWN'}; ACE=${report.value.aceToolResults ?? 'UNKNOWN'}`,
    `- Named native CBM calls in unattested session export: ${nativeFactLabel('nativeNamedCalls')}`,
    `- Named native CBM calls with a visible result (not execution success): ${nativeFactLabel('nativeNamedCallsWithVisibleResult')}`,
    `- Matching Gateway-visible calls (not authenticated execution): ${nativeFactLabel('matchingGatewayVisibleCalls')}`,
    `- Native cached-input subset: ${report.value.nativeCachedInputTokens ?? 'UNKNOWN'}; ACE cached-input subset: ${report.value.aceCachedInputTokens ?? 'UNKNOWN'}`,
    `- Native reasoning subset: ${report.value.nativeReasoningOutputTokens ?? 'UNKNOWN'}; ACE reasoning subset: ${report.value.aceReasoningOutputTokens ?? 'UNKNOWN'}`,
    `- Latency: native ${latencyLabel(nativeDurations)}; ACE ${latencyLabel(aceDurations)}`,
    `- Observed token ratio: ${report.value.observedTokenRatio ?? 'UNKNOWN'} (not causal ACE attribution without accepted final-wire evidence)` ,
    `- Completed evidence stages: ${completedEvidenceStages.length === 0 ? 'NONE' : completedEvidenceStages.join(', ')}`,
    `- Raw manifest SHA-256: ${sha256(manifestBytes)}`,
    `- Metrics SHA-256: ${sha256(metricsBytes)}`,
    `- Task manifest SHA-256: ${sha256(taskManifestBytes)}`,
    `- Raw artifact count: ${artifacts.value.length}`,
    '',
    '| Task ID | Repeat | Native quality | ACE quality | Native tool calls | ACE tool calls | Native tokens | ACE tokens | Native latency ms | ACE latency ms | Quality Δ | Observed ratio | Causal ratio | Status |',
    '|---|---:|---|---|---:|---:|---:|---:|---:|---:|---|---:|---:|---|',
    ...report.value.rows.map((row) => [
      row.baseTaskId ?? row.taskId,
      row.repetitionIndex ?? 1,
      row.nativeQuality,
      row.aceQuality,
      row.nativeToolCalls,
      row.aceToolCalls,
      row.nativeTotalTokens,
      row.aceTotalTokens,
      row.durationNativeMs,
      row.durationAceMs,
      row.qualityDelta,
      row.observedTokenRatio,
      row.tokenRatio,
      row.status,
    ].map(markdownCell).join(' | ')),
    '',
    'Token totals are provider input plus output; cached input and reasoning output are subsets and are not added again.',
    'Observed token ratios describe the paired sessions even when final-wire attribution is unknown. The causal ratio remains UNKNOWN until the route-specific evidence gate passes. Cached and reasoning counts are subsets, not extra tokens.',
  ];
  await writeFile(outputPath, `${lines.join('\n')}\n`, 'utf8');
  process.stdout.write(`${JSON.stringify({ output: outputPath, status: report.value.status, rawArtifacts: artifacts.value.length })}\n`);
};

await main();
