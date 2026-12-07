import { domainError, type DomainError } from './errors.js';
import { err, ok, type Result } from './result.js';
import type { HermesContextEvidence } from './hermes-context-evidence.js';
import { isFeedbackReasoningEffort, type FeedbackReasoningEffort } from './feedback-harbor-config.js';
import {
  validateNativeResponsesStreamReceipt,
  type NativeResponsesStreamReceipt,
} from './native-responses-stream-receipt.js';

export type FeedbackArm = 'native' | 'ace_optional';
export type FeedbackQuality = 'pass' | 'partial' | 'fail' | 'unknown';
export type FeedbackStatus = 'PASS' | 'UNKNOWN' | 'BLOCKED' | 'QUALITY_REGRESSION' | 'ACE_NOT_USED';
export type FeedbackMode = 'cold' | 'warm';
export type FeedbackSelection = 'smoke' | 'main' | 'holdout';
export type FeedbackDatasetId = 'scale-ai/swe-atlas-qna' | 'local/ace-suite' | 'upstream/codebase-memory-typescript' | 'princeton-nlp/SWE-bench_Verified';

export interface FeedbackTaskIdentity {
  readonly id: string;
  readonly baseTaskId?: string;
  readonly repetitionIndex?: number;
  readonly sourceRevision: string;
  readonly sourceDigest: string;
  readonly taskDigest: string;
  readonly taskPath?: string;
}

export interface FeedbackTaskManifest {
  readonly schemaVersion: 1;
  readonly selection: FeedbackSelection;
  /** Independent paired copies per frozen question/task; omitted legacy manifests mean one. */
  readonly repetitions?: number;
  readonly dataset: {
    readonly id: FeedbackDatasetId;
    readonly revision: string;
    readonly rawSha256: string;
  };
  readonly tasks: readonly FeedbackTaskIdentity[];
  readonly holdout: readonly FeedbackTaskIdentity[];
}

export interface FeedbackExperimentManifest {
  readonly schemaVersion: 1;
  readonly runId: string;
  readonly sourceCommit: string;
  readonly taskManifestSha256: string;
  readonly agent: 'hermes';
  readonly agentVersion: string;
  readonly model: string;
  readonly reasoningEffort: FeedbackReasoningEffort;
  readonly bifrostEndpointSha256?: string;
  readonly harborVersion: string;
  /** Present for a single-image smoke; main runs use taskImages. */
  readonly imageDigest?: string;
  readonly taskImages: readonly {
    readonly reference: string;
    readonly digest: string;
  }[];
  readonly agentAdapterSha256: string;
  readonly aceContextBridgeSha256?: string;
  readonly contextPluginSha256?: string;
  readonly aceRuntimeBundleSha256?: string;
  readonly seed: string | 'unknown';
  readonly mode: FeedbackMode;
  readonly nConcurrentTrials: 1;
  readonly nAttempts: 1;
  readonly authenticationRoute: string;
}

export interface FeedbackUsage {
  /** Provider-reported input tokens. Cached input is included once in this value. */
  readonly inputTokens?: number;
  /** Provider-reported cached input tokens, retained separately and never added again. */
  readonly cachedInputTokens?: number;
  /** Provider-reported output tokens. */
  readonly outputTokens?: number;
  /** Reasoning output is a subset of output tokens and is never added again. */
  readonly reasoningOutputTokens?: number;
  readonly costUsd?: number;
}

export interface FeedbackArtifactHash {
  readonly path: string;
  readonly sha256: string;
}

export interface FeedbackFinalWireAttemptBinding {
  readonly requestId: string;
  readonly attemptId: string;
  readonly status: 'REAL_PROVIDER_CANDIDATE';
}

export interface FeedbackTrialObservation {
  readonly arm: FeedbackArm;
  readonly taskId: string;
  readonly trialId: string;
  readonly sourceRevision: string;
  readonly sourceDigest: string;
  readonly taskDigest: string;
  readonly quality: FeedbackQuality;
  readonly usage: FeedbackUsage;
  readonly durationMs?: number;
  /** Direct full-session Hermes client tool invocation count, including errors and retries. */
  readonly agentToolCalls?: number;
  /** Direct full-session Hermes tool-result message count. */
  readonly agentToolResults?: number;
  readonly nativeFileReads?: number;
  /** Total ACE interactions observed in the trial; not proof of model-bound delivery. */
  readonly observedAceCalls: number;
  /** Gateway projection requests only; undefined preserves legacy trial summaries. */
  readonly observedAceContextCalls?: number;
  /** Legacy explicit ace_context request IDs; these do not prove model-bound Gateway delivery. */
  readonly observedAceRequestIds: readonly string[];
  /** Request IDs observed in successful Hermes ContextEngine transformations. */
  readonly contextTransformRequestIds?: readonly string[];
  /** Sanitized Hermes ContextEngine transformation receipts. */
  readonly hermesContextEvidence?: readonly HermesContextEvidence[];
  /** Automatic Bifröst/Gateway request IDs, distinct from model-invoked ACE tools. */
  readonly gatewayProjectionRequestIds?: readonly string[];
  /** Present for native admission diagnostics, including missing/invalid attribution. */
  readonly nativeAdmissionRequestIds?: readonly string[];
  /** Request IDs found in the ACE provider trace for this trial. */
  readonly providerTraceRequestIds: readonly string[];
  /** Request/attempt references from C07's signature-checked candidate index; not provider certification. */
  readonly finalWireAttemptBindings?: readonly FeedbackFinalWireAttemptBinding[];
  /** Redacted stream terminal summaries; the current evaluator marks these NOT_CERTIFIED. */
  readonly nativeResponsesStreamReceipts?: readonly NativeResponsesStreamReceipt[];
  readonly rawArtifactHashes: readonly FeedbackArtifactHash[];
}

export interface FeedbackTaskRow {
  readonly taskId: string;
  readonly baseTaskId?: string;
  readonly repetitionIndex?: number;
  readonly nativeToolCalls?: number | null;
  readonly aceToolCalls?: number | null;
  readonly nativeToolResults?: number | null;
  readonly aceToolResults?: number | null;
  readonly nativeQuality: FeedbackQuality;
  readonly aceQuality: FeedbackQuality;
  readonly aceCalled: boolean | null;
  readonly aceCorrelation: 'correlated' | 'ACE_NOT_USED' | 'UNKNOWN';
  readonly nativeInputTokens: number | null;
  readonly nativeCachedInputTokens: number | null;
  readonly nativeOutputTokens: number | null;
  readonly nativeReasoningOutputTokens?: number | null;
  readonly nativeTotalTokens: number | null;
  readonly aceInputTokens: number | null;
  readonly aceCachedInputTokens: number | null;
  readonly aceOutputTokens: number | null;
  readonly aceReasoningOutputTokens?: number | null;
  readonly aceTotalTokens: number | null;
  readonly nativeCostUsd: number | null;
  readonly aceCostUsd: number | null;
  readonly qualityDelta: 'no_regression' | 'regression' | 'unknown';
  /** Observed ratio; this is not causal ACE attribution without accepted final-wire evidence. */
  readonly observedTokenRatio?: number | null;
  readonly tokenRatio: number | null;
  readonly durationNativeMs: number | null;
  readonly durationAceMs: number | null;
  readonly nativeFileReads: number | null;
  readonly status: FeedbackStatus;
}

