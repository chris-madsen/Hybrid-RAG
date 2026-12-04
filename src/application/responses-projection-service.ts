import { Effect, Option } from 'effect';
import { type DataClass, type SafeSecretDetectionAuditDetails } from '../domain/policy.js';
import { containsLikelySecret } from '../domain/sensitive-text.js';
import { makeWorkspaceId } from '../domain/workspace.js';
import { ok, type Result } from '../domain/result.js';
import type { DomainError } from '../domain/errors.js';
import {
  addVerifiedContextToResponses, bodyQueryMatches, decodeNativeResponsesBody, nativeResponsesVisibleText,
  validateResponsesProjectionRequest, type ResponsesProjectionDecision,
  type ResponsesProjectionRequest,
} from '../domain/responses-projection.js';
import type { ContextTransformService } from './context-transform-service.js';
import { authorizeAndAudit } from './policy-service.js';
import { verifyNativeSourceAccess, type GatewayProjectionSecurity } from './gateway-security-contract.js';
import { sha256Base64 } from '../domain/gateway-request-binding.js';
import { nativeSubscriptionResponsesDestination } from '../domain/gateway-attempt-authorization.js';
import { makePolicyOnlyReceiptClaims, makeProjectionReceiptClaims, signProjectionReceipt } from './projection-receipt.js';
import { sha256, type BenchmarkProjectionBinding } from '../domain/retrieval-benchmark.js';

// This service prepares an additive native Responses input, not a provider
// delivery receipt. Bifröst's per-physical-send guard is a separate hard gate.
export interface ResponsesProjectionService {
  readonly projectResponses: (value: unknown) => Effect.Effect<Result<ResponsesProjectionDecision, DomainError>>;
}
const block = (req: ResponsesProjectionRequest, reasonCode: string): Result<ResponsesProjectionDecision, DomainError> =>
  ok({ kind: 'BLOCK', reasonCode, baseBodySha256: req.bodySha256 });
const classify = (req: ResponsesProjectionRequest): readonly DataClass[] => {
  const base: DataClass = req.dataClass === 'private' ? 'private_source' : req.dataClass;
  const sourceClasses: DataClass[] = base === 'private_source' ? ['private_source'] : [base, 'private_source'];
  return req.projectionMode === 'native_policy_only' ? [...sourceClasses, 'private_conversation'] : sourceClasses;
};

const permitProjection = (
  req: ResponsesProjectionRequest,
  security: GatewayProjectionSecurity,
  secretDetected: boolean,
  secretDetection?: SafeSecretDetectionAuditDetails,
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
      workspaceId: workspace.value, operation: req.projectionMode === 'native_policy_only'
        ? 'gateway_llm_native_admission' : 'gateway_llm_projection',
      destination: 'other_external', dataClasses: classify(req),
      paths, secretDetected,
    }, req.requestId, {
      clock: security.clock,
      audit: security.audit,
      ...(secretDetection === undefined ? {} : { secretDetection }),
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
    const secretDetected = containsLikelySecret(JSON.stringify(body));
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
    const allowed = yield* permitProjection(request, security, false, undefined, source.value.paths);
    if (allowed._tag === 'Err') return allowed;
    if (!allowed.value.allowed) return block(request, allowed.value.reasonCode);
    if (request.deadlineEpochMs <= security.clock.nowMs()) return block(request, 'DEADLINE_EXCEEDED');
    if (!security.receiptSigningKey.trim()) return block(request, 'PROJECTION_RECEIPT_NOT_READY');
    const projectionReceipt = signProjectionReceipt(makePolicyOnlyReceiptClaims({
      requestId: request.requestId, attemptGroupId: request.attemptGroupId,
      agentSessionId: request.agentSessionId, workspaceId: request.workspaceId,
      dataClass: request.dataClass === 'private' ? 'private_source' : request.dataClass,
      provider: request.provider.toLowerCase(), model: request.model,
      baseBodySha256: request.bodySha256, sourceProofSha256: source.value.proofSha256,
      policyVersion: security.policy.policyVersion, deadlineEpochMs: request.deadlineEpochMs,
    }), security.receiptSigningKey);
    return ok({
      kind: 'PREPARED', reasonCode: 'POLICY_ONLY_PREPARED',
      bodyBase64: request.bodyBase64, baseBodySha256: request.bodySha256,
      projectedBodySha256: request.bodySha256, projectionReceipt,
    });
  });

