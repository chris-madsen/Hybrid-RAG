import { isDeepStrictEqual } from 'node:util';
import { domainError, type DomainError } from './errors.js';
import { err, ok, type Result } from './result.js';

export type FeedbackReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh';

export const feedbackHermesAgentImportPath = 'scripts.harbor_hermes_codex_oauth:HermesCodexOAuth' as const;
export const feedbackHermesVersion = 'v0.22.4' as const;
export const feedbackHermesProviderPrefix = 'openai-codex/' as const;
export const feedbackNativeCbmVersion = '0.13.0' as const;

export interface FeedbackNativeCbmIdentity {
  readonly enabled: boolean;
  readonly version?: typeof feedbackNativeCbmVersion;
  readonly binarySha256?: string;
  readonly projectName?: string;
  readonly workspaceRoot?: string;
  readonly sourceCommit?: string;
  readonly representativeSymbol?: string;
}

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
  readonly nativeCbm?: FeedbackNativeCbmIdentity;
}

export interface FeedbackHarborPairIdentity extends FeedbackHarborJobIdentity {
  readonly baselineNativeCbm: FeedbackNativeCbmIdentity;
  readonly nativeCbm: FeedbackNativeCbmIdentity;
  readonly taskRuntime: {
    readonly type: 'kubernetes';
    readonly namespace: string;
    readonly imageMode: 'prebuilt';
    readonly imageBuilder: 'none';
    readonly imagePullPolicy: 'Never' | 'IfNotPresent';
    readonly composeStrategy: 'pods';
    readonly serviceAccount: string;
    readonly automountServiceAccountToken: false;
  };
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
const invalid = (path: string, message: string): Result<never, DomainError> =>
  err(domainError('INVALID_BENCHMARK', path, message));

export const isFeedbackReasoningEffort = (value: unknown): value is FeedbackReasoningEffort =>
  value === 'low' || value === 'medium' || value === 'high' || value === 'xhigh';

export const ociImageDigestPattern = /^sha256:[a-f0-9]{64}$/u;
const sha256HexPattern = /^[a-f0-9]{64}$/u;
const sha256Hex = (value: unknown): value is string => typeof value === 'string' && sha256HexPattern.test(value);

const validateNativeCbm = (
  kwargs: JsonObject,
  path: string,
): Result<FeedbackNativeCbmIdentity | undefined, DomainError> => {
  const raw = kwargs.cbm_native;
  if (raw === undefined) return ok(undefined);
  const cbm = object(raw);
  if (cbm === undefined || typeof cbm.enabled !== 'boolean') {
    return invalid(path, 'native CBM treatment must declare an enabled boolean');
  }
  if (cbm.enabled === false) {
    return Object.keys(cbm).some((key) => key !== 'enabled')
      ? invalid(path, 'disabled native CBM treatment must not carry an active server, skill or hook identity')
      : ok({ enabled: false });
  }
  const expectedFields = new Set(['enabled', 'version', 'binary_sha256', 'project_name', 'workspace_root', 'source_commit', 'representative_symbol']);
  if (Object.keys(cbm).some((key) => !expectedFields.has(key)) || expectedFields.size !== Object.keys(cbm).length) {
    return invalid(path, 'native CBM treatment must declare only its pinned runtime and workspace identity');
  }
  if (cbm.version !== feedbackNativeCbmVersion) {
    return invalid(path + '.version', 'native CBM version must be pinned to ' + feedbackNativeCbmVersion);
  }
  if (typeof cbm.binary_sha256 !== 'string' || !sha256HexPattern.test(cbm.binary_sha256)) {
    return invalid(path + '.binary_sha256', 'native CBM binary must be bound to a SHA-256 digest');
  }
  if (typeof cbm.project_name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/u.test(cbm.project_name)) {
    return invalid(path + '.project_name', 'native CBM expected session project must be a valid native identifier');
  }
  const workspaceRoot = cbm.workspace_root;
  if (typeof workspaceRoot !== 'string' || !workspaceRoot.startsWith('/')
    || workspaceRoot === '/' || workspaceRoot.endsWith('/') || workspaceRoot.includes('//')
    || workspaceRoot.split('/').some((segment) => segment === '..' || segment === '.')) {
    return invalid(path + '.workspace_root', 'native CBM workspace must be an absolute normalized path');
  }
  if (typeof cbm.source_commit !== 'string' || !/^[a-f0-9]{40,64}$/u.test(cbm.source_commit)) {
    return invalid(path + '.source_commit', 'native CBM task source commit must be pinned');
  }
  if (typeof cbm.representative_symbol !== 'string'
    || !/^[A-Za-z_$][A-Za-z0-9_$]{0,127}$/u.test(cbm.representative_symbol)) {
    return invalid(path + '.representative_symbol', 'native CBM representative symbol must be explicit and exact');
  }
  return ok({
    enabled: true,
    version: feedbackNativeCbmVersion,
    binarySha256: cbm.binary_sha256,
    projectName: cbm.project_name,
    workspaceRoot,
    sourceCommit: cbm.source_commit,
    representativeSymbol: cbm.representative_symbol,
  });
};

const validateKubernetesJobRuntime = (
  value: unknown,
  path: string,
): Result<FeedbackHarborPairIdentity['taskRuntime'], DomainError> => {
  const root = object(value);
  const environment = object(root?.environment);
  const kwargs = object(environment?.kwargs);
  if (environment?.type !== 'kubernetes') {
    return invalid(path + '.type', 'paired CBM jobs must run through Harbor KubernetesEnvironment');
  }
  if (environment.force_build !== false || environment.delete !== true) {
    return invalid(path, 'paired Kubernetes environments must use a pinned prebuilt image and delete each task environment');
  }
  const imagePullPolicy = kwargs?.image_pull_policy;
  if (kwargs?.image_mode !== 'prebuilt' || kwargs.image_builder !== 'none'
    || (imagePullPolicy !== 'Never' && imagePullPolicy !== 'IfNotPresent')
    || kwargs.compose_strategy !== 'pods' || kwargs.automount_service_account_token !== false
    || !nonEmpty(kwargs.namespace) || !nonEmpty(kwargs.service_account)) {
    return invalid(path + '.kwargs',
      'paired Kubernetes runtime requires a pinned prebuilt image, pod composition, explicit namespace and service account, and no task service-account token');
  }
  return ok({
    type: 'kubernetes',
    namespace: kwargs.namespace,
    imageMode: 'prebuilt',
    imageBuilder: 'none',
    imagePullPolicy,
    composeStrategy: 'pods',
    serviceAccount: kwargs.service_account,
    automountServiceAccountToken: false,
  });
};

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
  // Harbor 0.27.0's AgentFactory prefers a known `name` over `import_path`.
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
  const nativeCbm = validateNativeCbm(kwargs ?? {}, path + '.agents[0].kwargs.cbm_native');
  if (nativeCbm._tag === 'Err') return nativeCbm;
  if (Object.keys(agent ?? {}).some((key) => key.endsWith('_servers'))) {
    return invalid(`${path}.agents[0]`, 'model-invoked server registry is not permitted in Gateway-only feedback jobs');
  }
  const contextEngine = validateContextEngine(kwargs ?? {}, `${path}.agents[0].kwargs`);
  if (contextEngine._tag === 'Err') return contextEngine;
  if (root.skip_credential_checks !== true) {
    return invalid(
      path + '.skip_credential_checks',
      'Set skip_credential_checks=true to defer the generic Harbor API-key check to the pinned Hermes subscription adapter.',
    );
  }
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
    ...(nativeCbm.value === undefined ? {} : { nativeCbm: nativeCbm.value }),
  });
};

