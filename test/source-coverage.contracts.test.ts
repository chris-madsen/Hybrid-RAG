import assert from 'node:assert/strict';
import test from 'node:test';
import { Effect } from 'effect';
import { makeNonCodeContextProvider } from '../src/adapters/non-code-context-provider.js';
import {
  initialSourceCoverage, requiredIncompleteSources, resolveExplicitSourceRequirements,
  resolveSourceRequirements, setSourceCoverage, sourceCoverageComplete, type SourceRequirements,
} from '../src/domain/source-coverage.js';
import { domainError } from '../src/domain/errors.js';
import { err, ok, type Result } from '../src/domain/result.js';
import { makeWorkspaceId } from '../src/domain/workspace.js';
import { diffWorkspaceManifests, workspaceManifestFromSnapshot } from '../src/domain/workspace-manifest.js';
import type { DocumentationPort, MemorySearchPort } from '../src/application/ports.js';

const mustOk = <T, E>(value: Result<T, E>): T => {
  assert.equal(value._tag, 'Ok');
  if (value._tag === 'Err') throw new Error(String(value.error));
  return value.value;
};
const workspaceId = mustOk(makeWorkspaceId('source-coverage'));
test('route requirements distinguish required, optional, denied and not-requested sources', () => {
  const rationale = resolveSourceRequirements(['documentation', 'memory']);
  assert.deepEqual(rationale, {
    code: { requirement: 'not_requested', allowed: true },
    structural: { requirement: 'not_requested', allowed: true },
    lsp: { requirement: 'not_requested', allowed: true },
    documentation: { requirement: 'required', allowed: true },
    memory: { requirement: 'required', allowed: true },
  });

  const enriched = resolveSourceRequirements(['documentation', 'memory'], { includeCode: true });
  assert.deepEqual(enriched, {
    code: { requirement: 'optional', allowed: true },
    structural: { requirement: 'optional', allowed: true },
    lsp: { requirement: 'optional', allowed: true },
    documentation: { requirement: 'required', allowed: true },
    memory: { requirement: 'required', allowed: true },
  });

  const denied = resolveSourceRequirements(['documentation', 'memory'], {
    includeDocs: false,
    includeMemory: false,
  });
  assert.deepEqual(denied.documentation, { requirement: 'required', allowed: false });
  assert.deepEqual(denied.memory, { requirement: 'required', allowed: false });
  const deniedCoverage = initialSourceCoverage(denied);
  assert.equal(deniedCoverage.find((item) => item.source === 'documentation')?.status, 'denied');
  assert.equal(sourceCoverageComplete(deniedCoverage), false);
});

test('only required source outcomes determine source-coverage completeness', () => {
  const requirements: SourceRequirements = {
    code: { requirement: 'required', allowed: true },
    structural: { requirement: 'optional', allowed: true },
    documentation: { requirement: 'optional', allowed: true },
    memory: { requirement: 'not_requested', allowed: true },
  };
  let coverage = initialSourceCoverage(requirements);
  coverage = setSourceCoverage(coverage, 'code', 'satisfied');
  coverage = setSourceCoverage(coverage, 'structural', 'unavailable', 'lsp_down');
  coverage = setSourceCoverage(coverage, 'documentation', 'partial', 'stale_docs');
  assert.equal(sourceCoverageComplete(coverage), true);
  assert.deepEqual(requiredIncompleteSources(coverage), []);

  coverage = setSourceCoverage(coverage, 'code', 'partial', 'source_changed');
  assert.equal(sourceCoverageComplete(coverage), false);
  assert.deepEqual(requiredIncompleteSources(coverage), ['code']);
});

test('explicit source obligations override deterministic routing and reject overlap', () => {
  const resolved = resolveExplicitSourceRequirements({
    required: ['documentation'],
    optional: ['code'],
  });
  assert.equal(resolved._tag, 'Ok');
  if (resolved._tag === 'Err') return;
  assert.deepEqual(resolved.value, {
    code: { requirement: 'optional', allowed: true },
    structural: { requirement: 'not_requested', allowed: true },
    lsp: { requirement: 'not_requested', allowed: true },
    documentation: { requirement: 'required', allowed: true },
    memory: { requirement: 'not_requested', allowed: true },
  });
  const denied = resolveExplicitSourceRequirements({ required: ['documentation'] }, { includeDocs: false });
  assert.equal(denied._tag, 'Ok');
  if (denied._tag === 'Ok') assert.deepEqual(denied.value.documentation, { requirement: 'required', allowed: false });
  const overlap = resolveExplicitSourceRequirements({ required: ['code'], optional: ['code'] });
  assert.equal(overlap._tag, 'Err');
  if (overlap._tag === 'Err') assert.equal(overlap.error.code, 'INVALID_INPUT');
});

