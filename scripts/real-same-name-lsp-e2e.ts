import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Effect } from 'effect';
import { makeNodeWorkspacePort } from '../src/adapters/node-workspace-port.js';
import { makeCodebaseMemoryGraph } from '../src/adapters/codebase-memory-graph.js';
import { makeCodebaseMemoryStructuralPort } from '../src/adapters/codebase-memory-structural.js';
import { makeLspSemanticAnalysisPort, resolveLspProviderIdentity } from '../src/adapters/lsp-semantic.js';
import type { RepoPath } from '../src/domain/workspace.js';
import { exactUtf8Span } from '../src/domain/utf8-range.js';
import type { Result } from '../src/domain/result.js';

const mustOk = <Value, Error>(result: Result<Value, Error>): Value => {
  if (result._tag === 'Err') throw new Error(JSON.stringify(result.error));
  return result.value;
};

const queryAt = (source: string, token: string, occurrence: number): { readonly line: number; readonly column: number } => {
  let offset = -1;
  for (let index = 0; index <= occurrence; index += 1) offset = source.indexOf(token, offset + 1);
  assert.ok(offset >= 0, `token ${token} occurrence ${occurrence} must exist`);
  const before = source.slice(0, offset);
  return { line: before.split('\n').length, column: offset - before.lastIndexOf('\n') };
};

const parent = await mkdtemp(join(tmpdir(), 'ace-real-dbc04-'));
const root = join(parent, 'workspace');
await mkdir(root);
const source = [
  'export class UserRepository {',
  '  save(value: string): string { return `user:${value}`; }',
  '}',
  'export class AuditRepository {',
  '  save(value: string): string { return `audit:${value}`; }',
  '}',
  'export function persistUser(repo: UserRepository, value: string): string { return repo.save(value); }',
  'export function persistAudit(repo: AuditRepository, value: string): string { return repo.save(value); }',
  'export function updateCounter(): number {',
  '  let count = 0;',
  '  count = count + 1;',
  '  return count;',
  '}',
].join('\n') + '\n';
const sourcePath = join(root, 'repositories.ts');
await writeFile(sourcePath, source);
const sourceBytes = await readFile(sourcePath);
const sourceDigest = createHash('sha256').update(sourceBytes).digest('hex');
const sourceCommit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim().toLowerCase();
if (!/^[a-f0-9]{40,64}$/u.test(sourceCommit)) throw new Error('could not resolve exact same-name evidence source commit');

