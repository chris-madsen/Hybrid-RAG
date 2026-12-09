#!/usr/bin/env node
// Pins exact Flux 2.10.0 controller image references in flux install --export.
// Fail closed for unknown tags, missing/duplicated images and altered digests.
import { readFileSync, writeFileSync, lstatSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const pins = JSON.parse(readFileSync(resolve(here, '../infra/k8s/flux/controller-image-pins.json'), 'utf8'));

export function pinFluxControllers(source, fixture = pins) {
  if (fixture.schemaVersion !== 1 || fixture.fluxVersion !== '2.10.0' ||
      fixture.platform !== 'linux/amd64' || !Array.isArray(fixture.controllers) ||
      fixture.controllers.length !== 4) throw new Error('Unexpected Flux controller pin inventory');
  const expected = new Map([
    ['helm-controller', 'v1.7.1'],
    ['kustomize-controller', 'v1.10.1'],
    ['notification-controller', 'v1.10.0'],
    ['source-controller', 'v1.10.1'],
  ]);
  const approved = new Map();
  for (const p of fixture.controllers) {
    if (!expected.has(p.name) || p.tag !== 'ghcr.io/fluxcd/' + p.name + ':' + expected.get(p.name) ||
      !/^sha256:[a-f0-9]{64}$/.test(p.indexDigest) ||
      !/^sha256:[a-f0-9]{64}$/.test(p.amd64ManifestDigest) ||
      approved.has(p.tag)) throw new Error('Invalid/duplicated pinned Flux image');
    approved.set(p.tag, p);
  }
  if (approved.size !== 4) throw new Error('Missing Flux controller pin');
  const seen = new Set();
  const output = source.replace(/^([ \t]*image:[ \t]*)(ghcr\.io\/fluxcd\/[a-z-]+:[^ \t\r\n]+)([ \t]*)$/gm,
    (line, prefix, image, suffix) => {
      const tag = image.split('@')[0];
      const p = approved.get(tag);
      if (!p || (image !== p.tag && image !== p.tag + '@' + p.indexDigest) || seen.has(tag)) {
        throw new Error('Unapproved or duplicate Flux image: ' + tag);
      }
      seen.add(tag);
      return prefix + p.tag + '@' + p.indexDigest + suffix;
    });
  if (seen.size !== 4) throw new Error('Expected exactly four Flux controller Deployment images; found ' + seen.size);
  return output;
}

const entry = process.argv[1];
if (entry && resolve(entry) === fileURLToPath(import.meta.url)) {
  const file = process.argv[2];
  if (process.argv.length !== 3 || !file || lstatSync(file).isSymbolicLink() || !lstatSync(file).isFile()) {
    throw new Error('Usage: pin-flux-controller-images.mjs <regular-export-yaml>');
  }
  const original = readFileSync(file, 'utf8');
  writeFileSync(file, pinFluxControllers(original));
  process.stdout.write('PASS: all four approved Flux OCI index digests pinned\n');
}
