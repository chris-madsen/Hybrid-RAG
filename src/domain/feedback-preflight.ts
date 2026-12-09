import type { FeedbackReasoningEffort } from './feedback-harbor-config.js';
import { sha256 } from './retrieval-benchmark.js';

export const hermesCodexAuthenticationRoute = 'Hermes openai-codex uses a dedicated host ~/.hermes/auth.json and synchronizes refreshed OAuth state back after each serial Harbor trial; credentials are not retained in benchmark artifacts';

export type FeedbackPreflightScope = 'local-agent-loop' | 'paired-harbor-benchmark';
export type FeedbackPreflightCheckStatus = 'ready' | 'not_ready' | 'unknown' | 'not_required';

/** Local loop readiness must not depend on a paired Harbor dataset or post-run evidence. */
export const feedbackPreflightRequiredChecks = (scope: FeedbackPreflightScope): readonly string[] =>
  scope === 'local-agent-loop'
    ? [
      'sourceCheckout', 'runtimeProvenance', 'node', 'npm', 'hermesCodexAuth',
      'bifrostEndpoint', 'k3sGateway', 'bifrostHealth',
    ]
    : [
      'sourceCheckout', 'runtimeProvenance', 'node', 'npm',
      'hermesCodexAuth', 'bifrostEndpoint', 'k3sGateway', 'harborJobs', 'cbmNativeRuntime', 'cbmDatasetBinding', 'harborDatasetPinned',
      'harborImageDigest', 'experimentBinding', 'taskVerifier',
    ];

export const feedbackPreflightBlockedChecks = (
  scope: FeedbackPreflightScope,
  checks: Readonly<Record<string, { readonly status: FeedbackPreflightCheckStatus }>>,
): readonly string[] => {
  const blocked = feedbackPreflightRequiredChecks(scope).filter((name) =>
    checks[name]?.status !== 'ready');
  // A treatment declaration is optional, but once the operator supplies it,
  // malformed or mismatched arm identities must fail the paired run preflight.
  // An unchecked optional failure must never be downgraded to READY.
  if (scope === 'paired-harbor-benchmark'
    && checks.harborTreatmentDeclaration?.status !== 'not_required'
    && checks.harborTreatmentDeclaration?.status !== 'ready') {
    blocked.push('harborTreatmentDeclaration');
  }
  return blocked;
};

export type FeedbackVerifierReadinessStatus =
  | 'ready'
  | 'missing_configuration'
  | 'invalid_configuration'
  | 'authentication_rejected'
  | 'unavailable';

export interface FeedbackVerifierReadiness {
  readonly status: FeedbackVerifierReadinessStatus;
  readonly reason: string;
  readonly identity?: string;
}

const verifierIdentity = (baseUrl: string, model: string): string =>
  `${baseUrl.replace(/\/$/u, '')}#model=${model}`;

const placeholder = (value: string): boolean =>
  value.includes('${') || value === '***' || value === '[REDACTED]' || value === 'changeme';

export const inspectFeedbackVerifierConfiguration = (input: {
  readonly apiKey?: string;
  readonly baseUrl?: string;
  readonly model?: string;
}): FeedbackVerifierReadiness => {
  const apiKey = input.apiKey?.trim();
  const baseUrl = input.baseUrl?.trim();
  const model = input.model?.trim();
  if (apiKey === undefined || apiKey.length === 0 || baseUrl === undefined || baseUrl.length === 0
    || model === undefined || model.length === 0) {
    return { status: 'missing_configuration', reason: 'task verifier configuration is incomplete' };
  }
  if (placeholder(apiKey) || placeholder(baseUrl) || placeholder(model)) {
    return { status: 'invalid_configuration', reason: 'task verifier configuration contains an unresolved placeholder' };
  }
  try {
    const parsed = new URL(baseUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('unsupported protocol');
    // URL credentials or query parameters could be exposed in retained
    // verifier identities and may leak into a GET /models request.
    if (parsed.username || parsed.password || parsed.search || parsed.hash) throw new Error('unsafe URL');
  } catch {
    return { status: 'invalid_configuration', reason: 'task verifier endpoint is not a valid HTTP(S) URL' };
  }
  return {
    status: 'ready',
    reason: 'task verifier configuration is present',
    identity: verifierIdentity(baseUrl, model),
  };
};

/**
 * Task files describe requirements, not authority to select credentials or
 * network destinations. Only explicitly approved operator environment values
 * may be used by the authenticated probe.
 */
export const verifierDeclarationMatches = (
  declaration: string | undefined,
  approvedValue: string | undefined,
  allowedNames: readonly string[],
  environment: Readonly<Record<string, string | undefined>>,
): boolean => {
  if (approvedValue === undefined || approvedValue.trim().length === 0) return false;
  if (declaration === undefined) return true;
  const template = /^\$\{([A-Z0-9_]+)(?::-([^}]*))?\}$/u.exec(declaration);
  if (template === null) return declaration.trim() === approvedValue.trim();
  const name = template[1];
  if (name === undefined || !allowedNames.includes(name)) return false;
  const actual = environment[name];
  return (actual === undefined || actual.length === 0 ? template[2] : actual)?.trim() === approvedValue.trim();
};

