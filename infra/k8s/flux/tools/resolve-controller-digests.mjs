#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';

const OWNER = 'fluxcd';
const names = new Set(['helm-controller', 'kustomize-controller', 'notification-controller', 'source-controller']);
const manifestAccept = 'application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json';
const format = /^ghcr\.io\/fluxcd\/(helm-controller|kustomize-controller|notification-controller|source-controller):(v\d+\.\d+\.\d+)$/u;

export function validateManifest(raw, contentDigest) {
  const calculated = 'sha256:' + createHash('sha256').update(raw).digest('hex');
  if (typeof contentDigest !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(contentDigest)) throw new Error('registry manifest SHA-256 header is missing or malformed');
  if (contentDigest !== calculated) throw new Error('registry manifest digest does not match fetched bytes');
  const data = JSON.parse(raw.toString('utf8'));
  if (!['application/vnd.oci.image.index.v1+json', 'application/vnd.docker.distribution.manifest.list.v2+json'].includes(data.mediaType)) {
    throw new Error('registry did not return a multiarchitecture manifest index');
  }
  if (!Array.isArray(data.manifests) || data.manifests.length === 0) throw new Error('empty OCI manifest index');
  const amd64 = data.manifests.filter(m => m.platform?.os === 'linux' && m.platform.architecture === 'amd64');
  if (amd64.length !== 1 || !/^sha256:[a-f0-9]{64}$/u.test(amd64[0].digest)) throw new Error('missing or ambiguous linux/amd64 image digest');
  return { manifestDigest: calculated, amd64ManifestDigest: amd64[0].digest };
}

export async function resolveController(imageTag, fetcher = fetch) {
  const matched = imageTag.match(format);
  if (!matched) throw new Error('unapproved Flux controller image name/tag');
  const [, name, version] = matched;
  const tokenUrl = new URL('https://ghcr.io/token');
  tokenUrl.searchParams.set('service', 'ghcr.io');
  tokenUrl.searchParams.set('scope', 'repository:' + OWNER + '/' + name + ':pull');
  const response = await fetcher(tokenUrl.toString(), { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error('GHCR token acquisition HTTP ' + response.status);
  const payload = await response.json();
  if (!payload || typeof payload.token !== 'string' || payload.token.length < 20) throw new Error('GHCR token missing');
  const manifestUrl = 'https://ghcr.io/v2/' + OWNER + '/' + name + '/manifests/' + version;
  const result = await fetcher(manifestUrl, { headers: { Accept: manifestAccept, Authorization: 'Bearer ' + payload.token } });
  if (!result.ok) throw new Error('GHCR manifest request HTTP ' + result.status);
  const bytes = Buffer.from(await result.arrayBuffer());
  if (bytes.length > 1024 * 1024) throw new Error('GHCR manifest exceeded size limit');
  const digests = validateManifest(bytes, result.headers.get('docker-content-digest'));
  return { name, version, imageTag, pinnedImage: imageTag + '@' + digests.manifestDigest, ...digests };
}

export async function resolveControllers(runtime, fetcher = fetch) {
  if (runtime.fluxVersion !== '2.10.0' || !Array.isArray(runtime.fluxControllerImages) || runtime.fluxControllerImages.length !== 4) {
    throw new Error('unexpected Flux version or controller inventory');
  }
  const parsed = runtime.fluxControllerImages.map(x => {
    const m = typeof x === 'string' ? x.match(format) : null;
    if (!m || !names.has(m[1])) throw new Error('unapproved controller image');
    return { name: m[1], imageTag: x };
  });
  if (new Set(parsed.map(p => p.name)).size !== 4) throw new Error('duplicate or missing Flux controller');
  const resolved = [];
  for (const { imageTag } of parsed) resolved.push(await resolveController(imageTag, fetcher));
  return { schemaVersion: 1, fluxVersion: runtime.fluxVersion, platform: 'linux/amd64', images: resolved };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
  const runtime = JSON.parse(readFileSync(resolve(root, 'infra/deployment/platform-runtime.json'), 'utf8'));
  resolveControllers(runtime).then(out => process.stdout.write(JSON.stringify(out, null, 2) + '\n'))
    .catch(e => { process.stderr.write('Flux digest resolution BLOCKED: ' + e.message + '\n'); process.exitCode = 1; });
}
