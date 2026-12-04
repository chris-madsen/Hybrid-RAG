import { createHash } from 'node:crypto';
import { Effect } from 'effect';
import { domainError } from '../domain/errors.js';
import { err, ok } from '../domain/result.js';
import { makeEvidenceId, makeRequestId, mergeEvidence, type RetrievalEvidence } from '../domain/retrieval.js';
import type { ContextProvider, DocumentationPort, GitHistoryPort, MemorySearchPort } from '../application/ports.js';
import type { WorkspaceId } from '../domain/workspace.js';
import {
  initialSourceCoverage, legacySourceRequirements, requiredIncompleteSources,
  setSourceCoverage, sourceCoverageComplete, sourceIsRequested,
} from '../domain/source-coverage.js';

export interface NonCodeContextConfig {
  readonly workspaceId: WorkspaceId;
  readonly rootPath: string;
  readonly newRequestId: () => string;
  readonly documentation?: DocumentationPort;
  readonly memory?: MemorySearchPort;
  readonly history?: GitHistoryPort;
}

// Retain independent non-code source contracts without any code retrieval,
// source index, LSP session, automatic injection or agent-facing registration.
export const makeNonCodeContextProvider = (config: NonCodeContextConfig): ContextProvider => ({
  search: (input) => Effect.gen(function* () {
    if (input.workspaceId !== config.workspaceId) {
      return err(domainError('POLICY_DENIED', 'workspace_id', 'context provider belongs to another workspace'));
    }
    const requestId = makeRequestId(config.newRequestId());
    if (requestId._tag === 'Err') return requestId;
    const requested = input.sourceRequirements ?? {
      ...legacySourceRequirements({
        includeCode: input.includeCode ?? false,
        includeDocs: input.includeDocs,
        includeMemory: input.includeMemory,
      }),
      ...(input.includeHistory === true ? { history: { requirement: 'required' as const, allowed: true } } : {}),
    };
    const requirements = {
      ...requested,
      documentation: { ...requested.documentation, allowed: requested.documentation.allowed && input.includeDocs },
      memory: { ...requested.memory, allowed: requested.memory.allowed && input.includeMemory },
      ...(requested.history === undefined ? {} : {
        history: { ...requested.history, allowed: requested.history.allowed && input.includeHistory !== false },
      }),
    };
    let sourceCoverage = initialSourceCoverage(requirements);
    const evidence: RetrievalEvidence[] = [];
    const warnings: string[] = [];
    const failed: string[] = [];
    for (const source of ['code', 'structural', 'lsp'] as const) {
      const requirement = requirements[source];
      if (requirement !== undefined && sourceIsRequested(requirement)) {
        sourceCoverage = setSourceCoverage(sourceCoverage, source, 'unavailable', 'native_agent_owned');
        warnings.push(source + ': native agent owns code discovery');
        failed.push(source);
      }
    }
    if (input.includeDocs && sourceIsRequested(requirements.documentation)) {
      if (config.documentation === undefined) {
        warnings.push('documentation provider not configured');
        failed.push('documentation');
        if (sourceIsRequested(requirements.documentation)) {
          sourceCoverage = setSourceCoverage(sourceCoverage, 'documentation', 'unavailable', 'provider_not_configured');
        }
      } else {
        const documents = yield* config.documentation.search({
          workspaceId: input.workspaceId,
          query: input.query,
          topK: 5,
          requestId: requestId.value,
        });
        if (documents._tag === 'Err') {
          warnings.push('Vertex documentation unavailable: ' + documents.error.code);
          failed.push('documentation');
          if (sourceIsRequested(requirements.documentation)) {
            sourceCoverage = setSourceCoverage(
              sourceCoverage,
              'documentation',
              documents.error.code === 'POLICY_DENIED' ? 'denied' : 'unavailable',
              documents.error.code,
            );
          }
        } else {
          if (documents.value.some((item) => item.source !== 'documentation')) {
            return err(domainError('INVALID_EXTERNAL_RESPONSE', 'documentation', 'documentation provider returned another source class'));
          }
          evidence.push(...documents.value);
          if (documents.value.length === 0) {
            warnings.push('Vertex documentation corpus returned no contexts');
            failed.push('documentation');
            if (sourceIsRequested(requirements.documentation)) {
              sourceCoverage = setSourceCoverage(sourceCoverage, 'documentation', 'empty', 'no_contexts');
            }
          } else if (documents.value.some((item) => item.freshness !== 'current')) {
            failed.push('documentation');
            if (sourceIsRequested(requirements.documentation)) {
              sourceCoverage = setSourceCoverage(sourceCoverage, 'documentation', 'partial', 'freshness_not_current');
            }
          } else if (sourceIsRequested(requirements.documentation)) {
            sourceCoverage = setSourceCoverage(sourceCoverage, 'documentation', 'satisfied');
          }
        }
      }
    }
    if (sourceIsRequested(requirements.history ?? { requirement: 'not_requested', allowed: true })) {
      const historyRequirement = requirements.history
        ?? { requirement: 'not_requested' as const, allowed: true };
      if (config.history === undefined) {
        warnings.push('Git history provider not configured');
        failed.push('history');
        if (sourceIsRequested(historyRequirement)) {
          sourceCoverage = setSourceCoverage(sourceCoverage, 'history', 'unavailable', 'provider_not_configured');
        }
      } else {
        const history = yield* config.history.search({
          rootPath: config.rootPath,
          query: input.query,
          limit: 5,
          requestId: requestId.value,
        });
        if (history._tag === 'Err') {
          warnings.push('Git history unavailable: ' + history.error.code);
          failed.push('history');
          if (sourceIsRequested(historyRequirement)) {
            sourceCoverage = setSourceCoverage(sourceCoverage, 'history', history.error.code === 'POLICY_DENIED' ? 'denied' : 'unavailable', history.error.code);
          }
        } else {
          if (history.value.some((item) => item.source !== 'history')) {
            return err(domainError('INVALID_EXTERNAL_RESPONSE', 'history', 'history provider returned another source class'));
          }
          evidence.push(...history.value);
          if (sourceIsRequested(historyRequirement)) {
            sourceCoverage = setSourceCoverage(
              sourceCoverage,
              'history',
              history.value.length === 0 ? 'empty' : history.value.some((item) => item.freshness !== 'current') ? 'partial' : 'satisfied',
              history.value.length === 0 ? 'no_matching_commits' : history.value.some((item) => item.freshness !== 'current') ? 'freshness_not_current' : undefined,
            );
          }
          if (history.value.length === 0) failed.push('history');
        }
      }
    }

    if (input.includeMemory && sourceIsRequested(requirements.memory)) {
      if (config.memory === undefined) {
        warnings.push('memory provider not configured');
        failed.push('memory');
        if (sourceIsRequested(requirements.memory)) {
          sourceCoverage = setSourceCoverage(sourceCoverage, 'memory', 'unavailable', 'provider_not_configured');
        }
      } else {
        const memories = yield* config.memory.search({
          workspaceId: input.workspaceId,
          query: input.query,
          includeOriginal: false,
          requestId: requestId.value,
        });
        if (memories._tag === 'Err') {
          warnings.push('temporal memory unavailable: ' + memories.error.code);
          failed.push('memory');
          if (sourceIsRequested(requirements.memory)) {
            sourceCoverage = setSourceCoverage(
              sourceCoverage,
              'memory',
              memories.error.code === 'POLICY_DENIED' ? 'denied' : 'unavailable',
              memories.error.code,
            );
          }
        } else {
          if (memories.value.hits.some((hit) => hit.episode.workspaceId !== config.workspaceId || hit.episode.tombstoned)) {
            return err(domainError('POLICY_DENIED', 'memory', 'memory provider returned foreign or retired evidence'));
          }
          // Conflicting decisions are informative, never silently dropped or
          // converted into a fabricated claim from a different source.
          warnings.push(...memories.value.conflicts.map((conflict) => 'memory conflict: ' + conflict));
          const boundedMemoryEvidence = memories.value.evidenceCompleteness === 'provider_bounded_top_k';
          if (boundedMemoryEvidence) {
            warnings.push('memory: provider_bounded_top_k does not establish exhaustive history');
            failed.push('memory');
          }
          if (sourceIsRequested(requirements.memory)) {
            sourceCoverage = setSourceCoverage(
              sourceCoverage,
              'memory',
              boundedMemoryEvidence ? 'partial' : 'satisfied',
              boundedMemoryEvidence ? 'provider_bounded_top_k' : undefined,
            );
          }
          for (const hit of memories.value.hits) {
            const evidenceId = makeEvidenceId('memory-' + createHash('sha256')
              .update([
                hit.episode.episodeId,
                hit.episode.contentDigest,
                hit.episode.sourcePointer,
                hit.matchingExcerpt,
              ].join('\0'), 'utf8')
              .digest('hex'));
            if (evidenceId._tag === 'Err') return evidenceId;
            evidence.push({
              evidenceId: evidenceId.value,
              source: 'memory',
              citation: hit.episode.sourcePointer,
              content: hit.matchingExcerpt,
              sourceDigest: hit.episode.contentDigest,
              proofClass: 'derived',
              // "current" here means the Graphiti edge was linked back to
              // byte-verified immutable archive provenance, not current source code.
              freshness: 'current',
              sourceRevision: hit.episode.contentDigest,
              sourceTimestampMs: hit.episode.occurredAtMs,
            });
          }
        }
      }
    }
    const merged = mergeEvidence(requestId.value, input.query, evidence, warnings, failed);
    return ok({
      ...merged,
      sourcePlan: requirements,
      sourceCoverage,
      partialSources: requiredIncompleteSources(sourceCoverage),
      complete: sourceCoverageComplete(sourceCoverage),
    });
  }),
});
