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
  assert.doesNotMatch(retrieval, /\b(?:searchCode|CurrentDigestLookup|queryTerms)\b/u);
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