export interface FeedbackReport {
  readonly schemaVersion: 1;
  readonly status: FeedbackStatus;
  readonly qualityGate: 'pass' | 'unknown' | 'regression';
  readonly qualityRegressionTaskIds: readonly string[];
  readonly rows: readonly FeedbackTaskRow[];
  readonly nativeInputTokens: number | null;
  readonly aceInputTokens: number | null;
  readonly nativeCachedInputTokens: number | null;
  readonly aceCachedInputTokens: number | null;
  readonly nativeOutputTokens: number | null;
  readonly aceOutputTokens: number | null;
  readonly nativeReasoningOutputTokens?: number | null;
  readonly aceReasoningOutputTokens?: number | null;
  readonly nativeTotalTokens: number | null;
  readonly aceTotalTokens: number | null;
  /** Raw token ratio even when final-wire attribution remains unknown. */
  readonly observedTokenRatio?: number | null;
  readonly nativeToolCalls?: number | null;
  readonly aceToolCalls?: number | null;
  readonly nativeToolResults?: number | null;
  readonly aceToolResults?: number | null;
  readonly tokenRatio: number | null;
  readonly nativeCostUsd: number | null;
  readonly aceCostUsd: number | null;
  readonly aceObservedCalls: number;
  readonly aceCorrelatedCalls: number;
  readonly aceNotUsed: boolean;
}

const sha256Hex = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
const revision = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{40,64}$/iu.test(value);
const nonEmpty = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const positiveInteger = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const nonNegativeInteger = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const nonNegativeNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const invalid = (path: string, message: string): Result<never, DomainError> => err(domainError('INVALID_BENCHMARK', path, message));

const uniqueStrings = (values: readonly unknown[]): values is readonly string[] => values.every(nonEmpty)
  && new Set(values).size === values.length;

export const validateFeedbackArtifactHashes = (value: unknown, path = 'rawArtifactHashes'): Result<readonly FeedbackArtifactHash[], DomainError> => {
  if (!Array.isArray(value) || value.length === 0) return invalid(path, 'at least one raw artifact hash is required');
  const paths = new Set<string>();
  const artifacts: FeedbackArtifactHash[] = [];
  for (const [index, item] of value.entries()) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) return invalid(`${path}[${index}]`, 'artifact hash must be an object');
    const artifact = item as Record<string, unknown>;
    if (!nonEmpty(artifact.path) || !sha256Hex(artifact.sha256) || paths.has(artifact.path)) {
      return invalid(`${path}[${index}]`, 'artifact paths must be unique and carry SHA-256 digests');
    }
    paths.add(artifact.path);
    artifacts.push({ path: artifact.path, sha256: artifact.sha256 });
  }
  return ok(artifacts);
};

const feedbackStatus = (value: unknown): value is FeedbackStatus =>
  value === 'PASS' || value === 'UNKNOWN' || value === 'BLOCKED' || value === 'QUALITY_REGRESSION' || value === 'ACE_NOT_USED';
const feedbackQuality = (value: unknown): value is FeedbackQuality => value === 'pass' || value === 'partial' || value === 'fail' || value === 'unknown';
const feedbackDatasetId = (value: unknown): value is FeedbackDatasetId => value === 'scale-ai/swe-atlas-qna'
  || value === 'local/ace-suite' || value === 'upstream/codebase-memory-typescript'
  || value === 'princeton-nlp/SWE-bench_Verified';
const nullableNonNegativeInteger = (value: unknown): value is number | null => value === null || nonNegativeInteger(value);
const nullableNonNegativeNumber = (value: unknown): value is number | null => value === null || nonNegativeNumber(value);
const totalMatches = (input: number | null, output: number | null, total: number | null): boolean =>
  input === null || output === null ? total === null : total === input + output;
const subsetWithin = (subset: number | null | undefined, total: number | null): boolean =>
  subset === undefined || subset === null || total === null || subset <= total;