export const isApprovedVerifierTransport = (baseUrl: string): boolean => {
  try {
    const url = new URL(baseUrl);
    if (url.username || url.password || url.search || url.hash) return false;
    return url.protocol === 'https:' || (url.protocol === 'http:'
      && ['127.0.0.1', '[::1]'].includes(url.hostname));
  } catch {
    return false;
  }
};

export const classifyFeedbackVerifierHttpStatus = (
  status: number,
  identity: string,
): FeedbackVerifierReadiness => {
  if (status >= 200 && status < 300) return { status: 'ready', reason: 'task verifier endpoint accepted the readiness probe', identity };
  if (status === 401 || status === 403) return { status: 'authentication_rejected', reason: 'task verifier endpoint rejected authentication', identity };
  if (status === 400 || status === 404) return { status: 'invalid_configuration', reason: 'task verifier endpoint rejected the configured request', identity };
  return { status: 'unavailable', reason: 'task verifier endpoint is unavailable', identity };
};

/**
 * HTTP 200 from /models proves only endpoint reachability. Verify that this
 * authenticated response explicitly advertises the configured evaluator model.
 * Never copy provider response data or credentials into readiness logs.
 */
export const inspectFeedbackVerifierModelsResponse = (
  body: unknown,
  expectedModel: string,
  identity: string,
): FeedbackVerifierReadiness => {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return { status: 'unavailable', reason: 'task verifier model list is malformed', identity };
  }
  const data = (body as Record<string, unknown>).data;
  if (!Array.isArray(data) || !data.every((entry: unknown) =>
    typeof entry === 'object' && entry !== null && !Array.isArray(entry)
    && typeof (entry as Record<string, unknown>).id === 'string')) {
    return { status: 'unavailable', reason: 'task verifier model list is malformed', identity };
  }
  const found = data.some((entry) => (entry as Record<string, unknown>).id === expectedModel);
  return found
    ? { status: 'ready', reason: 'requested evaluator model is advertised by the authenticated endpoint', identity }
    : { status: 'invalid_configuration', reason: 'requested evaluator model is absent from the authenticated endpoint', identity };
};

export type HermesAuthenticationCheck = {
  readonly status: 'ready' | 'not_ready';
  readonly reason: string;
  readonly identity?: string;
  readonly authenticationRoute?: typeof hermesCodexAuthenticationRoute;
};

type JsonObject = Readonly<Record<string, unknown>>;
const object = (value: unknown): JsonObject | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? value as JsonObject : undefined;
const nonEmpty = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;

