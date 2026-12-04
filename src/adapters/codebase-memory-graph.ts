import { isAbsolute, relative, resolve, sep } from 'node:path';
import { Effect } from 'effect';
import { domainError, type DomainError } from '../domain/errors.js';
import { err, ok, type Result } from '../domain/result.js';
import type { CodeCandidate } from '../domain/retrieval.js';
import type { ProviderTraceSink } from '../application/ports.js';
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
