import { domainError, type DomainError } from './errors.js';
import { err, ok, type Result } from './result.js';
import type { ContentDigest, RepoPath } from './workspace.js';
import type { SourceCoverage, SourceRequirements } from './source-coverage.js';
import type { StructuralKind } from './semantic.js';

export type CandidateId = string & { readonly __brand: 'CandidateId' };
export type RequestId = string & { readonly __brand: 'RetrievalRequestId' };
export type Generation = number & { readonly __brand: 'IndexGeneration' };
export type EvidenceId = string & { readonly __brand: 'EvidenceId' };
export type EvidenceReceiptId = string & { readonly __brand: 'EvidenceReceiptId' };
export type BundleId = string & { readonly __brand: 'ContextBundleId' };
/** The single code retrieval owner; shared by runtime and release evidence. */
export const nativeCodeRetrieval = {
  strategy: 'native_cbm',
  providerIdentities: {
    code_graph: 'codebase-memory/v0.12.1',
    structural: 'codebase-memory/v0.12.1:outline:v1',
  },
} as const;

export interface SourceRange {
  readonly startLine: number;
  readonly endLine: number;
  readonly startColumn?: number;
  readonly endColumn?: number;
}

export type CandidateFreshness = 'current' | 'stale' | 'changed_during_request' | 'unknown';

export type IndexCoverageFailureKind =
  | 'read_failed'
  | 'binary_source'
  | 'invalid_utf8'
  | 'digest_raced'
  | 'structural_failed'
  | 'digest_mismatch'
  | 'parser_partial'
  | 'unsupported_parser';

export interface IndexCoverageFailure {
  readonly repoPath: RepoPath;
  readonly kind: IndexCoverageFailureKind;
  readonly code?: string;
}

export interface IndexFileIdentity {
  readonly repoPath: RepoPath;
  readonly sourceDigest: ContentDigest;
  readonly candidateIds: readonly CandidateId[];
  /** Cheap observed state retained only as a cache/reuse discriminator. */
  readonly sizeBytes?: number;
  /** Structural parser/grammar identity; parser changes invalidate warm reuse. */
  readonly parserVersion?: string;
  /** Include/exclude scope identity; scope changes invalidate warm reuse. */
  readonly scopeFingerprint?: string;
}

export interface IndexCoverageSummary {
  readonly schemaVersion: 1;
  /** Digest of the immutable workspace snapshot metadata used for this scan. */
  readonly sourceSnapshotDigest: ContentDigest;
  /** Parser/grammar identity used for candidate extraction, never an observation epoch. */
  readonly parserVersion: string;
  readonly attemptedPaths: number;
  readonly indexedPaths: number;
  readonly policyExcludedPaths: number;
  readonly outOfScopePaths: number;
  readonly failedPaths: number;
  readonly failureCounts: Readonly<Record<IndexCoverageFailureKind, number>>;
  readonly failures: readonly IndexCoverageFailure[];
}

export interface RetrievalEvidence {
  readonly evidenceId: EvidenceId;
  /** Versioned, workspace-scoped delivery identity used for portable receipts. */
  readonly receiptId?: EvidenceReceiptId;
  readonly source: 'code' | 'structural' | 'lsp' | 'documentation' | 'memory' | 'history';
  readonly citation: string;
  readonly content: string;
  readonly sourceDigest?: ContentDigest;
  readonly proofClass: 'direct' | 'derived' | 'uncertain';
  readonly freshness: CandidateFreshness;
  readonly sourceRevision?: string;
  readonly sourceTimestampMs?: number;
  /** Compact structural identity used by locate-mode delivery. */
  readonly structuralKind?: StructuralKind;
  readonly structuralName?: string;
  readonly structuralLanguage?: string;
  readonly structuralExported?: boolean;
  /** A provider-supplied claim topic; absence means no conflict inference. */
  readonly conflictKey?: string;
  readonly conflictValue?: string;
  /** Compact outline for explicitly reachable legacy host handles only; never imply an unavailable model tool. */
  readonly contentDelivery?: 'expand' | 'known_reference';
  /** Exact source bytes omitted because already in the model-visible native input or covered by a stable evidence receipt. */
  readonly reusedContentBytes?: number;
  readonly originalSpanLines?: number;
  /** Legacy explicit host-only artifact handle; active Native Responses retrieval does not issue one. */
  readonly expansionHandle?: string;
  /** Exact verified AST span offset in the original artifact (UTF-8 bytes). */
  readonly expansionCursor?: string;
  /** Exact span byte count. Use with expansionCursor to avoid expanding entire files. */
  readonly expansionMaxBytes?: number;
  /** Total exact original size available behind the expansion handle. */
  readonly expansionTotalBytes?: number;
  /** Evidence ids represented by a stronger canonical delivery item. */
  readonly equivalentEvidenceIds?: readonly EvidenceId[];
}

