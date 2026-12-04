import { domainError, type DomainError } from './errors.js';
import { err, ok, type Result } from './result.js';
import type { WorkspaceId } from './workspace.js';

export type DataClass = 'public' | 'project_document' | 'private_source' | 'private_conversation' | 'secret';
export type Destination = 'local' | 'vertex' | 'jev' | 'embedding_provider' | 'other_external';

export interface ProjectDataPolicy {
  readonly policyId: string;
  readonly workspaceId: WorkspaceId;
  readonly policyVersion: number;
  readonly cloudOptIn: boolean;
  readonly allowedCloudProviders: readonly Exclude<Destination, 'local'>[];
  /**
   * Cloud permission is provider + data-class scoped. Missing provider mapping
   * means no data class is authorized for that provider.
   */
  readonly allowedCloudDataClassesByProvider: Readonly<
    Partial<Record<Exclude<Destination, 'local'>, readonly Exclude<DataClass, 'secret'>[]>>
  >;
  readonly deniedPathPrefixes: readonly string[];
}

export interface PolicyAction {
  readonly workspaceId: WorkspaceId;
  readonly operation: string;
  readonly destination: Destination;
  readonly dataClasses: readonly DataClass[];
  readonly paths: readonly string[];
  readonly secretDetected: boolean;
}

export interface AccessDecision {
  readonly outcome: 'allowed' | 'denied';
  readonly reasonCode: 'ALLOWED' | 'POLICY_DENIED' | 'DATA_CLASS_DENIED' | 'AUTH_REQUIRED' | 'SECRET_DETECTED' | 'PATH_DENIED';
  readonly policyVersion: number;
  readonly destination: Destination;
}

/** Observation of function items in one provider-bound input, never a host execution receipt. */
export interface SafeNativeInputAuditDetails {
  readonly sessionIdSha256: string;
  readonly bodyBytes: number;
  readonly receiptPurpose: 'legacy_projection' | 'native_policy_only' | 'unknown';
  readonly functionHistoryStatus: 'VISIBLE_ONLY' | 'PARTIAL' | 'UNKNOWN';
  /** Independently verified source scope, attached only after actual source authorization. */
  readonly sourceScopeSha256?: string;
  /** Workspace trust is consent, not independent path verification. */
  readonly sourceAuthorizationMode?: 'verified_paths' | 'trusted_workspace';
  /** Original admission class, not an inferred provider classification. */
  readonly dataClass?: 'private' | 'project_document' | 'public';
  readonly calls: readonly { readonly callIdSha256: string; readonly nameSha256: string }[];
  readonly outputs: readonly string[];
}

export interface SafePhysicalSendAuditDetails {
  readonly attemptId: string;
  readonly requestId: string;
  readonly workspaceId: string;
  readonly provider: string;
  readonly model: string;
  readonly method: string;
  readonly destinationSha256: string;
  readonly dataClasses: readonly Exclude<DataClass, 'secret'>[];
  readonly bodySha256: string;
  readonly preparedBodySha256: string;
  readonly projectionReceiptSha256: string;
  /** Optional for historical audit records written before native admission. */
  readonly nativeInput?: SafeNativeInputAuditDetails;
}

export interface SafeSecretDetectionEvidence {
  readonly evidenceId: string;
  readonly citationSha256: string;
  readonly sourceDigest?: string;
}

/** Local source metadata for a blocked scan; never retain source or prompt text. */
export interface SafeSecretDetectionAuditDetails {
  readonly contextSha256: string;
  readonly matchedEvidence: readonly SafeSecretDetectionEvidence[];
  readonly unmatchedContextMatch: boolean;
}

export interface SafeAuditRecord {
  readonly occurredAtMs: number;
  readonly correlationId: string;
  readonly component: string;
  readonly category: 'policy' | 'technical';
  readonly policyVersion: number;
  readonly outcome: 'allowed' | 'denied' | 'degraded';
  readonly reasonCode: string;
  /** Typed redacted send bindings; never include provider credentials or source/prompt bodies. */
  readonly physicalSend?: SafePhysicalSendAuditDetails;
  /** Local-only path/digest attribution for a rejected retrieved-context secret scan. */
  readonly secretDetection?: SafeSecretDetectionAuditDetails;
}

export const defaultLocalPolicy = (workspaceId: WorkspaceId): ProjectDataPolicy => ({
  policyId: `local-${workspaceId}`,
  workspaceId,
  policyVersion: 1,
  cloudOptIn: false,
  allowedCloudProviders: [],
  allowedCloudDataClassesByProvider: {},
  deniedPathPrefixes: ['.env', '.git/', 'secrets/'],
});

// Only normalize spelling, not filesystem resolution. Rejected traversal must
// never be used to evade a deny prefix; paths are normally repo-relative.
const policyPath = (path: string): string =>
  path.replaceAll('\\', '/').replace(/^(?:\.\/)+/u, '');

const hasDeniedPath = (action: PolicyAction, policy: ProjectDataPolicy): boolean =>
  action.paths.some((candidate) => {
    const path = policyPath(candidate);
    if (path.split('/').includes('..')) return true;
    return policy.deniedPathPrefixes.some((prefix) => {
      const root = policyPath(prefix).replace(/\/+$/u, '');
      if (root.length === 0) return false;
      return path === root
        || path.startsWith(`${root}/`)
        || (root === '.env' && path.startsWith('.env.'));
    });
  });

export const authorizeOutbound = (
  action: PolicyAction,
  policy: ProjectDataPolicy,
): Result<AccessDecision, DomainError> => {
  if (action.workspaceId !== policy.workspaceId) {
    return err(domainError('POLICY_DENIED', 'workspace_id', 'policy belongs to another workspace'));
  }
  if (hasDeniedPath(action, policy)) {
    return ok({
      outcome: 'denied',
      reasonCode: 'PATH_DENIED',
      policyVersion: policy.policyVersion,
      destination: action.destination,
    });
  }
  if (action.secretDetected || action.dataClasses.includes('secret')) {
    return ok({
      outcome: 'denied',
      reasonCode: 'SECRET_DETECTED',
      policyVersion: policy.policyVersion,
      destination: action.destination,
    });
  }
  if (action.destination !== 'local' && !policy.cloudOptIn) {
    return ok({
      outcome: 'denied',
      reasonCode: 'AUTH_REQUIRED',
      policyVersion: policy.policyVersion,
      destination: action.destination,
    });
  }
  if (action.destination !== 'local' && !policy.allowedCloudProviders.includes(action.destination)) {
    return ok({
      outcome: 'denied',
      reasonCode: 'POLICY_DENIED',
      policyVersion: policy.policyVersion,
      destination: action.destination,
    });
  }
  if (action.destination !== 'local') {
    const allowedDataClasses = policy.allowedCloudDataClassesByProvider[action.destination] ?? [];
    if (action.dataClasses.length === 0
      || action.dataClasses.some((dataClass) => dataClass === 'secret' || !allowedDataClasses.includes(dataClass))) {
      return ok({
        outcome: 'denied',
        reasonCode: 'DATA_CLASS_DENIED',
        policyVersion: policy.policyVersion,
        destination: action.destination,
      });
    }
  }
  return ok({
    outcome: 'allowed',
    reasonCode: 'ALLOWED',
    policyVersion: policy.policyVersion,
    destination: action.destination,
  });
};
