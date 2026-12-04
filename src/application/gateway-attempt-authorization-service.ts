import { Effect } from 'effect';
import { createHash } from 'node:crypto';
import type {
  PhysicalSendAttemptDecision as GeneratedPhysicalSendAttemptDecision,
  PhysicalSendAttemptRequest as GeneratedPhysicalSendAttemptRequest,
} from '../generated/ace-context/v3/types.gen.js';
import type { DomainError } from '../domain/errors.js';
import { authorizeOutbound, type DataClass, type SafeNativeInputAuditDetails, type SafePhysicalSendAuditDetails } from '../domain/policy.js';
import { containsLikelySecret } from '../domain/sensitive-text.js';
import { makeWorkspaceId } from '../domain/workspace.js';
import { verifyNativeSourceAccess, type GatewayProjectionSecurity } from './gateway-security-contract.js';
import { isErr, type Result } from '../domain/result.js';
import {
  physicalSendAttemptAllowed,
  physicalSendAttemptBlocked,
  validatePhysicalSendAttemptRequest,
  nativeSubscriptionResponsesDestination,
} from '../domain/gateway-attempt-authorization.js';
import { verifyGatewayReceipt } from './projection-receipt.js';

export interface GatewayAttemptAuthorizationService {
  readonly authorizePhysicalSend: (value: unknown) => Effect.Effect<Result<GeneratedPhysicalSendAttemptDecision, DomainError>>;
}

const sendBlock = (
  request: GeneratedPhysicalSendAttemptRequest,
  reasonCode: string,
  security: GatewayProjectionSecurity,
  observation?: SafeNativeInputAuditDetails,
): Effect.Effect<Result<GeneratedPhysicalSendAttemptDecision, DomainError>> =>
  Effect.gen(function* () {
    const written = yield* security.audit.append({
      occurredAtMs: security.clock.nowMs(),
      correlationId: request.attemptId,
      component: 'gateway-physical-send',
      category: 'policy',
      policyVersion: security.policy.policyVersion,
      outcome: 'denied',
      reasonCode,
      physicalSend: attemptAuditDetails(request, observation),
    });
    if (isErr(written)) return written;
    return physicalSendAttemptBlocked(request, reasonCode);
  });

const sendAllow = (
  request: GeneratedPhysicalSendAttemptRequest,
  security: GatewayProjectionSecurity,
  observation: SafeNativeInputAuditDetails,
): Effect.Effect<Result<GeneratedPhysicalSendAttemptDecision, DomainError>> =>
  Effect.gen(function* () {
    // The model provider validates subscription OAuth itself. ACE verifies
    // only this already-approved route, current policy and final request bytes;
    // credential-source introspection at every send is not an ACE capability.
    // Auditing must succeed before physical dispatch.
    const written = yield* security.audit.append({
      occurredAtMs: security.clock.nowMs(),
      correlationId: request.attemptId,
      component: 'gateway-physical-send',
      category: 'policy',
      policyVersion: security.policy.policyVersion,
      outcome: 'allowed',
      reasonCode: 'AUTHORIZED',
      physicalSend: attemptAuditDetails(request, observation),
    });
    if (isErr(written)) return written;
    return physicalSendAttemptAllowed(request);
  });

const digestText = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');

// Observe only visible native function items. Replayed calls/results are
// deduplicated within the request; cross-attempt host correlation is a later
// evidence operation. No command, tool arguments, output or name is retained.
const observeNativeInput = (
  request: GeneratedPhysicalSendAttemptRequest,
  receiptPurpose: SafeNativeInputAuditDetails['receiptPurpose'] = 'unknown',
  input?: unknown,
): SafeNativeInputAuditDetails => {
  const calls = new Map<string, string>();
  const ambiguous = new Set<string>();
  const outputs = new Set<string>();
  let status: SafeNativeInputAuditDetails['functionHistoryStatus'] =
    typeof input === 'string' || Array.isArray(input) ? 'VISIBLE_ONLY' : 'UNKNOWN';
  if (Array.isArray(input)) {
    for (const raw of input) {
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        status = 'PARTIAL';
        continue;
      }
      const item = raw as Record<string, unknown>;
      if (item.type !== 'function_call' && item.type !== 'function_call_output') continue;
      if (typeof item.call_id !== 'string' || !item.call_id.trim()) {
        status = 'PARTIAL';
        continue;
      }
      const id = digestText(item.call_id);
      if (item.type === 'function_call_output') {
        outputs.add(id);
        continue;
      }
      if (typeof item.name !== 'string' || !item.name.trim()) {
        status = 'PARTIAL';
        calls.delete(id);
        ambiguous.add(id);
        continue;
      }
      const name = digestText(item.name);
      const prior = calls.get(id);
      if (ambiguous.has(id) || (prior !== undefined && prior !== name)) {
        status = 'PARTIAL';
        calls.delete(id);
        ambiguous.add(id);
      } else {
        calls.set(id, name);
      }
    }
  }
  return {
    sessionIdSha256: digestText(request.agentSessionId),
    bodyBytes: Buffer.byteLength(request.bodyBase64, 'base64'),
    receiptPurpose, functionHistoryStatus: status,
    calls: [...calls].map(([callIdSha256, nameSha256]) => ({ callIdSha256, nameSha256 })),
    outputs: [...outputs],
  };
};

