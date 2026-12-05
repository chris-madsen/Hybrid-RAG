#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const output = (command, args) => execFileSync(command, args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const match = (value, pattern, label) => {
  const found = value.match(pattern)?.[1];
  if (!found) throw new Error(`could not determine pinned ${label} version`);
  return found.replace(/^v/u, '');
};
const k3s = match(output('k3s', ['--version']), /k3s version (v?[0-9][^\s]*)/u, 'k3s');
const openbao = match(output('bao', ['version']), /OpenBao\s+(v?[0-9][^\s]*)/u, 'OpenBao');
const flux = match(output('flux', ['--version']), /(?:flux version\s+)?(v?[0-9]+\.[0-9]+\.[0-9]+(?:[-+][A-Za-z0-9.-]+)?)/u, 'Flux');
const controllerManifest = output('flux', ['install', '--export', '--namespace=flux-system']);
const fluxControllerImages = [...controllerManifest.matchAll(/^\s+image:\s+(\S+)\s*$/gmu)].map((entry) => entry[1]).sort();
if (fluxControllerImages.length !== 4) throw new Error('expected four pinned Flux controller images');
const target = resolve(root, 'infra/deployment/platform-runtime.json');
const previous = JSON.parse(readFileSync(target, 'utf8'));
if (previous.schemaVersion !== 1) throw new Error('unsupported platform runtime manifest');
writeFileSync(target, `${JSON.stringify({ schemaVersion: 1, k3sVersion: k3s, openbaoVersion: openbao, fluxVersion: flux, fluxControllerImages }, null, 2)}\n`);
