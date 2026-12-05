import { domainError, type DomainError } from './errors.js';
import { err, ok, type Result } from './result.js';

export type FeedbackReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh';

export const feedbackHermesAgentImportPath = 'scripts.harbor_hermes_codex_oauth:HermesCodexOAuth' as const;
export const feedbackHermesVersion = 'v0.22.3' as const;
export const feedbackHermesProviderPrefix = 'openai-codex/' as const;

export interface FeedbackHarborJobIdentity {
  readonly agent: 'hermes';
  readonly agentVersion: typeof feedbackHermesVersion;
  readonly model: string;
  readonly reasoningEffort: FeedbackReasoningEffort;
  readonly bifrostEndpointSha256?: string;
  readonly nConcurrentTrials: 1;
  readonly nAttempts: 1;
  readonly taskPaths: readonly string[];
  readonly hasAceContextEngine: boolean;
}

export interface FeedbackHarborPairIdentity extends FeedbackHarborJobIdentity {
  readonly gatewayDelivery: 'bifrost-provider-endpoint';
}

export type FeedbackNativeCbmTreatmentIdentity =
  | {
    readonly schemaVersion: 1;
    readonly arm: 'baseline';
    /** Digest of matched non-CBM runtime settings; this is a declaration, not runtime proof. */
    readonly sharedRuntimeSha256: string;
    /** Digest of the effective Hermes profile configuration expected for this arm. */
    readonly profileConfigSha256: string;
    readonly nativeCbm: null;
  }
  | {
    readonly schemaVersion: 1;
    readonly arm: 'original-native-cbm';
    /** Digest of matched non-CBM runtime settings; this is a declaration, not runtime proof. */
    readonly sharedRuntimeSha256: string;
    /** Digest of the effective Hermes profile configuration expected for this arm. */
    readonly profileConfigSha256: string;
    readonly nativeCbm: {
      readonly binarySha256: string;
      readonly skillSha256: string;
      readonly hookSha256: string;
      readonly toolIds: readonly string[];
    };
  };

export interface FeedbackNativeCbmTreatmentPairIdentity {
  readonly jobIdentity: FeedbackHarborPairIdentity;
  readonly sharedRuntimeSha256: string;
  readonly baselineProfileConfigSha256: string;
  readonly nativeCbmProfileConfigSha256: string;
  readonly nativeCbmBinarySha256: string;
  readonly nativeCbmSkillSha256: string;
  readonly nativeCbmHookSha256: string;
  readonly nativeCbmToolIds: readonly string[];
  readonly declarationPair: 'validated';
  readonly activationEvidence: 'not-verified';
  readonly executionEligible: false;
}

type JsonObject = Readonly<Record<string, unknown>>;

const object = (value: unknown): JsonObject | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? value as JsonObject : undefined;
const nonEmpty = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const sha256Hex = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
const invalid = (path: string, message: string): Result<never, DomainError> =>
  err(domainError('INVALID_BENCHMARK', path, message));

export const isFeedbackReasoningEffort = (value: unknown): value is FeedbackReasoningEffort =>
  value === 'low' || value === 'medium' || value === 'high' || value === 'xhigh';

export const ociImageDigestPattern = /^sha256:[a-f0-9]{64}$/u;

const validateContextEngine = (kwargs: JsonObject, path: string): Result<boolean, DomainError> => {
  const enabled = kwargs.ace_context_enabled;
  if (enabled === undefined || enabled === false) return ok(false);
  if (typeof enabled !== 'boolean') return invalid(`${path}.ace_context_enabled`, 'ace_context_enabled must be boolean');
  return invalid(`${path}.ace_context_enabled`, 'direct ACE ContextEngine injection is retired; route the agent through the Bifrost provider endpoint');
};

