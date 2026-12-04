import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { readHistoricalProjectionRequest } from '../scripts/native-projection-evidence.js';
import { nativeReleaseEvidenceReader } from '../scripts/native-release-evidence-reader.js';

test('native preflight permits only explicitly authorized external evidence and rejects symlink escapes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ace-native-release-'));
  try {
    const repo = join(root, 'repo');
    const external = join(root, 'evidence');
    await mkdir(repo);
    await mkdir(external);
    const evidence = join(external, 'retrieval.json');
    const outside = join(root, 'private.json');
    await writeFile(evidence, '{"ok":true}');
    await writeFile(outside, '{}');
    await writeFile(join(repo, 'local.json'), '{}');
    await symlink(outside, join(external, 'escape.json'));
    await symlink(evidence, join(repo, 'escape.json'));
    const repositoryReader = async (path: string) => ({ path, sha256: 'repo-reader', value: {} });
    const noExternal = await nativeReleaseEvidenceReader(repo, undefined, repositoryReader);
    await assert.rejects(noExternal(evidence), /escapes/);
    const reader = await nativeReleaseEvidenceReader(repo, external, repositoryReader);
    assert.deepEqual((await reader(evidence)).value, { ok: true });
    assert.equal((await reader('local.json')).sha256, 'repo-reader');
    await assert.rejects(reader(outside), /escapes/);
    await assert.rejects(reader(join(external, 'escape.json')), /escapes/);
    await assert.rejects(reader('escape.json'), /escapes/);
    await assert.rejects(nativeReleaseEvidenceReader(repo, root, repositoryReader), /separate external/);
  } finally { await rm(root, { recursive: true, force: true }); }
});


test('historical projection capture remains readable without accepting the retired mode in active admission', () => {
  const hash = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');
  const text = JSON.stringify({ model: 'test-model', store: false, input: 'find handler' });
  const request = {
    schemaVersion: 'ace.context.v3', protocol: 'openai.responses', requestId: 'old-request',
    attemptGroupId: 'old-turn', agentSessionId: 'old-session', workspaceId: 'old-workspace',
    dataClass: 'private', provider: 'mock', model: 'test-model', query: 'find handler',
    bodyBase64: Buffer.from(text).toString('base64'), bodySha256: hash(text),
    projectionMode: 'bifrost_hook', deadlineEpochMs: 1,
    attestation: {
      hostBuildDigest: hash('host'), sessionId: 'old-session', activeEngineId: 'gateway',
      effectiveCompressionControlsDigest: hash('controls'), durableActiveTranscriptRevision: 'old',
      durableActiveTranscriptDigest: hash('transcript'), hostCompactionEpoch: 0,
      attestorId: 'fixture', providerManagedHistoryCapability: 'visible',
      hostTranscriptAttested: true, compactionEnabled: false,
    },
  };
  assert.equal(readHistoricalProjectionRequest(request).query, 'find handler');
  assert.throws(() => readHistoricalProjectionRequest({ ...request, projectionMode: 'native_policy_only' }), /invalid historical/);
  assert.throws(() => readHistoricalProjectionRequest({ ...request, query: 'changed' }), /exact text input/);
  assert.throws(() => readHistoricalProjectionRequest({ ...request, bodySha256: hash('different') }), /digest mismatch/);
  assert.throws(() => readHistoricalProjectionRequest({ ...request, attestation: { ...request.attestation, sessionId: 'foreign' } }), /session binding/);
});
