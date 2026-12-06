import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { constants, existsSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import {
  ociImageDigestPattern,
  feedbackNativeCbmVersion,
  validateMatchingFeedbackHarborJobs,
  validateFeedbackNativeCbmTreatmentPair,
  type FeedbackHarborJobIdentity,
  type FeedbackHarborPairIdentity,
} from '../src/domain/feedback-harbor-config.js';
import {
  classifyFeedbackVerifierHttpStatus,
  inspectFeedbackVerifierModelsResponse,
  hermesCodexAuthenticationRoute,
  inspectFeedbackVerifierConfiguration,
  verifierDeclarationMatches,
  isApprovedVerifierTransport,
  inspectHermesBifrostEndpoint,
  inspectHermesAuthJson,
  validateFeedbackImageOverride,
  validateFeedbackPreflightBinding,
  feedbackPreflightBlockedChecks,
  feedbackPreflightRequiredChecks,
  type FeedbackPreflightScope,
  type FeedbackPreflightCheckStatus,
} from '../src/domain/feedback-preflight.js';
import {
  validateFeedbackExperimentManifest,
  validateFeedbackTaskManifest,
  type FeedbackExperimentManifest,
  type FeedbackTaskManifest,
} from '../src/domain/feedback-loop-experiment.js';
import { verifyCompiledRuntimeProvenance } from '../src/application/runtime-provenance.js';
import { readTaskTomlNoFollow } from './feedback-task-source.js';

type CheckStatus = FeedbackPreflightCheckStatus;

interface PreflightCheck {
  readonly status: CheckStatus;
  readonly reason: string;
  readonly identity?: string;
}

interface PreflightManifest {
  readonly schemaVersion: 3;
  readonly scope: FeedbackPreflightScope;
  readonly status: 'READY' | 'BLOCKED';
  readonly generatedAt: string;
  readonly sourceCommit: string;
  readonly runtimeRoot: string;
  readonly authenticationRoute: typeof hermesCodexAuthenticationRoute;
  readonly requiredChecks: readonly string[];
  readonly checks: Readonly<Record<string, PreflightCheck>>;
  readonly runtime?: {
    readonly agent: 'hermes';
    readonly agentVersion: string;
    readonly model: string;
    readonly reasoningEffort: FeedbackHarborJobIdentity['reasoningEffort'];
    readonly bifrostEndpointSha256?: string;
    readonly harborVersion: string;
    readonly imageDigest?: string;
    readonly taskImages?: readonly { readonly reference: string; readonly digest: string }[];
    readonly nativeCbm?: FeedbackHarborPairIdentity['nativeCbm'];
    readonly taskRuntime?: FeedbackHarborPairIdentity['taskRuntime'];
    readonly mode: 'cold';
    readonly nConcurrentTrials: 1;
    readonly nAttempts: 1;
    readonly authenticationRoute: typeof hermesCodexAuthenticationRoute;
  };
}

const sha256 = (value: string | Uint8Array): string => {
  const hash = createHash('sha256');
  if (typeof value === 'string') hash.update(value, 'utf8');
  else hash.update(value);
  return hash.digest('hex');
};

const command = (name: string, args: readonly string[], environment?: Readonly<Record<string, string>>): PreflightCheck => {
  const result = spawnSync(name, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    ...(environment === undefined ? {} : { env: { ...process.env, ...environment } }),
  });
  if (result.error !== undefined) return { status: 'not_ready', reason: `${name} unavailable` };
  if (result.status !== 0) return { status: 'not_ready', reason: `${name} exited ${String(result.status)}` };
  const identity = result.stdout.trim().split(/\r?\n/u)[0]?.trim();
  return {
    status: identity === undefined || identity.length === 0 ? 'unknown' : 'ready',
    reason: identity === undefined || identity.length === 0 ? `${name} returned no identity` : 'provider executable responded',
    ...(identity === undefined || identity.length === 0 ? {} : { identity: identity.slice(0, 200) }),
  };
};