test('workspace manifest is authoritative when watcher delivery is missing', () => {
  const initial = workspaceManifestFromSnapshot({
    headRevision: 'head-1',
    files: [{ repoPath: 'src/hit.ts' as never, digest: 'a'.repeat(64) as never, sizeBytes: 1, state: 'tracked', observedAtMs: 1 }],
    removedPaths: [],
  }, 'scope-a');
  const dirty = workspaceManifestFromSnapshot({
    headRevision: 'head-1',
    files: [{ repoPath: 'src/renamed.ts' as never, digest: 'a'.repeat(64) as never, sizeBytes: 1, state: 'tracked', observedAtMs: 2 }, {
      repoPath: 'src/new.ts' as never, digest: 'b'.repeat(64) as never, sizeBytes: 2, state: 'tracked', observedAtMs: 2,
    }],
    removedPaths: ['src/removed.ts' as never],
  }, 'scope-b');
  const delta = diffWorkspaceManifests(initial, dirty);
  assert.equal(delta.scopeChanged, true);
  assert.deepEqual(delta.renamed, [{ from: 'src/hit.ts', to: 'src/renamed.ts', sourceDigest: 'a'.repeat(64) }]);
  assert.deepEqual(delta.added, ['src/new.ts']);
  assert.deepEqual(delta.deleted, []);
  assert.equal(initial.contentIdentity === dirty.contentIdentity, false);
});

test('independent non-code sources do not certify missing native code coverage', async () => {
  const memory: MemorySearchPort = { search: () => Effect.succeed(ok({ hits: [], conflicts: [] })) };
  const provider = makeNonCodeContextProvider({
    workspaceId, rootPath: '/repo', memory, newRequestId: () => 'mixed-outage',
  });
  const result = mustOk(await Effect.runPromise(provider.search({
    workspaceId, query: 'implementation and decision',
    includeCode: true, includeDocs: false, includeMemory: true,
    sourceRequirements: mustOk(resolveExplicitSourceRequirements({ required: ['code', 'memory'], optional: ['structural'] })),
  })));
  assert.equal(result.complete, false);
  assert.deepEqual(result.partialSources, ['code']);
  assert.equal(result.sourceCoverage?.find((item) => item.source === 'code')?.status, 'unavailable');
  assert.equal(result.sourceCoverage?.find((item) => item.source === 'structural')?.status, 'unavailable');
  assert.equal(result.sourceCoverage?.find((item) => item.source === 'memory')?.status, 'satisfied');
  assert.deepEqual(result.evidence, []);
});

test('optional stale documentation cannot make healthy required memory incomplete', async () => {
  const documentation: DocumentationPort = { search: () => Effect.succeed(ok([{
    evidenceId: 'doc' as never, source: 'documentation', citation: 'docs/architecture.md',
    content: 'Historical rationale.', proofClass: 'derived', freshness: 'unknown',
  }])) };
  const provider = makeNonCodeContextProvider({
    workspaceId, rootPath: '/repo', documentation,
    memory: { search: () => Effect.succeed(ok({ hits: [], conflicts: [] })) },
    newRequestId: () => 'stale-docs',
  });
  for (const requiredDocs of [false, true]) {
    const sourceRequirements = mustOk(resolveExplicitSourceRequirements({
      required: requiredDocs ? ['memory', 'documentation'] : ['memory'],
      optional: requiredDocs ? [] : ['documentation'],
    }));
    const result = mustOk(await Effect.runPromise(provider.search({
      workspaceId, query: 'rationale', includeCode: false, includeDocs: true, includeMemory: true, sourceRequirements,
    })));
    assert.equal(result.complete, !requiredDocs);
    assert.deepEqual(result.partialSources, requiredDocs ? ['documentation'] : []);
    assert.equal(result.sourceCoverage?.find((item) => item.source === 'documentation')?.status, 'partial');
  }
});

