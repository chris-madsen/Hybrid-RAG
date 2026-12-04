import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { Effect } from 'effect';
import type { RepoPath } from '../src/domain/workspace.js';
import { cbmOutlineToAnalysis } from '../src/adapters/codebase-memory-structural.js';
import { makeLspSemanticAnalysisPort } from '../src/adapters/lsp-semantic.js';
import { exactUtf8ByteRange, utf16ColumnAtUtf8Byte } from '../src/domain/utf8-range.js';
import { makeCodebaseMemoryCli } from '../src/adapters/codebase-memory-cli.js';
import { makeCodebaseMemoryGraph, nativeQueryGraphFiles, nativeQueryGraphTargets, nativeQualifiedSymbolCandidate, parseCodebaseMemoryLexicalRows, parseCodebaseMemorySemanticRows } from '../src/adapters/codebase-memory-graph.js';

test('native semantic result table retains source path and rejects escapes', () => {
  const root = resolve(process.cwd());
  const doc = {
    semantic: {
      cols: ['qn', 'label', 'file', 'score'],
      rows: [
        ['app.src.function', 'Function', 'src/app.ts', 0.9],
        ['bad', 'Function', '../outside.ts', 0.8],
        ['bad', 'Function', '/etc/passwd', 0.7],
      ],
    },
  };
  assert.deepEqual(parseCodebaseMemorySemanticRows(root, doc), [
    { qn: 'app.src.function', file: 'src/app.ts', score: 0.9 },
  ]);
  assert.equal(parseCodebaseMemorySemanticRows(root, { semantic: { cols: [], rows: [] } }), undefined);
  assert.equal(parseCodebaseMemorySemanticRows(root, { error: 'not ready' }), undefined);
});

test('native CBM BM25 rows use documented columns without inventing a search rank', () => {
  assert.deepEqual(parseCodebaseMemoryLexicalRows(resolve(process.cwd()), {
    cols: ['qn', 'label', 'file', 'lines', 'rank'],
    rows: [['ace.registerWorkspace', 'Function', 'application/workspace-service.ts', '800-870', -7.5]],
  }), [{ qn: 'ace.registerWorkspace', file: 'application/workspace-service.ts', score: 7.5 }]);
});

test('native outline and graph operations reject results invalidated by a concurrent reindex', async () => {
  let graph: ReturnType<typeof makeCodebaseMemoryGraph>;
  let invalidateOn: string | undefined;
  let reindexDuringOperation: Promise<{ readonly _tag: string }> | undefined;
  graph = makeCodebaseMemoryGraph({
    rootPath: resolve(process.cwd()),
    command: process.execPath,
    args: [resolve('test/fixtures/cbm-cli-fixture.mjs')],
    trace: { record: (event) => {
      if (event.operation === invalidateOn) {
        invalidateOn = undefined;
        reindexDuringOperation = Effect.runPromise(graph.reindex());
      }
    } },
  });
  try {
    assert.equal((await Effect.runPromise(graph.reindex()))._tag, 'Ok');
    const operations = [
      { tool: 'get_file_outline', run: () => Effect.runPromise(graph.outline('src/handler.ts' as never)) },
      { tool: 'trace_path', run: () => Effect.runPromise(graph.trace('app.handler')) },
      { tool: 'query_graph', run: () => Effect.runPromise(graph.queryGraph('MATCH (n) RETURN n')) },
      { tool: 'detect_changes', run: () => Effect.runPromise(graph.detectChanges('main')) },
    ] as const;
    for (const operation of operations) {
      reindexDuringOperation = undefined;
      invalidateOn = operation.tool;
      const result = await operation.run();
      assert.equal(result._tag, 'Err', operation.tool);
      if (result._tag === 'Err') assert.equal(result.error.code, 'NOT_READY');
      assert.ok(reindexDuringOperation, operation.tool + ' must trigger reindex');
      assert.equal((await reindexDuringOperation)._tag, 'Ok');
      assert.equal((await operation.run())._tag, 'Ok', operation.tool + ' must recover');
    }
  } finally {
    await graph.close();
  }
});

