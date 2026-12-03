import { isAbsolute, relative, resolve, sep } from 'node:path';
import { Effect } from 'effect';
import { domainError, type DomainError } from '../domain/errors.js';
import { err, ok, type Result } from '../domain/result.js';
import type { CodeCandidate, NativeCbmSearchMode, RankedCandidate } from '../domain/retrieval.js';
import type { CodeGraphCandidatePort, ProviderTraceSink } from '../application/ports.js';
import type { RepoPath } from '../domain/workspace.js';
import { makeCodebaseMemoryCli } from './codebase-memory-cli.js';

/**
 * Thin adapter for the upstream Codebase Memory CLI, v0.12.1.
 *
 * CBM, not ACE, owns parsing, indexing, semantic retrieval and graph edges.
 * ACE consumes only file/symbol names returned by CBM. The evidence bytes and
 * digests still come from ACE's independently verified workspace snapshot.
 * In particular, these hints are NEVER accepted as direct source evidence.
 *
 * Upstream: DeusData / Codebase Memory, pinned native v0.12.1.
 */
export interface CodebaseMemoryOptions {
  readonly rootPath: string;
  readonly command?: string;
  /** Optional executable prefix arguments (for contract fixtures). */
  readonly args?: readonly string[];
  readonly timeoutMs?: number;
  readonly indexTimeoutMs?: number;
  readonly trace?: ProviderTraceSink;
  /** Immutable, digest-verified ACE candidates from the last published index. */
  readonly candidates: () => readonly CodeCandidate[];
}

export interface CodebaseMemoryGraph extends CodeGraphCandidatePort {
  /** Must complete after source changes and before this graph can be exposed. */
  readonly reindex: () => Effect.Effect<Result<void, DomainError>>;
  /** False after CLI failure, during index mutation or after shutdown. */
  readonly isIndexed: () => boolean;
  /** Cancel native I/O; the caller owns the surrounding transaction fence. */
  readonly suspend: () => Promise<void>;
  readonly resume: () => void;
  /** Upstream file declaration inventory; parser stays entirely in native CBM. */
  readonly outline: (filePath: RepoPath) => Effect.Effect<Result<readonly NativeOutlineRow[], DomainError>>;
  readonly trace: (qualifiedName: string) => Effect.Effect<Result<unknown, DomainError>>;
  readonly queryGraph: (cypher: string) => Effect.Effect<Result<unknown, DomainError>>;
  readonly detectChanges: (baseBranch?: string) => Effect.Effect<Result<unknown, DomainError>>;
  /** Stop active CLI operations during Gateway shutdown. */
  readonly close: () => Promise<void>;
}

export interface NativeOutlineRow {
  readonly name: string;
  readonly label: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly qualifiedName: string;
}

export const parseCodebaseMemoryFileOutline = (
  file: RepoPath,
  value: unknown,
): readonly NativeOutlineRow[] | undefined => {
  const o = object(value);
  if (o === undefined || o.file_path !== file || !Array.isArray(o.cols)
    || !Array.isArray(o.rows) || typeof o.total !== 'number'
    || typeof o.has_more !== 'boolean' || o.has_more) return undefined;
  const ni = o.cols.indexOf('name'), li = o.cols.indexOf('label');
  const ri = o.cols.indexOf('lines'), qi = o.cols.indexOf('qn');
  if ([ni, li, ri, qi].some(i => i < 0)) return undefined;
  const rows: NativeOutlineRow[] = [];
  for (const row of o.rows) {
    if (!Array.isArray(row) || typeof row[ni] !== 'string'
      || typeof row[li] !== 'string' || typeof row[ri] !== 'string'
      || typeof row[qi] !== 'string') return undefined;
    const match = /^(\d+)-(\d+)$/u.exec(row[ri]);
    if (!match) continue; // Non-source graph nodes have no byte-addressable range.
    const startLine = Number(match[1]), endLine = Number(match[2]);
    if (!Number.isSafeInteger(startLine) || !Number.isSafeInteger(endLine)
      || startLine < 1 || endLine < startLine) return undefined;
    rows.push({ name: row[ni], label: row[li], startLine, endLine, qualifiedName: row[qi] });
  }
  return rows;
};

interface NativeGraphRow {
  readonly qn: string;
  readonly file: RepoPath;
  readonly score: number;
}

const object = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;

