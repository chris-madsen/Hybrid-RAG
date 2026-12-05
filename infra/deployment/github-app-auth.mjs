import { createPrivateKey, sign } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';

const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const fixedApiError = (response) => new Error(`GitHub App installation API request failed with status ${response.status}`);

export const createGitHubAppJwt = ({ appId, privateKey, nowSeconds = Math.floor(Date.now() / 1000) }) => {
  if (!Number.isSafeInteger(appId) || appId <= 0) throw new TypeError('a positive numeric GitHub App ID is required');
  if (!Number.isSafeInteger(nowSeconds) || nowSeconds <= 0) throw new TypeError('a valid JWT issue time is required');
  let key;
  try {
    key = privateKey?.type === 'private' ? privateKey : createPrivateKey(privateKey);
    if (key.type !== 'private' || key.asymmetricKeyType !== 'rsa') throw new Error('key type');
  } catch {
    throw new TypeError('a valid RSA private key is required');
  }
  const unsigned = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({ iat: nowSeconds - 60, exp: nowSeconds + 540, iss: String(appId) })}`;
  try {
    return `${unsigned}.${sign('RSA-SHA256', Buffer.from(unsigned), key).toString('base64url')}`;
  } catch {
    throw new Error('GitHub App JWT signing failed');
  }
};

export const readGitHubAppPrivateKey = (filePath) => {
  if (typeof filePath !== 'string' || filePath.length === 0) throw new TypeError('GitHub App key path is required');
  let stat;
  let key;
  try {
    stat = lstatSync(filePath);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('not a regular key file');
    if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) throw new Error('wrong owner');
    if (process.platform !== 'win32' && (stat.mode & 0o777) !== 0o600) throw new Error('wrong mode');
    key = createPrivateKey(readFileSync(filePath));
    if (key.type !== 'private' || key.asymmetricKeyType !== 'rsa') throw new Error('wrong key type');
  } catch (error) {
    if (error instanceof TypeError && error.message === 'GitHub App key path is required') throw error;
    if (error instanceof Error && error.message === 'wrong mode') throw new Error('GitHub App private-key file must have mode 0600');
    if (error instanceof Error && error.message === 'wrong owner') throw new Error('GitHub App private-key file must be owned by the operator');
    throw new Error('GitHub App private-key file is not a valid owner-private RSA key');
  }
  return key;
};

const requestJson = async (fetchImpl, url, init) => {
  let response;
  try {
    response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(15_000) });
  } catch {
    throw new Error('GitHub App installation API request failed');
  }
  if (!response.ok) throw fixedApiError(response);
  try {
    return await response.json();
  } catch {
    throw new Error('GitHub App installation API returned invalid JSON');
  }
};

export const createInstallationToken = async ({ appId, privateKey, owner, repository, fetchImpl = fetch, nowSeconds }) => {
  if (typeof owner !== 'string' || !/^[A-Za-z0-9-]+$/u.test(owner)
    || typeof repository !== 'string' || !/^[A-Za-z0-9._-]+$/u.test(repository)) {
    throw new TypeError('a canonical GitHub owner and repository are required');
  }
  const jwt = createGitHubAppJwt({ appId, privateKey, nowSeconds });
  const headers = {
    accept: 'application/vnd.github+json',
    authorization: `Bearer ${jwt}`,
    'x-github-api-version': '2022-11-28',
  };
  const installation = await requestJson(fetchImpl, `https://api.github.com/repos/${owner}/${repository}/installation`, {
    method: 'GET', headers,
  });
  if (!Number.isSafeInteger(installation?.id) || installation.id <= 0) {
    throw new Error('GitHub App installation response omitted a valid installation ID');
  }
  const accessToken = await requestJson(fetchImpl, `https://api.github.com/app/installations/${installation.id}/access_tokens`, {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({
      repositories: [repository],
      permissions: { contents: 'write', pull_requests: 'write', checks: 'read' },
    }),
  });
  if (typeof accessToken?.token !== 'string' || accessToken.token.length < 20
    || typeof accessToken.expires_at !== 'string' || !Number.isFinite(Date.parse(accessToken.expires_at))) {
    throw new Error('GitHub App installation token response is invalid');
  }
  return { token: accessToken.token, installationId: installation.id, expiresAt: accessToken.expires_at };
};