export const validateFeedbackReport = (value: unknown, path = 'feedback_report'): Result<FeedbackReport, DomainError> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return invalid(path, 'feedback report must be an object');
  const report = value as Record<string, unknown>;
  if (report.schemaVersion !== 1 || !feedbackStatus(report.status)
    || !['pass', 'unknown', 'regression'].includes(String(report.qualityGate))
    || !Array.isArray(report.rows) || report.rows.length === 0
    || !Array.isArray(report.qualityRegressionTaskIds) || !uniqueStrings(report.qualityRegressionTaskIds)
    || !nullableNonNegativeInteger(report.nativeInputTokens) || !nullableNonNegativeInteger(report.aceInputTokens)
    || !nullableNonNegativeInteger(report.nativeCachedInputTokens) || !nullableNonNegativeInteger(report.aceCachedInputTokens)
    || !nullableNonNegativeInteger(report.nativeOutputTokens) || !nullableNonNegativeInteger(report.aceOutputTokens)
    || report.nativeReasoningOutputTokens !== undefined && !nullableNonNegativeInteger(report.nativeReasoningOutputTokens)
    || report.aceReasoningOutputTokens !== undefined && !nullableNonNegativeInteger(report.aceReasoningOutputTokens)
    || !nullableNonNegativeInteger(report.nativeTotalTokens) || !nullableNonNegativeInteger(report.aceTotalTokens)
    || !(report.tokenRatio === null || typeof report.tokenRatio === 'number' && Number.isFinite(report.tokenRatio) && report.tokenRatio > 0)
    || report.observedTokenRatio !== undefined && !(report.observedTokenRatio === null || typeof report.observedTokenRatio === 'number' && Number.isFinite(report.observedTokenRatio) && report.observedTokenRatio > 0)
    || report.nativeToolCalls !== undefined && !nullableNonNegativeInteger(report.nativeToolCalls)
    || report.aceToolCalls !== undefined && !nullableNonNegativeInteger(report.aceToolCalls)
    || report.nativeToolResults !== undefined && !nullableNonNegativeInteger(report.nativeToolResults)
    || report.aceToolResults !== undefined && !nullableNonNegativeInteger(report.aceToolResults)
    || !nullableNonNegativeNumber(report.nativeCostUsd) || !nullableNonNegativeNumber(report.aceCostUsd)
    || !nonNegativeInteger(report.aceObservedCalls) || !nonNegativeInteger(report.aceCorrelatedCalls)
    || (report.aceCorrelatedCalls as number) > (report.aceObservedCalls as number) || typeof report.aceNotUsed !== 'boolean') {
    return invalid(path, 'feedback report counters, status or quality fields are malformed');
  }
  if (!totalMatches(report.nativeInputTokens as number | null, report.nativeOutputTokens as number | null, report.nativeTotalTokens as number | null)
    || !totalMatches(report.aceInputTokens as number | null, report.aceOutputTokens as number | null, report.aceTotalTokens as number | null)
    || !subsetWithin(report.nativeCachedInputTokens as number | null, report.nativeInputTokens as number | null)
    || !subsetWithin(report.aceCachedInputTokens as number | null, report.aceInputTokens as number | null)
    || !subsetWithin(report.nativeReasoningOutputTokens as number | null | undefined, report.nativeOutputTokens as number | null)
    || !subsetWithin(report.aceReasoningOutputTokens as number | null | undefined, report.aceOutputTokens as number | null)) {
    return invalid(path, 'feedback token totals must equal input plus output; cached and reasoning counters are subsets');
  }
  for (const [index, valueAt] of report.rows.entries()) {
    if (typeof valueAt !== 'object' || valueAt === null || Array.isArray(valueAt)) return invalid(`${path}.rows[${index}]`, 'task row must be an object');
    const row = valueAt as Record<string, unknown>;
    if (!nonEmpty(row.taskId) || row.baseTaskId !== undefined && !nonEmpty(row.baseTaskId)
      || row.repetitionIndex !== undefined && !positiveInteger(row.repetitionIndex)
      || !feedbackQuality(row.nativeQuality) || !feedbackQuality(row.aceQuality)
      || row.nativeToolCalls !== undefined && !nullableNonNegativeInteger(row.nativeToolCalls)
      || row.aceToolCalls !== undefined && !nullableNonNegativeInteger(row.aceToolCalls)
      || row.nativeToolResults !== undefined && !nullableNonNegativeInteger(row.nativeToolResults)
      || row.aceToolResults !== undefined && !nullableNonNegativeInteger(row.aceToolResults)
      || !(row.aceCalled === null || typeof row.aceCalled === 'boolean')
      || !['correlated', 'ACE_NOT_USED', 'UNKNOWN'].includes(String(row.aceCorrelation))
      || !nullableNonNegativeInteger(row.nativeInputTokens) || !nullableNonNegativeInteger(row.nativeCachedInputTokens)
      || !nullableNonNegativeInteger(row.nativeOutputTokens)
      || row.nativeReasoningOutputTokens !== undefined && !nullableNonNegativeInteger(row.nativeReasoningOutputTokens)
      || !nullableNonNegativeInteger(row.nativeTotalTokens)
      || !nullableNonNegativeInteger(row.aceInputTokens) || !nullableNonNegativeInteger(row.aceCachedInputTokens)
      || !nullableNonNegativeInteger(row.aceOutputTokens)
      || row.aceReasoningOutputTokens !== undefined && !nullableNonNegativeInteger(row.aceReasoningOutputTokens)
      || !nullableNonNegativeInteger(row.aceTotalTokens)
      || !nullableNonNegativeNumber(row.nativeCostUsd) || !nullableNonNegativeNumber(row.aceCostUsd)
      || !['no_regression', 'regression', 'unknown'].includes(String(row.qualityDelta))
      || !(row.tokenRatio === null || typeof row.tokenRatio === 'number' && Number.isFinite(row.tokenRatio) && row.tokenRatio > 0)
      || row.observedTokenRatio !== undefined && !(row.observedTokenRatio === null || typeof row.observedTokenRatio === 'number' && Number.isFinite(row.observedTokenRatio) && row.observedTokenRatio > 0)
      || !nullableNonNegativeNumber(row.durationNativeMs) || !nullableNonNegativeNumber(row.durationAceMs)
      || !nullableNonNegativeInteger(row.nativeFileReads) || !feedbackStatus(row.status)) {
      return invalid(`${path}.rows[${index}]`, 'task row fields are malformed');
    }
    if (!totalMatches(row.nativeInputTokens as number | null, row.nativeOutputTokens as number | null, row.nativeTotalTokens as number | null)
      || !totalMatches(row.aceInputTokens as number | null, row.aceOutputTokens as number | null, row.aceTotalTokens as number | null)
      || !subsetWithin(row.nativeCachedInputTokens as number | null, row.nativeInputTokens as number | null)
      || !subsetWithin(row.aceCachedInputTokens as number | null, row.aceInputTokens as number | null)
      || !subsetWithin(row.nativeReasoningOutputTokens as number | null | undefined, row.nativeOutputTokens as number | null)
      || !subsetWithin(row.aceReasoningOutputTokens as number | null | undefined, row.aceOutputTokens as number | null)) {
      return invalid(`${path}.rows[${index}]`, 'task token totals must equal input plus output; cached and reasoning counters are subsets');
    }
  }
  const checked = value as FeedbackReport;
  // A self-consistent summary is not enough: its token totals and any claimed
  // ratios must agree with the retained trial rows.
  for (const field of ['nativeInputTokens', 'nativeOutputTokens', 'nativeTotalTokens',
    'aceInputTokens', 'aceOutputTokens', 'aceTotalTokens'] as const) {
    if (checked[field] !== sumKnown(checked.rows.map((row) => row[field]))) {
      return invalid(`${path}.${field}`, 'feedback aggregate must equal the retained trial counters');
    }
  }
  const ratioMatches = (item: Pick<FeedbackTaskRow, 'nativeTotalTokens' | 'aceTotalTokens' | 'observedTokenRatio' | 'tokenRatio'>): boolean => {
    const ratio = feedbackTokenRatio(item.nativeTotalTokens, item.aceTotalTokens);
    return (item.observedTokenRatio === undefined || item.observedTokenRatio === ratio)
      && (item.tokenRatio === null || item.tokenRatio === ratio);
  };
  if (!ratioMatches(checked) || checked.rows.some((row) => !ratioMatches(row))) {
    return invalid(path, 'feedback token ratios must agree with input plus output counters');
  }
  return ok(checked);
};

const validateTask = (value: unknown, path: string): Result<FeedbackTaskIdentity, DomainError> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return invalid(path, 'task identity must be an object');
  const task = value as Record<string, unknown>;
  const baseTaskId = task.baseTaskId ?? task.id;
  const repetitionIndex = task.repetitionIndex ?? 1;
  if (!nonEmpty(task.id) || !nonEmpty(baseTaskId) || !positiveInteger(repetitionIndex)
    || !revision(task.sourceRevision) || !sha256Hex(task.sourceDigest) || !sha256Hex(task.taskDigest)) {
    return invalid(path, 'task identity requires id, base task/repetition identity, source revision and source/task SHA-256 digests');
  }
  const taskPath = task.taskPath;
  if (taskPath !== undefined && (typeof taskPath !== 'string' || taskPath.trim().length === 0
    || taskPath.startsWith('/') || taskPath.includes('\\') || /^[A-Za-z]:/u.test(taskPath)
    || taskPath.split('/').some((part) => part === '.' || part === '..' || part.length === 0))) {
    return invalid(`${path}.taskPath`, 'task path must be relative and contained');
  }
  return ok({
    id: task.id,
    baseTaskId,
    repetitionIndex,
    sourceRevision: task.sourceRevision,
    sourceDigest: task.sourceDigest,
    taskDigest: task.taskDigest,
    ...(taskPath === undefined ? {} : { taskPath }),
  });
};

