import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { domainError, type DomainError } from '../domain/errors.js';
import { err, ok, type Result } from '../domain/result.js';
import type { DataClass } from '../domain/policy.js';
import { nativeSubscriptionResponsesDestination } from '../domain/gateway-attempt-authorization.js';

interface ReceiptBinding {
  readonly requestId: string;
  readonly attemptGroupId: string;
  readonly agentSessionId: string;
  readonly workspaceId: string;
  readonly dataClass: DataClass;
  readonly provider: string;
  readonly model: string;
  readonly baseBodySha256: string;
  readonly projectedBodySha256: string;
  readonly policyVersion: number;
  readonly deadlineEpochMs: number;
}

export interface ProjectionReceiptClaims extends ReceiptBinding {
  readonly version: 1;
  readonly evidenceIdsSha256: string;
  readonly contextTextSha256: string;
}

export interface PolicyOnlyReceiptClaims extends ReceiptBinding {
  readonly version: 2;
  readonly purpose: 'native_policy_only';
  readonly destination: typeof nativeSubscriptionResponsesDestination;
  readonly sourceAuthorizationSha256: string;
  readonly sourceAuthorizationMode: 'verified_paths' | 'trusted_workspace';
}
export type GatewayReceiptClaims = ProjectionReceiptClaims | PolicyOnlyReceiptClaims;

const receiptKeys = new Set([
  'version', 'requestId', 'attemptGroupId', 'agentSessionId', 'workspaceId', 'dataClass',
  'provider', 'model', 'baseBodySha256', 'projectedBodySha256', 'evidenceIdsSha256',
  'contextTextSha256', 'policyVersion', 'deadlineEpochMs',
]);
const policyOnlyReceiptKeys = new Set([
  'version', 'purpose', 'requestId', 'attemptGroupId', 'agentSessionId', 'workspaceId', 'dataClass',
  'provider', 'model', 'baseBodySha256', 'projectedBodySha256', 'sourceAuthorizationSha256', 'sourceAuthorizationMode', 'destination',
  'policyVersion', 'deadlineEpochMs',
]);
const sha256 = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');

export const makeProjectionReceiptClaims = (input: Omit<ProjectionReceiptClaims, 'version' | 'evidenceIdsSha256' | 'contextTextSha256'> & {
  readonly selectedEvidenceIds: readonly string[];
  readonly contextText: string;
}): ProjectionReceiptClaims => ({
  version: 1,
  requestId: input.requestId,
  attemptGroupId: input.attemptGroupId,
  agentSessionId: input.agentSessionId,
  workspaceId: input.workspaceId,
  dataClass: input.dataClass,
  provider: input.provider,
  model: input.model,
  baseBodySha256: input.baseBodySha256,
  projectedBodySha256: input.projectedBodySha256,
  evidenceIdsSha256: sha256(JSON.stringify(input.selectedEvidenceIds)),
  contextTextSha256: sha256(input.contextText),
  policyVersion: input.policyVersion,
  deadlineEpochMs: input.deadlineEpochMs,
});

/** No evidence or empty-retrieval claim is minted on this path. */
export const makePolicyOnlyReceiptClaims = (input: Omit<ReceiptBinding, 'projectedBodySha256'> & {
  readonly sourceAuthorizationSha256: string;
  readonly sourceAuthorizationMode: 'verified_paths' | 'trusted_workspace';
}): PolicyOnlyReceiptClaims => ({
  version: 2,
  purpose: 'native_policy_only',
  destination: nativeSubscriptionResponsesDestination,
  requestId: input.requestId,
  attemptGroupId: input.attemptGroupId,
  agentSessionId: input.agentSessionId,
  workspaceId: input.workspaceId,
  dataClass: input.dataClass,
  provider: input.provider,
  model: input.model,
  baseBodySha256: input.baseBodySha256,
  projectedBodySha256: input.baseBodySha256,
  sourceAuthorizationSha256: input.sourceAuthorizationSha256,
  sourceAuthorizationMode: input.sourceAuthorizationMode,
  policyVersion: input.policyVersion,
  deadlineEpochMs: input.deadlineEpochMs,
});