test('native Cypher diagnostics decode source paths from upstream wire shape', () => {
  assert.deepEqual(nativeQueryGraphFiles(resolve(process.cwd()), {
    columns: ['file', 'qn'], rows: [
      ['src/application/ports.ts', 'ace.ports'],
      ['../../unsafe.ts', 'bad'],
    ],
  }), ['src/application/ports.ts']);
});

test('CBM qualified names resolve distinct same-named source declarations and reject ambiguity', () => {
  const candidates = [
    { symbolName: 'save', range: { startLine: 2, endLine: 2 }, candidateId: 'user' },
    { symbolName: 'save', range: { startLine: 5, endLine: 5 }, candidateId: 'audit' },
  ];
  const outline = [
    { name: 'save', label: 'Method', startLine: 2, endLine: 2,
      qualifiedName: 'project.UserRepository.save' },
    { name: 'save', label: 'Method', startLine: 5, endLine: 5,
      qualifiedName: 'project.AuditRepository.save' },
  ];
  assert.equal(nativeQualifiedSymbolCandidate(candidates,
    'project.UserRepository.save', outline)?.candidateId, 'user');
  assert.equal(nativeQualifiedSymbolCandidate(candidates,
    'project.AuditRepository.save', outline)?.candidateId, 'audit');
  assert.equal(nativeQualifiedSymbolCandidate(candidates,
    'project.Unknown.save', outline), undefined);
  assert.deepEqual(nativeQueryGraphTargets(resolve(process.cwd()), {
    columns: ['file', 'qn'], rows: [
      ['src/handlers.ts', 'project.UserRepository.save'],
      ['../outside.ts', 'escaped'],
    ],
  }), [{ file: 'src/handlers.ts', qn: 'project.UserRepository.save' }]);
});

test('installed Codebase Memory indexes ACE and returns native search and graph results', {
  skip: process.env.ACE_TEST_REAL_CBM !== 'true',
  timeout: 600_000,
}, async () => {
  // Use an actual ACE file rather than a synthetic benchmark corpus. The
  // upstream binary does all parsing, graph construction and semantic search.
  const root = resolve(process.cwd(), 'src');
  const path = 'application/workspace-service.ts';
  const data = readFileSync(resolve(root, path), 'utf8');
  const lines = data.split('\n');
  const line = lines.findIndex((item) => item.startsWith('export const registerWorkspace'));
  assert.ok(line >= 0);
  const provider = makeCodebaseMemoryGraph({ rootPath: root, timeoutMs: 165_000 });
  const cli = makeCodebaseMemoryCli({ rootPath: root, timeoutMs: 165_000 });
  try {
    const indexed = await Effect.runPromise(provider.reindex());
    assert.equal(indexed._tag, 'Ok', JSON.stringify(indexed));
    const nativeIndex = await cli.invoke('index_repository', { repo_path: root, mode: 'full', persistence: false });
    assert.equal(nativeIndex._tag, 'Ok', JSON.stringify(nativeIndex));
    const project = (nativeIndex.value as { project?: string }).project;
    assert.ok(project);
    // Explicit native commands, without an ACE query planner or candidate inventory.
    const found = await cli.invoke('search_graph', { project, query: 'registerWorkspace', format: 'json' });
    assert.equal(found._tag, 'Ok', JSON.stringify(found));
    const rows = parseCodebaseMemoryLexicalRows(root, found.value);
    assert.ok(rows?.some((row) => row.file === path && row.qn.includes('registerWorkspace')));
    const semantic = await cli.invoke('search_graph', {
      project, semantic_query: ['workspace', 'observation'], format: 'json',
    });
    assert.equal(semantic._tag, 'Ok', JSON.stringify(semantic));
    const semanticRows = parseCodebaseMemorySemanticRows(root, semantic.value);
    assert.ok(semanticRows && semanticRows.length > 0);
    const outline = await Effect.runPromise(provider.outline(path as never));
    assert.equal(outline._tag, 'Ok', JSON.stringify(outline));
    if (outline._tag === 'Ok') {
      assert.ok(outline.value.some((item) => item.name.includes('registerWorkspace')),
        'native CBM must extract source declarations');
    }
    const graph = await Effect.runPromise(provider.queryGraph(
      'MATCH (n:Function) RETURN n.name AS name LIMIT 5'));
    assert.equal(graph._tag, 'Ok', JSON.stringify(graph));
    // Do not mistake a successful Cypher invocation for a dependency edge:
    // exercise native cross-file relations from actual ACE TypeScript code.
    const realEdges = await Effect.runPromise(provider.queryGraph(
      'MATCH (origin)-[r:CALLS|IMPORTS|REFERENCES_FILE]->(other) '
      + 'WHERE origin.file_path = \'bin/ace-runtime.ts\' '
      + 'RETURN DISTINCT other.file_path AS file, other.qualified_name AS qn LIMIT 50'));
    assert.equal(realEdges._tag, 'Ok', JSON.stringify(realEdges));
    if (realEdges._tag === 'Ok') {
      const files = nativeQueryGraphFiles(root, realEdges.value);
      assert.ok(files, 'native edge result must expose source-qualified file columns');
      assert.ok(files?.some((file) => file !== 'bin/ace-runtime.ts'),
        'real ACE runtime must have a CBM-discovered cross-file dependency; '
        + 'a seed-only node lookup is not dependency discovery');
    }
    const exactGraphSymbol = outline._tag === 'Ok'
      ? outline.value.find((item) => item.name === 'registerWorkspace')?.qualifiedName
      : undefined;
    assert.ok(exactGraphSymbol, 'real CBM must return the declaration qualified name');
    const trace = await Effect.runPromise(provider.trace(exactGraphSymbol!));
    assert.equal(trace._tag, 'Ok', JSON.stringify(trace));
    const impact = await Effect.runPromise(provider.detectChanges('HEAD'));
    assert.equal(impact._tag, 'Ok', JSON.stringify(impact));
  } finally {
    await Promise.all([provider.close(), cli.close()]);
  }
});