const validateTaskList = (
  value: unknown,
  path: string,
  expectedLength: number | undefined,
  seen: Set<string>,
): Result<readonly FeedbackTaskIdentity[], DomainError> => {
  if (!Array.isArray(value) || value.length === 0 || expectedLength !== undefined && value.length !== expectedLength) {
    return invalid(path, expectedLength === undefined
      ? 'task list must be non-empty'
      : `task list must contain exactly ${expectedLength} tasks`);
  }
  const tasks: FeedbackTaskIdentity[] = [];
  for (const [index, item] of value.entries()) {
    const task = validateTask(item, `${path}[${index}]`);
    if (task._tag === 'Err') return task;
    if (seen.has(task.value.id)) return invalid(`${path}[${index}].id`, 'task IDs must be unique across main and holdout sets');
    seen.add(task.value.id);
    tasks.push(task.value);
  }
  return ok(tasks);
};

export const validateFeedbackTaskManifest = (value: unknown): Result<FeedbackTaskManifest, DomainError> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return invalid('task_manifest', 'task manifest must be an object');
  const root = value as Record<string, unknown>;
  const dataset = typeof root.dataset === 'object' && root.dataset !== null && !Array.isArray(root.dataset)
    ? root.dataset as Record<string, unknown>
    : undefined;
  const selection = root.selection;
  const repetitions = root.repetitions ?? 1;
  if (root.schemaVersion !== 1 || (selection !== 'smoke' && selection !== 'main' && selection !== 'holdout')
    || !feedbackDatasetId(dataset?.id) || !revision(dataset.revision) || !sha256Hex(dataset.rawSha256)
    || !positiveInteger(repetitions) || repetitions > 10) {
    return invalid('task_manifest', 'dataset identity, repetitions and selection must be pinned');
  }
  const baseTaskCount = dataset.id === 'upstream/codebase-memory-typescript' ? 5 : 10;
  const expectedBaseTaskCount = selection === 'smoke' ? 1 : baseTaskCount;
  const expectedTasks = expectedBaseTaskCount * repetitions;
  const seen = new Set<string>();
  const tasks = validateTaskList(root.tasks, 'task_manifest.tasks', expectedTasks, seen);
  if (tasks._tag === 'Err') return tasks;
  const rawHoldout = root.holdout;
  // The published D1-D5 questions are fixed, not a previously unseen holdout.
  const fixedQuestions = dataset.id === 'upstream/codebase-memory-typescript'
    && selection === 'main' && Array.isArray(rawHoldout) && rawHoldout.length === 0;
  const holdoutCount = selection === 'main' && !fixedQuestions ? baseTaskCount * repetitions : 0;
  if (holdoutCount === 0 && rawHoldout !== undefined
    && (!Array.isArray(rawHoldout) || rawHoldout.length !== 0)) {
    return invalid('task_manifest.holdout', 'smoke and holdout-only manifests must not contain a second task set');
  }
  const holdout = holdoutCount === 0
    ? ok([] as readonly FeedbackTaskIdentity[])
    : validateTaskList(rawHoldout, 'task_manifest.holdout', holdoutCount, seen);
  if (holdout._tag === 'Err') return holdout;
  const repeatCoverage = (items: readonly FeedbackTaskIdentity[]): boolean => {
    const groups = new Map<string, { first: FeedbackTaskIdentity; indexes: Set<number> }>();
    const paths = new Set<string>();
    for (const task of items) {
      const baseTaskId = task.baseTaskId ?? task.id;
      const repetitionIndex = task.repetitionIndex ?? 1;
      const group = groups.get(baseTaskId) ?? { first: task, indexes: new Set<number>() };
      if (group.indexes.has(repetitionIndex) || task.sourceRevision !== group.first.sourceRevision
        || task.sourceDigest !== group.first.sourceDigest || task.taskDigest !== group.first.taskDigest) return false;
      if ((dataset.id === 'princeton-nlp/SWE-bench_Verified' || fixedQuestions) && task.taskPath === undefined) return false;
      if (task.taskPath !== undefined && repetitions > 1) {
        if (paths.has(task.taskPath)) return false;
        paths.add(task.taskPath);
      }
      group.indexes.add(repetitionIndex);
      groups.set(baseTaskId, group);
    }
    return groups.size > 0 && [...groups.values()].every(({ indexes }) => indexes.size === repetitions
      && Array.from({ length: repetitions }, (_, index) => indexes.has(index + 1)).every(Boolean));
  };
  if (!repeatCoverage(tasks.value) || holdoutCount > 0 && !repeatCoverage(holdout.value)) {
    return invalid('task_manifest.repetitions', 'each frozen base task must contain one identity per repetition with identical source/task digests and distinct supplied paths');
  }
  const mainBaseIds = new Set(tasks.value.map((task) => task.baseTaskId ?? task.id));
  if (fixedQuestions && (['D1', 'D2', 'D3', 'D4', 'D5'].some((id) => !mainBaseIds.has(id))
    || tasks.value.some((task) => task.sourceRevision !== tasks.value[0]!.sourceRevision
      || task.sourceDigest !== tasks.value[0]!.sourceDigest)
    || new Set(tasks.value.map((task) => task.taskPath)).size !== tasks.value.length)) {
    return invalid('task_manifest.tasks', 'fixed D1-D5 questions require the five known base IDs, one source identity and distinct local task paths');
  }
  if (holdout.value.some((task) => mainBaseIds.has(task.baseTaskId ?? task.id))) {
    return invalid('task_manifest.holdout', 'main and holdout base task identities must not overlap');
  }
  return ok({
    schemaVersion: 1,
    selection,
    repetitions,
    dataset: { id: dataset.id, revision: dataset.revision, rawSha256: dataset.rawSha256 },
    tasks: tasks.value,
    holdout: holdout.value,
  });
};

