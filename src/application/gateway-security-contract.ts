import { Effect, Option } from 'effect';
import { createHash } from 'node:crypto';
import type { ProjectDataPolicy } from '../domain/policy.js';
import { domainError, type DomainError } from '../domain/errors.js';
import { err, ok, type Result } from '../domain/result.js';
import type { ResponsesProjectionRequest } from '../domain/responses-projection.js';
import { isNativeResponsesDestinationPath } from '../domain/gateway-attempt-authorization.js';
import type { AuditSink, ClockPort } from './ports.js';

export interface NativeResponsesStreamingRoute {
  readonly provider: string;
  readonly model: string;
  readonly destination: string;
}

const streamingRouteKeys = new Set(['provider', 'model', 'destination']);

export const validateNativeResponsesStreamingRoutes = (
  raw: unknown,
): readonly NativeResponsesStreamingRoute[] => {
  if (!Array.isArray(raw)) throw new Error('streaming routes must be a JSON array');
  const routes: NativeResponsesStreamingRoute[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)
      || Object.keys(item).some((key) => !streamingRouteKeys.has(key))) {
      throw new Error('each streaming route must contain only provider, model, and destination');
    }
    const candidate = item as Record<string, unknown>;
    if (typeof candidate.provider !== 'string' || typeof candidate.model !== 'string'
      || typeof candidate.destination !== 'string') {
      throw new Error('streaming route provider, model, and destination must be strings');
    }
    const provider = candidate.provider.trim().toLowerCase();
    const model = candidate.model.trim();
    const destination = candidate.destination.trim();
    if (!/^[a-z0-9._-]{1,128}$/u.test(provider)
      || !/^[A-Za-z0-9._:/-]{1,256}$/u.test(model)) {
      throw new Error('streaming route provider or model identity is invalid');
    }
    let parsed: URL;
    try { parsed = new URL(destination); } catch {
      throw new Error('streaming route destination is invalid');
    }
    if (parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== ''
      || parsed.search !== '' || parsed.hash !== '' || !isNativeResponsesDestinationPath(parsed)
      || parsed.toString() !== destination) {
      throw new Error('streaming route destination must be a canonical credential-free HTTPS Responses URL');
    }
    const key = JSON.stringify([provider, model, destination]);
    if (seen.has(key)) throw new Error('streaming route list contains a duplicate route');
    seen.add(key);
    routes.push(Object.freeze({ provider, model, destination }));
  }
  return Object.freeze(routes);
};

/**
 * The native source boundary is owned by the qualified host/workspace runtime.
 * It must independently establish the authorized source view for this exact
 * body (including tool results and carried history). Neither request headers,
 * tool arguments nor a body digest alone constitute that proof.
 * This is an internal dependency, not a new agent-facing or wire protocol.
 */
export type NativeSourceAccessBinding = Pick<ResponsesProjectionRequest,
  'requestId' | 'attemptGroupId' | 'agentSessionId' | 'workspaceId' | 'dataClass'
  | 'provider' | 'model' | 'bodyBase64' | 'bodySha256' | 'deadlineEpochMs'> & {
    readonly policyVersion: number;
  };
export interface NativeSourceAccessProof {
  readonly scopeSha256: string;
  /** Complete, independently verified repository-relative source paths. */
  readonly paths: readonly string[];
}
export type NativeSourceAccess = (binding: NativeSourceAccessBinding) =>
  Effect.Effect<Result<NativeSourceAccessProof, DomainError>>;

/** Workspace trust is an explicit operator choice, not per-path proof. */
export interface NativeTrustedWorkspace {
  readonly workspaceId: string;
  readonly scopeSha256: string;
}
export type NativeSourceAuthorization =
  | (NativeSourceAccessProof & { readonly mode: 'verified_paths'; readonly authorizationSha256: string })
  | { readonly mode: 'trusted_workspace'; readonly scopeSha256: string; readonly authorizationSha256: string };

const sourceAccessUnavailable = (): Result<never, DomainError> =>
  err(domainError('POLICY_DENIED', 'native_source_access', 'native source access is not verified'));