export const signProjectionReceipt = (claims: GatewayReceiptClaims, secret: string): string => {
  const payload = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
  const signature = createHmac('sha256', secret).update(payload, 'utf8').digest('base64url');
  return `${payload}.${signature}`;
};

const invalidReceipt = (): Result<never, DomainError> =>
  err(domainError('POLICY_DENIED', 'projection_receipt', 'projection receipt is invalid or expired'));

export const verifyGatewayReceipt = (
  receipt: string,
  secret: string,
  nowMs: number,
): Result<GatewayReceiptClaims, DomainError> => {
  if (!secret.trim() || receipt.length === 0 || receipt.length > 16 * 1024) return invalidReceipt();
  const parts = receipt.split('.');
  if (parts.length !== 2 || parts.some((part) => !/^[A-Za-z0-9_-]+$/u.test(part))) return invalidReceipt();
  const [payload, signature] = parts as [string, string];
  const expected = createHmac('sha256', secret).update(payload, 'utf8').digest();
  let actual: Buffer;
  try { actual = Buffer.from(signature, 'base64url'); } catch { return invalidReceipt(); }
  if (actual.length !== expected.length || actual.toString('base64url') !== signature
    || !timingSafeEqual(actual, expected)) return invalidReceipt();

  let decoded: string;
  let parsed: unknown;
  try {
    const bytes = Buffer.from(payload, 'base64url');
    decoded = bytes.toString('utf8');
    if (Buffer.from(decoded, 'utf8').toString('base64url') !== payload) return invalidReceipt();
    parsed = JSON.parse(decoded) as unknown;
  } catch { return invalidReceipt(); }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return invalidReceipt();
  const claims = parsed as Record<string, unknown>;
  const keys = claims.version === 1 ? receiptKeys : claims.version === 2 ? policyOnlyReceiptKeys : undefined;
  if (keys === undefined || Object.keys(claims).length !== keys.size
    || Object.keys(claims).some((key) => !keys.has(key))) return invalidReceipt();
  if (JSON.stringify(claims) !== decoded
    || typeof claims.requestId !== 'string' || typeof claims.attemptGroupId !== 'string'
    || typeof claims.agentSessionId !== 'string' || typeof claims.workspaceId !== 'string'
    || (claims.dataClass !== 'private_source' && claims.dataClass !== 'project_document' && claims.dataClass !== 'public')
    || typeof claims.provider !== 'string' || typeof claims.model !== 'string'
    || typeof claims.baseBodySha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(claims.baseBodySha256)
    || typeof claims.projectedBodySha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(claims.projectedBodySha256)
    || !Number.isSafeInteger(claims.policyVersion) || (claims.policyVersion as number) < 1
    || !Number.isSafeInteger(claims.deadlineEpochMs) || (claims.deadlineEpochMs as number) <= nowMs) {
    return invalidReceipt();
  }
  if (claims.version === 1) {
    if (typeof claims.evidenceIdsSha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(claims.evidenceIdsSha256)
      || typeof claims.contextTextSha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(claims.contextTextSha256)) {
      return invalidReceipt();
    }
    return ok(claims as unknown as ProjectionReceiptClaims);
  }
  if (claims.purpose !== 'native_policy_only' || claims.destination !== nativeSubscriptionResponsesDestination
    || claims.provider !== 'openai' || claims.baseBodySha256 !== claims.projectedBodySha256
    || (claims.sourceAuthorizationMode !== 'verified_paths' && claims.sourceAuthorizationMode !== 'trusted_workspace')
    || typeof claims.sourceAuthorizationSha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(claims.sourceAuthorizationSha256)) {
    return invalidReceipt();
  }
  return ok(claims as unknown as PolicyOnlyReceiptClaims);
};

// Historical retrieval evidence readers must not mistake policy-only admission
// for a verified projection, including the verified-empty legacy case.
export const verifyProjectionReceipt = (
  receipt: string, secret: string, nowMs: number,
): Result<ProjectionReceiptClaims, DomainError> => {
  const result = verifyGatewayReceipt(receipt, secret, nowMs);
  return result._tag === 'Ok' && result.value.version === 1 ? ok(result.value) : invalidReceipt();
};
