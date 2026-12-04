#!/usr/bin/env node
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Effect } from 'effect';
import { domainError } from '../domain/errors.js';
import { err, ok } from '../domain/result.js';
import { makeFileAuditSink } from '../adapters/file-audit-sink.js';
import { makeNodeWorkspacePort } from '../adapters/node-workspace-port.js';
import { makeFileWorkspaceStore } from '../adapters/file-workspace-store.js';
import { defaultLocalPolicy, type DataClass } from '../domain/policy.js';
import { registerWorkspace } from '../application/workspace-service.js';
import { isSourceAceRuntimeEntrypoint, verifyCompiledRuntimeProvenance } from '../application/runtime-provenance.js';
import { makeGatewayAttemptAuthorizationService } from '../application/gateway-attempt-authorization-service.js';
import { validateNativeResponsesStreamingRoutes } from '../application/gateway-security-contract.js';
import { makeResponsesProjectionService } from '../application/responses-projection-service.js';
import { startContextRpcHttpServer } from '../transport/context-rpc-http.js';
import { validateResponsesProjectionRequest } from '../domain/responses-projection.js';
import { validatePhysicalSendAttemptRequest, physicalSendAttemptBlocked } from '../domain/gateway-attempt-authorization.js';
import { resolveHermesWorktree, verifyHermesRoot } from '../adapters/hermes-worktree-binding.js';

const required = (name: string): string => {
  const value = process.env[name];
  if (value === undefined || value.trim().length === 0) throw new Error(`${name} is required`);
  return value.trim();
};

const optionalPath = (value: string | undefined, fallback: string): string =>
  resolve(value === undefined || value.trim().length === 0 ? fallback : value.trim());

const configuredStringArray = (name: string, fallback: readonly string[]): readonly string[] => {
  const raw = process.env[name]?.trim();
  if (raw === undefined || raw.length === 0) return fallback;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (cause) {
    throw new Error(`${name} must be a JSON array of strings`, { cause });
  }
  if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === 'string')) {
    throw new Error(`${name} must be a JSON array of strings`);
  }
  return parsed;
};