test('documentation policy denial stays denied and a disabled source is never invoked', async () => {
  let calls = 0;
  const provider = makeNonCodeContextProvider({
    workspaceId, rootPath: '/repo',
    documentation: { search: () => {
      calls += 1;
      return Effect.succeed(err(domainError('POLICY_DENIED', 'vertex', 'cloud disabled')));
    } },
    newRequestId: () => 'docs-policy-denied',
  });
  for (const allowed of [true, false]) {
    const sourceRequirements = mustOk(resolveExplicitSourceRequirements({ required: ['documentation'] }, { includeDocs: allowed }));
    const result = mustOk(await Effect.runPromise(provider.search({
      workspaceId, query: 'architecture rationale', includeCode: false, includeDocs: true, includeMemory: false, sourceRequirements,
    })));
    assert.equal(result.complete, false);
    assert.deepEqual(result.partialSources, ['documentation']);
    assert.equal(result.sourceCoverage?.find((item) => item.source === 'documentation')?.status, 'denied');
  }
  assert.equal(calls, 1);
});

test('Git history affects completeness only when explicitly requested', () => {
  const explicit = resolveExplicitSourceRequirements({
    required: ['history'],
    optional: ['code'],
  });
  assert.equal(explicit._tag, 'Ok');
  if (explicit._tag === 'Err') return;
  assert.deepEqual(explicit.value.history, { requirement: 'required', allowed: true });
  let coverage = initialSourceCoverage(explicit.value);
  assert.equal(sourceCoverageComplete(coverage), false);
  assert.deepEqual(requiredIncompleteSources(coverage), ['history']);
  coverage = setSourceCoverage(coverage, 'history', 'satisfied');
  assert.equal(sourceCoverageComplete(coverage), true);

  const routed = resolveSourceRequirements(['code']);
  assert.equal(routed.history, undefined);
  assert.equal(initialSourceCoverage(routed).some((entry) => entry.source === 'history'), false);

  const optional = resolveSourceRequirements(['code'], { includeHistory: true });
  assert.deepEqual(optional.history, { requirement: 'optional', allowed: true });
});


test('explicit history obligations dispatch independently, while disabled history never dispatches', async () => {
  let calls = 0;
  const provider = makeNonCodeContextProvider({
    workspaceId, rootPath: '/repo', newRequestId: () => 'history-scope',
    history: { search: () => {
      calls += 1;
      return Effect.succeed(ok([{
        evidenceId: 'history' as never, source: 'history', citation: 'git:revision',
        content: 'old change', freshness: 'stale', proofClass: 'derived',
      }]));
    } },
  });
  const sourceRequirements = mustOk(resolveExplicitSourceRequirements({ required: ['history'] }));
  const common = { workspaceId, query: 'why', includeDocs: false, includeMemory: false, sourceRequirements };
  const partial = mustOk(await Effect.runPromise(provider.search(common)));
  assert.equal(partial.complete, false);
  assert.equal(partial.sourceCoverage?.find((item) => item.source === 'history')?.status, 'partial');
  const denied = mustOk(await Effect.runPromise(provider.search({ ...common, includeHistory: false })));
  assert.equal(denied.sourceCoverage?.find((item) => item.source === 'history')?.status, 'denied');
  assert.equal(denied.evidence.length, 0);
  assert.equal(calls, 1);
});

test('wrong source class cannot enter non-code evidence or certify source coverage', async () => {
  const provider = makeNonCodeContextProvider({
    workspaceId, rootPath: '/repo', newRequestId: () => 'wrong-source',
    documentation: { search: () => Effect.succeed(ok([{
      evidenceId: 'wrong' as never, source: 'code', citation: 'secret.ts',
      content: 'foreign evidence', proofClass: 'direct', freshness: 'current',
    }])) },
  });
  const result = await Effect.runPromise(provider.search({
    workspaceId, query: 'why', includeCode: false, includeDocs: true, includeMemory: false,
  }));
  assert.equal(result._tag, 'Err');
  if (result._tag === 'Err') assert.equal(result.error.code, 'INVALID_EXTERNAL_RESPONSE');
});
