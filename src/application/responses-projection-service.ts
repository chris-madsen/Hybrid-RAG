import { Effect } from 'effect';
import type { DataClass } from '../domain/policy.js';
import { makeWorkspaceId } from '../domain/workspace.js';
import { ok, type Result } from '../domain/result.js';
import type { DomainError } from '../domain/errors.js';
import {
  decodeNativeResponsesBody, nativeResponsesContainsLikelySecret,
  validateResponsesProjectionRequest, type ResponsesProjectionDecision,
  type ResponsesProjectionRequest,
} from '../domain/responses-projection.js';
import { authorizeAndAudit } from './policy-service.js';
import { verifyNativeSourceAccess, type GatewayProjectionSecurity } from './gateway-security-contract.js';
import { nativeSubscriptionResponsesDestination } from '../domain/gateway-attempt-authorization.js';
import { makePolicyOnlyReceiptClaims, signProjectionReceipt } from './projection-receipt.js';

// Unchanged native admission, not retrieval or a provider delivery receipt.
// Bifröst's per-physical-send guard remains a separate hard gate.
export interface ResponsesProjectionService {
  readonly projectResponses: (value: unknown) => Effect.Effect<Result<ResponsesProjectionDecision, DomainError>>;
}
const block = (req: ResponsesProjectionRequest, reasonCode: string): Result<ResponsesProjectionDecision, DomainError> =>
  ok({ kind: 'BLOCK', reasonCode, baseBodySha256: req.bodySha256 });
const classify = (req: ResponsesProjectionRequest): readonly DataClass[] => {
  const base: DataClass = req.dataClass === 'private' ? 'private_source' : req.dataClass;
  const sourceClasses: DataClass[] = base === 'private_source' ? ['private_source'] : [base, 'private_source'];
  return [...sourceClasses, 'private_conversation'];
};

const permitProjection = (
  req: ResponsesProjectionRequest,
  security: GatewayProjectionSecurity,
  secretDetected: boolean,
  paths: readonly string[] = [],
): Effect.Effect<Result<{ allowed: boolean; reasonCode: string }, DomainError>> =>
  Effect.gen(function* () {
    const workspace = makeWorkspaceId(req.workspaceId);
    if (workspace._tag === 'Err') return workspace;
    if (!security.allowedProviders.some((p) => p.toLowerCase() === req.provider.toLowerCase())) {
      const denied = yield* security.audit.append({
        occurredAtMs: security.clock.nowMs(), correlationId: req.requestId,
        component: 'gateway-responses-projection', category: 'policy',
        policyVersion: security.policy.policyVersion, outcome: 'denied', reasonCode: 'POLICY_DENIED',
      });
      if (denied._tag === 'Err') return denied;
      return ok({ allowed: false, reasonCode: 'POLICY_DENIED' });
    }
    const modelProvider = req.provider.toLowerCase();
    const allowedModels = Object.prototype.hasOwnProperty.call(security.allowedModelsByProvider, modelProvider)
      ? security.allowedModelsByProvider[modelProvider] ?? []
      : [];
    if (!allowedModels.includes(req.model)) {
      const denied = yield* security.audit.append({
        occurredAtMs: security.clock.nowMs(), correlationId: req.requestId,
        component: 'gateway-responses-projection', category: 'policy',
        policyVersion: security.policy.policyVersion, outcome: 'denied', reasonCode: 'MODEL_NOT_ALLOWED',
      });
      if (denied._tag === 'Err') return denied;
      return ok({ allowed: false, reasonCode: 'MODEL_NOT_ALLOWED' });
    }
    const authorized = yield* authorizeAndAudit(security.policy, {
      workspaceId: workspace.value, operation: 'gateway_llm_native_admission',
      destination: 'other_external', dataClasses: classify(req),
      paths, secretDetected,
    }, req.requestId, {
      clock: security.clock,
      audit: security.audit,
    });
    if (authorized._tag === 'Err') return authorized;
    return ok({ allowed: authorized.value.decision.outcome === 'allowed', reasonCode: authorized.value.decision.reasonCode });
  });