export const verifyNativeSourceAccess = (
  request: Omit<NativeSourceAccessBinding, 'policyVersion'>,
  security: GatewayProjectionSecurity,
): Effect.Effect<Result<NativeSourceAuthorization, DomainError>> =>
  Effect.gen(function* () {
    const verify = security.nativeSourceAccess;
    const remaining = request.deadlineEpochMs - security.clock.nowMs();
    if (remaining <= 0 || request.workspaceId !== security.policy.workspaceId) {
      return sourceAccessUnavailable();
    }
    const trusted = security.nativeTrustedWorkspace;
    if (trusted !== undefined) {
      if (verify !== undefined || trusted.workspaceId !== request.workspaceId
        || !/^[a-f0-9]{64}$/u.test(trusted.scopeSha256)) return sourceAccessUnavailable();
      return ok({
        mode: 'trusted_workspace' as const, scopeSha256: trusted.scopeSha256,
        authorizationSha256: createHash('sha256').update(JSON.stringify([
          'trusted_workspace', trusted.workspaceId, trusted.scopeSha256,
        ]), 'utf8').digest('hex'),
      });
    }
    if (verify === undefined) return sourceAccessUnavailable();
    const binding: NativeSourceAccessBinding = {
      requestId: request.requestId, attemptGroupId: request.attemptGroupId,
      agentSessionId: request.agentSessionId, workspaceId: request.workspaceId,
      dataClass: request.dataClass, provider: request.provider, model: request.model,
      bodyBase64: request.bodyBase64, bodySha256: request.bodySha256,
      deadlineEpochMs: request.deadlineEpochMs, policyVersion: security.policy.policyVersion,
    };
    const outcome = yield* Effect.timeoutOption(
      Effect.catchDefect(Effect.suspend(() => verify(binding)),
        () => Effect.succeed(sourceAccessUnavailable())),
      Math.min(remaining, 2_147_483_647),
    );
    if (Option.isNone(outcome) || outcome.value._tag === 'Err'
      || request.deadlineEpochMs <= security.clock.nowMs()) return sourceAccessUnavailable();
    const proof = outcome.value.value;
    if (typeof proof !== 'object' || proof === null || typeof proof.scopeSha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(proof.scopeSha256)
      || !Array.isArray(proof.paths) || Array.from(proof.paths).some((path: unknown) =>
      typeof path !== 'string' || path.includes('\\') || path.includes(':')
        || [...path].some((character) => character.charCodeAt(0) < 32)
        || path.split('/').some((part) => part === '' || part === '.' || part === '..'))) {
      return sourceAccessUnavailable();
    }
    const paths = [...new Set<string>(proof.paths)].sort();
    const authorizationSha256 = createHash('sha256').update(JSON.stringify(['verified_paths', proof.scopeSha256, paths]), 'utf8').digest('hex');
    return ok({ mode: 'verified_paths' as const, scopeSha256: proof.scopeSha256, paths, authorizationSha256 });
  });

// Shared policy dependencies for native Responses Gateway projection.
export interface GatewayProjectionSecurity {
  readonly policy: ProjectDataPolicy;
  readonly allowedProviders: readonly string[];
  /** Exact model IDs permitted for each normalized provider. Missing means deny all. */
  readonly allowedModelsByProvider: Readonly<Record<string, readonly string[]>>;
  /** Exact HTTPS provider request URLs authorized at the physical-send boundary. */
  readonly allowedDestinations: readonly string[];
  /** Exact native streaming routes; empty by default and independent of ordinary egress opt-in. */
  readonly allowedStreamingRoutes: readonly NativeResponsesStreamingRoute[];
  /** Ephemeral per-process signing key; restart invalidates all prepared receipts. */
  readonly receiptSigningKey: string;
  /** Absent until the native source-access boundary is qualified; policy-only preparation then fails closed. */
  readonly nativeSourceAccess?: NativeSourceAccess;
  /** Explicitly configured trusted checkout; no independent source-path attestation. */
  readonly nativeTrustedWorkspace?: NativeTrustedWorkspace;
  readonly clock: ClockPort;
  readonly audit: AuditSink;
}