const attemptAuditDetails = (
  request: GeneratedPhysicalSendAttemptRequest,
  observation = observeNativeInput(request),
): SafePhysicalSendAuditDetails => ({
  attemptId: request.attemptId,
  requestId: request.requestId,
  workspaceId: request.workspaceId,
  provider: request.provider,
  model: request.model,
  method: request.method,
  destinationSha256: createHash('sha256').update(request.destination, 'utf8').digest('hex'),
  dataClasses: dataClassesFor(request.dataClass),
  bodySha256: request.bodySha256,
  preparedBodySha256: request.preparedBodySha256,
  projectionReceiptSha256: digestText(request.projectionReceipt),
  nativeInput: observation,
});

const dataClassesFor = (
  dataClass: GeneratedPhysicalSendAttemptRequest['dataClass'],
): readonly Exclude<DataClass, 'secret'>[] => {
  // The provider body carries both the agent's private conversation and ACE source context.
  const sourceClass: Exclude<DataClass, 'secret'> = dataClass === 'private' ? 'private_source' : dataClass;
  return sourceClass === 'private_source'
    ? [sourceClass, 'private_conversation']
    : [sourceClass, 'private_source', 'private_conversation'];
};

const makeSingleUseAttemptRegistry = (): ((attemptId: string, expiresAtMs: number, nowMs: number) => boolean) => {
  const consumed = new Map<string, number>();
  let operations = 0;
  return (attemptId, expiresAtMs, nowMs) => {
    operations += 1;
    if (operations % 64 === 0 || consumed.size >= 4096) {
      for (const [id, expiry] of consumed) if (expiry <= nowMs) consumed.delete(id);
    }
    if (consumed.has(attemptId) || consumed.size >= 4096) return false;
    consumed.set(attemptId, expiresAtMs);
    return true;
  };
};

