import { domainError, type DomainError } from './errors.js';
import { err, ok, type Result } from './result.js';
import type { ContentDigest, RepoPath, WorkspaceId } from './workspace.js';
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

export type NativeCbmSearchMode =
  | Readonly<{ _tag: 'bm25' }>
  | Readonly<{ _tag: 'semantic'; keywords: readonly string[] }>;

const nativeCbmSemanticStopWords = new Set([
  'a', 'about', 'above', 'after', 'again', 'against', 'all', 'am', 'an', 'and', 'any', 'are', 'as', 'at',
  'be', 'because', 'been', 'before', 'being', 'below', 'between', 'both', 'but', 'by', 'can', 'could',
  'did', 'do', 'does', 'doing', 'down', 'during', 'each', 'few', 'find', 'for', 'from', 'further',
  'had', 'has', 'have', 'having', 'he', 'her', 'here', 'hers', 'him', 'his', 'how', 'i', 'if', 'in',
  'into', 'is', 'it', 'its', 'just', 'may', 'might', 'more', 'most', 'must', 'my', 'no', 'nor', 'not',
  'of', 'off', 'on', 'once', 'only', 'or', 'other', 'our', 'ours', 'out', 'over', 'own', 'please',
  'request', 'should', 'show', 'so', 'some', 'such', 'task', 'tell', 'than', 'that', 'the', 'their',
  'them', 'then', 'there', 'these', 'they', 'this', 'those', 'through', 'to', 'too', 'under', 'until',
  'up', 'very', 'was', 'we', 'were', 'what', 'when', 'where', 'which', 'while', 'who', 'why', 'with',
  'would', 'you', 'your', 'describe', 'explain', 'identify', 'system',
  'а', 'без', 'более', 'бы', 'был', 'была', 'были', 'было', 'в', 'во', 'для', 'до', 'если', 'есть',
  'и', 'из', 'или', 'как', 'к', 'когда', 'кто', 'ли', 'либо', 'мы', 'на', 'над', 'не', 'но', 'о',
  'об', 'от', 'по', 'под', 'при', 'с', 'у', 'что', 'чтобы', 'это', 'этот', 'эта', 'эти', 'так',
  'также', 'то', 'уже', 'все', 'всё', 'всех', 'какой', 'какая', 'какие', 'почему', 'где', 'зачем',
  'нужно', 'надо', 'может', 'должен', 'объясни', 'найди', 'покажи',
]);

