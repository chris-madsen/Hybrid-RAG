import { readFile } from 'node:fs/promises';
import { basename, isAbsolute, join, resolve } from 'node:path';
import {
  readHarborFourArmTrialDirectories,
  readHarborFourArmTrialObservations,
  type NativeAdmissionAudit,
} from './harbor-four-arm-trial-evidence.js';
import type { HarborFourArmTrialObservation } from '../domain/harbor-four-arm-evidence.js';
import type { FeedbackQuality, FeedbackTaskIdentity, FeedbackTaskManifest } from '../domain/feedback-loop-experiment.js';
import {
  validateNativeResponsesStreamReceipt,
  type NativeResponsesStreamReceipt,
} from '../domain/native-responses-stream-receipt.js';

/** The two arms used by the real feedback-loop experiment. */
export type HarborFeedbackArm = 'native' | 'ace_optional';

export interface HarborFeedbackTrialObservation extends Omit<HarborFourArmTrialObservation,
'arm' | 'observedAceCalls' | 'successfulAceCalls'> {
  readonly arm: HarborFeedbackArm;
  /** Explicit ACE tool calls; automatic Gateway projections are recorded separately. */
  readonly observedAceCalls: number;
  /** Legacy model-invoked context calls; the supported Responses route does not use these tools. */
  readonly observedAceContextCalls: number;
  /** Provider-confirmed applied calls; this adapter leaves them zero until final-wire proof is accepted. */
  readonly successfulAceCalls: number;
  readonly quality: FeedbackQuality;
  readonly nativeResponsesStreamReceipts: readonly NativeResponsesStreamReceipt[];
}

const readJsonl = async (path: string): Promise<readonly unknown[]> => {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') return [];
    throw error;
  }
  const values: unknown[] = [];
  for (const [index, line] of text.split(/\r?\n/u).entries()) {
    if (line.trim().length === 0) continue;
    try {
      values.push(JSON.parse(line) as unknown);
    } catch {
      throw new Error(`BLOCKED: malformed receipt JSON at ${path}:${index + 1}`);
    }
  }
  return values;
};

const object = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

/** Pinned Harbor TrialResult.task_id is a LocalTaskId with a path for local tasks.
 * The official SWE-bench adapter and fixed D1-D5 tasks preserve [task].name
 * across byte-identical repeats. The absolute frozen path identifies each repeat.
 */
export const resolveHarborFeedbackTask = (
  manifest: FeedbackTaskManifest,
  frozenRoot: string,
  taskName: string,
  rawResult: unknown,
): FeedbackTaskIdentity => {
  const swebench = manifest.dataset.id === 'princeton-nlp/SWE-bench_Verified';
  const fixedQuestions = manifest.dataset.id === 'upstream/codebase-memory-typescript'
    && manifest.selection === 'main' && manifest.holdout.length === 0;
  if (!swebench && !fixedQuestions) {
    const task = manifest.tasks.find((candidate) => candidate.id === taskName);
    if (task === undefined) throw new Error('BLOCKED: Harbor task is not present in the frozen manifest');
    return task;
  }
  const taskId = object(object(rawResult)?.task_id);
  const localPath = taskId?.path;
  if (typeof localPath !== 'string' || !isAbsolute(localPath)
    || taskId?.git_url !== undefined || taskId?.org !== undefined || taskId?.name !== undefined) {
    throw new Error('BLOCKED: repeated frozen trial must retain its absolute local Harbor task_id.path');
  }
  const matches = manifest.tasks.filter((task) => task.taskPath !== undefined
    && resolve(frozenRoot, task.taskPath) === resolve(localPath));
  const task = matches.length === 1 ? matches[0] : undefined;
  if (task === undefined || taskName !== (swebench
    ? `swe-bench/swebench-verified__${task.baseTaskId ?? task.id}`
    : 'chris-madsen/hybrid-rag-cbm__' + (task.baseTaskId ?? task.id).toLowerCase())) {
    throw new Error('BLOCKED: trial path and native package name do not identify one frozen task');
  }
  return task;
};

const qualityFor = (result: Readonly<Record<string, unknown>>, timedOut: boolean | null): FeedbackQuality => {
  // A stale reward cannot turn a failed or timed-out trial into acceptance.
  if (timedOut === true || result.exception_info !== undefined && result.exception_info !== null) return 'fail';
  // The pinned Harbor TrialResult serializes reward_valid. An explicitly
  // invalid reward is not evidence of success. Historical exports may omit
  // the field; retain their diagnostic mapping and existing exception gate.
  if (result.reward_valid !== undefined && typeof result.reward_valid !== 'boolean') {
    throw new Error('BLOCKED: Harbor reward_valid must be boolean');
  }
  if (result.reward_valid === false) return 'unknown';
  const verifier = object(result.verifier_result);
  const rewards = object(verifier?.rewards);
  const reward = rewards?.reward;
  if (typeof reward === 'number' && Number.isFinite(reward)) {
    if (reward === 1) return 'pass';
    if (reward === 0) return 'fail';
    if (reward > 0 && reward < 1) return 'partial';
    throw new Error('BLOCKED: Harbor verifier reward must be within [0, 1]');
  }
  return 'unknown';
};

const readStreamReceipts = async (path: string): Promise<readonly NativeResponsesStreamReceipt[]> => {
  const receipts: NativeResponsesStreamReceipt[] = [];
  for (const [index, raw] of (await readJsonl(path)).entries()) {
    const checked = validateNativeResponsesStreamReceipt(raw);
    if (checked._tag === 'Err') {
      throw new Error(`BLOCKED: invalid stream receipt at ${path}:${index + 1}: ${checked.error.path}: ${checked.error.message}`);
    }
    receipts.push(checked.value);
  }
  return receipts;
};