let closeCbm: (() => Promise<void>) | undefined;
let closeLsp: (() => Promise<void>) | undefined;
try {
  const files = makeNodeWorkspacePort({ allowedRoots: [parent] });
  const nativeCommand = process.env.ACE_CBM_COMMAND?.trim() || 'codebase-memory-mcp';
  const structuralIdentity = execFileSync(nativeCommand, ['--version'], {
    encoding: 'utf8',
  }).trim();
  const cbm = makeCodebaseMemoryGraph({
    rootPath: root, command: nativeCommand,
  });
  closeCbm = cbm.close;
  mustOk(await Effect.runPromise(cbm.reindex()));
  const structural = makeCodebaseMemoryStructuralPort(cbm);
  const lspCommand = process.env.ACE_LSP_COMMAND?.trim() || resolve('node_modules/.bin/typescript-language-server');
  const lspIdentity = mustOk(await Effect.runPromise(resolveLspProviderIdentity({
    command: lspCommand,
    snapshotIdentity: sourceDigest,
  })));
  const before = mustOk(await Effect.runPromise(files.readExact(root, 'repositories.ts' as RepoPath)));
  const analysis = mustOk(await Effect.runPromise(structural.extract({ repoPath: 'repositories.ts', source: before.bytes })));
  const after = mustOk(await Effect.runPromise(files.readExact(root, 'repositories.ts' as RepoPath)));
  assert.equal(before.digest, sourceDigest);
  assert.equal(after.digest, before.digest);
  assert.equal(analysis.sourceDigest, before.digest);
  assert.equal(analysis.repoPath, 'repositories.ts');
  const saves = analysis.symbols.filter((symbol) => symbol.name === 'save');
  assert.equal(saves.length, 2);
  assert.notEqual(saves[0]?.startLine, saves[1]?.startLine);
  assert.ok(saves.every((symbol) => exactUtf8Span(before.bytes, symbol)?.includes('save')));

  const semantics = makeLspSemanticAnalysisPort({
    command: lspIdentity.command, args: lspIdentity.args, serverName: lspIdentity.server,
    providerVersion: lspIdentity.version, snapshotIdentity: sourceDigest,
    rootPath: root, files: { 'repositories.ts': source }, keepProcessAlive: true,
  });
  closeLsp = semantics.close;
  const userCall = queryAt(source, 'save', 2);
  const auditCall = queryAt(source, 'save', 3);
  const userDefinition = mustOk(await Effect.runPromise(semantics.definition({ repoPath: 'repositories.ts', snapshotIdentity: sourceDigest, ...userCall })));
  const auditDefinition = mustOk(await Effect.runPromise(semantics.definition({ repoPath: 'repositories.ts', snapshotIdentity: sourceDigest, ...auditCall })));
  assert.equal(userDefinition.length, 1);
  assert.equal(auditDefinition.length, 1);
  assert.equal(userDefinition[0]?.location.startLine, 2);
  assert.equal(auditDefinition[0]?.location.startLine, 5);
  assert.notEqual(userDefinition[0]?.location.startLine, auditDefinition[0]?.location.startLine);

  const userReferences = mustOk(await Effect.runPromise(semantics.references({ repoPath: 'repositories.ts', snapshotIdentity: sourceDigest, line: 2, column: 3 })));
  const auditReferences = mustOk(await Effect.runPromise(semantics.references({ repoPath: 'repositories.ts', snapshotIdentity: sourceDigest, line: 5, column: 3 })));
  assert.ok(userReferences.some((reference) => reference.location.startLine === userCall.line && !reference.isDefinition));
  assert.ok(auditReferences.some((reference) => reference.location.startLine === auditCall.line && !reference.isDefinition));
  assert.ok(!userReferences.some((reference) => reference.location.startLine === auditCall.line));
  assert.ok(!auditReferences.some((reference) => reference.location.startLine === userCall.line));

  const userType = mustOk(await Effect.runPromise(semantics.typeInfo({ repoPath: 'repositories.ts', snapshotIdentity: sourceDigest, ...queryAt(source, 'value', 0) })));
  assert.match(userType?.display ?? '', /string/u);
  const writeReferences = mustOk(await Effect.runPromise(semantics.references({ repoPath: 'repositories.ts', snapshotIdentity: sourceDigest, line: 10, column: 7 })));
  assert.equal(writeReferences.filter((reference) => reference.isDefinition).length, 1);
  assert.ok(writeReferences.some((reference) => reference.location.startLine === 11 && !reference.isDefinition));

  const report = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    sourceCommit,
    command: 'npm run test:real-same-name',
    status: 'provider-pass',
    contract: 'DBC-04',
    provider: `${structuralIdentity} + ${lspIdentity.server} ${lspIdentity.version}`,
    source: 'repositories.ts',
    sourceDigest,
    semanticSnapshotIdentity: sourceDigest,
    semanticProviderFingerprint: lspIdentity.fingerprint,
    structuralSaveSpans: saves.map(({ startLine, startColumn, endLine, endColumn }) => ({ startLine, startColumn, endLine, endColumn })),
    userDefinition: userDefinition[0]?.location,
    auditDefinition: auditDefinition[0]?.location,
    userReferenceLines: userReferences.map((reference) => ({ line: reference.location.startLine, isDefinition: reference.isDefinition })),
    auditReferenceLines: auditReferences.map((reference) => ({ line: reference.location.startLine, isDefinition: reference.isDefinition })),
    writeReferenceLines: writeReferences.map((reference) => ({ line: reference.location.startLine, isDefinition: reference.isDefinition })),
    invariant: 'same-name methods remain distinct; assignment is not a definition',
  };
  await mkdir('benchmarks/reports', { recursive: true });
  await writeFile('benchmarks/reports/real-same-name-lsp-e2e.json', `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({ ...report, report: 'benchmarks/reports/real-same-name-lsp-e2e.json' }, null, 2));
} finally {
  try {
    await closeLsp?.();
  } finally {
    try { await closeCbm?.(); } finally { await rm(parent, { recursive: true, force: true }); }
  }
}