const ownedPath = (root: string, value: string): RepoPath | undefined => {
  const path = isAbsolute(value) ? relative(root, resolve(value)) : value;
  // External provider paths are not an authorization boundary. Reject any
  // absolute escape, traversal, empty path, or platform-specific separator.
  const segments = path.split(/[\\/]/u);
  if (!path || path === '.' || segments.some((part) => part === '..' || part === '')
    || path.startsWith(sep) || /^[A-Za-z]:/u.test(path) || path.includes('\0')) return undefined;
  return path.replace(/\\/gu, '/') as RepoPath;
};

const semanticRows = (root: string, response: unknown): readonly NativeGraphRow[] | undefined => {
  const semantic = object(object(response)?.semantic);
  if (semantic === undefined || !Array.isArray(semantic.cols) || !Array.isArray(semantic.rows)) return undefined;
  const columns = semantic.cols;
  if (!columns.every((col) => typeof col === 'string')) return undefined;
  const qi = columns.indexOf('qn');
  const fi = columns.indexOf('file');
  const si = columns.indexOf('score');
  if (qi < 0 || fi < 0 || si < 0) return undefined;
  const rows: NativeGraphRow[] = [];
  for (const row of semantic.rows) {
    if (!Array.isArray(row) || typeof row[qi] !== 'string' || typeof row[fi] !== 'string'
      || typeof row[si] !== 'number' || !Number.isFinite(row[si])) return undefined;
    const file = ownedPath(root, row[fi]);
    if (file === undefined) continue;
    rows.push({ qn: row[qi], file, score: row[si] });
  }
  return rows;
};

/** Native CBM BM25 returns {cols:[qn,label,file,lines,rank],rows:[...]}.
 * Preserve its native ordering; negate SQLite's lower-is-better rank only for
 * the candidate score interface (the caller reassigns shortlist ranks).
 */
const lexicalRows = (root: string, response: unknown): readonly NativeGraphRow[] | undefined => {
  const obj = object(response);
  if (obj === undefined || !Array.isArray(obj.cols) || !Array.isArray(obj.rows)) return undefined;
  const qi = obj.cols.indexOf('qn');
  const fi = obj.cols.indexOf('file');
  const ri = obj.cols.indexOf('rank');
  if (qi < 0 || fi < 0 || ri < 0) return undefined;
  const rows: NativeGraphRow[] = [];
  for (const row of obj.rows) {
    if (!Array.isArray(row) || typeof row[qi] !== 'string' || typeof row[fi] !== 'string'
      || typeof row[ri] !== 'number' || !Number.isFinite(row[ri])) return undefined;
    const file = ownedPath(root, row[fi]);
    if (file !== undefined) rows.push({ qn: row[qi], file, score: -row[ri] });
  }
  return rows;
};

/** Public for provider-contract tests; this does not implement a graph/query algorithm. */
export const parseCodebaseMemorySemanticRows = semanticRows;
export const parseCodebaseMemoryLexicalRows = lexicalRows;

/** Native query_graph always reports columns/rows; file values need validation. */
interface NativeGraphTarget {
  readonly file: RepoPath;
  readonly qn?: string;
}

/** Decode only explicit graph-returned file and qualified-symbol identity. */
export const nativeQueryGraphTargets = (
  root: string,
  value: unknown,
): readonly NativeGraphTarget[] | undefined => {
  const o = object(value);
  if (o === undefined || !Array.isArray(o.columns) || !Array.isArray(o.rows)) return undefined;
  const index = o.columns.indexOf('file');
  const qnIndex = o.columns.indexOf('qn');
  if (index < 0) return undefined;
  const targets: NativeGraphTarget[] = [];
  for (const row of o.rows) {
    if (!Array.isArray(row) || typeof row[index] !== 'string') return undefined;
    const file = ownedPath(root, row[index]);
    if (file === undefined) continue;
    const qn = qnIndex < 0 ? undefined : row[qnIndex];
    targets.push({
      file, ...(typeof qn === 'string' && qn.length > 0 ? { qn } : {}),
    });
  }
  return targets;
};

/** File-only decoder retained for source-ownership and native contract tests. */
export const nativeQueryGraphFiles = (root: string, value: unknown): readonly RepoPath[] | undefined =>
  nativeQueryGraphTargets(root, value)?.map((node) => node.file);

/**
 * CBM graph nodes are identified by qualified name, not a short symbol name.
 * Match the upstream outline's exact line identity to a verified ACE chunk.
 * Unresolved/ambiguous symbols are deliberately not assigned to the first
 * same-named declaration in the file.
 */
