import assert from 'node:assert/strict';
import { createVerify, generateKeyPairSync } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createGitHubAppJwt, createInstallationToken, readGitHubAppPrivateKey } from '../infra/deployment/github-app-auth.mjs';

const decodeJwt = (value) => JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));

test('App JWT is a short-lived RS256 token scoped to the configured App ID', () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const nowSeconds = 1_800_000_000;
  const jwt = createGitHubAppJwt({ appId: 6073028, privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }), nowSeconds });
  const [headerPart, payloadPart, signaturePart] = jwt.split('.');
  assert.deepEqual(decodeJwt(headerPart), { alg: 'RS256', typ: 'JWT' });
  assert.deepEqual(decodeJwt(payloadPart), { iat: nowSeconds - 60, exp: nowSeconds + 540, iss: '6073028' });
  const verifier = createVerify('RSA-SHA256');
  verifier.update(`${headerPart}.${payloadPart}`);
  verifier.end();
  assert.equal(verifier.verify(publicKey, Buffer.from(signaturePart, 'base64url')), true);
});

test('installation token request is repository-scoped and least privilege', async () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    if (calls.length === 1) return new Response(JSON.stringify({ id: 98765 }), { status: 200 });
    return new Response(JSON.stringify({ token: 'synthetic-installation-token', expires_at: '2027-01-01T00:00:00Z' }), { status: 201 });
  };
  const result = await createInstallationToken({
    appId: 6073028,
    privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    owner: 'chris-madsen',
    repository: 'Hybrid-RAG',
    fetchImpl,
    nowSeconds: 1_800_000_000,
  });
  assert.equal(result.token, 'synthetic-installation-token');
  assert.equal(calls[0].url, 'https://api.github.com/repos/chris-madsen/Hybrid-RAG/installation');
  assert.match(calls[0].init.headers.authorization, /^Bearer [A-Za-z0-9._-]+$/u);
  assert.equal(calls[1].url, 'https://api.github.com/app/installations/98765/access_tokens');
  assert.deepEqual(JSON.parse(calls[1].init.body), {
    repositories: ['Hybrid-RAG'],
    permissions: { contents: 'write', pull_requests: 'write', checks: 'read' },
  });
  assert.doesNotMatch(JSON.stringify(calls), /synthetic-installation-token/u);
});

test('App auth rejects bad credentials and does not include key bytes in errors', async () => {
  const privateKey = 'synthetic-private-key-never-log';
  assert.throws(() => createGitHubAppJwt({ appId: 6073028, privateKey, nowSeconds: 1_800_000_000 }), /valid RSA private key/u);
  assert.throws(() => createGitHubAppJwt({ appId: '6073028', privateKey: 'unused', nowSeconds: 1_800_000_000 }), /numeric GitHub App ID/u);
  const { privateKey: validKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  await assert.rejects(createInstallationToken({
    appId: 6073028,
    privateKey: validKey.export({ type: 'pkcs8', format: 'pem' }),
    owner: 'chris-madsen',
    repository: 'Hybrid-RAG',
    fetchImpl: async () => new Response('untrusted response text', { status: 403 }),
    nowSeconds: 1_800_000_000,
  }), (error) => {
    assert.match(error.message, /installation API request failed with status 403/u);
    assert.doesNotMatch(error.message, /untrusted response text/u);
    return true;
  });
});

test('local App private-key reader accepts only an owner-private regular key file', (t) => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const keyBytes = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const directory = mkdtempSync(join(tmpdir(), 'ace-release-app-key-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const keyPath = join(directory, 'release-app.pem');
  writeFileSync(keyPath, keyBytes, { mode: 0o600 });
  chmodSync(keyPath, 0o600);
  assert.equal(readGitHubAppPrivateKey(keyPath).asymmetricKeyType, 'rsa');
  if (process.platform !== 'win32') {
    chmodSync(keyPath, 0o644);
    assert.throws(() => readGitHubAppPrivateKey(keyPath), /mode 0600/u);
  }
});