const hasNativeCbmExactLocator = (query: string): boolean =>
  /`[^`\r\n]+`/u.test(query)
  || /(?:^|[\s([{])(?:[\w.-]+[/\\])+[\w.-]+\.[A-Za-z0-9]{1,8}(?=$|[\s),;:])/u.test(query)
  || /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/u.test(query)
  || /\b[a-z_$][A-Za-z0-9_$]*_[A-Za-z0-9_$]*\b/u.test(query)
  || /\b[a-z_$][A-Za-z0-9_$]*[A-Z][A-Za-z0-9_$]*\b/u.test(query)
  || /\b[A-Za-z_$][A-Za-z0-9_$]*\s*\(\s*\)/u.test(query);

/**
 * DBC-03 intent routing for the pinned native CBM interface. Exact locators
 * stay on its free-text BM25 path; behavior-only text becomes the keyword
 * array required by semantic_query. CBM owns both rankings; ACE never fuses
 * or reranks the native result lists.
 */
const nativeCbmSemanticKeywordLimit = 4;

export const planNativeCbmSearchMode = (query: string): NativeCbmSearchMode => {
  const explicitConcept = /\bsemantic similarity to (?:the )?concept\s+[`"“]([^`"”\r\n]+)[`"”]/iu.exec(query)?.[1];
  if (explicitConcept === undefined && hasNativeCbmExactLocator(query)) return { _tag: 'bm25' };
  const tokens = (explicitConcept ?? query).normalize('NFKC').match(/[\p{L}\p{N}_]+/gu) ?? [];
  const seen = new Set<string>();
  const keywords = tokens.map((token) => token.toLowerCase())
    .filter((token) => token.length >= 3 && !nativeCbmSemanticStopWords.has(token))
    .filter((token) => {
      if (seen.has(token)) return false;
      seen.add(token);
      return true;
    });
  // CBM v0.12.1 computes min-cosine across every supplied keyword vector.
  // Limit semantic lookup to the first four content terms so unrelated or
  // unknown words in a long prompt cannot suppress an otherwise useful match.
  if (keywords.length === 0 || keywords.length > 32) return { _tag: 'bm25' };
  // An explicit bounded concept is the caller's semantic query, not the
  // incidental examples or prose surrounding it. Keep native ranking intact.
  return { _tag: 'semantic', keywords: keywords.slice(0, explicitConcept === undefined ? nativeCbmSemanticKeywordLimit : 8) };
};

export interface SourceRange {
  readonly startLine: number;
  readonly endLine: number;
  readonly startColumn?: number;
  readonly endColumn?: number;
}

export interface SemanticAnchorRange {
  readonly line: number;
  readonly byteColumn: number;
  readonly endLine: number;
  readonly endByteColumn: number;
}

export interface CodeCandidate {
  readonly candidateId: CandidateId;
  readonly workspaceId: WorkspaceId;
  readonly repoPath: RepoPath;
  readonly range: SourceRange;
  readonly symbolName?: string;
  /** native CBM-derived structural metadata retained for compact navigation delivery. */
  readonly structuralKind?: StructuralKind;
  readonly structuralLanguage?: string;
  readonly structuralExported?: boolean;
  /** Exact identifier range. Columns are one-based UTF-8 byte offsets; end is exclusive. */
  readonly semanticAnchor?: SemanticAnchorRange;
  readonly text: string;
  readonly sourceDigest: ContentDigest;
  readonly generation: Generation;
  readonly indexedAtMs: number;
  /** Optional explicit claim topic used for cross-source contradiction checks. */
  readonly conflictKey?: string;
  readonly conflictValue?: string;
  readonly invalidated: boolean;
}

export type CandidateFreshness = 'current' | 'stale' | 'changed_during_request' | 'unknown';

export interface RankedCandidate {
  readonly candidate: CodeCandidate;
  readonly score: number;
  readonly freshness: CandidateFreshness;
  readonly warning?: string;
}

export interface CurrentDigestLookup {
  readonly digestFor: (workspaceId: WorkspaceId, repoPath: RepoPath) => ContentDigest | undefined;
}

export interface CodeIndex {
  readonly generation: Generation;
  readonly candidates: readonly CodeCandidate[];
}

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
  readonly contentDelivery?: 'expand' | 'known_reference' | 'source_reference';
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

export interface RetrievalProvider {
  readonly name: string;
  readonly search: (query: string) => Result<readonly RetrievalEvidence[], DomainError>;
}

export const makeCandidateId = (value: string): Result<CandidateId, DomainError> =>
  value.trim() === ''
    ? err(domainError('INVALID_RETRIEVAL', 'candidate_id', 'candidate id must not be empty'))
    : ok(value.trim() as CandidateId);

export const makeRequestId = (value: string): Result<RequestId, DomainError> =>
  value.trim() === ''
    ? err(domainError('INVALID_RETRIEVAL', 'request_id', 'request id must not be empty'))
    : ok(value.trim() as RequestId);

export const makeEvidenceId = (value: string): Result<EvidenceId, DomainError> =>
  value.trim() === ''
    ? err(domainError('INVALID_RETRIEVAL', 'evidence_id', 'evidence id must not be empty'))
    : ok(value.trim() as EvidenceId);

const validRange = (range: SourceRange): boolean =>
  Number.isSafeInteger(range.startLine) &&
  Number.isSafeInteger(range.endLine) &&
  range.startLine >= 1 &&
  range.endLine >= range.startLine;

type CodeCandidateInput = Omit<
  CodeCandidate,
'invalidated' | 'structuralKind' | 'structuralLanguage' | 'structuralExported'
> & {
  /** External payload decoders may surface an absent optional field as undefined. */
  readonly structuralKind?: StructuralKind | undefined;
  readonly structuralLanguage?: string | undefined;
  readonly structuralExported?: boolean | undefined;
  readonly invalidated?: boolean;
};

export const makeCodeCandidate = (input: CodeCandidateInput): Result<CodeCandidate, DomainError> => {
  if (input.text.length === 0) return err(domainError('INVALID_RETRIEVAL', 'text', 'candidate text must not be empty'));
  if (!validRange(input.range)) return err(domainError('INVALID_RETRIEVAL', 'range', 'source range is invalid'));
  if (input.semanticAnchor !== undefined) {
    const anchor = input.semanticAnchor;
    if (![anchor.line, anchor.byteColumn, anchor.endLine, anchor.endByteColumn]
      .every((value) => Number.isSafeInteger(value) && value >= 1)
      || anchor.endLine < anchor.line
      || (anchor.endLine === anchor.line && anchor.endByteColumn <= anchor.byteColumn)) {
      return err(domainError('INVALID_RETRIEVAL', 'semantic_anchor', 'semantic anchor must be a positive non-empty one-based UTF-8 range'));
    }
  }
  const structuralKinds = new Set<StructuralKind>([
    'class', 'function', 'interface', 'type', 'enum', 'method', 'struct', 'trait',
    'impl', 'module', 'field', 'enum_variant', 'import', 'export', 'unknown',
  ]);
  if (input.structuralKind !== undefined && !structuralKinds.has(input.structuralKind)) {
    return err(domainError('INVALID_RETRIEVAL', 'structural_kind', 'candidate structural kind is invalid'));
  }
  if (input.structuralLanguage !== undefined && input.structuralLanguage.trim().length === 0) {
    return err(domainError('INVALID_RETRIEVAL', 'structural_language', 'candidate structural language must not be empty'));
  }
  if (!Number.isSafeInteger(input.generation) || input.generation < 1) {
    return err(domainError('INVALID_RETRIEVAL', 'generation', 'index generation must be positive'));
  }
  const {
    structuralKind,
    structuralLanguage,
    structuralExported,
    invalidated,
    ...base
  } = input;
  return ok({
    ...base,
    ...(structuralKind === undefined ? {} : { structuralKind }),
    ...(structuralLanguage === undefined ? {} : { structuralLanguage }),
    ...(structuralExported === undefined ? {} : { structuralExported }),
    invalidated: invalidated ?? false,
  });
};

export const createCodeIndex = (generation: number, candidates: readonly CodeCandidate[] = []): Result<CodeIndex, DomainError> => {
  if (!Number.isSafeInteger(generation) || generation < 1) {
    return err(domainError('INVALID_RETRIEVAL', 'generation', 'index generation must be positive'));
  }
  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (seen.has(candidate.candidateId)) return err(domainError('INVALID_RETRIEVAL', 'candidate_id', 'duplicate candidate id'));
    seen.add(candidate.candidateId);
  }
  return ok({ generation: generation as Generation, candidates: [...candidates] });
};

export const indexCandidate = (index: CodeIndex, candidate: CodeCandidate): Result<CodeIndex, DomainError> => {
  if (index.candidates.some((item) => item.candidateId === candidate.candidateId)) {
    return err(domainError('INVALID_RETRIEVAL', 'candidate_id', 'candidate already exists'));
  }
  return ok({ ...index, candidates: [...index.candidates, candidate] });
};

export const invalidatePath = (index: CodeIndex, repoPath: RepoPath): CodeIndex => ({
  ...index,
  candidates: index.candidates.map((candidate) =>
    candidate.repoPath === repoPath ? { ...candidate, invalidated: true } : candidate),
});

const queryTerms = (query: string): readonly string[] =>
  [...new Set(query.toLocaleLowerCase().split(/[^\p{L}\p{N}_$.-]+/u).filter((term) => term.length > 0))];

export const searchCode = (
  index: CodeIndex,
  workspaceId: WorkspaceId,
  query: string,
  current: CurrentDigestLookup,
): readonly RankedCandidate[] => {
  const terms = queryTerms(query);
  return index.candidates
    .filter((candidate) => candidate.workspaceId === workspaceId && !candidate.invalidated)
    .map((candidate) => {
      const haystack = `${candidate.symbolName ?? ''} ${candidate.repoPath} ${candidate.text}`.toLocaleLowerCase();
      const exactIdentifier = candidate.symbolName !== undefined && terms.includes(candidate.symbolName.toLocaleLowerCase());
      const matched = terms.filter((term) => haystack.includes(term)).length;
      const score = (exactIdentifier ? 100 : 0) + matched / Math.max(terms.length, 1);
      const observed = current.digestFor(workspaceId, candidate.repoPath);
      const freshness: CandidateFreshness = observed === undefined
        ? 'unknown'
        : observed === candidate.sourceDigest ? 'current' : 'stale';
      return {
        candidate,
        score,
        freshness,
        ...(freshness === 'stale' ? { warning: 'indexed digest differs from current source' } : {}),
      };
    })
    .filter((candidate) => candidate.score > 0)
    .sort((left, right) => right.score - left.score || left.candidate.repoPath.localeCompare(right.candidate.repoPath));
};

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

export const unavailableProvider = (name: string, reason: string): RetrievalProvider => ({
  name,
  search: () => err(domainError('UNSUPPORTED_PROVIDER', name, reason)),
});

export const evidenceFromCandidate = (item: RankedCandidate, id: EvidenceId): RetrievalEvidence => ({
  evidenceId: id,
  source: 'code',
  citation: `${item.candidate.repoPath}:${item.candidate.range.startLine}-${item.candidate.range.endLine}`,
  content: item.candidate.text,
  sourceDigest: item.candidate.sourceDigest,
  proofClass: item.freshness === 'current' ? 'direct' : 'uncertain',
  freshness: item.freshness,
  sourceRevision: item.candidate.sourceDigest,
  sourceTimestampMs: item.candidate.indexedAtMs,
  ...(item.candidate.structuralKind === undefined ? {} : { structuralKind: item.candidate.structuralKind }),
  ...(item.candidate.symbolName === undefined ? {} : { structuralName: item.candidate.symbolName }),
  ...(item.candidate.structuralLanguage === undefined ? {} : { structuralLanguage: item.candidate.structuralLanguage }),
  ...(item.candidate.structuralExported === undefined ? {} : { structuralExported: item.candidate.structuralExported }),
  ...(item.candidate.conflictKey === undefined ? {} : { conflictKey: item.candidate.conflictKey }),
  ...(item.candidate.conflictValue === undefined ? {} : { conflictValue: item.candidate.conflictValue }),
});