export const validateFeedbackHarborJob = (
  value: unknown,
  path = 'harbor_job',
): Result<FeedbackHarborJobIdentity, DomainError> => {
  const root = object(value);
  if (root === undefined) return invalid(path, 'Harbor job must be an object');
  const agents = root.agents;
  if (!Array.isArray(agents) || agents.length !== 1) return invalid(`${path}.agents`, 'exactly one Hermes agent is required');
  const tasks = root.tasks;
  if (!Array.isArray(tasks) || tasks.length === 0) return invalid(`${path}.tasks`, 'at least one frozen task path is required');
  const taskPaths: string[] = [];
  for (const [index, item] of tasks.entries()) {
    const task = object(item);
    if (!nonEmpty(task?.path)) return invalid(`${path}.tasks[${index}].path`, 'task path must be explicit and non-empty');
    const taskPath = task.path.trim();
    if (taskPaths.includes(taskPath)) return invalid(`${path}.tasks[${index}].path`, 'task paths must be unique');
    taskPaths.push(taskPath);
  }
  const agent = object(agents[0]);
  // Harbor 0.24.0's AgentFactory prefers a known `name` over `import_path`.
  // A job with both name='hermes' and our custom import silently runs its
  // built-in Hermes implementation, whose provider fallback is prohibited.
  if (agent?.name !== undefined && agent.name !== null) {
    return invalid(`${path}.agents[0].name`,
      'omit name: Harbor must select the pinned custom import_path, not its built-in agent');
  }
  const instructions = root.extra_instructions;
  if (Array.isArray(instructions) && instructions.some((part) =>
    typeof part === 'string' && /ace_context|ace_expand|retired-tool-protocol/iu.test(part))) {
    return invalid(`${path}.extra_instructions`, 'model-invoked ACE context instructions are retired');
  }
  const kwargs = object(agent?.kwargs);
  const model = agent?.model_name;
  const effort = kwargs?.reasoning_effort;
  const version = kwargs?.version;
  const bifrostEndpointSha256 = kwargs?.bifrost_endpoint_sha256;
  if (agent?.import_path !== feedbackHermesAgentImportPath || !nonEmpty(model)
    || !model.startsWith(feedbackHermesProviderPrefix) || model.length <= feedbackHermesProviderPrefix.length) {
    return invalid(`${path}.agents[0]`, 'job must use the pinned Hermes Codex-OAuth adapter and an openai-codex model');
  }
  if (version !== feedbackHermesVersion) {
    return invalid(`${path}.agents[0].kwargs.version`, `Hermes version must be pinned to ${feedbackHermesVersion}`);
  }
  if (!isFeedbackReasoningEffort(effort)) return invalid(`${path}.agents[0].kwargs.reasoning_effort`, 'reasoning effort must be low, medium, high or xhigh');
  if (bifrostEndpointSha256 !== undefined
    && (typeof bifrostEndpointSha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(bifrostEndpointSha256))) {
    return invalid(`${path}.agents[0].kwargs.bifrost_endpoint_sha256`, 'Bifröst endpoint identity must be a SHA-256 digest');
  }
  if (Object.keys(agent ?? {}).some((key) => key.endsWith('_servers'))) {
    return invalid(`${path}.agents[0]`, 'model-invoked server registry is not permitted in Gateway-only feedback jobs');
  }
  const contextEngine = validateContextEngine(kwargs ?? {}, `${path}.agents[0].kwargs`);
  if (contextEngine._tag === 'Err') return contextEngine;
  if (root.n_concurrent_trials !== 1) return invalid(`${path}.n_concurrent_trials`, 'feedback jobs must be serial');
  if (root.n_attempts !== 1) return invalid(`${path}.n_attempts`, 'feedback jobs must use one attempt per task');
  return ok({
    agent: 'hermes',
    agentVersion: feedbackHermesVersion,
    model: model.trim(),
    reasoningEffort: effort,
    ...(typeof bifrostEndpointSha256 === 'string' ? { bifrostEndpointSha256 } : {}),
    nConcurrentTrials: 1,
    nAttempts: 1,
    taskPaths,
    hasAceContextEngine: contextEngine.value,
  });
};