const verifierEnvSection = (taskToml: string): string =>
  taskToml.match(/\[verifier\.env\]([\s\S]*?)(?=\n\[|$)/u)?.[1] ?? '';

const verifierTomlValue = (section: string, name: string): string | undefined => {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  return new RegExp(`^\\s*${escaped}\\s*=\\s*"([^"]*)"\\s*$`, 'mu').exec(section)?.[1];
};

// Use the validated pair identity, not a second read of mutable or malformed
// job JSON. No task verifier probe is admitted before the frozen inputs pass.
const taskVerifier = async (
  taskPaths: readonly string[],
  taskManifest: FeedbackTaskManifest | undefined,
  taskSourceRoot: string | undefined,
): Promise<PreflightCheck> => {
  if (taskPaths.length === 0) return { status: 'not_ready', reason: 'task verifier probe requires generated task paths' };
  let verifierTaskPaths = taskPaths;
  if (taskSourceRoot !== undefined) {
    if (taskManifest === undefined || taskManifest.tasks.length !== taskPaths.length) {
      return { status: 'not_ready', reason: 'task source root must map each Harbor job task to one frozen task identity' };
    }
    let root: string;
    try {
      root = realpathSync(taskSourceRoot);
    } catch {
      return { status: 'not_ready', reason: 'task verifier source root is unavailable' };
    }
    const resolvedPaths: string[] = [];
    for (const task of taskManifest.tasks) {
      if (task.taskPath === undefined) {
        return { status: 'not_ready', reason: 'frozen task identity is missing a source-relative task path' };
      }
      try {
        const path = realpathSync(resolve(root, task.taskPath));
        const relativePath = relative(root, path);
        if (relativePath.length === 0 || relativePath === '..' || relativePath.startsWith('..' + sep) || isAbsolute(relativePath)) {
          return { status: 'not_ready', reason: 'frozen task source path escapes the configured task root' };
        }
        resolvedPaths.push(path);
      } catch {
        return { status: 'not_ready', reason: 'frozen task source path is unavailable' };
      }
    }
    verifierTaskPaths = resolvedPaths;
  }
  const identities: string[] = [];
  for (const taskPath of verifierTaskPaths) {
    let taskToml: string;
    try {
      taskToml = await readTaskTomlNoFollow(resolve(taskPath, 'task.toml'));
    } catch (error) {
      const isSymlink = typeof error === 'object' && error !== null && 'code' in error && error.code === 'ELOOP';
      return isSymlink
        ? { status: 'not_ready', reason: 'task verifier requires a regular task.toml file, not a symlink' }
        : { status: 'not_ready', reason: 'task verifier probe could not read task.toml' };
    }
    const section = verifierEnvSection(taskToml);
    const declaredVerifierKeys = ['EVAL_API_KEY', 'EVAL_BASE_URL', 'EVAL_MODEL']
      .map((name) => verifierTomlValue(section, name))
      .filter((value): value is string => value !== undefined);
    if (declaredVerifierKeys.length === 0) {
      identities.push('local-task-verifier');
      continue;
    }
    // The operator must approve the verifier endpoint and credential together.
    // Task-supplied literals/templates cannot choose a different secret or URL.
    const apiKey = process.env.EVAL_API_KEY ?? process.env.OPENAI_API_KEY;
    const baseUrl = process.env.EVAL_BASE_URL ?? process.env.OPENAI_API_BASE;
    const model = process.env.EVAL_MODEL;
    if (apiKey === undefined || baseUrl === undefined || model === undefined
      || !isApprovedVerifierTransport(baseUrl)
      || !verifierDeclarationMatches(verifierTomlValue(section, 'EVAL_API_KEY'), apiKey, ['EVAL_API_KEY', 'OPENAI_API_KEY'], process.env)
      || !verifierDeclarationMatches(verifierTomlValue(section, 'EVAL_BASE_URL'), baseUrl, ['EVAL_BASE_URL', 'OPENAI_API_BASE'], process.env)
      || !verifierDeclarationMatches(verifierTomlValue(section, 'EVAL_MODEL'), model, ['EVAL_MODEL'], process.env)) {
      return { status: 'not_ready', reason: 'task verifier declaration does not match operator-approved endpoint, credential and model' };
    }
    const configuration = inspectFeedbackVerifierConfiguration({ apiKey, baseUrl, model });
    if (configuration.status !== 'ready' || configuration.identity === undefined) {
      return { status: 'not_ready', reason: configuration.reason };
    }
    try {
      const response = await fetch(`${baseUrl.trim().replace(/\/+$/u, '')}/models`, {
        headers: { Authorization: `Bearer ${apiKey.trim()}` },
        redirect: 'error',
        signal: AbortSignal.timeout(5_000),
      });
      const readiness = classifyFeedbackVerifierHttpStatus(response.status, configuration.identity);
      if (readiness.status !== 'ready') return { status: 'not_ready', reason: readiness.reason, identity: readiness.identity };
      const models = inspectFeedbackVerifierModelsResponse(await response.json() as unknown, model.trim(), configuration.identity);
      if (models.status !== 'ready') return { status: 'not_ready', reason: models.reason, identity: models.identity };
      identities.push(configuration.identity);
    } catch {
      return { status: 'not_ready', reason: 'task verifier endpoint is unavailable', identity: configuration.identity };
    }
  }
  return {
    status: 'ready',
    reason: 'task verifier accepted an authenticated readiness probe for every frozen task',
    identity: [...new Set(identities)].sort().join(','),
  };
};

const hermesCodexAuth = async (): Promise<PreflightCheck> => {
  const configured = process.env.HERMES_AUTH_JSON_PATH?.trim();
  const hermesHome = process.env.HERMES_HOME?.trim();
  const authPath = configured && configured.length > 0
    ? resolve(configured)
    : resolve(hermesHome && hermesHome.length > 0 ? hermesHome : resolve(process.env.HOME ?? '/', '.hermes'), 'auth.json');
  if (!existsSync(authPath)) return { status: 'not_ready', reason: 'Hermes auth file is unavailable' };
  try {
    return inspectHermesAuthJson(authPath, await readFile(authPath, 'utf8'));
  } catch {
    return { status: 'not_ready', reason: 'Hermes auth file could not be read' };
  }
};

const sourceCheckout = (): { readonly check: PreflightCheck; readonly commit: string } => {
  try {
    const runtimeRoot = resolve('.');
    const actualRoot = resolve(execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim());
    const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const dirty = execFileSync('git', ['status', '--porcelain=v1', '--untracked-files=all'], { encoding: 'utf8' }).trim();
    if (realpathSync(actualRoot) !== realpathSync(runtimeRoot)) {
      return { check: { status: 'not_ready', reason: 'preflight must run from the ACE Git checkout root' }, commit };
    }
    if (!/^[a-f0-9]{40,64}$/iu.test(commit)) {
      return { check: { status: 'not_ready', reason: 'ACE Git commit identity is invalid' }, commit: 'unknown' };
    }
    if (dirty.length > 0) {
      return { check: { status: 'not_ready', reason: 'ACE checkout is dirty; exact-current preflight requires frozen source bytes' }, commit };
    }
    return { check: { status: 'ready', reason: 'ACE checkout is clean at an exact Git commit', identity: commit }, commit };
  } catch {
    return { check: { status: 'not_ready', reason: 'ACE Git checkout identity could not be verified' }, commit: 'unknown' };
  }
};

const compiledRuntime = async (): Promise<PreflightCheck> => {
  const runtimeRoot = resolve('.');
  const executable = resolve(runtimeRoot, 'dist/bin/ace-runtime.js');
  if (!existsSync(executable)) return { status: 'not_ready', reason: 'compiled ACE runtime is missing' };
  const verified = await verifyCompiledRuntimeProvenance(runtimeRoot, executable);
  return verified._tag === 'Err'
    ? { status: 'not_ready', reason: verified.error.message }
    : {
      status: 'ready',
      reason: 'compiled ACE runtime provenance matches the current source checkout',
      identity: `${verified.value.sourceCommit}:${verified.value.executableSha256}`,
    };
};

const harborJobIdentity = async (
  nativeJobPath: string | undefined,
  cbmJobPath: string | undefined,
): Promise<{ readonly check: PreflightCheck; readonly identity?: FeedbackHarborPairIdentity }> => {
  if (nativeJobPath === undefined || cbmJobPath === undefined) {
    return { check: { status: 'not_ready', reason: 'baseline and native CBM Harbor job paths are required' } };
  }
  try {
    const [nativeBytes, cbmBytes] = await Promise.all([readFile(nativeJobPath), readFile(cbmJobPath)]);
    const baselineJob = JSON.parse(nativeBytes.toString('utf8')) as unknown;
    const cbmJob = JSON.parse(cbmBytes.toString('utf8')) as unknown;
    const checked = validateMatchingFeedbackHarborJobs(baselineJob, cbmJob);
    if (checked._tag === 'Err') return { check: { status: 'not_ready', reason: checked.error.message } };
    return {
      check: { status: 'ready', reason: 'serial Hermes jobs pin a matched baseline and the upstream-native CBM treatment on the same Bifröst route', identity: checked.value.model },
      identity: checked.value,
    };
  } catch (error) {
    return { check: { status: 'not_ready', reason: error instanceof Error ? error.message : 'Harbor job identity could not be read' } };
  }
};

const harborTreatmentDeclaration = async (
  nativeJobPath: string | undefined,
  cbmJobPath: string | undefined,
  treatmentManifestPath: string | undefined,
): Promise<PreflightCheck> => {
  if (treatmentManifestPath === undefined) return { status: 'not_required', reason: 'optional treatment declarations were not supplied' };
  if (nativeJobPath === undefined || cbmJobPath === undefined) return { status: 'not_ready', reason: 'matched job paths are required for treatment declarations' };
  try {
    const [baseline, treatment, manifest] = await Promise.all(
      [nativeJobPath, cbmJobPath, treatmentManifestPath].map(async (path) => JSON.parse(await readFile(path, 'utf8')) as unknown),
    );
    if (typeof manifest !== 'object' || manifest === null || Array.isArray(manifest) || !('schemaVersion' in manifest) || manifest.schemaVersion !== 1) {
      return { status: 'not_ready', reason: 'native-CBM treatment declaration manifest has an unsupported schema' };
    }
    const root = manifest as Readonly<Record<string, unknown>>;
    const checked = validateFeedbackNativeCbmTreatmentPair(baseline, treatment, root.baseline, root.originalNativeCbm);
    return checked._tag === 'Err'
      ? { status: 'not_ready', reason: checked.error.message }
      : { status: 'ready', reason: 'optional treatment declarations matched; actual activation remains unverified' };
  } catch {
    return { status: 'not_ready', reason: 'native-CBM treatment declaration manifest is unreadable' };
  }
};

const cbmDatasetBinding = (
  identity: FeedbackHarborPairIdentity | undefined,
  taskManifest: FeedbackTaskManifest | undefined,
): PreflightCheck => {
  const cbm = identity?.nativeCbm;
  if (cbm?.enabled !== true || taskManifest === undefined || taskManifest.tasks.length === 0) {
    return { status: 'not_ready', reason: 'native CBM treatment requires a frozen source revision for every task' };
  }
  const revisions = new Set(taskManifest.tasks.map((task) => task.sourceRevision));
  if (revisions.size !== 1 || !revisions.has(cbm.sourceCommit)) {
    return { status: 'not_ready', reason: 'native CBM workspace SHA must match every frozen task source revision' };
  }
  return {
    status: 'ready',
    reason: 'native CBM workspace source commit matches the frozen task manifest',
    identity: cbm.sourceCommit,
  };
};

const harborRunnerCbmRuntime = async (
  runtimeManifestPath: string | undefined,
  identity: FeedbackHarborPairIdentity | undefined,
  experiment: FeedbackExperimentManifest | undefined,
  currentSourceCommit: string,
): Promise<PreflightCheck> => {
  const cbm = identity?.nativeCbm;
  if (runtimeManifestPath === undefined || cbm?.enabled !== true) {
    return { status: 'not_ready', reason: 'pinned Harbor Runner image with the upstream CBM binary and adapter is required' };
  }
  try {
    const [manifestBytes, inputsBytes, adapterBytes, activationBytes, bootstrapBytes] = await Promise.all([
      readFile(runtimeManifestPath),
      readFile(resolve('infra/k8s/harbor-sandbox/runner-image-inputs.json')),
      readFile(resolve('scripts/harbor_hermes_codex_oauth.py')),
      readFile(resolve('scripts/activate_harbor_native_cbm.py')),
      readFile(resolve('integrations/hermes/ace-workspace-routing/native_bootstrap.py')),
    ]);
    const value = JSON.parse(manifestBytes.toString('utf8')) as Record<string, unknown>;
    const inputs = JSON.parse(inputsBytes.toString('utf8')) as Record<string, unknown>;
    const validSha256 = (field: unknown): field is string =>
      typeof field === 'string' && /^[a-f0-9]{64}$/u.test(field);
    const validOciDigest = (field: unknown): field is string =>
      typeof field === 'string' && /^sha256:[a-f0-9]{64}$/u.test(field);
    const adapterSha256 = sha256(adapterBytes);
    if (value.schemaVersion !== 1
      || value.aceSourceCommit !== currentSourceCommit
      || value.codebaseMemoryVersion !== feedbackNativeCbmVersion
      || value.nativeBinarySha256 !== cbm.binarySha256
      || value.agentAdapterSha256 !== adapterSha256
      || value.activationHelperSha256 !== sha256(activationBytes)
      || value.nativeBootstrapSha256 !== sha256(bootstrapBytes)
      || (experiment !== undefined && value.agentAdapterSha256 !== experiment.agentAdapterSha256)
      || value.harborRevision !== inputs.harborRevision
      || typeof value.harborRevision !== 'string' || !/^[a-f0-9]{40}$/u.test(value.harborRevision)
      || !validOciDigest(value.manifestDigest)
      || !validSha256(value.activationHelperSha256)
      || !validSha256(value.nativeBootstrapSha256)) {
      return { status: 'not_ready', reason: 'Harbor Runner manifest does not match the pinned ACE, Hermes adapter and CBM binary' };
    }
    return {
      status: 'ready',
      reason: 'Harbor Runner manifest binds the pinned upstream CBM binary and Hermes adapter to the current ACE source',
      identity: `${String(value.manifestDigest)}:${String(value.nativeBinarySha256)}:${String(value.agentAdapterSha256)}`,
    };
  } catch {
    return { status: 'not_ready', reason: 'pinned Harbor Runner manifest is unavailable or malformed' };
  }
};

const hermesBifrostEndpoint = (
  scope: FeedbackPreflightScope,
  expectedSha256: string | undefined,
): PreflightCheck => {
  const endpoint = process.env.ACE_AGENT_GATEWAY_BASE_URL?.trim();
  const normalized = endpoint?.replace(/\/+$/u, '');
  const endpointSha256 = normalized === undefined || normalized.length === 0 ? undefined : sha256(normalized);
  const providerOverride = process.env.HERMES_CODEX_BASE_URL;
  if (providerOverride !== undefined) {
    return { status: 'not_ready', reason: 'Remove the legacy Hermes provider URL override; configure the agent-neutral Gateway endpoint' };
  }
  const allowedHosts = (process.env.ACE_AGENT_GATEWAY_ALLOWED_HOSTS ?? '')
    .split(',').map((host) => host.trim()).filter((host) => host.length > 0);
  const pin = scope === 'local-agent-loop'
    ? process.env.ACE_AGENT_GATEWAY_BASE_URL_SHA256?.trim() || endpointSha256
    : expectedSha256;
  const readiness = inspectHermesBifrostEndpoint({
    endpoint, endpointSha256, expectedSha256: pin, allowedHosts,
  });
  return readiness.status === 'ready'
    ? { status: 'ready', reason: readiness.reason, identity: readiness.identity }
    : { status: 'not_ready', reason: readiness.reason };
};

const k3sGateway = (): PreflightCheck => {
  const kubeconfig = process.env.ACE_LOCAL_KUBECONFIG?.trim()
    || process.env.KUBECONFIG?.trim()
    || resolve(process.env.HOME ?? '/', '.config/ace/local-kubeconfig');
  if (!existsSync(kubeconfig)) return { status: 'not_ready', reason: 'ACE local k3s kubeconfig is unavailable' };
  const result = spawnSync('kubectl', [
    '--kubeconfig', kubeconfig, '--namespace', 'ace-local', 'get', 'pod', 'bifrost-0', '--output', 'json',
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 10_000 });
  if (result.error !== undefined || result.status !== 0) {
    return { status: 'not_ready', reason: 'ACE Bifröst pod readiness could not be read from local k3s' };
  }
  try {
    const pod = JSON.parse(result.stdout) as {
      readonly metadata?: { readonly name?: unknown };
      readonly status?: {
        readonly phase?: unknown;
        readonly containerStatuses?: readonly { readonly name?: unknown; readonly ready?: unknown }[];
      };
    };
    const statuses = pod.status?.containerStatuses ?? [];
    const ready = (name: string): boolean => statuses.some((status) => status.name === name && status.ready === true);
    if (pod.status?.phase !== 'Running' || !ready('bifrost') || !ready('ace-context')) {
      return { status: 'not_ready', reason: 'ACE Bifröst and context projection containers are not both Ready in k3s' };
    }
    return { status: 'ready', reason: 'Bifröst and ACE context projection containers are Ready in local k3s', identity: 'ace-local/bifrost-0' };
  } catch {
    return { status: 'not_ready', reason: 'ACE Bifröst pod readiness response from k3s is malformed' };
  }
};

const bifrostHealth = async (
  scope: FeedbackPreflightScope,
  endpointStatus: PreflightCheck,
): Promise<PreflightCheck> => {
  if (scope !== 'local-agent-loop') {
    return { status: 'not_required', reason: 'paired Harbor tasks use the in-cluster endpoint and k3s pod readiness' };
  }
  if (endpointStatus.status !== 'ready') {
    return { status: 'not_required', reason: 'health probe skipped because the configured route did not pass Bifröst validation' };
  }
  try {
    const endpoint = new URL(process.env.ACE_AGENT_GATEWAY_BASE_URL ?? '');
    if (!['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname.toLowerCase())) {
      return { status: 'not_ready', reason: 'local agent-loop preflight requires a loopback Bifröst endpoint; start make local-forward' };
    }
    endpoint.pathname = '/health';
    endpoint.search = '';
    endpoint.hash = '';
    const response = await fetch(endpoint, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(5_000) });
    if (!response.ok) return { status: 'not_ready', reason: 'local Bifröst /health did not return a successful response' };
    return { status: 'ready', reason: 'local Bifröst /health responded successfully', identity: endpoint.origin };
  } catch {
    return { status: 'not_ready', reason: 'local Bifröst /health is unavailable; start make local-forward' };
  }
};

const harborImageDigest = (
  experiment: FeedbackExperimentManifest | undefined,
  requestedDigest: string | undefined,
): PreflightCheck => {
  if (experiment === undefined) return { status: 'not_ready', reason: 'paired Harbor image identity requires a frozen experiment manifest' };
  const failures = validateFeedbackImageOverride(requestedDigest, experiment.imageDigest, experiment.taskImages);
  if (failures.length > 0) return { status: 'not_ready', reason: `paired Harbor image identity mismatch: ${failures.join(', ')}` };
  if (experiment.taskImages.length > 0) {
    const valid = experiment.taskImages.every((image) => image.reference.trim().length > 0 && ociImageDigestPattern.test(image.digest));
    if (!valid) return { status: 'not_ready', reason: 'every frozen Harbor task image must have a reference and immutable OCI digest' };
    return {
      status: 'ready',
      reason: 'frozen Harbor task images carry immutable OCI digest references; resolution evidence is captured during k3s task execution',
      identity: experiment.taskImages.map((image) => `${image.reference}@${image.digest}`).join(','),
    };
  }
  if (experiment.imageDigest !== undefined && ociImageDigestPattern.test(experiment.imageDigest)) {
    return { status: 'ready', reason: 'frozen Harbor runner image has an immutable OCI digest', identity: experiment.imageDigest };
  }
  return { status: 'not_ready', reason: 'paired Harbor experiment has no immutable OCI image digest' };
};

const harborDatasetPinned = (
  taskManifest: FeedbackTaskManifest | undefined,
  taskManifestSha256: string | undefined,
  taskManifestCheck: PreflightCheck,
  experiment: FeedbackExperimentManifest | undefined,
): PreflightCheck => {
  if (taskManifest === undefined || taskManifestSha256 === undefined) return taskManifestCheck;
  if (experiment === undefined || experiment.taskManifestSha256 !== taskManifestSha256) {
    return { status: 'not_ready', reason: 'paired Harbor experiment does not pin the exact task and dataset manifest bytes' };
  }
  return {
    status: 'ready',
    reason: 'dataset identity and raw source digest are frozen by the task manifest and experiment hash',
    identity: `${taskManifest.dataset.id}@${taskManifest.dataset.revision}:${taskManifest.dataset.rawSha256}`,
  };
};

const parseArgs = (): {
  readonly scope: FeedbackPreflightScope;
  readonly outputDirectory: string;
  readonly taskManifestPath?: string;
  readonly taskSourceRootPath?: string;
  readonly nativeJobPath?: string;
  readonly cbmJobPath?: string;
  readonly treatmentManifestPath?: string;
  readonly harborRunnerManifestPath?: string;
  readonly imageDigest?: string;
  readonly experimentManifestPath?: string;
} => {
  type ArgumentHandler =
    | { readonly kind: 'flag'; readonly apply: () => void }
    | { readonly kind: 'value'; readonly apply: (value: string) => void };
  const usage = 'Usage: tsx scripts/feedback-loop-preflight.ts [--paired-harbor] [--output dir] [--task-manifest path] [--task-source-root path] [--native-job path] [--cbm-job path] [--cbm-treatment-manifest path] [--harbor-runner-manifest path] [--image-digest sha256:<64hex>] [--experiment-manifest path]';
  let scope: FeedbackPreflightScope = 'local-agent-loop';
  let outputDirectory = process.env.ACE_FEEDBACK_OUTPUT?.trim() || 'artifacts/feedback/preflight';
  let taskManifestPath: string | undefined;
  let taskSourceRootPath: string | undefined;
  let nativeJobPath: string | undefined;
  let cbmJobPath: string | undefined;
  let treatmentManifestPath: string | undefined;
  let harborRunnerManifestPath: string | undefined;
  let imageDigest: string | undefined;
  let experimentManifestPath: string | undefined;
  const handlers: Readonly<Record<string, ArgumentHandler>> = {
    '--paired-harbor': { kind: 'flag', apply: () => { scope = 'paired-harbor-benchmark'; } },
    '--output': { kind: 'value', apply: (value) => { outputDirectory = value; } },
    '--task-manifest': { kind: 'value', apply: (value) => { taskManifestPath = resolve(value); } },
    '--task-source-root': { kind: 'value', apply: (value) => { taskSourceRootPath = resolve(value); } },
    '--native-job': { kind: 'value', apply: (value) => { nativeJobPath = resolve(value); } },
    '--cbm-job': { kind: 'value', apply: (value) => { cbmJobPath = resolve(value); } },
    '--cbm-treatment-manifest': { kind: 'value', apply: (value) => { treatmentManifestPath = resolve(value); } },
    '--harbor-runner-manifest': { kind: 'value', apply: (value) => { harborRunnerManifestPath = resolve(value); } },
    '--image-digest': { kind: 'value', apply: (value) => { imageDigest = value.trim(); } },
    '--experiment-manifest': { kind: 'value', apply: (value) => { experimentManifestPath = resolve(value); } },
  };
  const args = process.argv.slice(2);
  while (args.length > 0) {
    const option = args.shift() ?? '';
    const handler = handlers[option];
    if (handler === undefined) throw new Error(usage);
    if (handler.kind === 'flag') {
      handler.apply();
      continue;
    }
    const value = args.shift();
    if (value === undefined || value.startsWith('--')) throw new Error(usage);
    handler.apply(value);
  }
  if (scope === 'local-agent-loop'
    && [taskManifestPath, taskSourceRootPath, nativeJobPath, cbmJobPath, treatmentManifestPath, harborRunnerManifestPath, imageDigest, experimentManifestPath]
      .some((value) => value !== undefined)) {
    throw new Error('Paired Harbor inputs require --paired-harbor (npm run preflight:paired-harbor).');
  }
  return {
    scope,
    outputDirectory: resolve(outputDirectory),
    ...(taskManifestPath === undefined ? {} : { taskManifestPath }),
    ...(taskSourceRootPath === undefined ? {} : { taskSourceRootPath }),
    ...(nativeJobPath === undefined ? {} : { nativeJobPath }),
    ...(cbmJobPath === undefined ? {} : { cbmJobPath }),
    ...(treatmentManifestPath === undefined ? {} : { treatmentManifestPath }),
    ...(harborRunnerManifestPath === undefined ? {} : { harborRunnerManifestPath }),
    ...(imageDigest === undefined ? {} : { imageDigest }),
    ...(experimentManifestPath === undefined ? {} : { experimentManifestPath }),
  };
};

const main = async (): Promise<void> => {
  const args = parseArgs();
  const paired = args.scope === 'paired-harbor-benchmark';
  const source = sourceCheckout();
  const currentSourceCommit = source.commit;
  const runtimeProvenance = await compiledRuntime();
  const experimentBytes = paired && args.experimentManifestPath !== undefined
    ? await readFile(args.experimentManifestPath).catch(() => undefined) : undefined;
  let experimentManifest: FeedbackExperimentManifest | undefined;
  let experimentCheck: PreflightCheck = { status: 'not_ready', reason: 'paired Harbor benchmark requires an experiment manifest' };
  if (experimentBytes !== undefined) {
    try {
      const checked = validateFeedbackExperimentManifest(JSON.parse(experimentBytes.toString('utf8')) as unknown);
      experimentCheck = checked._tag === 'Err'
        ? { status: 'not_ready', reason: checked.error.message }
        : { status: 'ready', reason: 'paired Harbor experiment manifest is valid', identity: checked.value.runId };
      if (checked._tag === 'Ok') experimentManifest = checked.value;
    } catch {
      experimentCheck = { status: 'not_ready', reason: 'paired Harbor experiment manifest is malformed or unreadable' };
    }
  }
  let taskManifest: FeedbackTaskManifest | undefined;
  let taskManifestSha256: string | undefined;
  let taskManifestCheck: PreflightCheck = { status: 'not_ready', reason: 'paired Harbor benchmark requires a frozen task manifest' };
  if (paired && args.taskManifestPath !== undefined) {
    const bytes = await readFile(args.taskManifestPath).catch(() => undefined);
    if (bytes !== undefined) {
      taskManifestSha256 = sha256(bytes);
      try {
        const checked = validateFeedbackTaskManifest(JSON.parse(bytes.toString('utf8')) as unknown);
        taskManifestCheck = checked._tag === 'Err'
          ? { status: 'not_ready', reason: checked.error.message }
          : { status: 'ready', reason: 'frozen task and dataset manifest is valid', identity: taskManifestSha256 };
        if (checked._tag === 'Ok') taskManifest = checked.value;
      } catch {
        taskManifestCheck = { status: 'not_ready', reason: 'frozen task manifest is malformed or unreadable' };
      }
    }
  }
  const endpoint = hermesBifrostEndpoint(args.scope, experimentManifest?.bifrostEndpointSha256);
  let harborJobPairIdentity: FeedbackHarborPairIdentity | undefined;
  const checks: Record<string, PreflightCheck> = {
    sourceCheckout: source.check,
    runtimeProvenance,
    node: command('node', ['--version']),
    npm: command('npm', ['--version']),
    // Owner-authorized local R&D uses the existing dedicated Hermes OAuth store.
    // Readiness here is not a production credential-boundary certificate.
    hermesCodexAuth: await hermesCodexAuth(),
    bifrostEndpoint: endpoint,
    k3sGateway: k3sGateway(),
    bifrostHealth: await bifrostHealth(args.scope, endpoint),
    providerTokenWindow: {
      status: 'unknown',
      reason: 'provider-native token counter and context window remain UNKNOWN; they do not gate loop startup',
    },
  };
  if (paired) {
    const harborJobs = await harborJobIdentity(args.nativeJobPath, args.cbmJobPath);
    harborJobPairIdentity = harborJobs.identity;
    checks.harborJobs = harborJobs.check;
    checks.harborTreatmentDeclaration = await harborTreatmentDeclaration(args.nativeJobPath, args.cbmJobPath, args.treatmentManifestPath);
    checks.cbmNativeRuntime = await harborRunnerCbmRuntime(
      args.harborRunnerManifestPath, harborJobs.identity, experimentManifest, currentSourceCommit,
    );
    checks.cbmDatasetBinding = cbmDatasetBinding(harborJobs.identity, taskManifest);
    checks.harborDatasetPinned = harborDatasetPinned(taskManifest, taskManifestSha256, taskManifestCheck, experimentManifest);
    checks.harborImageDigest = harborImageDigest(experimentManifest, args.imageDigest);
    checks.experimentManifest = experimentCheck;
    if (experimentManifest === undefined) {
      checks.experimentBinding = { status: 'not_ready', reason: 'paired Harbor identity cannot be bound without a valid experiment manifest' };
    } else if (harborJobs.identity === undefined) {
      checks.experimentBinding = { status: 'not_ready', reason: 'paired Harbor identity cannot be bound until both frozen job manifests are valid' };
    } else {
      const failures = [
        ...validateFeedbackPreflightBinding({
          currentSourceCommit,
          ...(process.env.ACE_HARBOR_RUNTIME_VERSION?.trim()
            ? { actualHarborVersion: process.env.ACE_HARBOR_RUNTIME_VERSION.trim() } : {}),
          expectedAuthenticationRoute: hermesCodexAuthenticationRoute,
          jobAgent: harborJobs.identity.agent,
          jobAgentVersion: harborJobs.identity.agentVersion,
          jobModel: harborJobs.identity.model,
          jobReasoningEffort: harborJobs.identity.reasoningEffort,
          actualBifrostEndpointSha256: endpoint.identity,
          jobBifrostEndpointSha256: harborJobs.identity.bifrostEndpointSha256,
          experiment: experimentManifest,
        }),
        ...validateFeedbackImageOverride(args.imageDigest, experimentManifest.imageDigest, experimentManifest.taskImages),
      ];
      checks.experimentBinding = failures.length === 0
        ? { status: 'ready', reason: 'experiment identity matches source, baseline/CBM jobs, Bifröst endpoint, OCI image pin and OAuth route' }
        : { status: 'not_ready', reason: `experiment identity mismatch: ${[...new Set(failures)].join(', ')}` };
    }
    const verifierPrerequisites = ['hermesCodexAuth', 'harborJobs', 'cbmNativeRuntime', 'cbmDatasetBinding', 'harborDatasetPinned', 'harborImageDigest', 'experimentBinding', 'bifrostEndpoint'];
    checks.taskVerifier = harborJobs.identity !== undefined
      && verifierPrerequisites.every((name) => checks[name]?.status === 'ready')
      ? await taskVerifier(harborJobs.identity.taskPaths, taskManifest, args.taskSourceRootPath)
      : { status: 'not_ready', reason: 'task verifier probe requires validated paired jobs and frozen experiment inputs' };
  }
  const requiredChecks = feedbackPreflightRequiredChecks(args.scope);
  const blocked = feedbackPreflightBlockedChecks(args.scope, checks);
  const manifest: PreflightManifest = {
    schemaVersion: 3,
    scope: args.scope,
    status: blocked.length === 0 ? 'READY' : 'BLOCKED',
    generatedAt: new Date().toISOString(),
    sourceCommit: currentSourceCommit,
    runtimeRoot: resolve('.'),
    authenticationRoute: hermesCodexAuthenticationRoute,
    requiredChecks,
    checks,
    ...(paired && blocked.length === 0 && experimentManifest !== undefined && checks.harborJobs?.status === 'ready'
      ? {
        runtime: {
          agent: 'hermes' as const,
          agentVersion: experimentManifest.agentVersion,
          model: experimentManifest.model,
          reasoningEffort: experimentManifest.reasoningEffort,
          ...(endpoint.identity === undefined ? {} : { bifrostEndpointSha256: endpoint.identity }),
          harborVersion: experimentManifest.harborVersion,
          ...(experimentManifest.imageDigest === undefined ? {} : { imageDigest: experimentManifest.imageDigest }),
          ...(experimentManifest.taskImages.length === 0 ? {} : { taskImages: experimentManifest.taskImages }),
          ...(harborJobPairIdentity?.nativeCbm === undefined ? {} : { nativeCbm: harborJobPairIdentity.nativeCbm }),
          ...(harborJobPairIdentity?.taskRuntime === undefined ? {} : { taskRuntime: harborJobPairIdentity.taskRuntime }),
          mode: 'cold' as const,
          nConcurrentTrials: 1 as const,
          nAttempts: 1 as const,
          authenticationRoute: hermesCodexAuthenticationRoute,
        },
      }
      : {}),
  };
  await mkdir(args.outputDirectory, { recursive: true });
  await writeFile(resolve(args.outputDirectory, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  process.stdout.write(`${JSON.stringify({
    scope: manifest.scope,
    status: manifest.status,
    blocked,
    output: resolve(args.outputDirectory, 'manifest.json'),
    manifestSha256: sha256(`${JSON.stringify(manifest, null, 2)}\n`),
  })}\n`);
  if (blocked.length > 0) process.exitCode = 2;
};

await main();