export const makeResponsesProjectionService = (
  context: ContextTransformService, security: GatewayProjectionSecurity,
  recordProjection?: (binding: BenchmarkProjectionBinding) => void,
): ResponsesProjectionService => ({
  projectResponses: (value) => Effect.gen(function* () {
    const valid = validateResponsesProjectionRequest(value);
    if (valid._tag === 'Err') return valid;
    const request = valid.value;
    if (request.deadlineEpochMs <= Date.now()) return block(request, 'DEADLINE_EXCEEDED');
    if (request.attestation.hostTranscriptAttested && (request.attestation.compactionEnabled
      || request.attestation.hostCompactionEpoch === 'unknown')) {
      return block(request, 'HOST_COMPACTION_ACTIVE');
    }
    // Bifröst only attests the visible native request, not Hermes's durable
    // transcript or provider-managed history. For local, stateless projection,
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
    if (request.projectionMode === 'native_policy_only') {
      return yield* prepareNativePolicyOnly(request, body.value, security);
    }
    const query = request.query;
    if (typeof query !== 'string' || !bodyQueryMatches(body.value, query)) return block(request, 'BODY_QUERY_MISMATCH');

    // Deny secrets in original agent input before retrieval, not only in the
    // new evidence. Do not infer provider authorization from this check.
    const base = yield* permitProjection(request, security, containsLikelySecret(JSON.stringify(body.value)));
    if (base._tag === 'Err') return base;
    if (!base.value.allowed) return block(request, base.value.reasonCode);

    const remainingMs = request.deadlineEpochMs - Date.now();
    if (remainingMs <= 0) return block(request, 'DEADLINE_EXCEEDED');
    // Interrupt the context operation at the caller's deadline, not only
    // after it eventually completes. The native owner drains its transaction
    // and retires the child before releasing the publication permit.
    const timed = yield* Effect.timeoutOption(context.transform({
      schemaVersion: 1, requestId: request.requestId, sessionId: request.agentSessionId,
      turnId: request.attemptGroupId, workspaceId: request.workspaceId,
      query, budgetTokens: Number.MAX_SAFE_INTEGER,
      sourceObligations: { required: ['code'] },
      visibleNativeInputText: nativeResponsesVisibleText(body.value),
    }), Math.min(remainingMs, 2_147_483_647));
    if (Option.isNone(timed)) return block(request, 'DEADLINE_EXCEEDED');
    const transformed = timed.value;
    if (transformed._tag === 'Err') return block(request, transformed.error.code);
    if (request.deadlineEpochMs <= Date.now()) return block(request, 'DEADLINE_EXCEEDED');
    const result = transformed.value;
    if (result.requestId !== request.requestId || result.sessionId !== request.agentSessionId
      || result.turnId !== request.attemptGroupId || result.workspaceId !== request.workspaceId) {
      return block(request, 'TRANSFORM_IDENTITY_MISMATCH');
    }
    if (result.status !== 'ready') {
      // Never echo limitations: they may contain private paths or excerpts.
      // Only stable diagnostics, supplied by our own transform owner, cross
      // the Gateway boundary. The physical-send guard remains fail closed.
      const reason = result.notReadyReason === 'REQUIRED_CODE_COVERAGE_INCOMPLETE'
        ? 'TRANSFORM_REQUIRED_CODE_COVERAGE_INCOMPLETE'
        : result.notReadyReason === 'CONTEXT_BUDGET_TRUNCATED'
          ? 'TRANSFORM_CONTEXT_BUDGET_TRUNCATED'
          : 'TRANSFORM_NOT_READY';
      return block(request, reason);
    }
    // The native Gateway's source obligation is code-only. A mistaken or
    // replaced transform cannot smuggle optional/unverified structural
    // RepoMap, documentation or memory into a PREPARED provider request.
    if (result.evidence.some((item) => item.source !== 'code')) {
      return block(request, 'UNREQUESTED_SOURCE_EVIDENCE');
    }
    if (result.contextText.trim() === '' && result.selectedEvidenceIds.length === 0
      && result.limitations.length === 0) {
      // Verified successful empty retrieval: preserve every original request
      // byte, but never confuse this decision with final-send authorization.
      if (!security.receiptSigningKey.trim()) return block(request, 'PROJECTION_RECEIPT_NOT_READY');
      // Even a proven empty search must carry the signed source-absence proof.
      // The physical-send guard binds this receipt to the exact unchanged body.
      const projectionReceipt = signProjectionReceipt(makeProjectionReceiptClaims({
        requestId: request.requestId,
        attemptGroupId: request.attemptGroupId,
        agentSessionId: request.agentSessionId,
        workspaceId: request.workspaceId,
        dataClass: request.dataClass === 'private' ? 'private_source' : request.dataClass,
        provider: request.provider.toLowerCase(),
        model: request.model,
        baseBodySha256: request.bodySha256,
        projectedBodySha256: request.bodySha256,
        selectedEvidenceIds: [],
        contextText: '',
        policyVersion: security.policy.policyVersion,
        deadlineEpochMs: request.deadlineEpochMs,
      }), security.receiptSigningKey);
      recordProjection?.({ requestId: request.requestId, providerRequestId: result.providerRequestId,
        receiptSha256: sha256(projectionReceipt), baseBodySha256: request.bodySha256,
        projectedBodySha256: request.bodySha256, selectedEvidenceIds: [] });
      return ok({
        kind: 'PREPARED', reasonCode: 'VERIFIED_NO_CONTEXT_NEEDED',
        bodyBase64: request.bodyBase64,
        baseBodySha256: request.bodySha256,
        projectedBodySha256: request.bodySha256,
        projectionReceipt,
      });
    }
    if (!result.contextText.trim() || result.selectedEvidenceIds.length === 0) {
      return block(request, 'TRANSFORM_INCONSISTENT_CONTEXT_EVIDENCE');
    }
    if (containsLikelySecret(result.contextText)) {
      // Keep the denial fail-closed while recording only local source identifiers,
      // citations and digests so an operator can distinguish a fixture from a credential.
      const matchedEvidence = result.evidence
        .filter((evidence) => containsLikelySecret(evidence.content))
        .map((evidence) => ({
          evidenceId: String(evidence.evidenceId),
          citation: evidence.citation,
          ...(evidence.sourceDigest === undefined ? {} : { sourceDigest: String(evidence.sourceDigest) }),
        }));
      const secretDetection: SafeSecretDetectionAuditDetails = {
        contextSha256: sha256(result.contextText),
        matchedEvidence,
        unmatchedContextMatch: matchedEvidence.length === 0,
      };
      const denied = yield* permitProjection(request, security, true, secretDetection);
      if (denied._tag === 'Err') return denied;
      return block(request, denied.value.reasonCode);
    }
    const injected = addVerifiedContextToResponses(body.value, result.contextText);
    if (injected._tag === 'Err') return block(request, injected.error.code);
    if (request.deadlineEpochMs <= Date.now()) return block(request, 'DEADLINE_EXCEEDED');
    if (!security.receiptSigningKey.trim()) return block(request, 'PROJECTION_RECEIPT_NOT_READY');
    const projectedBodySha256 = sha256Base64(injected.value);
    const receiptClaims = makeProjectionReceiptClaims({
      requestId: request.requestId,
      attemptGroupId: request.attemptGroupId,
      agentSessionId: request.agentSessionId,
      workspaceId: request.workspaceId,
      dataClass: request.dataClass === 'private' ? 'private_source' : request.dataClass,
      provider: request.provider.toLowerCase(),
      model: request.model,
      baseBodySha256: request.bodySha256,
      projectedBodySha256,
      selectedEvidenceIds: result.selectedEvidenceIds,
      contextText: result.contextText,
      policyVersion: security.policy.policyVersion,
      deadlineEpochMs: request.deadlineEpochMs,
    });
    const projectionReceipt = signProjectionReceipt(receiptClaims, security.receiptSigningKey);
    recordProjection?.({ requestId: request.requestId, providerRequestId: result.providerRequestId,
      receiptSha256: sha256(projectionReceipt), baseBodySha256: request.bodySha256,
      projectedBodySha256, selectedEvidenceIds: result.selectedEvidenceIds });
    return ok({
      kind: 'PREPARED', reasonCode: 'VERIFIED_CONTEXT_ADDED',
      bodyBase64: injected.value,
      baseBodySha256: request.bodySha256,
      projectedBodySha256,
      projectionReceipt,
    });
  }),
});