const declaredExtraInstructions = (job: unknown): readonly string[] | undefined => {
  const value = object(job)?.extra_instructions;
  if (value === undefined) return [];
  return Array.isArray(value) && value.every((part: unknown) => typeof part === 'string')
    ? value as readonly string[]
    : undefined;
};

// Compare the entire JSON execution declaration, not just selected fields.
// The validated CBM option is the treatment; job name and output directory
// are labels. Normalize only the explicitly equivalent absent/default forms.
const commonExecutionDeclaration = (job: unknown): JsonObject | undefined => {
  const root = object(job);
  const agent = Array.isArray(root?.agents) ? object(root.agents[0]) : undefined;
  const kwargs = object(agent?.kwargs);
  if (root === undefined || agent === undefined || kwargs === undefined) return undefined;
  return {
    ...root, job_name: undefined, jobs_dir: undefined,
    extra_instructions: declaredExtraInstructions(job),
    agents: [{ ...agent, name: null, kwargs: {
      ...kwargs, ace_context_enabled: false, cbm_native: undefined,
    } }],
  };
};

export const validateMatchingFeedbackHarborJobs = (
  baselineJob: unknown,
  cbmTreatmentJob: unknown,
): Result<FeedbackHarborPairIdentity, DomainError> => {
  const baseline = validateFeedbackHarborJob(baselineJob, 'baseline_job');
  if (baseline._tag === 'Err') return baseline;
  const cbm = validateFeedbackHarborJob(cbmTreatmentJob, 'cbm_job');
  if (cbm._tag === 'Err') return cbm;
  // Preserve the declaration-only comparator from Agent B in the shared
  // pair contract; a matching runtime digest cannot hide prompt differences.
  const baselineInstructions = declaredExtraInstructions(baselineJob);
  const nativeInstructions = declaredExtraInstructions(cbmTreatmentJob);
  if (baselineInstructions === undefined || nativeInstructions === undefined
    || baselineInstructions.length !== nativeInstructions.length
    || baselineInstructions.some((part, index) => part !== nativeInstructions[index])) {
    return invalid('harbor_jobs.extra_instructions', 'native-CBM treatment declarations must have identical explicit prompt additions');
  }
  const baselineRuntime = validateKubernetesJobRuntime(baselineJob, 'baseline_job.environment');
  if (baselineRuntime._tag === 'Err') return baselineRuntime;
  const cbmRuntime = validateKubernetesJobRuntime(cbmTreatmentJob, 'cbm_job.environment');
  if (cbmRuntime._tag === 'Err') return cbmRuntime;
  if (JSON.stringify(baselineRuntime.value) !== JSON.stringify(cbmRuntime.value)) {
    return invalid('harbor_jobs.environment', 'baseline and CBM treatment must use identical Kubernetes runtime settings');
  }
  const baselineNativeCbm = baseline.value.nativeCbm;
  const nativeCbm = cbm.value.nativeCbm;
  if (baselineNativeCbm?.enabled !== false) {
    return invalid('baseline_job.agents[0].kwargs.cbm_native',
      'baseline must explicitly disable native CBM');
  }
  if (nativeCbm?.enabled !== true) {
    return invalid('cbm_job.agents[0].kwargs.cbm_native',
      'treatment must explicitly enable the pinned upstream native CBM integration');
  }
  if (baseline.value.model !== cbm.value.model
    || baseline.value.agentVersion !== cbm.value.agentVersion
    || baseline.value.reasoningEffort !== cbm.value.reasoningEffort) {
    return invalid('harbor_jobs', 'baseline and CBM treatment must pin the same Hermes/model/reasoning identity');
  }
  if (baseline.value.bifrostEndpointSha256 === undefined
    || baseline.value.bifrostEndpointSha256 !== cbm.value.bifrostEndpointSha256) {
    return invalid('harbor_jobs.bifrostEndpointSha256', 'both Hermes arms must pin the same Bifrost endpoint identity');
  }
  if (JSON.stringify(baseline.value.taskPaths) !== JSON.stringify(cbm.value.taskPaths)) {
    return invalid('harbor_jobs.tasks', 'baseline and CBM treatment must pin the same frozen task paths in the same order');
  }
  if (baseline.value.hasAceContextEngine || cbm.value.hasAceContextEngine) {
    return invalid('harbor_jobs', 'Gateway-only feedback jobs must not enable a direct ACE ContextEngine');
  }
  if (!isDeepStrictEqual(commonExecutionDeclaration(baselineJob), commonExecutionDeclaration(cbmTreatmentJob))) {
    return invalid('harbor_jobs', 'matched jobs must have identical non-CBM execution declarations');
  }
  return ok({
    ...baseline.value,
    baselineNativeCbm,
    nativeCbm,
    taskRuntime: baselineRuntime.value,
    gatewayDelivery: 'bifrost-provider-endpoint',
  });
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
  if (native === null || native.binarySha256 !== jobIdentity.value.nativeCbm.binarySha256) {
    return invalid('native_cbm_treatment.nativeCbm', 'native-CBM declaration must match the job binary pin');
  }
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