export const inspectHermesAuthJson = (authPath: string, contents: string): HermesAuthenticationCheck => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(contents) as unknown;
  } catch {
    return { status: 'not_ready', reason: 'Hermes auth file is not valid JSON' };
  }
  const root = object(parsed);
  const providers = object(root?.providers);
  const legacy = object(providers?.['openai-codex']);
  const legacyTokens = object(legacy?.tokens);
  const pool = object(root?.credential_pool);
  const currentEntries = Array.isArray(pool?.['openai-codex']) ? pool?.['openai-codex'] : [];
  const validRefreshMetadata = (value: unknown): boolean => nonEmpty(value)
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u.test(value)
    && Number.isFinite(Date.parse(value));
  // One session must independently satisfy every requirement. Do not combine
  // access, refresh, mode or timestamp from different credential records.
  const completeCurrent = currentEntries.map(object).some((entry) => entry?.auth_type === 'oauth'
    && nonEmpty(entry.access_token) && nonEmpty(entry.refresh_token)
    && validRefreshMetadata(entry.last_refresh));
  const completeLegacy = legacy?.auth_mode === 'chatgpt'
    && nonEmpty(legacyTokens?.access_token) && nonEmpty(legacyTokens?.refresh_token)
    && validRefreshMetadata(legacy.last_refresh);
  if (!completeCurrent && !completeLegacy) {
    return {
      status: 'not_ready',
      reason: 'Hermes auth file does not contain a complete independent openai-codex ChatGPT OAuth session',
    };
  }
  return {
    status: 'ready',
    reason: 'Dedicated Hermes ChatGPT OAuth state is ready; token bytes are not retained',
    identity: authPath,
    authenticationRoute: hermesCodexAuthenticationRoute,
  };
};

export interface FeedbackPreflightBindingInput {
  readonly currentSourceCommit: string;
  readonly actualHarborVersion?: string;
  readonly expectedAuthenticationRoute: string;
  readonly jobAgent: 'hermes';
  readonly jobAgentVersion: string;
  readonly jobModel: string;
  readonly jobReasoningEffort: FeedbackReasoningEffort;
  readonly actualBifrostEndpointSha256?: string;
  readonly jobBifrostEndpointSha256?: string;
  readonly experiment: {
    readonly sourceCommit: string;
    readonly agent: 'hermes';
    readonly agentVersion: string;
    readonly model: string;
    readonly reasoningEffort: FeedbackReasoningEffort;
    readonly harborVersion: string;
    readonly authenticationRoute: string;
    readonly bifrostEndpointSha256?: string;
  };
}