export const validateMatchingFeedbackHarborJobs = (
  native: unknown,
  aceGateway: unknown,
): Result<FeedbackHarborPairIdentity, DomainError> => {
  const nativeIdentity = validateFeedbackHarborJob(native, 'native_job');
  if (nativeIdentity._tag === 'Err') return nativeIdentity;
  const aceIdentity = validateFeedbackHarborJob(aceGateway, 'ace_gateway_job');
  if (aceIdentity._tag === 'Err') return aceIdentity;
  if (nativeIdentity.value.model !== aceIdentity.value.model
    || nativeIdentity.value.agentVersion !== aceIdentity.value.agentVersion
    || nativeIdentity.value.reasoningEffort !== aceIdentity.value.reasoningEffort) {
    return invalid('harbor_jobs', 'native and Gateway-routed jobs must pin the same Hermes/model/reasoning identity');
  }
  if (nativeIdentity.value.bifrostEndpointSha256 === undefined
    || nativeIdentity.value.bifrostEndpointSha256 !== aceIdentity.value.bifrostEndpointSha256) {
    return invalid('harbor_jobs.bifrostEndpointSha256', 'both Hermes arms must pin the same Bifröst endpoint identity');
  }
  if (JSON.stringify(nativeIdentity.value.taskPaths) !== JSON.stringify(aceIdentity.value.taskPaths)) {
    return invalid('harbor_jobs.tasks', 'native and Gateway-routed jobs must pin the same frozen task paths in the same order');
  }
  if (nativeIdentity.value.hasAceContextEngine || aceIdentity.value.hasAceContextEngine) {
    return invalid('harbor_jobs', 'Gateway-only feedback jobs must not enable a direct ACE ContextEngine');
  }
  return ok({ ...nativeIdentity.value, gatewayDelivery: 'bifrost-provider-endpoint' });
};

const parseNativeCbmTreatment = (
  value: unknown,
  path: string,
): Result<FeedbackNativeCbmTreatmentIdentity, DomainError> => {
  const root = object(value);
  if (root === undefined || root.schemaVersion !== 1
    || (root.arm !== 'baseline' && root.arm !== 'original-native-cbm')
    || !sha256Hex(root.sharedRuntimeSha256) || !sha256Hex(root.profileConfigSha256)) {
    return invalid(path, 'treatment declaration requires schema version, arm and pinned runtime/profile SHA-256 digests');
  }
  if (root.arm === 'baseline') {
    if (root.nativeCbm !== null) {
      return invalid(`${path}.nativeCbm`, 'baseline must explicitly declare that native CBM is absent');
    }
    return ok(Object.freeze({
      schemaVersion: 1,
      arm: 'baseline',
      sharedRuntimeSha256: root.sharedRuntimeSha256,
      profileConfigSha256: root.profileConfigSha256,
      nativeCbm: null,
    }));
  }

  const nativeCbm = object(root.nativeCbm);
  const toolIds = nativeCbm?.toolIds;
  const toolIdsAreValid = Array.isArray(toolIds) && toolIds.length > 0
    && toolIds.every((toolId: unknown) => nonEmpty(toolId) && toolId.trim() === toolId);
  if (nativeCbm === undefined || !sha256Hex(nativeCbm.binarySha256)
    || !sha256Hex(nativeCbm.skillSha256) || !sha256Hex(nativeCbm.hookSha256)
    || !toolIdsAreValid
    || new Set(toolIds).size !== toolIds.length) {
    return invalid(`${path}.nativeCbm`, 'native treatment requires binary, skill and hook digests plus unique discovered tool IDs');
  }
  const discoveredToolIds = Object.freeze([...(toolIds as string[])]);
  return ok(Object.freeze({
    schemaVersion: 1,
    arm: 'original-native-cbm',
    sharedRuntimeSha256: root.sharedRuntimeSha256,
    profileConfigSha256: root.profileConfigSha256,
    nativeCbm: Object.freeze({
      binarySha256: nativeCbm.binarySha256,
      skillSha256: nativeCbm.skillSha256,
      hookSha256: nativeCbm.hookSha256,
      toolIds: discoveredToolIds,
    }),
  }));
};

