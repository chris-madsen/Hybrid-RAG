import { resolve } from 'node:path';
import { Effect } from 'effect';
import { domainError, type DomainError } from '../domain/errors.js';
import { err, ok, type Result } from '../domain/result.js';
import type { ProviderTraceSink } from '../application/ports.js';
import type { RepoPath } from '../domain/workspace.js';
import { makeCodebaseMemoryCli } from './codebase-memory-cli.js';

/**
 * Thin adapter for the upstream Codebase Memory CLI, v0.13.0.
 *
 * CBM, not ACE, owns parsing, indexing, semantic retrieval and graph edges.
 * ACE consumes only file/symbol names returned by CBM. The evidence bytes and
 * digests still come from ACE's independently verified workspace snapshot.
 * In particular, these hints are NEVER accepted as direct source evidence.
 *
 * Upstream: DeusData / Codebase Memory, pinned native v0.13.0.
 */
export interface CodebaseMemoryOptions {
  readonly rootPath: string;
  readonly command?: string;
  /** Optional executable prefix arguments (for contract fixtures). */
  readonly args?: readonly string[];
  readonly timeoutMs?: number;
  readonly indexTimeoutMs?: number;
  readonly trace?: ProviderTraceSink;
}

export interface CodebaseMemoryGraph {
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
    || !Array.isArray(o.rows) || typeof o.total !== 'number' || !Number.isSafeInteger(o.total) || o.total < 0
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
    if (row[ri] === '') continue; // Native non-source node.
    if (!match) return undefined;
    const startLine = Number(match[1]), endLine = Number(match[2]);
    if (!Number.isSafeInteger(startLine) || !Number.isSafeInteger(endLine)
      || startLine < 1 || endLine < startLine) return undefined;
    rows.push({ name: row[ni], label: row[li], startLine, endLine, qualifiedName: row[qi] });
  }
  return rows;
};

const object = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;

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
      // Validate raw pagination before filtering non-source rows. Upstream
      // total establishes termination; do not silently cap the outline.
      let total: number | undefined;
      for (let offset = 0; ; offset += 200) {
        if (!published(expectedGeneration)) return invalidatedPublication();
        const output = await invoke('get_file_outline', {
          project: indexedProject, file_path: filePath, limit: 200, offset, format: 'json',
        });
        if (output._tag === 'Err') return output;
        if (!published(expectedGeneration)) return invalidatedPublication();
        const o = object(output.value);
        if (o === undefined || o.file_path !== filePath || !Array.isArray(o.cols)
          || !Array.isArray(o.rows) || typeof o.has_more !== 'boolean'
          || typeof o.total !== 'number' || !Number.isSafeInteger(o.total) || o.total < offset
          || o.offset !== offset || o.limit !== 200 || o.returned !== o.rows.length
          || o.rows.length !== Math.min(200, o.total - offset)
          || o.has_more !== (offset + o.rows.length < o.total)
          || (total !== undefined && o.total !== total)) {
          return err(domainError('INVALID_EXTERNAL_RESPONSE', 'codebase_memory.outline', 'invalid native file outline'));
        }
        total = o.total;
        // Per-page parse must not pretend an incomplete page is complete.
        const page = parseCodebaseMemoryFileOutline(filePath, { ...o, has_more: false });
        if (page === undefined) return err(domainError('INVALID_EXTERNAL_RESPONSE', 'codebase_memory.outline', 'invalid native outline table'));
        rows.push(...page);
        if (!o.has_more) return ok(rows);
      }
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

  return {
    reindex, outline, trace, queryGraph, detectChanges,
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