export const validateFeedbackExperimentManifest = (value: unknown): Result<FeedbackExperimentManifest, DomainError> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return invalid('experiment_manifest', 'experiment manifest must be an object');
  const root = value as Record<string, unknown>;
  const effort = root.reasoningEffort;
  const seed = root.seed;
  const imageDigest = root.imageDigest;
  const aceContextBridgeSha256 = root.aceContextBridgeSha256;
  const contextPluginSha256 = root.contextPluginSha256;
  const taskImagesValue = root.taskImages;
  const taskImages: { readonly reference: string; readonly digest: string }[] = [];
  if (taskImagesValue !== undefined) {
    if (!Array.isArray(taskImagesValue) || taskImagesValue.length === 0) {
      return invalid('experiment_manifest.taskImages', 'task image provenance must be a non-empty array when present');
    }
    for (const [index, item] of taskImagesValue.entries()) {
      if (typeof item !== 'object' || item === null || Array.isArray(item)) {
        return invalid(`experiment_manifest.taskImages[${index}]`, 'task image provenance must be an object');
      }
      const image = item as Record<string, unknown>;
      if (!nonEmpty(image.reference) || typeof image.digest !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(image.digest)) {
        return invalid(`experiment_manifest.taskImages[${index}]`, 'task image provenance requires a reference and Docker digest');
      }
      if (taskImages.some((candidate) => candidate.reference === image.reference)) {
        return invalid(`experiment_manifest.taskImages[${index}].reference`, 'task image references must be unique');
      }
      taskImages.push({ reference: image.reference, digest: image.digest });
    }
  }
  const hasSingleImage = typeof imageDigest === 'string' && /^sha256:[a-f0-9]{64}$/u.test(imageDigest);
  if (hasSingleImage && taskImages.length > 0
    && (taskImages.length !== 1 || taskImages[0]?.digest !== imageDigest)) {
    return invalid('experiment_manifest', 'single-image digest and task image provenance must describe the same OCI image');
  }
  if (!hasSingleImage && taskImages.length === 0) {
    return invalid('experiment_manifest', 'experiment requires one image digest or task image provenance');
  }
  if (imageDigest !== undefined && !hasSingleImage) {
    return invalid('experiment_manifest.imageDigest', 'imageDigest must be a Docker sha256 digest');
  }
  if (aceContextBridgeSha256 !== undefined && !sha256Hex(aceContextBridgeSha256)) {
    return invalid('experiment_manifest.aceContextBridgeSha256', 'ACE context bridge digest must be a SHA-256 digest when supplied');
  }
  if (contextPluginSha256 !== undefined && !sha256Hex(contextPluginSha256)) {
    return invalid('experiment_manifest.contextPluginSha256', 'context plugin digest must be a SHA-256 digest when supplied');
  }
  if (root.aceRuntimeBundleSha256 !== undefined && !sha256Hex(root.aceRuntimeBundleSha256)) {
    return invalid('experiment_manifest.aceRuntimeBundleSha256', 'ACE runtime bundle must be a SHA-256 digest');
  }
  if (root.bifrostEndpointSha256 !== undefined && !sha256Hex(root.bifrostEndpointSha256)) {
    return invalid('experiment_manifest.bifrostEndpointSha256', 'Bifröst endpoint identity must be a SHA-256 digest');
  }
  if (root.schemaVersion !== 1 || !nonEmpty(root.runId) || !revision(root.sourceCommit)
    || root.agent !== 'hermes' || !nonEmpty(root.agentVersion)
    || !sha256Hex(root.taskManifestSha256) || !nonEmpty(root.model) || !root.model.startsWith('openai-codex/')
    || !isFeedbackReasoningEffort(effort) || !nonEmpty(root.harborVersion)
    || !sha256Hex(root.agentAdapterSha256)
    || !(seed === 'unknown' || nonEmpty(seed))
    || (root.mode !== 'cold' && root.mode !== 'warm') || root.nConcurrentTrials !== 1 || root.nAttempts !== 1
    || !nonEmpty(root.authenticationRoute)) {
    return invalid('experiment_manifest', 'experiment requires pinned Hermes/model/reasoning, agent/Gateway digests and serial one-attempt limits');
  }
  if (/(?:bearer|api[_-]?key|access[_-]?token|password|secret)\s*[:=]/iu.test(root.authenticationRoute)) {
    return err(domainError('SECRET_DETECTED', 'experiment_manifest.authenticationRoute', 'authentication route must not contain credentials'));
  }
  return ok({
    schemaVersion: 1,
    runId: root.runId,
    sourceCommit: root.sourceCommit,
    taskManifestSha256: root.taskManifestSha256,
    agent: 'hermes',
    agentVersion: root.agentVersion,
    model: root.model,
    reasoningEffort: effort,
    ...(root.bifrostEndpointSha256 === undefined ? {} : { bifrostEndpointSha256: root.bifrostEndpointSha256 }),
    harborVersion: root.harborVersion,
    ...(hasSingleImage ? { imageDigest } : {}),
    taskImages,
    agentAdapterSha256: root.agentAdapterSha256,
    ...(aceContextBridgeSha256 === undefined ? {} : { aceContextBridgeSha256 }),
    ...(contextPluginSha256 === undefined ? {} : { contextPluginSha256 }),
    ...(root.aceRuntimeBundleSha256 === undefined ? {} : { aceRuntimeBundleSha256: root.aceRuntimeBundleSha256 }),
    seed,
    mode: root.mode,
    nConcurrentTrials: 1,
    nAttempts: 1,
    authenticationRoute: root.authenticationRoute,
  });
};

const validateUsage = (usage: FeedbackUsage, path: string): Result<void, DomainError> => {
  const values: readonly [string, number | undefined][] = [
    ['inputTokens', usage.inputTokens],
    ['cachedInputTokens', usage.cachedInputTokens],
    ['outputTokens', usage.outputTokens],
    ['reasoningOutputTokens', usage.reasoningOutputTokens],
  ];
  for (const [name, value] of values) {
    if (value !== undefined && !nonNegativeInteger(value)) {
      return invalid(`${path}.${name}`, 'provider token counters must be non-negative safe integers; zero is valid for failed or cancelled attempts');
    }
  }
  if (usage.inputTokens !== undefined && usage.cachedInputTokens !== undefined && usage.cachedInputTokens > usage.inputTokens) {
    return invalid(`${path}.cachedInputTokens`, 'cached input tokens cannot exceed input tokens');
  }
  if (usage.outputTokens !== undefined && usage.reasoningOutputTokens !== undefined
    && usage.reasoningOutputTokens > usage.outputTokens) {
    return invalid(`${path}.reasoningOutputTokens`, 'reasoning output tokens cannot exceed output tokens');
  }
  if (usage.costUsd !== undefined && !nonNegativeNumber(usage.costUsd)) return invalid(`${path}.costUsd`, 'cost must be a finite non-negative number');
  return ok(undefined);
};