export const nativeQualifiedSymbolCandidate = <T extends Pick<CodeCandidate, 'symbolName' | 'range'>>(
  candidates: readonly T[],
  qualifiedName: string,
  outline: readonly NativeOutlineRow[],
): T | undefined => {
  const definitions = outline.filter((entry) => entry.qualifiedName === qualifiedName);
  if (definitions.length !== 1) return undefined;
  const native = definitions[0]!;
  const matches = candidates.filter((candidate) => candidate.symbolName === native.name
    && candidate.range.startLine === native.startLine);
  return matches.length === 1 ? matches[0] : undefined;
};

const matchesName = (qualifiedName: string, name: string): boolean =>
  qualifiedName === name || qualifiedName.endsWith('.' + name)
  || qualifiedName.endsWith('#' + name) || qualifiedName.endsWith('/' + name);

export const makeCodebaseMemoryGraph = (options: CodebaseMemoryOptions): CodebaseMemoryGraph => {
  const root = resolve(options.rootPath);
  let project: string | undefined;
  let generation = 0;
  let closed = false;
  const invalidate = (): void => { project = undefined; generation += 1; };
  let reindexing: Promise<Result<void, DomainError>> | undefined;
  const transport = makeCodebaseMemoryCli({
    rootPath: root,
    ...(options.command === undefined ? {} : { command: options.command }),
    ...(options.args === undefined ? {} : { args: options.args }),
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    ...(options.indexTimeoutMs === undefined ? {} : { indexTimeoutMs: options.indexTimeoutMs }),
    ...(options.trace === undefined ? {} : { trace: options.trace }),
    // A CLI failure must never serve graph hints from the prior generation.
    // Explicit reindex is required before candidates can be reused.
    onLost: invalidate,
  });
  const invoke = transport.invoke;

  const reindex = (): Effect.Effect<Result<void, DomainError>> => Effect.promise(async () => {
    if (closed) return err(domainError('NOT_READY', 'codebase_memory', 'native graph is closed'));
    if (reindexing !== undefined) return reindexing;
    // Do not expose the previous project's graph while an updated ACE snapshot
    // is being published. CBM indexes locally and handles incremental changes.
    invalidate();
    const indexingGeneration = generation;
    reindexing = (async () => {
      const indexed = await invoke('index_repository', {
        repo_path: root,
        mode: 'full',
        persistence: false,
      });
      if (indexed._tag === 'Err') return indexed;
      const record = object(indexed.value);
      const name = record?.project;
      if (typeof name !== 'string' || name.length === 0 || record?.status !== 'indexed') {
        return err(domainError('NOT_READY', 'codebase_memory', 'Codebase Memory did not confirm a completed index'));
      }
      if (closed || generation !== indexingGeneration) {
        return err(domainError('NOT_READY', 'codebase_memory', 'native graph invalidated during indexing'));
      }
      project = name;
      return ok(undefined);
    })();
    try {
      return await reindexing;
    } finally {
      reindexing = undefined;
    }
  });

  const published = (expectedGeneration: number): boolean =>
    !closed && project !== undefined && reindexing === undefined && generation === expectedGeneration;
  const invalidatedPublication = () =>
    err(domainError('NOT_READY', 'codebase_memory', 'native graph invalidated during retrieval'));

  const outline = (filePath: RepoPath): Effect.Effect<Result<readonly NativeOutlineRow[], DomainError>> =>
    Effect.promise(async () => {
      const indexedProject = project;
      const expectedGeneration = generation;
      if (indexedProject === undefined || !published(expectedGeneration)) {
        return err(domainError('NOT_READY', 'codebase_memory', 'native graph must be indexed before extracting symbols'));
      }
      const rows: NativeOutlineRow[] = [];
      // Native API has stable pagination; no truncated file can silently be
      // considered fully indexed. The cap is an explicit coverage failure.
      for (let offset = 0; offset < 4000; offset += 200) {
        if (!published(expectedGeneration)) return invalidatedPublication();
        const output = await invoke('get_file_outline', {
          project: indexedProject, file_path: filePath, limit: 200, offset, format: 'json',
        });
        if (output._tag === 'Err') return output;
        if (!published(expectedGeneration)) return invalidatedPublication();
        const o = object(output.value);
        if (o === undefined || o.file_path !== filePath || !Array.isArray(o.cols)
          || !Array.isArray(o.rows) || typeof o.has_more !== 'boolean') {
          return err(domainError('INVALID_EXTERNAL_RESPONSE', 'codebase_memory.outline', 'invalid native file outline'));
        }
        // Per-page parse must not pretend an incomplete page is complete.
        const page = parseCodebaseMemoryFileOutline(filePath, { ...o, has_more: false });
        if (page === undefined) return err(domainError('INVALID_EXTERNAL_RESPONSE', 'codebase_memory.outline', 'invalid native outline table'));
        rows.push(...page);
        if (!o.has_more) return ok(rows);
        if (o.rows.length === 0) break;
      }
      return err(domainError('NOT_READY', 'codebase_memory.outline', 'native file outline exceeded bounded pagination'));
    });
  const invokeGraph = (tool: 'trace_path' | 'query_graph' | 'detect_changes', args: Readonly<Record<string, unknown>>) =>
    Effect.promise(async () => {
      const indexedProject = project;
      const expectedGeneration = generation;
      if (indexedProject === undefined || !published(expectedGeneration)) return invalidatedPublication();
      const result = await invoke(tool, { ...args, project: indexedProject });
      if (result._tag === 'Err') return result;
      return published(expectedGeneration) ? result : invalidatedPublication();
    });
  const trace: CodebaseMemoryGraph['trace'] = (qualifiedName) =>
    invokeGraph('trace_path', { function_name: qualifiedName, direction: 'both',
      depth: 2, limit: 24, format: 'json', max_output_tokens: 4096 });
  const queryGraph: CodebaseMemoryGraph['queryGraph'] = (cypher) =>
    invokeGraph('query_graph', { query: cypher, max_rows: 50, format: 'json', max_output_tokens: 6000 });
  const detectChanges: CodebaseMemoryGraph['detectChanges'] = (baseBranch) =>
    invokeGraph('detect_changes', { ...(baseBranch ? { base_branch: baseBranch } : {}), scope: 'impact',
      direction: 'both', depth: 2, format: 'json' });

  const isNativeCbmSearchMode = (mode: unknown): mode is NativeCbmSearchMode => {
    const value = object(mode);
    if (value?._tag === 'bm25') return true;
    return value?._tag === 'semantic'
      && Array.isArray(value.keywords)
      && value.keywords.length > 0
      && value.keywords.length <= 32
      && value.keywords.every((keyword) =>
        typeof keyword === 'string' && keyword.length > 0
        && keyword.trim() === keyword && !/\\s/u.test(keyword));
  };

  const searchRows = async (query: string, mode: NativeCbmSearchMode, limit: number,
    resolveCandidate: (target: NativeGraphRow) => Promise<CodeCandidate | undefined>,
    expectedGeneration: number, requestId?: string): Promise<Result<readonly RankedCandidate[], DomainError>> => {
    if (project === undefined || reindexing !== undefined) {
      return err(domainError('NOT_READY', 'codebase_memory', 'Codebase Memory index is not ready for the published source'));
    }
    const semanticMode = mode._tag === 'semantic';
    const pageSize = 20;
    const maxNativeRows = 500;
    const combined: RankedCandidate[] = [];
    const seen = new Set<string>();
    let hasMore = false;
    let previousTotal: number | undefined;
    let previousTotalRelation: string | undefined;
    let continuationUnavailable = false;
    let offset = 0;
    while (offset < maxNativeRows && combined.length < limit) {
      if (closed || project === undefined || reindexing !== undefined || generation !== expectedGeneration) {
        return err(domainError('NOT_READY', 'codebase_memory', 'native graph invalidated during paged retrieval'));
      }
      const pageLimit = Math.min(pageSize, maxNativeRows - offset);
      const request = mode._tag === 'semantic'
        ? {
          project,
          semantic_query: [...mode.keywords],
          semantic_limit: pageLimit,
          semantic_offset: offset,
          format: 'json',
          max_output_tokens: 8192,
        }
        : { project, query, limit: pageLimit, offset, format: 'json', max_output_tokens: 8192 };
      const response = await transport.invoke('search_graph', request, requestId);
      if (response._tag === 'Err') return response;
      const page = object(response.value);
      const semanticPage = semanticMode ? object(page?.semantic) : undefined;
      const rows = semanticMode ? semanticPage?.rows : page?.rows;
      const hits = semanticMode ? semanticRows(root, response.value) : lexicalRows(root, response.value);
      if (hits === undefined || !Array.isArray(rows) || rows.length > pageLimit) {
        return err(domainError('UNSUPPORTED_PROVIDER', 'codebase_memory', semanticMode
          ? 'Codebase Memory did not return its documented semantic result table'
          : 'Codebase Memory did not return its documented BM25 result table'));
      }

      const pageHasMore = semanticMode ? page?.semantic_has_more : page?.has_more;
      const total = semanticMode ? page?.semantic_total : page?.total;
      const totalRelation = semanticMode ? page?.semantic_total_relation : page?.total_relation;
      const returned = semanticMode ? page?.semantic_returned : page?.returned;
      const nextOffset = semanticMode ? page?.semantic_next_offset : page?.next_offset;
      const terminalOffset = offset + rows.length;
      const saturated = semanticMode && (page?.semantic_engine_saturated === true
        || page?.semantic_continuation_unavailable === true);
      const saturationFieldsValid = !semanticMode
        || ((page?.semantic_engine_saturated === undefined || typeof page.semantic_engine_saturated === 'boolean')
          && (page?.semantic_continuation_unavailable === undefined
            || typeof page.semantic_continuation_unavailable === 'boolean'));
      const stableTotal = previousTotal === undefined
        || (total === previousTotal && totalRelation === previousTotalRelation);
      // v0.12.1 materializes semantic_offset + semantic_limit + 1
      // ranked hits. A lower bound may grow or become exact; it cannot
      // shrink, and an exact total must remain exact within this generation.
      const consistentTotal = !semanticMode || previousTotalRelation === 'eq'
        ? stableTotal
        : previousTotal === undefined || (typeof total === 'number' && total >= previousTotal);
      const paginationFailure = (message: string) =>
        err(domainError('INVALID_EXTERNAL_RESPONSE', 'codebase_memory.search_graph', message));
      const semanticMetadataSummary = [
        'offset=' + offset,
        'total=' + (typeof total === 'number' && Number.isSafeInteger(total) ? total : 'invalid'),
        'relation=' + (totalRelation === 'eq' || totalRelation === 'gte' ? totalRelation : 'invalid'),
        'returned=' + (typeof returned === 'number' && Number.isSafeInteger(returned) ? returned : 'invalid'),
        'rows=' + rows.length,
        'hasMore=' + (typeof pageHasMore === 'boolean' ? pageHasMore : 'invalid'),
        'next=' + (typeof nextOffset === 'number' && Number.isSafeInteger(nextOffset) ? nextOffset : 'invalid'),
        'saturated=' + saturated,
        'previousTotal=' + (previousTotal ?? 'none'),
      ].join(',');
      if (typeof total !== 'number' || !Number.isSafeInteger(total) || total < terminalOffset
        || (totalRelation !== 'eq' && totalRelation !== 'gte')
        || typeof returned !== 'number' || !Number.isSafeInteger(returned) || returned !== rows.length
        || typeof pageHasMore !== 'boolean' || !saturationFieldsValid
        || !consistentTotal) {
        return paginationFailure(semanticMode
          ? 'native semantic pagination metadata is missing or contradictory (' + semanticMetadataSummary + ')'
          : 'native BM25 pagination metadata is missing or contradictory');
      }
      if (semanticMode) {
        if ((pageHasMore && total <= terminalOffset)
          || (totalRelation === 'eq' && pageHasMore !== (total > terminalOffset))
          || (!pageHasMore && total > terminalOffset && !saturated)
          || (saturated && (pageHasMore || totalRelation !== 'gte'))) {
          return paginationFailure('native semantic pagination metadata is missing or contradictory ('
            + semanticMetadataSummary + ')');
        }
      } else if (page?.count !== rows.length || page?.search_mode !== 'bm25'
        || typeof page?.truncated !== 'boolean'
        || pageHasMore !== (total > terminalOffset)
        || ((pageHasMore || totalRelation === 'gte') && page.truncated !== true)) {
        return paginationFailure('native BM25 pagination metadata is missing or contradictory');
      }
      previousTotal = total;
      previousTotalRelation = totalRelation;
      hasMore = pageHasMore;
      if (hasMore && rows.length === 0) {
        return err(domainError('EXTERNAL_UNAVAILABLE', 'codebase_memory.search_graph',
          'native continuation requires a non-empty result page'));
      }
      if (!semanticMode && !hasMore && page?.truncated === true) {
        return err(domainError('EXTERNAL_UNAVAILABLE', 'codebase_memory.search_graph',
          'native BM25 response is truncated without a continuation page'));
      }
      if (hasMore && (!Number.isSafeInteger(nextOffset) || Number(nextOffset) <= offset
        || Number(nextOffset) !== terminalOffset)) {
        return err(domainError('INVALID_EXTERNAL_RESPONSE', 'codebase_memory.search_graph',
          'native continuation cursor is malformed or non-advancing'));
      }
      const pageCannotContinue = semanticMode && (saturated || (totalRelation === 'gte' && !hasMore));
      for (const hit of hits) {
        if (combined.length >= limit) break;
        const candidate = await resolveCandidate(hit);
        if (candidate === undefined || seen.has(candidate.candidateId)) continue;
        seen.add(candidate.candidateId);
        combined.push({ candidate, score: hit.score, freshness: 'unknown' });
      }
      if (pageCannotContinue && combined.length < limit) {
        continuationUnavailable = true;
        break;
      }
      if (!hasMore) break;
      offset = Number(nextOffset);
    }
    if (continuationUnavailable) {
      return err(domainError('EXTERNAL_UNAVAILABLE', 'codebase_memory.search_graph',
        'native semantic candidate window is incomplete and cannot be paged further'));
    }
    if (hasMore && offset >= maxNativeRows && combined.length < limit) {
      return err(domainError('EXTERNAL_UNAVAILABLE', 'codebase_memory.search_graph',
        'native result row bound was reached before the requested candidate shortlist was filled'));
    }
    return ok(combined);
  };

  const search: CodeGraphCandidatePort['search'] = (input) => Effect.promise(async () => {
    if (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 100) {
      return err(domainError('INVALID_INPUT', 'limit', 'Codebase Memory search limit must be between 1 and 100'));
    }
    if (!isNativeCbmSearchMode(input.mode)) {
      return err(domainError('INVALID_INPUT', 'mode', 'Codebase Memory search mode is invalid'));
    }
    const searchGeneration = generation;
    const candidatesByFile = new Map<RepoPath, CodeCandidate[]>();
    for (const candidate of options.candidates()) {
      const list = candidatesByFile.get(candidate.repoPath) ?? [];
      list.push(candidate);
      candidatesByFile.set(candidate.repoPath, list);
    }
    const outlineCache = new Map<RepoPath, readonly NativeOutlineRow[] | undefined>();
    const sourceCandidateFor = async (target: NativeGraphRow): Promise<CodeCandidate | undefined> => {
      const candidates = candidatesByFile.get(target.file) ?? [];
      if (candidates.length === 0) return undefined;
      // Resolve native search hits to the existing verified source inventory.
      // This is identity mapping, not query interpretation or ranking.
      if (candidates.length === 1) {
        const only = candidates[0]!;
        return only.symbolName !== undefined && matchesName(target.qn, only.symbolName)
          ? only : undefined;
      }
      let current = outlineCache.get(target.file);
      if (!outlineCache.has(target.file)) {
        const fetched = await Effect.runPromise(outline(target.file));
        current = fetched._tag === 'Ok' ? fetched.value : undefined;
        outlineCache.set(target.file, current);
      }
      const exact = current === undefined ? undefined
        : nativeQualifiedSymbolCandidate(candidates, target.qn, current);
      if (exact !== undefined) return exact;
      const matches = candidates.filter((candidate) =>
        candidate.symbolName !== undefined && matchesName(target.qn, candidate.symbolName));
      return matches.length === 1 ? matches[0] : undefined;
    };
    const native = await searchRows(input.query, input.mode, input.limit,
      sourceCandidateFor, searchGeneration, input.requestId);
    if (native._tag === 'Err') return native;
    // Native ranking is the only ranking authority. Do not supplement it
    // with query-derived identifiers, graph expansion, dirty-path promotion,
    // fabricated scores or direct/linked quotas. An underfilled shortlist is
    // returned as observed, subject to the same publication fence.
    if (closed || project === undefined || generation !== searchGeneration) {
      return err(domainError('NOT_READY', 'codebase_memory', 'native graph invalidated during retrieval'));
    }
    return native;
  });

  return {
    reindex, search, outline, trace, queryGraph, detectChanges,
    isIndexed: () => !closed && project !== undefined && reindexing === undefined,
    suspend: async () => {
      invalidate();
      await transport.suspend();
    },
    resume: transport.resume,
    close: async () => {
      closed = true;
      invalidate();
      await transport.close();
    },
  };
};
