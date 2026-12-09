import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { validateManifest, resolveControllers } from '../infra/k8s/flux/tools/resolve-controller-digests.mjs';
const sha = x => 'sha256:' + createHash('sha256').update(x).digest('hex');
const raw = Buffer.from(JSON.stringify({ mediaType: 'application/vnd.oci.image.index.v1+json', manifests: [
  { platform: { os: 'linux', architecture: 'amd64' }, digest: sha('amd64') },
  { platform: { os: 'linux', architecture: 'arm64' }, digest: sha('arm64') },
] }));
test('registry SHA-256 rejects tampering or absent linux/amd64', () => {
  assert.equal(validateManifest(raw, sha(raw)).manifestDigest, sha(raw));
  assert.throws(() => validateManifest(raw, sha('wrong')), /does not match/u);
  assert.throws(() => validateManifest(raw, null), /header is missing/u);
  assert.throws(() => validateManifest(raw, 'sha256:bad'), /header is missing/u);
  const empty = Buffer.from(JSON.stringify({ mediaType:'application/vnd.oci.image.index.v1+json', manifests: [] }));
  assert.throws(() => validateManifest(empty, sha(empty)), /empty/u);

  const noAmd64 = Buffer.from(JSON.stringify({
    mediaType: 'application/vnd.oci.image.index.v1+json',
    manifests: [{ platform: { os: 'linux', architecture: 'arm64' }, digest: sha('arm64') }],
  }));
  assert.throws(() => validateManifest(noAmd64, sha(noAmd64)), /missing or ambiguous linux\/amd64/u);
  const twoAmd64 = Buffer.from(JSON.stringify({
    mediaType: 'application/vnd.oci.image.index.v1+json',
    manifests: [
      { platform: { os: 'linux', architecture: 'amd64' }, digest: sha('one') },
      { platform: { os: 'linux', architecture: 'amd64' }, digest: sha('two') },
    ],
  }));
  assert.throws(() => validateManifest(twoAmd64, sha(twoAmd64)), /missing or ambiguous linux\/amd64/u);
});
test('four exact images resolve to verified OCI index digests', async () => {
  const runtime = { fluxVersion: '2.10.0', fluxControllerImages: [
    'ghcr.io/fluxcd/helm-controller:v1.7.1', 'ghcr.io/fluxcd/kustomize-controller:v1.10.1',
    'ghcr.io/fluxcd/notification-controller:v1.10.0', 'ghcr.io/fluxcd/source-controller:v1.10.1',
  ] };
  const seen = [];
  const fetcher = async (url, opts) => {
    seen.push({ url, opts });
    if (url.includes('/token?')) return new Response(JSON.stringify({ token: 'this-is-test-token-very-long' }), { status: 200 });
    return new Response(raw, { status: 200, headers: { 'docker-content-digest': sha(raw) } });
  };
  const resolved = await resolveControllers(runtime, fetcher);
  assert.equal(resolved.images.length, 4);
  assert.ok(resolved.images.every(x => x.pinnedImage.endsWith('@' + sha(raw))));
  assert.equal(seen.length, 8);
  assert.ok(seen.filter(x => x.url.includes('/manifests/')).every(x => x.opts.headers.Accept.includes('oci.image.index')));
  await assert.rejects(resolveControllers({ ...runtime, fluxControllerImages: [
    runtime.fluxControllerImages[0], runtime.fluxControllerImages[0],
    runtime.fluxControllerImages[2], runtime.fluxControllerImages[3],
  ] }, fetcher), /duplicate/u);
});


import { readFileSync } from 'node:fs';
import { pinFluxControllers, pins } from '../scripts/pin-flux-controller-images.mjs';

test('approved OCI indexes pin four controllers exactly once, idempotently and fail closed', () => {
  const input = pins.controllers.map(p => 'image: ' + p.tag + '\n').join('');
  const expected = pins.controllers.map(p => 'image: ' + p.tag + '@' + p.indexDigest + '\n').join('');
  assert.equal(pinFluxControllers(input), expected);
  assert.equal(pinFluxControllers(expected), expected);
  assert.throws(() => pinFluxControllers(input.replace(pins.controllers[0].tag, pins.controllers[0].tag.replace('v1.7.1','v1.7.2'))), /Unapproved or duplicate/u);
  assert.throws(() => pinFluxControllers(expected.replace(pins.controllers[0].indexDigest, 'sha256:' + '0'.repeat(64))), /Unapproved or duplicate/u);
  assert.throws(() => pinFluxControllers(input + 'image: ' + pins.controllers[0].tag + '\n'), /Unapproved or duplicate/u);
  assert.throws(() => pinFluxControllers(input.replace('image: ' + pins.controllers[3].tag, 'image: busybox:latest')), /Expected exactly four/u);
  const staticManifest = readFileSync(new URL('../infra/k8s/flux/clusters/local-k3s/source-controller-memory.yaml', import.meta.url), 'utf8');
  const source = pins.controllers.find(p => p.name === 'source-controller');
  assert.ok(staticManifest.includes('image: ' + source.tag + '@' + source.indexDigest));
});