const validateObservation = (observation: FeedbackTrialObservation, path: string): Result<void, DomainError> => {
  if ((observation.arm !== 'native' && observation.arm !== 'ace_optional') || !nonEmpty(observation.taskId)
    || !nonEmpty(observation.trialId) || !revision(observation.sourceRevision) || !sha256Hex(observation.sourceDigest)
    || !sha256Hex(observation.taskDigest) || !feedbackQuality(observation.quality)
    || !nonNegativeInteger(observation.observedAceCalls) || !uniqueStrings(observation.observedAceRequestIds)
    || !uniqueStrings(observation.providerTraceRequestIds)) {
    return invalid(path, 'trial observation identity, usage, ACE request IDs and raw artifact hashes are malformed');
  }
  if (observation.agentToolCalls !== undefined && !nonNegativeInteger(observation.agentToolCalls)) {
    return invalid(`${path}.agentToolCalls`, 'full-session tool-call count must be a non-negative integer');
  }
  if (observation.agentToolResults !== undefined && !nonNegativeInteger(observation.agentToolResults)) {
    return invalid(`${path}.agentToolResults`, 'full-session tool-result count must be a non-negative integer');
  }
  const usage = validateUsage(observation.usage, `${path}.usage`);
  if (usage._tag === 'Err') return usage;
  if (observation.durationMs !== undefined && !nonNegativeNumber(observation.durationMs)) return invalid(`${path}.durationMs`, 'duration must be non-negative');
  if (observation.nativeFileReads !== undefined && !nonNegativeInteger(observation.nativeFileReads)) return invalid(`${path}.nativeFileReads`, 'native file reads must be non-negative');
  const observedContextCalls = observation.observedAceContextCalls ?? observation.observedAceCalls;
  if (!nonNegativeInteger(observedContextCalls) || observedContextCalls > observation.observedAceCalls) {
    return invalid(`${path}.observedAceContextCalls`, 'context calls must be non-negative and cannot exceed total observed ACE calls');
  }
  const contextTransformIds = observation.contextTransformRequestIds ?? [];
  if ((observation.arm === 'native' && (contextTransformIds.length > 0 || (observation.hermesContextEvidence?.length ?? 0) > 0))
    || !uniqueStrings(contextTransformIds)
    || !uniqueStrings(observation.gatewayProjectionRequestIds ?? [])
    || !uniqueStrings(observation.nativeAdmissionRequestIds ?? [])) {
    return invalid(path, 'native arm must not contain Hermes ContextEngine evidence and context request IDs must be unique');
  }
  if (observation.hermesContextEvidence !== undefined
    && observation.hermesContextEvidence.length !== contextTransformIds.length) {
    return invalid(`${path}.hermesContextEvidence`, 'Hermes evidence count must match transformation request IDs');
  }
  if (observation.observedAceCalls < observedContextCalls + contextTransformIds.length) {
    return invalid(`${path}.observedAceCalls`, 'total ACE tool calls must include context calls and Hermes ContextEngine transformations');
  }
  if (observation.hermesContextEvidence?.some((item) => item.requestId.trim().length === 0)) {
    return invalid(`${path}.hermesContextEvidence`, 'Hermes evidence request IDs must be non-empty');
  }
  if (observation.observedAceRequestIds.length > observedContextCalls) return invalid(`${path}.observedAceRequestIds`, 'request IDs cannot exceed observed ace_context calls');
  const finalWireAttempts = observation.finalWireAttemptBindings ?? [];
  const streamReceipts = observation.nativeResponsesStreamReceipts ?? [];
  const checkedStreamReceipts = streamReceipts.map((receipt) => validateNativeResponsesStreamReceipt(receipt));
  const invalidStreamReceipt = checkedStreamReceipts.find((checked) => checked._tag === 'Err');
  if (invalidStreamReceipt?._tag === 'Err') return invalid(`${path}.nativeResponsesStreamReceipts`, invalidStreamReceipt.error.message);
  const streams = checkedStreamReceipts.flatMap((checked) => checked._tag === 'Ok' ? [checked.value] : []);
  if (finalWireAttempts.some((attempt) => typeof attempt !== 'object' || attempt === null
    || !/^ace-[a-f0-9]{32}$/u.test(attempt.requestId)
    || !/^bf-attempt-[a-f0-9]{32}$/u.test(attempt.attemptId)
    || attempt.status !== 'REAL_PROVIDER_CANDIDATE')) {
    return invalid(`${path}.finalWireAttemptBindings`, 'C07 final-wire attempt index is malformed or not candidate-only');
  }
  const attemptIds = finalWireAttempts.map((attempt) => attempt.attemptId);
  if (new Set(attemptIds).size !== attemptIds.length) {
    return invalid(`${path}.finalWireAttemptBindings`, 'final-wire attempt IDs must be unique within a trial');
  }
  const projectionRequestIds = new Set([
    ...observation.observedAceRequestIds,
    ...(observation.gatewayProjectionRequestIds ?? []),
    ...(observation.nativeAdmissionRequestIds ?? []),
  ]);
  if (finalWireAttempts.some((attempt) => !projectionRequestIds.has(attempt.requestId))) {
    return invalid(`${path}.finalWireAttemptBindings`, 'final-wire attempt request IDs must match an observed Gateway projection');
  }
  if (streams.some((receipt) => !projectionRequestIds.has(receipt.requestId))) {
    return invalid(`${path}.nativeResponsesStreamReceipts`, 'stream receipt request IDs must match an observed Gateway projection');
  }
  if (observation.arm === 'native' && (observation.observedAceCalls !== 0 || observedContextCalls !== 0
    || observation.observedAceRequestIds.length > 0 || observation.providerTraceRequestIds.length > 0
    || (observation.gatewayProjectionRequestIds?.length ?? 0) > 0
    || finalWireAttempts.length > 0 || (observation.nativeAdmissionRequestIds === undefined && streams.length > 0))) {
    return invalid(path, 'native arm must not contain ACE calls or provider trace requests');
  }
  const artifacts = validateFeedbackArtifactHashes(observation.rawArtifactHashes, `${path}.rawArtifactHashes`);
  if (artifacts._tag === 'Err') return artifacts;
  return ok(undefined);
};

const mapByTask = (observations: readonly FeedbackTrialObservation[], arm: FeedbackArm): Result<ReadonlyMap<string, FeedbackTrialObservation>, DomainError> => {
  const result = new Map<string, FeedbackTrialObservation>();
  const trialIds = new Set<string>();
  const requestIds = new Set<string>();
  for (const [index, observation] of observations.entries()) {
    const checked = validateObservation(observation, `${arm}.observations[${index}]`);
    if (checked._tag === 'Err') return checked;
    if (observation.arm !== arm || result.has(observation.taskId) || trialIds.has(observation.trialId)) {
      return invalid(`${arm}.observations[${index}]`, 'trial/task IDs must be unique and belong to the declared arm');
    }
    // One real request can appear in several independent evidence channels
    // within the SAME trial. That is a candidate correlation, not replay.
    // A request ID reused by ANOTHER trial remains forbidden.
    const trialRequestIds = new Set([
      ...observation.observedAceRequestIds,
      ...(observation.contextTransformRequestIds ?? []),
      ...(observation.gatewayProjectionRequestIds ?? []),
      ...(observation.nativeAdmissionRequestIds ?? []),
    ]);
    for (const requestId of trialRequestIds) {
      if (requestIds.has(requestId)) return invalid(`${arm}.observations[${index}].requestIds`, 'ACE request IDs must not be reused across trials');
      requestIds.add(requestId);
    }
    trialIds.add(observation.trialId);
    result.set(observation.taskId, observation);
  }
  return ok(result);
};

const tokenValue = (usage: FeedbackUsage, field: 'inputTokens' | 'cachedInputTokens' | 'outputTokens' | 'reasoningOutputTokens'): number | null => usage[field] ?? null;
const totalTokens = (usage: FeedbackUsage): number | null => usage.inputTokens === undefined || usage.outputTokens === undefined
  ? null
  : usage.inputTokens + usage.outputTokens;
const sumKnown = (values: readonly (number | null)[]): number | null => values.every((value): value is number => value !== null)
  ? values.reduce((sum, value) => sum + value, 0)
  : null;
const sumOptional = (values: readonly (number | undefined)[]): number | null => values.every((value): value is number => value !== undefined)
  ? values.reduce((sum, value) => sum + value, 0)
  : null;

