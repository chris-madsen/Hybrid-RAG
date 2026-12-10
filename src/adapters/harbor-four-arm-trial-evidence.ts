import { createHash } from 'node:crypto';
import { constants as fsConstants, existsSync } from 'node:fs';
import { open, readFile, readdir, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { HarborFourArmName } from '../domain/harbor-four-arm.js';
import {
  parseHarborFourArmAttemptLedgerEvent,
  type HarborFourArmAttemptLedgerEvent,
  type HarborFourArmLedgerKind,
  type HarborFourArmTrialObservation,
} from '../domain/harbor-four-arm-evidence.js';

// The Gateway-only adapter intentionally reads native projection decisions,
// not optional model-selected tool events. Projection is NOT proof of final model
// egress; successfulAceCalls stays zero until a separately verified final-send
// correlation schema is supported. No fake acceptance metrics are generated.
type JsonRecord = Readonly<Record<string, unknown>>;

const object = (value: unknown): JsonRecord | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? value as JsonRecord : undefined;

const nonEmpty = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim().length > 0 ? value : undefined;

const integer = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;

const readJson = async (path: string): Promise<JsonRecord> => {
  const value = object(JSON.parse(await readFile(path, 'utf8')) as unknown);
  if (value === undefined) throw new Error(`BLOCKED: Harbor JSON must be an object: ${path}`);
  return value;
};

export const readHarborFourArmTrialDirectories = async (aggregatePath: string): Promise<readonly string[]> => {
  const aggregate = await readJson(aggregatePath);
  const count = integer(aggregate.n_total_trials ?? aggregate.nTotalTrials);
  if (count === null || count < 1) throw new Error('BLOCKED: aggregate trial count missing or invalid');
  const parent = dirname(resolve(aggregatePath));
  const entries = await readdir(parent, { withFileTypes: true });
  const dirs = entries.filter((entry) => entry.isDirectory()).map((entry) => join(parent, entry.name)).sort();
  if (dirs.length !== count) throw new Error('BLOCKED: trial directories do not match aggregate count');
  const start = await Promise.all(dirs.map(async (path) => {
    const data = await readJson(join(path, 'result.json'));
    return { path, time: typeof data.started_at === 'string' ? Date.parse(data.started_at) : NaN };
  }));
  if (start.every((entry) => Number.isFinite(entry.time))) {
    start.sort((left, right) => left.time - right.time);
    if (start.some((entry, i) => i > 0 && entry.time === start[i - 1]?.time)) {
      throw new Error('BLOCKED: ambiguous trial timestamp ordering');
    }
    return start.map((entry) => entry.path);
  }
  return dirs;
};

export interface NativeAdmissionAttemptObservation {
  readonly requestId: string;
  readonly attemptId: string;
  readonly workspaceIdSha256: string;
  readonly sessionIdSha256: string;
  readonly bodySha256: string;
  readonly bodyBytes: number;
  readonly dataClass: 'private' | 'project_document' | 'public';
  readonly sourceScopeSha256: string;
  readonly occurredAtMs: number;
  readonly provider: string;
  readonly model: string;
  readonly destinationSha256: string;
  readonly calls: readonly { readonly callIdSha256: string; readonly nameSha256: string }[];
  readonly outputs: readonly string[];
}

export type NativeAdmissionAudit =
  | { readonly status: 'UNKNOWN'; readonly reasonCode: string; readonly requestIds: readonly string[] }
  | { readonly status: 'DIAGNOSTIC_ONLY'; readonly requestIds: readonly string[];
    readonly journalSha256: readonly string[]; readonly observedAuthorizationAttempts: number;
    readonly allowedAuthorizationAttempts: number; readonly deniedAuthorizationAttempts: number;
    readonly visibleHistoryPartial: boolean; readonly nativeExecutionAttribution: 'UNKNOWN';
    readonly allowedVisibleAttempts: readonly NativeAdmissionAttemptObservation[];
    readonly providerDelivery: 'UNKNOWN' };

// This is a trial-local, untrusted diagnostic journal, not a signed execution receipt.
export const readNativeAdmissionAudit = async (trialDirectory: string): Promise<NativeAdmissionAudit | undefined> => {
  const path = join(trialDirectory, 'agent', 'gateway-policy-audit.jsonl');
  if (!existsSync(path)) return undefined;
  const attempts = new Map<string, { readonly binding: string; readonly allowed: boolean; readonly denied: boolean }>();
  const journals: string[] = [];
  const visible = new Map<string, NativeAdmissionAttemptObservation>();
  const digest = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');
  const hex = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
  const requestIds = new Set<string>();
  let partialHistory = false;
  let legacySeen = false;
  try {
    {
      const bytes = await readFile(path);
      journals.push(createHash('sha256').update(bytes).digest('hex'));
      for (const line of bytes.toString('utf8').split(/\r?\n/u)) {
        if (!line.trim()) continue;
        const record = object(JSON.parse(line) as unknown);
        if (record === undefined) throw new Error('invalid audit record');
        if (record.component !== 'gateway-physical-send') continue;
        const physical = object(record.physicalSend);
        const native = object(physical?.nativeInput);
        if (native === undefined || native.receiptPurpose === 'legacy_projection') {
          legacySeen = true;
          continue;
        }
        if (native.receiptPurpose !== 'native_policy_only') {
          // Invalid/expired/unbound receipts are not evidence of delivery.
          partialHistory = true;
          continue;
        }
        const attemptId = physical?.attemptId;
        if (typeof attemptId !== 'string' || !/^bf-attempt-[a-f0-9]{32}$/u.test(attemptId)
          || record.correlationId !== attemptId || typeof physical?.requestId !== 'string'
          || !/^ace-[a-f0-9]{32}$/u.test(physical.requestId) || nonEmpty(physical.workspaceId) === undefined
          || typeof native.sessionIdSha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(native.sessionIdSha256)
          || typeof physical.bodySha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(physical.bodySha256)
          || (record.outcome !== 'allowed' && record.outcome !== 'denied')) {
          throw new Error('invalid native attempt binding');
        }
        requestIds.add(physical.requestId);
        const binding = JSON.stringify([physical.requestId, physical.workspaceId, native.sessionIdSha256, physical.bodySha256]);
        const prior = attempts.get(attemptId);
        if (prior !== undefined && prior.binding !== binding) throw new Error('conflicting native attempt identity');
        if (record.outcome === 'allowed') {
          const calls = Array.isArray(native.calls) ? native.calls.map(object) : [];
          const outputs: unknown[] = Array.isArray(native.outputs) ? native.outputs : [];
          if (native.functionHistoryStatus !== 'VISIBLE_ONLY' || !hex(native.sourceScopeSha256)
            || typeof record.occurredAtMs !== 'number' || !Number.isSafeInteger(record.occurredAtMs) || record.occurredAtMs < 0
            || typeof physical.provider !== 'string' || typeof physical.model !== 'string' || !hex(physical.destinationSha256)
            || (native.dataClass !== 'private' && native.dataClass !== 'project_document' && native.dataClass !== 'public')
            || typeof native.bodyBytes !== 'number' || !Number.isSafeInteger(native.bodyBytes) || native.bodyBytes <= 0
            || physical.preparedBodySha256 !== physical.bodySha256
            || !Array.isArray(native.calls) || !Array.isArray(native.outputs)
            || calls.some((call) => !hex(call?.callIdSha256) || !hex(call?.nameSha256))
            || outputs.some((id) => !hex(id))) {
            partialHistory = true;
          } else {
            const safeCalls = calls.map((call) => ({ callIdSha256: call!.callIdSha256 as string, nameSha256: call!.nameSha256 as string }));
            const safeOutputs = outputs as string[];
            if (new Set(safeCalls.map((call) => call.callIdSha256)).size !== safeCalls.length
              || new Set(safeOutputs).size !== safeOutputs.length) throw new Error('ambiguous function history');
            const entry: NativeAdmissionAttemptObservation = {
              requestId: physical.requestId, attemptId, workspaceIdSha256: digest(physical.workspaceId as string),
              sessionIdSha256: native.sessionIdSha256, bodySha256: physical.bodySha256, bodyBytes: native.bodyBytes,
              sourceScopeSha256: native.sourceScopeSha256, dataClass: native.dataClass, occurredAtMs: record.occurredAtMs,
              provider: physical.provider, model: physical.model, destinationSha256: physical.destinationSha256,
              calls: safeCalls, outputs: safeOutputs,
            };
            const previous = visible.get(attemptId);
            if (previous !== undefined && JSON.stringify(previous) !== JSON.stringify(entry)) {
              throw new Error('conflicting allowed native observation');
            }
            visible.set(attemptId, entry);
          }
        }
        attempts.set(attemptId, {
          binding, allowed: prior?.allowed === true || record.outcome === 'allowed',
          denied: prior?.denied === true || record.outcome === 'denied',
        });
      }
    }
  } catch {
    return { status: 'UNKNOWN', reasonCode: 'GATEWAY_AUDIT_INVALID', requestIds: [] };
  }
  if (legacySeen && attempts.size > 0) throw new Error('BLOCKED: mixed legacy projection and native admission journals');
  if (attempts.size === 0) {
    // A genuinely historical journal is not a native-mode marker.
    if (legacySeen && !partialHistory) return undefined;
    return { status: 'UNKNOWN', reasonCode: 'NATIVE_ADMISSION_NOT_OBSERVED', requestIds: [] };
  }
  return {
    status: 'DIAGNOSTIC_ONLY',
    requestIds: [...requestIds].sort(),
    journalSha256: journals.sort(),
    observedAuthorizationAttempts: attempts.size,
    allowedAuthorizationAttempts: [...attempts.values()].filter((item) => item.allowed).length,
    deniedAuthorizationAttempts: [...attempts.values()].filter((item) => item.denied).length,
    visibleHistoryPartial: partialHistory,
    allowedVisibleAttempts: [...visible.values()].sort((a, b) => a.attemptId.localeCompare(b.attemptId)),
    nativeExecutionAttribution: 'UNKNOWN',
    providerDelivery: 'UNKNOWN',
  };
};

const readResponsesProjections = async (
  arm: HarborFourArmName,
  directory: string,
  nativeAdmission: NativeAdmissionAudit | undefined,
  artifactOnlyDiagnostic: boolean,
): Promise<readonly JsonRecord[]> => {
  const path = join(directory, 'agent', 'ace-responses-projection.jsonl');
  if (!existsSync(path)) {
    if (arm === 'native' || nativeAdmission !== undefined || artifactOnlyDiagnostic) return [];
    throw new Error(`BLOCKED: missing native Responses projection evidence at ${path}; do not infer ACE delivery`);
  }
  const lines = (await readFile(path, 'utf8')).split(/\r?\n/u).filter((line) => line.trim().length > 0);
  if (arm === 'native' && lines.length > 0) {
    throw new Error('BLOCKED: native baseline contains ACE projection evidence');
  }
  if (nativeAdmission !== undefined && lines.length > 0) {
    throw new Error('BLOCKED: mixed legacy projection and native admission journals');
  }
  const requests = new Set<string>();
  return lines.map((line, index) => {
    const parsed = object(JSON.parse(line) as unknown);
    const decision = object(parsed?.decision) ?? parsed;
    const kind = decision?.kind;
    const requestId = nonEmpty(parsed?.requestId);
    if (!parsed || parsed.schemaVersion !== 'ace.context.v3'
      || !decision || !['PREPARED', 'BLOCK'].includes(String(kind)) || requestId === undefined) {
      throw new Error(`BLOCKED: malformed native Responses projection evidence ${index + 1}`);
    }
    if (parsed.projectionMode === 'native_policy_only' || decision.reasonCode === 'POLICY_ONLY_PREPARED'
      || parsed.reasonCode === 'POLICY_ONLY_PREPARED') {
      throw new Error('BLOCKED: native policy-only admission requires native execution attribution; legacy projection ledger is not evidence');
    }
    if (requests.has(requestId)) throw new Error('BLOCKED: duplicate native Responses projection request identity');
    requests.add(requestId);
    return parsed;
  });
};

const readTrial = async (
  arm: HarborFourArmName,
  directory: string,
  nativeCbmSerialDiagnostic: boolean,
): Promise<HarborFourArmTrialObservation> => {
  const file = join(directory, 'result.json');
  const record = await readJson(file);
  const taskName = nonEmpty(record.task_name ?? record.trial_name);
  if (taskName === undefined) throw new Error('BLOCKED: missing Harbor trial task name');
  const verifier = object(record.verifier_result);
  const rewards = object(verifier?.rewards);
  const reward = rewards?.reward;
  const exception = object(record.exception_info);
  const failed = record.exception_info !== null && record.exception_info !== undefined;
  const timedOut = record.timed_out === true || exception?.type === 'VerifierTimeoutError';
  const artifactOnly = nativeCbmSerialDiagnostic && reward === undefined
    && record.reward_valid === true && rewards?.artifact_integrity === 1;
  if ((typeof reward !== 'number' || !Number.isFinite(reward)) && !artifactOnly && !failed && !timedOut) {
    throw new Error('BLOCKED: raw verifier reward is missing');
  }
  const agent = object(record.agent_result);
  const began = typeof record.started_at === 'string' ? Date.parse(record.started_at) : NaN;
  const finished = typeof record.finished_at === 'string' ? Date.parse(record.finished_at) : NaN;
  const nativeAdmission = await readNativeAdmissionAudit(directory);
  const projections = await readResponsesProjections(arm, directory, nativeAdmission, artifactOnly);
  return {
    arm,
    trialId: nonEmpty(record.trial_id) ?? basename(directory),
    taskName,
    success: !failed && !timedOut && reward === 1,
    timedOut: timedOut ? true : typeof record.timed_out === 'boolean' ? record.timed_out : null,
    // Gateway projection requests are not model-invoked ACE calls and cannot
    // establish that a provider actually received the rewritten request.
    observedAceCalls: 0,
    successfulAceCalls: 0,
    observedAceToolCalls: 0,
    successfulAceToolCalls: 0,
    gatewayProjectionRequestIds: projections.map((projection) => String(projection.requestId)),
    ...(nativeAdmission === undefined ? {} : { nativeAdmissionRequestIds: nativeAdmission.requestIds }),
    rawInputTokens: integer(agent?.n_input_tokens),
    rawOutputTokens: integer(agent?.n_output_tokens),
    cachedInputTokens: integer(agent?.n_cache_tokens),
    nativeFileReads: null,
    uniqueContextBytes: null,
    newContextBytes: null,
    reusedContextBytes: null,
    duplicateContextAvoided: null,
    latencyMs: Number.isFinite(began) && Number.isFinite(finished) && finished >= began ? finished - began : null,
    successfulRequestIds: [],
    evidenceReceiptIds: [],
    reusedReceiptIds: [],
  };
};

export const readHarborFourArmTrialObservations = async (
  arm: HarborFourArmName,
  aggregatePath: string,
  nativeCbmSerialDiagnostic = false,
): Promise<readonly HarborFourArmTrialObservation[]> =>
  Promise.all((await readHarborFourArmTrialDirectories(aggregatePath)).map((directory) => readTrial(arm, directory, nativeCbmSerialDiagnostic)));


export interface HarborFourArmLedgerArtifacts {
  readonly artifacts: readonly { readonly path: string; readonly sha256: string }[];
  readonly events: readonly HarborFourArmAttemptLedgerEvent[];
}

/**
 * AR10: read the EXISTING rawTracePaths/usageEventPaths/failedRunPaths as
 * versioned, internal, redacted Harbor observation events. Retain UNKNOWN
 * when none are present; never promote a file hash into a provider attempt.
 */
export const readHarborFourArmLedgerArtifacts = async (
  workspaceRoot: string,
  paths: readonly string[],
  expectedKind: HarborFourArmLedgerKind,
): Promise<HarborFourArmLedgerArtifacts> => {
  const root = await realpath(workspaceRoot);
  const artifacts: { path: string; sha256: string }[] = [];
  const events: HarborFourArmAttemptLedgerEvent[] = [];
  const seen = new Set<string>();
  for (const path of paths) {
    if (path.trim().length === 0 || isAbsolute(path)) {
      throw new Error('BLOCKED: Harbor evidence artifact path must be workspace-relative');
    }
    const pathname = resolve(root, path);
    const inside = (candidate: string): boolean => {
      const child = relative(root, candidate);
      return child.length > 0 && child !== '..' && !child.startsWith('..' + sep) && !isAbsolute(child);
    };
    if (!inside(pathname)) {
      throw new Error('BLOCKED: Harbor evidence artifact escapes the frozen workspace');
    }
    if (seen.has(pathname)) throw new Error('BLOCKED: duplicate Harbor event artifact path');
    seen.add(pathname);
    // Do not check one pathname and read it again after an attacker can swap
    // it. Open with NOFOLLOW, then verify and read the same OS file handle.
    // The current Harbor/Qdrant evidence runtime is Linux; refuse a platform
    // without an authoritative /proc/self/fd target rather than weakening it.
    if (process.platform !== 'linux') {
      throw new Error('BLOCKED: Harbor file-descriptor evidence verification requires Linux');
    }
    const handle = await open(pathname, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
    let bytes: Buffer;
    try {
      const openedPath = await realpath('/proc/self/fd/' + handle.fd);
      if (!inside(openedPath)) {
        throw new Error('BLOCKED: Harbor evidence artifact escapes the frozen workspace');
      }
      const info = await handle.stat();
      if (!info.isFile() || info.size > 8 * 1024 * 1024) {
        throw new Error('BLOCKED: Harbor evidence artifact must be a bounded regular file');
      }
      bytes = await handle.readFile();
      if (bytes.length === 0 || bytes.length > 8 * 1024 * 1024) {
        throw new Error('BLOCKED: Harbor evidence artifact is empty or oversized');
      }
    } finally {
      await handle.close();
    }
    const content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const lines = content.split(/\r?\n/u).filter((line) => line.trim().length > 0);
    if (lines.length === 0) throw new Error('BLOCKED: Harbor evidence artifact has no events');
    for (const [index, line] of lines.entries()) {
      let parsed: unknown;
      try { parsed = JSON.parse(line) as unknown; } catch {
        throw new Error('BLOCKED: malformed Harbor event JSONL line ' + (index + 1));
      }
      const result = parseHarborFourArmAttemptLedgerEvent(parsed, expectedKind);
      if (result._tag === 'Err') {
        throw new Error('BLOCKED: invalid Harbor ' + expectedKind + ' event ' + (index + 1)
          + ': ' + result.error.path + ': ' + result.error.message);
      }
      events.push(result.value);
    }
    artifacts.push({ path, sha256: createHash('sha256').update(bytes).digest('hex') });
  }
  return { artifacts, events };
};