export const makeGatewayAttemptAuthorizationService = (
  security: GatewayProjectionSecurity,
): GatewayAttemptAuthorizationService => {
  const claimAttempt = makeSingleUseAttemptRegistry();
  return {
    authorizePhysicalSend: (value) => Effect.gen(function* () {
      const valid = validatePhysicalSendAttemptRequest(value);
      if (valid._tag === 'Err') return valid;
      const request = valid.value;
      const now = security.clock.nowMs();
      if (request.deadlineEpochMs <= now) return yield* sendBlock(request, 'DEADLINE_EXCEEDED', security);

      const receipt = verifyGatewayReceipt(request.projectionReceipt, security.receiptSigningKey, now);
      if (receipt._tag === 'Err') return yield* sendBlock(request, 'PROJECTION_RECEIPT_INVALID', security);
      const claims = receipt.value;
      // A valid HMAC is not a perpetual policy permit. Reject receipts
      // minted before (or for a different version than) the policy currently
      // governing this physical send, even if its other bindings still match.
      if (claims.policyVersion !== security.policy.policyVersion) {
        return yield* sendBlock(request, 'PROJECTION_POLICY_VERSION_MISMATCH', security);
      }
      if (claims.requestId !== request.requestId
        || claims.attemptGroupId !== request.attemptGroupId
        || claims.agentSessionId !== request.agentSessionId
        || claims.workspaceId !== request.workspaceId
        || claims.dataClass !== (request.dataClass === 'private' ? 'private_source' : request.dataClass)
        || claims.provider !== request.provider.toLowerCase()
        || claims.model !== request.model
        || claims.projectedBodySha256 !== request.preparedBodySha256
        || claims.deadlineEpochMs !== request.deadlineEpochMs) {
        return yield* sendBlock(request, 'ATTEMPT_BINDING_MISMATCH', security);
      }
      const receiptPurpose = claims.version === 2 ? 'native_policy_only' : 'legacy_projection';
      let observation = observeNativeInput(request, receiptPurpose);
      if (!claimAttempt(request.attemptId, claims.deadlineEpochMs, now)) {
        return yield* sendBlock(request, 'ATTEMPT_REPLAYED_OR_CAPACITY_EXHAUSTED', security, observation);
      }
      if (claims.version === 2 && request.destination !== claims.destination) {
        return yield* sendBlock(request, 'NATIVE_ADMISSION_DESTINATION_CHANGED', security, observation);
      }
      if (!security.allowedProviders.some((provider) => provider.toLowerCase() === request.provider.toLowerCase())) {
        return yield* sendBlock(request, 'PROVIDER_NOT_ALLOWED', security, observation);
      }
      const modelProvider = request.provider.toLowerCase();
      const allowedModels = Object.prototype.hasOwnProperty.call(security.allowedModelsByProvider, modelProvider)
        ? security.allowedModelsByProvider[modelProvider] ?? []
        : [];
      if (!allowedModels.includes(request.model)) return yield* sendBlock(request, 'MODEL_NOT_ALLOWED', security, observation);
      if (!security.allowedDestinations.includes(request.destination)) {
        return yield* sendBlock(request, 'DESTINATION_NOT_ALLOWED', security, observation);
      }

      const bodyText = Buffer.from(request.bodyBase64, 'base64').toString('utf8');
      let body: unknown;
      try { body = JSON.parse(bodyText) as unknown; } catch {
        return yield* sendBlock(request, 'FINAL_BODY_INVALID', security, observation);
      }
      if (typeof body !== 'object' || body === null || Array.isArray(body)) {
        return yield* sendBlock(request, 'FINAL_BODY_NOT_CERTIFIED', security, observation);
      }
      const finalBody = body as Record<string, unknown>;
      observation = observeNativeInput(request, receiptPurpose, finalBody.input);
      const streamValue = finalBody.stream;
      if (finalBody.model !== request.model || finalBody.store !== false
        || (streamValue !== undefined && typeof streamValue !== 'boolean')
        || ['previous_response_id', 'conversation', 'conversation_id', 'thread_id']
          .some((field) => finalBody[field] !== undefined)) {
        return yield* sendBlock(request, 'FINAL_BODY_NOT_CERTIFIED', security, observation);
      }
      // Bifröst's native ChatGPT passthrough always uses PassthroughStream,
      // even when the caller omits stream or explicitly sets it false.
      // Gate the effective route, not merely the caller's body flag.
      const effectiveStreaming = streamValue === true
        || request.destination === nativeSubscriptionResponsesDestination;
      if (effectiveStreaming && !security.allowedStreamingRoutes.some((route) =>
        route.provider === request.provider.toLowerCase()
        && route.model === request.model
        && route.destination === request.destination)) {
        return yield* sendBlock(request, 'STREAMING_ROUTE_NOT_ALLOWED', security, observation);
      }
      const secretDetected = containsLikelySecret(bodyText);
      let paths: readonly string[] = [];
      if (claims.version === 2) {
        // This initial offline contract requires exact prepared bytes. Only
        // a qualified final-wire capture may justify broader normalization.
        if (request.bodySha256 !== claims.projectedBodySha256) {
          return yield* sendBlock(request, 'NATIVE_ADMISSION_BODY_CHANGED', security, observation);
        }
        if (secretDetected) return yield* sendBlock(request, 'SECRET_DETECTED', security, observation);
        const source = yield* verifyNativeSourceAccess(request, security);
        if (source._tag === 'Err' || source.value.proofSha256 !== claims.sourceProofSha256) {
          return yield* sendBlock(request, 'NATIVE_SOURCE_ACCESS_UNVERIFIED', security, observation);
        }
        paths = source.value.paths;
        if (request.deadlineEpochMs <= security.clock.nowMs()) {
          return yield* sendBlock(request, 'DEADLINE_EXCEEDED', security, observation);
        }
      }
      const workspace = makeWorkspaceId(request.workspaceId);
      if (workspace._tag === 'Err') return workspace;
      const policyDecision = authorizeOutbound({
        workspaceId: workspace.value,
        operation: 'gateway_llm_physical_send',
        destination: 'other_external',
        dataClasses: dataClassesFor(request.dataClass),
        paths,
        secretDetected,
      }, security.policy);
      if (policyDecision._tag === 'Err') {
        return yield* sendBlock(request, 'POLICY_AUTHORIZATION_FAILED', security, observation);
      }
      if (policyDecision.value.outcome === 'denied') {
        return yield* sendBlock(request, policyDecision.value.reasonCode, security, observation);
      }
      return yield* sendAllow(request, security, observation);
    }),
  };
};
