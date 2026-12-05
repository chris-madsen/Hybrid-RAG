import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('native runtime rejects historical failpoints and has no vector composition', async () => {
  const runtime = await readFile('src/bin/ace-runtime.ts', 'utf8');
  assert.match(runtime, /Retired vector runtime test failpoints are unsupported/u);
  assert.doesNotMatch(runtime, /QdrantClient|makeQdrantContextProvider|makeProcessEmbeddingPort|after_qdrant_verify_before_publish/u);
  const capture = await readFile('scripts/runtime-config-evidence.ts', 'utf8');
  assert.match(capture, /refuses environments with ACE test failpoints enabled/u);
});

test('retired local lexical ranker and degraded context provider cannot reappear in production source', async () => {
  const retrieval = await readFile('src/domain/retrieval.ts', 'utf8');
  assert.doesNotMatch(retrieval, /\b(?:searchCode|CurrentDigestLookup|queryTerms|CodeIndex|createCodeIndex|indexCandidate|invalidatePath|CodeCandidate|RankedCandidate|makeCodeCandidate|makeCandidateId|evidenceFromCandidate|RetrievalProvider|unavailableProvider)\b/u);
  await assert.rejects(readFile('src/adapters/local-context-provider.ts', 'utf8'), { code: 'ENOENT' });
});

test('policy runtime has no automatic code retrieval or indexing composition', async () => {
  const runtime = await readFile('src/bin/ace-runtime.ts', 'utf8');
  assert.doesNotMatch(runtime, /\b(?:makeCodebaseMemoryGraph|makeCodebaseMemoryStructuralPort|buildLocalCodeIndex|makeNativeCbmContextProvider|makeWorkspaceSync|makeContextTransformService|makeContextAssembler|candidateLimit|observeWorkspace)\b/u);
  assert.match(runtime, /makeGatewayAttemptAuthorizationService\(gatewaySecurity\)/u);
  assert.match(runtime, /startContextRpcHttpServer\(\{ projectResponses, authorizePhysicalSend \}\)/u);
});

test('retired semantic planner and automatic ranked context provider are absent', async () => {
  const retrieval = await readFile('src/domain/retrieval.ts', 'utf8');
  assert.doesNotMatch(retrieval, /\b(?:planNativeCbmSearchMode|nativeCbmSemanticStopWords|hasNativeCbmExactLocator|nativeCbmSemanticKeywordLimit)\b/u);
  await assert.rejects(readFile('src/adapters/native-cbm-context-provider.ts', 'utf8'), { code: 'ENOENT' });
});

test('no secondary code index or executable context packer survives', async () => {
  for (const file of [
    'src/adapters/local-code-index.ts',
    'src/domain/context-assembly.ts',
    'src/domain/context-delivery.ts',
    'src/application/context-assembler.ts',
  ]) await assert.rejects(readFile(file, 'utf8'), { code: 'ENOENT' });
  const transform = await readFile('src/application/context-transform-service.ts', 'utf8');
  assert.doesNotMatch(transform, /export const makeContextTransformService/u);
  const graph = await readFile('src/adapters/codebase-memory-graph.ts', 'utf8');
  assert.doesNotMatch(graph, /\b(?:searchRows|candidatesByFile|maxNativeRows|nativeQualifiedSymbolCandidate|parseCodebaseMemorySemanticRows|parseCodebaseMemoryLexicalRows|nativeQueryGraphTargets|nativeQueryGraphFiles|CodeCandidate)\b/u);
});

test('workspace observation retains no secondary index publication state', async () => {
  const sync = await readFile('src/application/workspace-sync.ts', 'utf8');
  assert.doesNotMatch(sync, /\b(?:makeWorkspaceSync|candidateIdsByPath|indexKey)\b/u);
  assert.match(sync, /export const observeWorkspaceManifest/u);
  const semantic = await readFile('src/application/semantic-snapshot.ts', 'utf8');
  assert.doesNotMatch(semantic, /\b(?:readVerifiedSemanticSnapshot|IndexFileIdentity|previousByPath)\b/u);
  assert.match(semantic, /export const semanticSnapshotIdentity/u);
});