const correlationFor = (observation: FeedbackTrialObservation): 'correlated' | 'ACE_NOT_USED' | 'UNKNOWN' => {
  if (observation.nativeAdmissionRequestIds !== undefined) return 'UNKNOWN';
  const transformIds = observation.contextTransformRequestIds ?? [];
  const gatewayProjectionIds = observation.gatewayProjectionRequestIds ?? [];
  if (transformIds.length > 0) {
    // Hermes receipts and providerTraceRequestIds correlate ACE's INTERNAL
    // retrieval/search operation. They do NOT attest the model-bound LLM
    // payload. A 'correlated' result here would falsely mark retrieval as
    // successful context delivery and allow token-savings claims.
    // Require separate egress evidence before upgrading this to correlated.
    return 'UNKNOWN';
  }
  if (gatewayProjectionIds.length > 0) {
    // Projection requests are automatic model-bound context, not ACE tools.
    // Retrieval provider traces do not prove final provider egress; C05 wire
    // evidence remains a separate acceptance gate.
    return 'UNKNOWN';
  }
  if (observation.observedAceCalls === 0) return 'ACE_NOT_USED';
  const observedContextCalls = observation.observedAceContextCalls ?? observation.observedAceCalls;
  if (observedContextCalls === 0 || observation.observedAceRequestIds.length !== observedContextCalls) return 'UNKNOWN';
  // Gateway request IDs and ACE provider-trace IDs identify projection and
  // retrieval work, respectively. Neither proves that the projected body was
  // sent to the model on a verified final provider attempt. Keep this UNKNOWN
  // until C08 receives independently verified final-wire receipts.
  return 'UNKNOWN';
};

const rowStatus = (native: FeedbackTrialObservation, ace: FeedbackTrialObservation, qualityDelta: FeedbackTaskRow['qualityDelta'], correlation: FeedbackTaskRow['aceCorrelation']): FeedbackStatus => {
  if (qualityDelta === 'regression') return 'QUALITY_REGRESSION';
  if (correlation === 'ACE_NOT_USED') return 'ACE_NOT_USED';
  if (qualityDelta === 'unknown' || correlation === 'UNKNOWN' || native.quality !== 'pass' || ace.quality !== 'pass'
    || totalTokens(native.usage) === null || totalTokens(ace.usage) === null) return 'UNKNOWN';
  return 'PASS';
};

const qualityScore = (quality: FeedbackQuality): number | null => quality === 'pass' ? 1
  : quality === 'partial' ? 0.5 : quality === 'fail' ? 0 : null;

const rowFor = (task: FeedbackTaskIdentity, native: FeedbackTrialObservation, ace: FeedbackTrialObservation): FeedbackTaskRow => {
  const correlation = correlationFor(ace);
  const nativeScore = qualityScore(native.quality);
  const aceScore = qualityScore(ace.quality);
  const qualityDelta: FeedbackTaskRow['qualityDelta'] = nativeScore === null || aceScore === null
    ? 'unknown' : nativeScore > aceScore ? 'regression' : 'no_regression';
  const nativeTotal = totalTokens(native.usage);
  const aceTotal = totalTokens(ace.usage);
  const observedTokenRatio = nativeTotal !== null && aceTotal !== null && nativeTotal > 0 && aceTotal > 0
    ? nativeTotal / aceTotal : null;
  const tokenRatio = qualityDelta === 'no_regression' && native.quality === 'pass' && ace.quality === 'pass'
    && observedTokenRatio !== null && correlation === 'correlated' ? observedTokenRatio : null;
  return {
    taskId: task.id,
    baseTaskId: task.baseTaskId ?? task.id,
    repetitionIndex: task.repetitionIndex ?? 1,
    nativeToolCalls: native.agentToolCalls ?? null,
    aceToolCalls: ace.agentToolCalls ?? null,
    nativeToolResults: native.agentToolResults ?? null,
    aceToolResults: ace.agentToolResults ?? null,
    nativeQuality: native.quality,
    aceQuality: ace.quality,
    aceCalled: ace.nativeAdmissionRequestIds !== undefined && (ace.gatewayProjectionRequestIds?.length ?? 0) === 0
      ? null : ace.observedAceCalls > 0 || (ace.contextTransformRequestIds?.length ?? 0) > 0
        || (ace.gatewayProjectionRequestIds?.length ?? 0) > 0,
    aceCorrelation: correlation,
    nativeInputTokens: tokenValue(native.usage, 'inputTokens'),
    nativeCachedInputTokens: tokenValue(native.usage, 'cachedInputTokens'),
    nativeOutputTokens: tokenValue(native.usage, 'outputTokens'),
    nativeReasoningOutputTokens: tokenValue(native.usage, 'reasoningOutputTokens'),
    nativeTotalTokens: nativeTotal,
    aceInputTokens: tokenValue(ace.usage, 'inputTokens'),
    aceCachedInputTokens: tokenValue(ace.usage, 'cachedInputTokens'),
    aceOutputTokens: tokenValue(ace.usage, 'outputTokens'),
    aceReasoningOutputTokens: tokenValue(ace.usage, 'reasoningOutputTokens'),
    aceTotalTokens: aceTotal,
    nativeCostUsd: native.usage.costUsd ?? null,
    aceCostUsd: ace.usage.costUsd ?? null,
    qualityDelta,
    observedTokenRatio,
    tokenRatio,
    durationNativeMs: native.durationMs ?? null,
    durationAceMs: ace.durationMs ?? null,
    nativeFileReads: native.nativeFileReads ?? null,
    status: rowStatus(native, ace, qualityDelta, correlation),
  };
};