const configuredStringArrayMap = (name: string): Readonly<Record<string, readonly string[]>> => {
  const raw = process.env[name]?.trim();
  if (raw === undefined || raw.length === 0) return Object.freeze(Object.create(null) as Record<string, readonly string[]>);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (cause) {
    throw new Error(`${name} must be a JSON object mapping providers to model arrays`, { cause });
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${name} must be a JSON object mapping providers to model arrays`);
  }
  const result = Object.create(null) as Record<string, readonly string[]>;
  for (const [rawProvider, rawModels] of Object.entries(parsed)) {
    const provider = rawProvider.trim().toLowerCase();
    if (!provider || Object.prototype.hasOwnProperty.call(result, provider)
      || !Array.isArray(rawModels)
      || !rawModels.every((model) => typeof model === 'string' && model.trim().length > 0)) {
      throw new Error(`${name} must map unique provider names to non-empty model ID arrays`);
    }
    result[provider] = Object.freeze(rawModels.map((model: string) => model.trim()));
  }
  return Object.freeze(result);
};

const configuredNativeResponsesStreamingRoutes = (name: string) => {
  const raw = process.env[name]?.trim();
  if (raw === undefined || raw.length === 0) return validateNativeResponsesStreamingRoutes([]);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch (cause) {
    throw new Error(`${name} must be a JSON array of exact provider/model/destination routes`, { cause });
  }
  return validateNativeResponsesStreamingRoutes(parsed);
};

const main = async (): Promise<void> => {
  // Legacy Graphiti agent-tool transport is retired. Reject an explicitly
  // unsupported memory configuration before workspace registration/indexing.
  // Normal code-only Gateway startup remains unaffected when it is disabled.
  if (process.env.ACE_ENABLE_GRAPHITI === 'true') {
    throw new Error('Legacy Graphiti tool-server adapter has been retired; Gateway-native memory provider is not configured');
  }
  const executablePath = fileURLToPath(import.meta.url);
  const runtimeRoot = resolve(
    process.env.ACE_RUNTIME_ROOT?.trim() || resolve(dirname(executablePath), '../..'),
  );
  const sourceRuntime = isSourceAceRuntimeEntrypoint(runtimeRoot, executablePath);
  if (sourceRuntime) {
    if (process.env.ACE_ALLOW_SOURCE_RUNTIME !== 'true') {
      throw new Error('source ACE runtime requires explicit ACE_ALLOW_SOURCE_RUNTIME=true; compiled dist provenance is mandatory otherwise');
    }
    process.stderr.write('ace-runtime source runtime explicitly allowed for development/test; compiled provenance was not used\n');
  } else {
    const provenance = await verifyCompiledRuntimeProvenance(runtimeRoot, executablePath);
    if (provenance._tag === 'Err') throw new Error(`${provenance.error.code}: ${provenance.error.message}`);
    process.stderr.write(`ace-runtime runtime provenance runtime_id=${provenance.value.runtimeId} source_commit=${provenance.value.sourceCommit} source_manifest_sha256=${provenance.value.sourceManifestSha256} executable_sha256=${provenance.value.executableSha256} runtime_root=${runtimeRoot} node=${process.version} build_node=${provenance.value.buildRuntime.node}\n`);
  }
  // Transitional false/disabled values are allowed for existing native deployments;
  // any attempted legacy mode or remote helper is rejected before source access.
  if ((process.env.ACE_CODE_RETRIEVAL_MODE?.trim() || 'cbm') !== 'cbm'
    || (process.env.ACE_ENABLE_EXPERIMENTAL_QDRANT?.trim() || 'false') !== 'false'
    || (process.env.ACE_RERANKER_MODE?.trim() || 'disabled') !== 'disabled') {
    throw new Error('Only native CBM code retrieval is supported');
  }
  if (process.env.ACE_CONTEXT_CANDIDATE_LIMIT?.trim()) {
    throw new Error('ACE_CONTEXT_CANDIDATE_LIMIT is retired; code discovery belongs to the native agent');
  }
  if (process.env.ACE_WORKTREE_HELPER_URL?.trim()) {
    throw new Error('Native CBM requires an ACE-local workspace; remote helper topology is not accepted');
  }
  if (process.env.ACE_TEST_FAILPOINT?.trim() || process.env.ACE_ENABLE_TEST_FAILPOINTS === 'true') {
    throw new Error('Retired vector runtime test failpoints are unsupported');
  }
  const primaryRoot = resolve(required('ACE_WORKSPACE_ROOT'));
  const allowedRoots = (process.env.ACE_ALLOWED_ROOTS ?? primaryRoot)
    .split(delimiter).map((value) => value.trim()).filter(Boolean).map((value) => resolve(value));
  const stateRoot = optionalPath(process.env.ACE_STATE_DIR, `${homedir()}/.local/state/ace`);
  const hermesRoot = process.env.ACE_HERMES_WORKTREE_ROOT?.trim();
  if (hermesRoot !== undefined && hermesRoot !== '') verifyHermesRoot(hermesRoot, primaryRoot);
  const createWorkspace = async (
    rootPath: string, workspaceRoots: readonly string[], stateDirectory: string,
    configuredWorkspaceId: string | undefined,
  ) => {
    const files = makeNodeWorkspacePort({ allowedRoots: workspaceRoots });
    const workspaceState = resolve(stateDirectory, 'workspaces.json');
    const store = makeFileWorkspaceStore(workspaceState);
    const ports = {
      clock: { nowMs: () => Date.now() },
      ids: { newWorkspaceId: () => configuredWorkspaceId ?? randomUUID(), newRequestId: () => randomUUID() },
      files,
      store,
    };
    const registered = await Effect.runPromise(registerWorkspace(ports, { rootPath }));
    if (registered._tag === 'Err') throw new Error(`${registered.error.code}: ${registered.error.message}`);
    // A reused state directory must not silently replace the deployment's
    // explicit workspace binding with a previously registered identity.
    if (configuredWorkspaceId !== undefined && registered.value.workspaceId !== configuredWorkspaceId) {
      throw new Error('Configured ACE_WORKSPACE_ID differs from the persisted workspace binding');
    }
    const gatewayAllowedLlmProviders = configuredStringArray('ACE_CONTEXT_ALLOWED_LLM_PROVIDERS_JSON', [])
      .map((provider) => provider.trim().toLowerCase())
      .filter((provider) => provider.length > 0);
    const gatewayAllowedLlmDestinations = configuredStringArray('ACE_CONTEXT_ALLOWED_LLM_DESTINATIONS_JSON', [])
      .map((destination) => destination.trim())
      .filter((destination) => destination.length > 0);
    const gatewayAllowedLlmModelsByProvider = configuredStringArrayMap('ACE_CONTEXT_ALLOWED_LLM_MODELS_BY_PROVIDER_JSON');
    const gatewayAllowedLlmStreamingRoutes = configuredNativeResponsesStreamingRoutes('ACE_CONTEXT_ALLOWED_LLM_STREAMING_ROUTES_JSON');
    for (const route of gatewayAllowedLlmStreamingRoutes) {
      if (!gatewayAllowedLlmProviders.includes(route.provider)
        || !(gatewayAllowedLlmModelsByProvider[route.provider] ?? []).includes(route.model)
        || !gatewayAllowedLlmDestinations.includes(route.destination)) {
        throw new Error('ACE_CONTEXT_ALLOWED_LLM_STREAMING_ROUTES_JSON must be a subset of the provider, model, and destination allowlists');
      }
    }
    const configuredGatewayDataClasses = configuredStringArray('ACE_CONTEXT_ALLOWED_LLM_DATA_CLASSES_JSON', [])
      .map((dataClass) => dataClass.trim());
    const allowedGatewayDataClasses = new Set<Exclude<DataClass, 'secret'>>([
      'private_source', 'private_conversation', 'project_document', 'public',
    ]);
    if (configuredGatewayDataClasses.some((dataClass) => !allowedGatewayDataClasses.has(dataClass as Exclude<DataClass, 'secret'>))) {
      throw new Error('ACE_CONTEXT_ALLOWED_LLM_DATA_CLASSES_JSON contains an unsupported or secret data class');
    }
    const gatewayAllowedLlmDataClasses = [...new Set(configuredGatewayDataClasses)] as Exclude<DataClass, 'secret'>[];
    const gatewayExternalLlmOptIn = process.env.ACE_CONTEXT_EXTERNAL_LLM_OPT_IN === 'true';
    const gatewayPolicy = {
      ...defaultLocalPolicy(registered.value.workspaceId),
      cloudOptIn: gatewayExternalLlmOptIn,
      allowedCloudProviders: gatewayExternalLlmOptIn ? ['other_external'] as const : [],
      allowedCloudDataClassesByProvider: gatewayExternalLlmOptIn
        ? { other_external: gatewayAllowedLlmDataClasses }
        : {},
    };

    if (process.env.ACE_CONTEXT_BRIDGE_MODE === 'true') {
      throw new Error('Direct agent context bridge mode is retired; configure the agent endpoint through Bifrost');
    }
    // This composition is policy-only. Source-access authorization is supplied
    // by the native host owner at cutover; absent proof must deny transmission.
    const gatewaySecurity = {
      policy: gatewayPolicy,
      allowedProviders: gatewayAllowedLlmProviders,
      allowedModelsByProvider: gatewayAllowedLlmModelsByProvider,
      allowedDestinations: gatewayAllowedLlmDestinations,
      allowedStreamingRoutes: gatewayAllowedLlmStreamingRoutes,
      // Projection receipts are intentionally process-scoped. After a restart,
      // any in-flight Bifröst attempt fails closed and must prepare again.
      receiptSigningKey: randomBytes(32).toString('base64url'),
      clock: ports.clock,
      audit: makeFileAuditSink(resolve(stateDirectory, 'gateway-policy-audit.jsonl')),
    };
    // The existing service still accepts the old transform dependency while
    // worker 2 retires that wire mode. This is a denial, not a fallback engine
    // or a verified-empty search. Remove the argument with that contract.
    const projection = makeResponsesProjectionService({
      transform: () => Effect.succeed(err(domainError(
        'NOT_READY', 'unified_context', 'automatic code projection is retired',
      ))),
    }, gatewaySecurity);
    const attemptAuthorization = makeGatewayAttemptAuthorizationService(gatewaySecurity);
    return {
      workspaceId: registered.value.workspaceId,
      projectResponses: projection.projectResponses,
      authorizePhysicalSend: attemptAuthorization.authorizePhysicalSend,
    };
  };

  const primary = await createWorkspace(primaryRoot, allowedRoots, stateRoot, process.env.ACE_WORKSPACE_ID?.trim());
  type WorkspaceRuntime = Awaited<ReturnType<typeof createWorkspace>>;
  type Child = { identity: string; runtime: Promise<WorkspaceRuntime>; users: number };
  const children = new Map<string, Child>();
  const retire = async (id: string, child: Child): Promise<void> => {
    if (children.get(id) !== child || child.users !== 0) return;
    children.delete(id);
    await child.runtime.catch(() => undefined);
  };
  // Only authenticated connector requests can reach this internal RPC. The
  // signed ingress selector is checked by Bifröst; ACE independently checks
  // the actual Git worktree before it reads any bytes or authorizes a send.
  const acquireChild = async (id: string, create: boolean): Promise<Child | undefined> => {
    if (!hermesRoot) return undefined;
    const binding = resolveHermesWorktree(hermesRoot, id);
    if (binding === undefined) return undefined;
    let child = children.get(id);
    if (child !== undefined && child.identity !== binding.identity) {
      // Do not rebind an old receipt or in-flight operation to a replacement.
      await retire(id, child);
      return undefined;
    }
    if (child === undefined && create) {
      for (const [otherId, other] of children) {
        if (other.users === 0 && resolveHermesWorktree(hermesRoot, otherId)?.identity !== other.identity) {
          await retire(otherId, other);
        }
      }
      // A concurrent request may have installed the same child while cleanup awaited.
      child = children.get(id);
      if (child !== undefined && child.identity !== binding.identity) return undefined;
      if (child === undefined) {
        if (children.size >= 16) return undefined;
        const childState = join(stateRoot, 'hermes-worktrees',
          createHash('sha256').update(id).update(binding.identity).digest('hex'));
        child = {
          identity: binding.identity, users: 0,
          runtime: createWorkspace(binding.root, [binding.root], childState, id),
        };
        children.set(id, child);
      }
    }
    if (child !== undefined) child.users += 1;
    return child;
  };
  const releaseChild = (id: string, child: Child, failed: boolean): Effect.Effect<void> =>
    Effect.promise(async () => {
      child.users -= 1;
      if (failed) await retire(id, child);
    });
  const projectResponses: WorkspaceRuntime['projectResponses'] = (value) => Effect.gen(function* () {
    const valid = validateResponsesProjectionRequest(value);
    if (valid._tag === 'Err') return valid;
    const request = valid.value;
    if (request.workspaceId === primary.workspaceId) return yield* primary.projectResponses(value);
    const unavailable = () => ok({ kind: 'BLOCK' as const, reasonCode: 'NOT_READY', baseBodySha256: request.bodySha256 });
    if (request.deadlineEpochMs <= Date.now()) return unavailable();
    return yield* Effect.uninterruptibleMask((restore) => Effect.gen(function* () {
      const child = yield* Effect.promise(() => acquireChild(request.workspaceId, true));
      if (child === undefined) return unavailable();
      let failed = false;
      return yield* Effect.ensuring(restore(Effect.gen(function* () {
        const runtime = yield* Effect.promise(() => child.runtime.catch(() => undefined));
        if (runtime === undefined) { failed = true; return unavailable(); }
        if (!hermesRoot || resolveHermesWorktree(hermesRoot, request.workspaceId)?.identity !== child.identity
        || request.deadlineEpochMs <= Date.now()) return unavailable();
        return yield* runtime.projectResponses(value);
      })), Effect.suspend(() => releaseChild(request.workspaceId, child, failed)));
    }));
  });
  const authorizePhysicalSend: WorkspaceRuntime['authorizePhysicalSend'] = (value) => Effect.gen(function* () {
    const valid = validatePhysicalSendAttemptRequest(value);
    if (valid._tag === 'Err') return valid;
    const request = valid.value;
    if (request.workspaceId === primary.workspaceId) return yield* primary.authorizePhysicalSend(value);
    return yield* Effect.uninterruptibleMask((restore) => Effect.gen(function* () {
      const child = yield* Effect.promise(() => acquireChild(request.workspaceId, false));
      if (child === undefined) return physicalSendAttemptBlocked(request, 'WORKSPACE_BINDING_UNAVAILABLE');
      return yield* Effect.ensuring(restore(Effect.gen(function* () {
        const runtime = yield* Effect.promise(() => child.runtime.catch(() => undefined));
        if (runtime === undefined || !hermesRoot
        || resolveHermesWorktree(hermesRoot, request.workspaceId)?.identity !== child.identity) {
          return physicalSendAttemptBlocked(request, 'WORKSPACE_BINDING_UNAVAILABLE');
        }
        return yield* runtime.authorizePhysicalSend(value);
      })), releaseChild(request.workspaceId, child, false));
    }));
  });
  let contextRpcServer: Awaited<ReturnType<typeof startContextRpcHttpServer>> | undefined;
  try {
    contextRpcServer = await startContextRpcHttpServer({ projectResponses, authorizePhysicalSend });
    const rpcServer = contextRpcServer;
    await Promise.race([rpcServer.closed, rpcServer.failure]);
  } finally {
    try { await contextRpcServer?.close(); } finally {
      await Promise.allSettled([...children.values()].map((child) => child.runtime));
    }
  }
};

try {
  await main();
} catch (error) {
  process.stderr.write(`ace-runtime failed: ${error instanceof Error ? error.message : 'unknown error'}\n`);
  process.exitCode = 1;
}
