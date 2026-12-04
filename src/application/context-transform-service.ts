// Type-only compatibility boundary for the retiring projection contract.
// No implementation: code discovery and context assembly belong to the native agent.
import type { Effect } from 'effect';
import type { DomainError } from '../domain/errors.js';
import type { Result } from '../domain/result.js';
import type { WorkspaceId } from '../domain/workspace.js';
import type { RetrievalEvidence } from '../domain/retrieval.js';

export interface AceTransformRequest {
  readonly schemaVersion: 1;
  readonly requestId: string;
  readonly sessionId: string;
  readonly turnId: string;
  readonly workspaceId: string;
  readonly query: string;
  readonly budgetTokens: number;
  readonly sourceObligations: {
    readonly required: readonly ['code'];
  };
  readonly intent?: string;
  readonly workingContext?: {
    readonly focusedPath?: string;
    readonly openPaths?: readonly string[];
    readonly focusedRange?: { readonly startLine: number; readonly endLine: number };
  };
  readonly knownBundleId?: string;
  readonly knownEvidenceIds?: readonly string[];
  /** Text actually visible in the current native Responses input, not opaque history. */
  readonly visibleNativeInputText?: readonly string[];
}

export interface AceTransformResult {
  readonly schemaVersion: 1;
  readonly requestId: string;
  readonly sessionId: string;
  readonly turnId: string;
  readonly workspaceId: WorkspaceId;
  readonly status: 'ready' | 'partial' | 'not_ready' | 'blocked';
  readonly contextText: string;
  readonly evidence: readonly RetrievalEvidence[];
  readonly selectedEvidenceIds: readonly string[];
  readonly omittedEvidenceIds: readonly string[];
  readonly estimatedTokens: number;
  /** Explicitly distinguishes a model-matched count from the fallback estimate. */
  readonly tokenCountMode: 'host_counter' | 'character_estimate';
  readonly sourceCommit?: string;
  readonly sourceManifestSha256?: string;
  readonly providerIdentities: Readonly<Record<string, string>>;
  readonly receiptId: string;
  /** Original provider trace request identity, distinct from the caller's transform request ID. */
  readonly providerRequestId: string;
  readonly limitations: readonly string[];
  /** Stable, source-redacted failure category for operator diagnostics. */
  readonly notReadyReason?: 'REQUIRED_CODE_COVERAGE_INCOMPLETE' | 'CONTEXT_BUDGET_TRUNCATED';
}

export interface ContextTransformService {
  readonly transform: (
    request: AceTransformRequest,
  ) => Effect.Effect<Result<AceTransformResult, DomainError>>;
}