test('installed CBM isolates simultaneous linked Git worktrees and survives another client closing', {
  skip: process.env.ACE_TEST_REAL_CBM !== 'true',
  timeout: 180_000,
}, async () => {
  const temp = await mkdtemp(join(tmpdir(), 'ace-cbm-worktrees-'));
  const parent = join(temp, 'parent');
  const child = join(temp, 'child');
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
  await mkdir(parent);
  await writeFile(join(parent, 'service.ts'), 'export function parentOnlyFixture() { return 11; }\n');
  git(parent, 'init', '--quiet');
  git(parent, 'add', 'service.ts');
  git(parent, '-c', 'user.name=ACE Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'fixture');
  git(parent, 'worktree', 'add', '-b', 'agent-child', child);
  await writeFile(join(child, 'service.ts'), 'export function childOnlyFixture() { return 22; }\n');

  const a = makeCodebaseMemoryGraph({ rootPath: parent });
  const b = makeCodebaseMemoryGraph({ rootPath: child });
  try {
    const indexed = await Promise.all([Effect.runPromise(a.reindex()), Effect.runPromise(b.reindex())]);
    assert.ok(indexed.every((result) => result._tag === 'Ok'), JSON.stringify(indexed));
    const [parentOutline, childOutline] = await Promise.all([
      Effect.runPromise(a.outline('service.ts' as never)), Effect.runPromise(b.outline('service.ts' as never)),
    ]);
    assert.equal(parentOutline._tag, 'Ok', JSON.stringify(parentOutline));
    assert.equal(childOutline._tag, 'Ok', JSON.stringify(childOutline));
    assert.ok(parentOutline.value.some((entry) => entry.name === 'parentOnlyFixture'));
    assert.ok(parentOutline.value.every((entry) => entry.name !== 'childOnlyFixture'));
    assert.ok(childOutline.value.some((entry) => entry.name === 'childOnlyFixture'));
    assert.ok(childOutline.value.every((entry) => entry.name !== 'parentOnlyFixture'));
    await a.close();
    const stillActive = await Effect.runPromise(b.outline('service.ts' as never));
    assert.equal(stillActive._tag, 'Ok', JSON.stringify(stillActive));
    assert.ok(stillActive.value.some((entry) => entry.name === 'childOnlyFixture'));
  } finally {
    await Promise.all([a.close(), b.close()]);
    await rm(temp, { recursive: true, force: true });
  }
});


test('independent native outline rejects partial or contradictory raw pagination', async () => {
  const graph = makeCodebaseMemoryGraph({
    rootPath: resolve(process.cwd()), command: process.execPath,
    args: [resolve('test/fixtures/cbm-cli-fixture.mjs'), '--native-outline-pages'],
  });
  try {
    assert.equal((await Effect.runPromise(graph.reindex()))._tag, 'Ok');
    const complete = await Effect.runPromise(graph.outline('src/paged.ts' as never));
    assert.equal(complete._tag, 'Ok');
    if (complete._tag === 'Ok') {
      assert.equal(complete.value.length, 200);
      assert.equal(complete.value.at(-1)?.qualifiedName, 'fixture.symbol200');
    }
    for (const file of ['false-terminal', 'short-page', 'wrong-offset', 'changing-total', 'malformed-range']) {
      const result = await Effect.runPromise(graph.outline(('src/' + file + '.ts') as never));
      assert.equal(result._tag, 'Err', file);
      if (result._tag === 'Err') assert.equal(result.error.code, 'INVALID_EXTERNAL_RESPONSE', file);
    }
  } finally { await graph.close(); }
});

test('native CBM declaration spans and independent LSP alias definitions have distinct evidence contracts', {
  skip: process.env.ACE_TEST_REAL_CBM !== 'true',
  timeout: 180_000,
}, async () => {
  const root = await mkdtemp(join(tmpdir(), 'ace-cbm-lsp-contract-'));
  const files = {
    'user.ts': 'export function save(value: string) { return value; }\n',
    'audit.ts': 'export function save(value: number) { return value; }\n',
    'caller.ts': [
      "import { save as saveUser } from './user';",
      "import { save as saveAudit } from './audit';",
      "export function callUser() { const note = '😀'; return saveUser(note); }",
      'export function callAudit() { return saveAudit(1); }',
    ].join('\n') + '\n',
  } as const;
  const snapshotIdentity = createHash('sha256').update(JSON.stringify(files)).digest('hex');
  const graph = makeCodebaseMemoryGraph({ rootPath: root });
  const lsp = makeLspSemanticAnalysisPort({
    command: resolve('node_modules/.bin/typescript-language-server'),
    rootPath: root, files, snapshotIdentity, timeoutMs: 30_000,
  });
  try {
    for (const [path, content] of Object.entries(files)) await writeFile(join(root, path), content);
    await writeFile(join(root, 'tsconfig.json'), '{"compilerOptions":{"strict":true},"include":["*.ts"]}\n');
    const indexed = await Effect.runPromise(graph.reindex());
    assert.equal(indexed._tag, 'Ok', JSON.stringify(indexed));
    const names: string[] = [];
    for (const path of ['user.ts', 'audit.ts'] as const) {
      const outline = await Effect.runPromise(graph.outline(path as RepoPath));
      assert.equal(outline._tag, 'Ok', JSON.stringify(outline));
      if (outline._tag === 'Err') throw new Error('native outline failed');
      const entry = outline.value.find((row) => row.name === 'save');
      assert.ok(entry, path);
      names.push(entry.qualifiedName);
      const source = Buffer.from(files[path]);
      const analysis = cbmOutlineToAnalysis(path as RepoPath, source, [entry]);
      assert.equal(analysis._tag, 'Ok');
      if (analysis._tag === 'Err') throw new Error('outline mapping failed');
      const symbol = analysis.value.symbols[0]!;
      assert.equal(symbol.nameStartColumn, undefined, 'line evidence is not an identifier selection range');
      assert.equal(symbol.nameEndColumn, undefined);
      assert.equal(symbol.startByteOffset, 0);
      assert.equal(symbol.endByteOffset, source.length);
      const docSymbols = await Effect.runPromise(lsp.documentSymbols!({ repoPath: path, snapshotIdentity }));
      assert.equal(docSymbols._tag, 'Ok', JSON.stringify(docSymbols));
      if (docSymbols._tag === 'Err') throw new Error('document symbols failed');
      assert.deepEqual(docSymbols.value.find((row) => row.name === 'save')?.location, {
        repoPath: path, startLine: 1, startColumn: 17, endLine: 1, endColumn: 21,
      });
    }
    assert.notEqual(names[0], names[1], 'CBM native qualified names retain cross-file identity');
    const callerLines = files['caller.ts'].split('\n');
    for (const [line, alias, expectedPath] of [[3, 'saveUser', 'user.ts'], [4, 'saveAudit', 'audit.ts']] as const) {
      // Both request and result columns of SemanticAnalysisPort are UTF-16.
      // Independently derive byte coordinates from the known fixture, never
      // use an LSP column directly as a UTF-8 byte column.
      const sourceLine = callerLines[line - 1]!;
      const column = sourceLine.indexOf(alias) + 1;
      assert.ok(column > 1);
      const definition = await Effect.runPromise(lsp.definition({
        repoPath: 'caller.ts', line, column, snapshotIdentity,
      }));
      assert.equal(definition._tag, 'Ok', JSON.stringify(definition));
      if (definition._tag === 'Err') throw new Error('definition failed');
      assert.deepEqual(definition.value.map((row) => row.location), [{
        repoPath: expectedPath, startLine: 1, startColumn: 17, endLine: 1, endColumn: 21,
      }]);
      const references = await Effect.runPromise(lsp.references({
        repoPath: 'caller.ts', line, column, snapshotIdentity,
      }));
      assert.equal(references._tag, 'Ok', JSON.stringify(references));
      if (references._tag === 'Err') throw new Error('references failed');
      const call = references.value.find((row) => row.location.repoPath === 'caller.ts'
        && row.location.startLine === line && !row.isDefinition);
      assert.ok(call, 'the aliased call site must be returned');
      const callerBytes = Buffer.from(files['caller.ts']);
      const byteStart = Buffer.byteLength(sourceLine.slice(0, column - 1)) + 1;
      const byteEnd = byteStart + Buffer.byteLength(alias);
      assert.equal(call.location.startColumn, utf16ColumnAtUtf8Byte(callerBytes, line, byteStart));
      assert.equal(call.location.endColumn, utf16ColumnAtUtf8Byte(callerBytes, line, byteEnd));
      assert.equal(call.location.endLine, line);
      if (line === 3) assert.notEqual(byteStart, call.location.startColumn);
      const exact = exactUtf8ByteRange(callerBytes, {
        startLine: line, endLine: line, startColumn: byteStart, endColumn: byteEnd,
      });
      assert.ok(exact, 'fixture byte range must map to the original UTF-8 source');
      assert.equal(callerBytes.subarray(exact.offset, exact.offset + exact.length).toString('utf8'), alias);
      assert.ok(!references.value.some((row) => row.location.repoPath === 'caller.ts'
        && row.location.startLine === (line === 3 ? 4 : 3)), 'same-named declarations must not conflate alias callers');
    }
    const stale = await Effect.runPromise(lsp.definition({
      repoPath: 'caller.ts', line: 3, column: 1, snapshotIdentity: '0'.repeat(64),
    }));
    assert.equal(stale._tag, 'Err');
    if (stale._tag === 'Err') assert.equal(stale.error.code, 'NOT_READY');
    await lsp.close();
    const closed = await Effect.runPromise(lsp.definition({
      repoPath: 'caller.ts', line: 3, column: 1, snapshotIdentity,
    }));
    assert.equal(closed._tag, 'Err');
    if (closed._tag === 'Err') assert.equal(closed.error.code, 'NOT_READY');
  } finally {
    await lsp.close();
    await graph.close();
    await rm(root, { recursive: true, force: true });
  }
});