export const inspectHermesBifrostEndpoint = (input: {
  readonly endpoint?: string;
  readonly endpointSha256?: string;
  readonly expectedSha256?: string;
  /** Explicit owner-approved host names for nonlocal Bifröst deployments. */
  readonly allowedHosts?: readonly string[];
}): FeedbackVerifierReadiness => {
  const endpoint = input.endpoint?.trim().replace(/\/+$/u, '');
  if (endpoint === undefined || endpoint.length === 0) {
    return { status: 'missing_configuration', reason: 'Hermes Bifröst endpoint is not configured' };
  }
  let parsed: URL;
  try {
    // Match the raw SDK base as well: WHATWG URL normalizes dot segments,
    // backslashes and empty query/fragment delimiters differently from Python.
    if (!/^https?:\/\/[^/?#\s\\]+\/chatgpt_passthrough\/backend-api\/codex$/iu.test(endpoint)) throw new Error('unsafe endpoint');
    parsed = new URL(endpoint);
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
      || parsed.username.length > 0 || parsed.password.length > 0
      || parsed.search.length > 0 || parsed.hash.length > 0) throw new Error('unsafe endpoint');
  } catch {
    return { status: 'invalid_configuration', reason: 'Hermes Bifröst endpoint is not a safe HTTP(S) URL' };
  }
  // Hermes passes its configured Codex base URL to the OpenAI SDK unchanged.
  // Responses.create appends only /responses; the base must include /backend-api/codex.
  if (parsed.pathname !== '/chatgpt_passthrough/backend-api/codex') {
    return { status: 'invalid_configuration',
      reason: 'Hermes openai-codex requires Bifröst /chatgpt_passthrough/backend-api/codex base route' };
  }
  const host = parsed.hostname.toLowerCase().replace(/\.+$/u, '');
  if (host === 'openai.com' || host.endsWith('.openai.com')
    || host === 'chatgpt.com' || host.endsWith('.chatgpt.com')) {
    return { status: 'invalid_configuration', reason: 'direct OpenAI/Codex endpoints bypass Bifröst and are prohibited' };
  }
  const approvedLocalHosts = new Set([
    'localhost', '127.0.0.1', '[::1]', 'host.docker.internal', 'bifrost', 'bifrost-gateway',
  ]);
  const operatorAllowed = new Set((input.allowedHosts ?? [])
    .map((value) => value.trim().toLowerCase().replace(/\.+$/u, '')));
  if (!approvedLocalHosts.has(host) && !operatorAllowed.has(host)) {
    return { status: 'invalid_configuration',
      reason: 'Bifröst host is not an approved local or explicitly allowlisted endpoint' };
  }
  if (input.endpointSha256 === undefined || !/^[a-f0-9]{64}$/u.test(input.endpointSha256)
    || input.expectedSha256 === undefined || !/^[a-f0-9]{64}$/u.test(input.expectedSha256)) {
    return { status: 'missing_configuration', reason: 'Bifröst endpoint digest is not pinned in both runtime and experiment identity' };
  }
  if (sha256(endpoint) !== input.endpointSha256 || input.endpointSha256 !== input.expectedSha256) {
    return { status: 'invalid_configuration', reason: 'Hermes Bifröst endpoint differs from the frozen experiment identity' };
  }
  return {
    status: 'ready',
    reason: 'Hermes endpoint matches the explicitly pinned Bifröst endpoint identity',
    identity: input.endpointSha256,
  };
};

export const validateFeedbackPreflightBinding = (input: FeedbackPreflightBindingInput): readonly string[] => {
  const failures: string[] = [];
  if (input.experiment.sourceCommit !== input.currentSourceCommit) failures.push('sourceCommit');
  if (input.experiment.agent !== input.jobAgent) failures.push('agent');
  if (input.experiment.agentVersion !== input.jobAgentVersion) failures.push('agentVersion');
  if (input.experiment.model !== input.jobModel) failures.push('model');
  if (input.experiment.reasoningEffort !== input.jobReasoningEffort) failures.push('reasoningEffort');
  if (input.actualHarborVersion !== undefined && input.experiment.harborVersion !== input.actualHarborVersion) failures.push('harborVersion');
  if (input.experiment.authenticationRoute !== input.expectedAuthenticationRoute) failures.push('authenticationRoute');
  if (input.actualBifrostEndpointSha256 === undefined
    || input.jobBifrostEndpointSha256 === undefined
    || input.experiment.bifrostEndpointSha256 === undefined
    || input.actualBifrostEndpointSha256 !== input.jobBifrostEndpointSha256
    || input.actualBifrostEndpointSha256 !== input.experiment.bifrostEndpointSha256) {
    failures.push('bifrostEndpointSha256');
  }
  return failures;
};

export const validateFeedbackImageOverride = (
  requested: string | undefined,
  experimentImageDigest: string | undefined,
  taskImages: readonly { readonly reference: string; readonly digest: string }[],
): readonly string[] => {
  if (requested === undefined) return [];
  if (taskImages.length > 0) return taskImages.length === 1 && taskImages[0]?.digest === requested ? [] : ['imageDigest'];
  return experimentImageDigest === undefined || experimentImageDigest === requested ? [] : ['imageDigest'];
};

/** Local smoke is evidence for this source, bundle and image only, not provider wire. */
export const validateNativeTaskProjectionReceipt = (stdout: string, expected: {
  readonly sourceCommit: string;
  readonly bundleSha256: string;
  readonly reference: string;
  readonly digest: string;
}): boolean => {
  try {
    const receipt = object(JSON.parse(stdout.trim().split(/\r?\n/u).at(-1) ?? '') as unknown);
    return receipt?.schemaVersion === 1 && receipt.status === 'READY'
      && receipt.gatewayHttpLiveness === true && receipt.nativeProjection === true
      && receipt.providerWireCertified === false
      && receipt.runtimeId === 'ace-harbor-runtime-v1'
      && receipt.sourceCommit === expected.sourceCommit
      && receipt.bundleSha256 === expected.bundleSha256
      && receipt.imageReference === expected.reference && receipt.imageDigest === expected.digest;
  } catch {
    return false;
  }
};