const prepareNativePolicyOnly = (
  request: ResponsesProjectionRequest,
  body: Readonly<Record<string, unknown>>,
  security: GatewayProjectionSecurity,
): Effect.Effect<Result<ResponsesProjectionDecision, DomainError>> =>
  Effect.gen(function* () {
    if ((typeof body.input === 'string' && !body.input.trim())
      || (body.stream !== undefined && typeof body.stream !== 'boolean')) {
      return block(request, 'NATIVE_BODY_NOT_CERTIFIED');
    }
    const secretDetected = nativeResponsesContainsLikelySecret(request, body);
    if (secretDetected) {
      const denied = yield* permitProjection(request, security, true);
      return denied._tag === 'Err' ? denied : block(request, denied.value.reasonCode);
    }
    // The first native admission candidate is the already selected Hermes
    // subscription path. Do not silently mint a permit for another destination.
    if (request.provider.toLowerCase() !== 'openai'
      || !security.allowedDestinations.includes(nativeSubscriptionResponsesDestination)) {
      return block(request, 'NATIVE_ADMISSION_ROUTE_NOT_ALLOWED');
    }
    const source = yield* verifyNativeSourceAccess(request, security);
    if (source._tag === 'Err') {
      const written = yield* security.audit.append({
        occurredAtMs: security.clock.nowMs(), correlationId: request.requestId,
        component: 'gateway-native-admission', category: 'policy',
        policyVersion: security.policy.policyVersion, outcome: 'denied', reasonCode: 'NATIVE_SOURCE_ACCESS_UNVERIFIED',
      });
      return written._tag === 'Err' ? written : block(request, 'NATIVE_SOURCE_ACCESS_UNVERIFIED');
    }
    const allowed = yield* permitProjection(request, security, false, source.value.mode === 'verified_paths' ? source.value.paths : []);
    if (allowed._tag === 'Err') return allowed;
    if (!allowed.value.allowed) return block(request, allowed.value.reasonCode);
    if (request.deadlineEpochMs <= security.clock.nowMs()) return block(request, 'DEADLINE_EXCEEDED');
    if (!security.receiptSigningKey.trim()) return block(request, 'PROJECTION_RECEIPT_NOT_READY');
    const projectionReceipt = signProjectionReceipt(makePolicyOnlyReceiptClaims({
      requestId: request.requestId, attemptGroupId: request.attemptGroupId,
      agentSessionId: request.agentSessionId, workspaceId: request.workspaceId,
      dataClass: request.dataClass === 'private' ? 'private_source' : request.dataClass,
      provider: request.provider.toLowerCase(), model: request.model,
      baseBodySha256: request.bodySha256, sourceAuthorizationSha256: source.value.authorizationSha256,
      sourceAuthorizationMode: source.value.mode,
      policyVersion: security.policy.policyVersion, deadlineEpochMs: request.deadlineEpochMs,
    }), security.receiptSigningKey);
    return ok({
      kind: 'PREPARED', reasonCode: 'POLICY_ONLY_PREPARED',
      bodyBase64: request.bodyBase64, baseBodySha256: request.bodySha256,
      projectedBodySha256: request.bodySha256, projectionReceipt,
    });
  });

export const makeResponsesProjectionService = (
  security: GatewayProjectionSecurity,
): ResponsesProjectionService => ({
  projectResponses: (value) => Effect.gen(function* () {
    const valid = validateResponsesProjectionRequest(value);
    if (valid._tag === 'Err') return valid;
    const request = valid.value;
    if (request.deadlineEpochMs <= security.clock.nowMs()) return block(request, 'DEADLINE_EXCEEDED');
    // Bifröst only attests the visible native request, not Hermes's durable
    // transcript or provider-managed history. For stateless native admission,
    // an unknown capability is honest and permitted. The body validator below
    // rejects opaque provider-stored continuation handles. An explicit hidden
    // history or a purported host-attested but unknown provider history blocks.
    if (request.attestation.providerManagedHistoryCapability === 'hidden'
      || (request.attestation.hostTranscriptAttested
        && request.attestation.providerManagedHistoryCapability === 'unknown')) {
      return block(request, 'PROVIDER_MANAGED_STATE_UNKNOWN');
    }
    const body = decodeNativeResponsesBody(request);
    if (body._tag === 'Err') return body;
    return yield* prepareNativePolicyOnly(request, body.value, security);
  }),
});