/**
 * Compare the existing unsigned stream receipts with the native authorization
 * journal. One logical request can have several physical attempts. This is
 * diagnostic coverage, not proof that all authorized attempts were sent or
 * that every provider charge was observed.
 */
export const observeNativeAttemptUsage = (
  audit: NativeAdmissionAudit | undefined,
  receipts: readonly NativeResponsesStreamReceipt[],
) => {
  const visible = audit?.status === 'DIAGNOSTIC_ONLY' ? audit.allowedVisibleAttempts : [];
  const allowed = audit?.status === 'DIAGNOSTIC_ONLY' ? audit.allowedAuthorizationAttempts : null;
  const byAttempt = new Map<string, NativeResponsesStreamReceipt[]>();
  for (const receipt of receipts) {
    const group = byAttempt.get(receipt.attemptId) ?? [];
    group.push(receipt);
    byAttempt.set(receipt.attemptId, group);
  }
  const matched: NativeResponsesStreamReceipt[] = [];
  for (const attempt of visible) {
    const group = byAttempt.get(attempt.attemptId);
    if (group?.length !== 1) continue; // Ambiguous replay must not double count.
    const receipt = group[0]!;
    if (receipt.requestId !== attempt.requestId || receipt.finalWireBodySha256 !== attempt.bodySha256
      || receipt.provider !== attempt.provider || receipt.model !== attempt.model
      || receipt.destinationSha256 !== attempt.destinationSha256) continue;
    matched.push(receipt);
  }
  const sum = (field: 'inputTokens' | 'outputTokens' | 'totalTokens' | 'cachedInputTokens' | 'reasoningOutputTokens'): number | null => {
    if (matched.length === 0) return null;
    let total = 0;
    for (const receipt of matched) {
      const value = receipt.usage.status === 'observed' ? receipt.usage[field] : null;
      if (value === undefined || value === null || !Number.isSafeInteger(total + value)) return null;
      total += value;
    }
    return total;
  };
  return {
    evidenceStatus: 'DIAGNOSTIC_ONLY' as const,
    providerCompleteness: 'unknown' as const,
    allowedAuthorizationAttempts: allowed,
    matchedReceiptAttempts: matched.length,
    allowedAttemptsWithoutMatchedReceipt: allowed === null ? null : allowed - matched.length,
    receiptAttemptsNotMatched: byAttempt.size - matched.length,
    ambiguousReceiptAttempts: [...byAttempt.values()].filter((group) => group.length > 1).length,
    matchedAttemptsWithInputAndOutput: matched.filter((receipt) => receipt.usage.status === 'observed'
      && receipt.usage.inputTokens !== null && receipt.usage.outputTokens !== null).length,
    matchedNonCompletedAttempts: matched.filter((receipt) => receipt.streamStatus !== 'completed').length,
    matchedReceiptUsage: {
      inputTokens: sum('inputTokens'), outputTokens: sum('outputTokens'), totalTokens: sum('totalTokens'),
      cachedInputTokens: sum('cachedInputTokens'), reasoningOutputTokens: sum('reasoningOutputTokens'),
    },
  };
};

/**
 * Read ordinary Harbor result.json trial directories without exposing the
 * historical four-arm names to the feedback-loop collector.
 */
export const readHarborFeedbackTrialObservations = async (
  arm: HarborFeedbackArm,
  aggregatePath: string,
  nativeCbmSerialDiagnostic = false,
): Promise<readonly HarborFeedbackTrialObservation[]> => {
  const observations = await readHarborFourArmTrialObservations(
    arm === 'native' ? 'native' : 'dense', aggregatePath, nativeCbmSerialDiagnostic,
  );
  const directories = await readHarborFourArmTrialDirectories(aggregatePath);
  if (observations.length !== directories.length) throw new Error('BLOCKED: feedback trial list changed while evidence was read');
  return Promise.all(observations.map(async (observation, index) => {
    const directory = directories[index];
    if (directory === undefined) throw new Error('BLOCKED: feedback trial directory is missing');
    const result = JSON.parse(await readFile(join(directory, 'result.json'), 'utf8')) as Record<string, unknown>;
    const currentTrialId = typeof result.trial_id === 'string' && result.trial_id.trim().length > 0
      ? result.trial_id : basename(directory);
    if (currentTrialId !== observation.trialId) {
      throw new Error('BLOCKED: feedback trial identity changed while receipts were being read');
    }
    const streamReceipts = await readStreamReceipts(join(directory, 'agent', 'ace-native-responses-stream-receipts.jsonl'));
    const projectionRequestIds = new Set([...(observation.gatewayProjectionRequestIds ?? []), ...(observation.nativeAdmissionRequestIds ?? [])]);
    if (arm === 'native' && observation.nativeAdmissionRequestIds === undefined && streamReceipts.length > 0) {
      throw new Error('BLOCKED: native baseline contains ACE stream receipts');
    }
    if (streamReceipts.some((receipt) => !projectionRequestIds.has(receipt.requestId))) {
      throw new Error('BLOCKED: stream receipt is not bound to a retained Gateway projection request');
    }
    return {
      ...observation,
      arm,
      quality: qualityFor(result, observation.timedOut),
      observedAceContextCalls: 0,
      observedAceCalls: observation.observedAceToolCalls ?? 0,
      successfulAceCalls: observation.successfulAceToolCalls ?? observation.successfulAceCalls,
      gatewayProjectionRequestIds: observation.gatewayProjectionRequestIds ?? [],
      nativeResponsesStreamReceipts: streamReceipts,
    };
  }));
};