export interface RetrievalConflict {
  readonly conflictKey: string;
  readonly evidenceIds: readonly EvidenceId[];
  readonly message: string;
}

export interface ContextBundle {
  readonly requestId: RequestId;
  /** Stable identity of query + evidence receipts; portable across Gateway clients. */
  readonly bundleId?: BundleId;
  /** Caller-supplied prior bundle this response logically supersedes. */
  readonly supersedesBundleId?: BundleId;
  readonly query: string;
  readonly evidence: readonly RetrievalEvidence[];
  readonly warnings: readonly string[];
  readonly partialSources: readonly string[];
  readonly complete: boolean;
  readonly sourceCoverage?: readonly SourceCoverage[];
  /** The authoritative source plan used to calculate `complete`. */
  readonly sourcePlan?: SourceRequirements;
  readonly conflicts?: readonly RetrievalConflict[];
  readonly indexCoverage?: IndexCoverageSummary;
  readonly deliveryMetrics?: ContextDeliveryMetrics;
}

export interface ContextDeliveryMetrics {
  readonly initialEvidenceBytes: number;
  readonly structuredContentBytes: number;
  readonly uniqueContentBytes: number;
  readonly duplicateContentBytes: number;
  /** Bytes replaced by a compact locate projection before receipt suppression. */
  readonly projectionBytesAvoided: number;
  /** Bytes actually sent as evidence bodies after known-evidence suppression. */
  readonly newContextBytes: number;
  /** Bytes intentionally omitted because the client supplied stable evidence receipts. */
  readonly reusedContextBytes: number;
  readonly duplicateContextBytesAvoided: number;
  readonly uniqueEvidenceCount: number;
  readonly expansionBytesAvailable: number;
  readonly expansionHandleCount: number;
}

export const makeRequestId = (value: string): Result<RequestId, DomainError> =>
  value.trim() === ''
    ? err(domainError('INVALID_RETRIEVAL', 'request_id', 'request id must not be empty'))
    : ok(value.trim() as RequestId);

export const makeEvidenceId = (value: string): Result<EvidenceId, DomainError> =>
  value.trim() === ''
    ? err(domainError('INVALID_RETRIEVAL', 'evidence_id', 'evidence id must not be empty'))
    : ok(value.trim() as EvidenceId);

export const mergeEvidence = (
  requestId: RequestId,
  query: string,
  evidence: readonly RetrievalEvidence[],
  warnings: readonly string[] = [],
  failedRequiredSources: readonly string[] = [],
): ContextBundle => {
  const conflictGroups = new Map<string, RetrievalEvidence[]>();
  for (const item of evidence) {
    if (item.conflictKey === undefined) continue;
    const group = conflictGroups.get(item.conflictKey) ?? [];
    group.push(item);
    conflictGroups.set(item.conflictKey, group);
  }
  const conflicts: RetrievalConflict[] = [];
  for (const [conflictKey, group] of conflictGroups) {
    const sources = new Set(group.map((item) => item.source));
    const claims = new Set(group.map((item) => item.conflictValue ?? item.content));
    // Contradictions across any two distinct source classes are relevant.
    // Do not infer a conflict for differing claims inside a single source.
    if (sources.size < 2 || claims.size < 2) continue;
    const evidenceIds = group.map((item) => item.evidenceId);
    conflicts.push({
      conflictKey,
      evidenceIds,
      message: `evidence sources disagree for ${conflictKey}`,
    });
  }
  const conflictWarnings = conflicts.map((conflict) => `conflict: ${conflict.message}`);
  const partialSources = [...new Set([...evidence.filter((item) => item.freshness !== 'current').map((item) => item.source), ...failedRequiredSources])];
  const allWarnings = [...new Set([
    ...warnings,
    ...conflictWarnings,
    ...evidence.flatMap((item) =>
      item.freshness === 'current' ? [] : [`${item.source}: ${item.freshness}`]),
  ])];
  return {
    requestId,
    query,
    // Delivery-level source-aware projection is intentionally separate from
    // merge: conflict detection must see every source claim before any
    // compacting or canonical-item selection occurs.
    evidence: [...new Map(evidence.map((item) => [JSON.stringify(item), item])).values()],
    warnings: allWarnings,
    partialSources,
    // A warning or contradiction is informative; missing/failed required sources
    // (partialSources) alone determine completeness.
    complete: partialSources.length === 0,
    ...(conflicts.length === 0 ? {} : { conflicts }),
  };
};