// Match the actual declared prompt additions as well as the caller-supplied
// runtime digest. Omission is equivalent to an empty list; order and text
// are significant. Do not retain or print instruction content in errors.
const declaredExtraInstructions = (job: unknown): readonly string[] | undefined => {
  const value = object(job)?.extra_instructions;
  if (value === undefined) return [];
  return Array.isArray(value) && value.every((part: unknown) => typeof part === 'string')
    ? value as readonly string[]
    : undefined;
};

/**
 * Validates only a frozen configuration declaration pair. The digest fields and
 * discovered tool IDs must come from separately retained runtime evidence;
 * this pure contract cannot prove profile activation or authorize a trial.
 */
export const validateFeedbackNativeCbmTreatmentPair = (
  baselineJob: unknown,
  nativeCbmJob: unknown,
  baselineTreatment: unknown,
  nativeCbmTreatment: unknown,
): Result<FeedbackNativeCbmTreatmentPairIdentity, DomainError> => {
  const jobIdentity = validateMatchingFeedbackHarborJobs(baselineJob, nativeCbmJob);
  if (jobIdentity._tag === 'Err') return jobIdentity;
  const baselineInstructions = declaredExtraInstructions(baselineJob);
  const nativeInstructions = declaredExtraInstructions(nativeCbmJob);
  if (baselineInstructions === undefined || nativeInstructions === undefined
    || baselineInstructions.length !== nativeInstructions.length
    || baselineInstructions.some((part, index) => part !== nativeInstructions[index])) {
    return invalid('harbor_jobs.extra_instructions', 'native-CBM treatment declarations must have identical explicit prompt additions');
  }
  const baseline = parseNativeCbmTreatment(baselineTreatment, 'baseline_treatment');
  if (baseline._tag === 'Err') return baseline;
  const nativeCbm = parseNativeCbmTreatment(nativeCbmTreatment, 'native_cbm_treatment');
  if (nativeCbm._tag === 'Err') return nativeCbm;
  if (baseline.value.arm !== 'baseline' || nativeCbm.value.arm !== 'original-native-cbm') {
    return invalid('treatment_pair', 'treatments must be ordered baseline then original native CBM');
  }
  if (baseline.value.sharedRuntimeSha256 !== nativeCbm.value.sharedRuntimeSha256) {
    return invalid('treatment_pair.sharedRuntimeSha256', 'non-CBM runtime identity must match across arms');
  }
  if (baseline.value.profileConfigSha256 === nativeCbm.value.profileConfigSha256) {
    return invalid('treatment_pair.profileConfigSha256', 'baseline and native-CBM profile configurations must be distinct');
  }
  const native = nativeCbm.value.nativeCbm;
  if (native === null) return invalid('native_cbm_treatment.nativeCbm', 'native-CBM treatment must declare its pinned activation components');
  return ok(Object.freeze({
    jobIdentity: jobIdentity.value,
    sharedRuntimeSha256: baseline.value.sharedRuntimeSha256,
    baselineProfileConfigSha256: baseline.value.profileConfigSha256,
    nativeCbmProfileConfigSha256: nativeCbm.value.profileConfigSha256,
    nativeCbmBinarySha256: native.binarySha256,
    nativeCbmSkillSha256: native.skillSha256,
    nativeCbmHookSha256: native.hookSha256,
    nativeCbmToolIds: native.toolIds,
    declarationPair: 'validated',
    activationEvidence: 'not-verified',
    executionEligible: false,
  }));
};