export const reconcileFeedbackTrials = (input: {
  readonly taskManifest: FeedbackTaskManifest;
  readonly native: readonly FeedbackTrialObservation[];
  readonly ace: readonly FeedbackTrialObservation[];
  readonly expectedTaskManifestSha256?: string;
}): Result<FeedbackReport, DomainError> => {
  const manifest = validateFeedbackTaskManifest(input.taskManifest);
  if (manifest._tag === 'Err') return manifest;
  if (input.expectedTaskManifestSha256 !== undefined && !sha256Hex(input.expectedTaskManifestSha256)) {
    return invalid('task_manifest.sha256', 'task manifest digest must be SHA-256');
  }
  const native = mapByTask(input.native, 'native');
  if (native._tag === 'Err') return native;
  const ace = mapByTask(input.ace, 'ace_optional');
  if (ace._tag === 'Err') return ace;
  const globalTrialIds = new Set<string>();
  const globalAttemptIds = new Set<string>();
  for (const observation of [...input.native, ...input.ace]) {
    if (globalTrialIds.has(observation.trialId)) return invalid('trials.trialId', 'trial IDs must be unique across both arms');
    globalTrialIds.add(observation.trialId);
    const trialAttempts = new Map<string, string>();
    for (const attempt of [...(observation.finalWireAttemptBindings ?? []), ...(observation.nativeResponsesStreamReceipts ?? [])]) {
      const prior = trialAttempts.get(attempt.attemptId);
      if (prior !== undefined && prior !== attempt.requestId) {
        return invalid('trials.attemptId', 'one physical attempt must not bind different request IDs');
      }
      trialAttempts.set(attempt.attemptId, attempt.requestId);
    }
    // Same-trial overlap is diagnostic correlation, not an additional send.
    for (const attemptId of trialAttempts.keys()) {
      if (globalAttemptIds.has(attemptId)) return invalid('trials.attemptId', 'physical attempt IDs must be unique across trials and arms');
      globalAttemptIds.add(attemptId);
    }
  }
  const globalRequestIds = new Set<string>();
  for (const observation of [...input.native, ...input.ace]) {
    const trialRequestIds = new Set([
      ...observation.observedAceRequestIds,
      ...observation.providerTraceRequestIds,
      ...(observation.contextTransformRequestIds ?? []),
      ...(observation.gatewayProjectionRequestIds ?? []),
      ...(observation.nativeAdmissionRequestIds ?? []),
    ]);
    for (const requestId of trialRequestIds) {
      if (globalRequestIds.has(requestId)) return invalid('trials.requestId', 'ACE request IDs must be unique across trials and arms');
      globalRequestIds.add(requestId);
    }
  }
  const rows: FeedbackTaskRow[] = [];
  for (const task of manifest.value.tasks) {
    const nativeTrial = native.value.get(task.id);
    const aceTrial = ace.value.get(task.id);
    if (nativeTrial === undefined || aceTrial === undefined) {
      return err(domainError('DIGEST_MISMATCH', `tasks.${task.id}`, 'both arms must retain one trial observation for every frozen task; missing trials are not converted to zero'));
    }
    const observations = [nativeTrial, aceTrial];
    if (observations.some((item) => item.sourceRevision !== task.sourceRevision || item.sourceDigest !== task.sourceDigest || item.taskDigest !== task.taskDigest)) {
      return err(domainError('DIGEST_MISMATCH', `tasks.${task.id}`, 'trial source/task digest does not match the frozen task manifest'));
    }
    rows.push(rowFor(task, nativeTrial, aceTrial));
  }
  if (native.value.size !== manifest.value.tasks.length || ace.value.size !== manifest.value.tasks.length) {
    return invalid('trials', 'observations for unknown tasks are not allowed');
  }
  const regressionIds = rows.filter((row) => row.qualityDelta === 'regression').map((row) => row.taskId);
  const unknownQuality = rows.some((row) => row.qualityDelta === 'unknown'
    || row.nativeQuality === 'partial' || row.aceQuality === 'partial');
  const qualityGate = regressionIds.length > 0 ? 'regression' : unknownQuality ? 'unknown' : 'pass';
  const allCorrelated = rows.every((row) => row.aceCorrelation === 'correlated');
  const aceNotUsed = rows.every((row) => row.aceCorrelation === 'ACE_NOT_USED');
  const usageUnknown = rows.some((row) => row.nativeTotalTokens === null || row.aceTotalTokens === null);
  // An equal number of failures is not an accepted-task token-saving result.
  const nonAcceptedPairs = rows.some((row) => row.nativeQuality !== 'pass' || row.aceQuality !== 'pass');
  const nativeTotal = sumKnown(rows.map((row) => row.nativeTotalTokens));
  const aceTotal = sumKnown(rows.map((row) => row.aceTotalTokens));
  const observedTokenRatio = feedbackTokenRatio(nativeTotal, aceTotal);
  const tokenRatio = qualityGate === 'pass' && !nonAcceptedPairs && allCorrelated
    ? observedTokenRatio : null;
  const status: FeedbackStatus = regressionIds.length > 0
    ? 'QUALITY_REGRESSION'
    : aceNotUsed ? 'ACE_NOT_USED'
      : qualityGate === 'unknown' || nonAcceptedPairs || !allCorrelated || usageUnknown ? 'UNKNOWN' : 'PASS';
  return ok({
    schemaVersion: 1,
    status,
    qualityGate,
    qualityRegressionTaskIds: regressionIds,
    rows,
    nativeInputTokens: sumKnown(rows.map((row) => row.nativeInputTokens)),
    aceInputTokens: sumKnown(rows.map((row) => row.aceInputTokens)),
    nativeCachedInputTokens: sumKnown(rows.map((row) => row.nativeCachedInputTokens)),
    aceCachedInputTokens: sumKnown(rows.map((row) => row.aceCachedInputTokens)),
    nativeOutputTokens: sumKnown(rows.map((row) => row.nativeOutputTokens)),
    aceOutputTokens: sumKnown(rows.map((row) => row.aceOutputTokens)),
    nativeReasoningOutputTokens: sumKnown(rows.map((row) => row.nativeReasoningOutputTokens ?? null)),
    aceReasoningOutputTokens: sumKnown(rows.map((row) => row.aceReasoningOutputTokens ?? null)),
    nativeTotalTokens: nativeTotal,
    aceTotalTokens: aceTotal,
    observedTokenRatio,
    nativeToolCalls: sumOptional(rows.map((row) => row.nativeToolCalls ?? undefined)),
    aceToolCalls: sumOptional(rows.map((row) => row.aceToolCalls ?? undefined)),
    nativeToolResults: sumOptional(rows.map((row) => row.nativeToolResults ?? undefined)),
    aceToolResults: sumOptional(rows.map((row) => row.aceToolResults ?? undefined)),
    tokenRatio,
    nativeCostUsd: sumOptional(input.native.map((item) => item.usage.costUsd)),
    aceCostUsd: sumOptional(input.ace.map((item) => item.usage.costUsd)),
    aceObservedCalls: input.ace.reduce((sum, item) => sum + item.observedAceCalls, 0),
    // Neither internal provider traces nor projection IDs prove final provider egress.
    aceCorrelatedCalls: 0,
    aceNotUsed,
  });
};

/** Descriptive Harbor counters only: physical provider coverage is not established by this report. */
export const observeFeedbackAcceptedTaskEconomics = (rows: readonly FeedbackTaskRow[]) => {
  const arm = (quality: 'nativeQuality' | 'aceQuality', tokens: 'nativeTotalTokens' | 'aceTotalTokens') => {
    const accepted = rows.filter((row) => row[quality] === 'pass').length;
    const unknownQuality = rows.filter((row) => row[quality] === 'unknown').length;
    const total = sumKnown(rows.map((row) => row[tokens]));
    const allObservedTokens = total !== null && Number.isSafeInteger(total) ? total : null;
    return {
      attemptedTasks: rows.length, acceptedTasks: accepted, unknownQuality,
      allObservedTokens,
      observedTokensPerAcceptedTask: allObservedTokens !== null && accepted > 0 && unknownQuality === 0
        ? allObservedTokens / accepted : null,
    };
  };
  const native = arm('nativeQuality', 'nativeTotalTokens');
  const ace = arm('aceQuality', 'aceTotalTokens');
  return {
    native, ace,
    observedRatio: feedbackTokenRatio(native.observedTokensPerAcceptedTask, ace.observedTokensPerAcceptedTask),
    providerCompleteness: 'unknown' as const,
  };
};

export const feedbackTokenRatio = (nativeTotalTokens: number | null, aceTotalTokens: number | null): number | null =>
  nativeTotalTokens !== null && aceTotalTokens !== null && nativeTotalTokens > 0 && aceTotalTokens > 0
    ? nativeTotalTokens / aceTotalTokens
    : null;
