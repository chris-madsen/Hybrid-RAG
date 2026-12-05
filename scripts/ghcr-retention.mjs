#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateImageDigests } from './deployment-plan.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const packageNames = ['hybrid-rag-ace', 'hybrid-rag-bifrost'];

export const planPackageRetention = ({ versions, activeDigests, now, keepLatest = 3, minimumAgeMs = 24 * 60 * 60 * 1000 }) => {
  if (!Array.isArray(versions) || !Array.isArray(activeDigests) || !Number.isFinite(Date.parse(now))) {
    throw new TypeError('versions, activeDigests and a valid now timestamp are required');
  }
  if (!Number.isSafeInteger(keepLatest) || keepLatest < 1 || !Number.isSafeInteger(minimumAgeMs) || minimumAgeMs < 0) throw new TypeError('invalid retention bounds');
  const timestamp = Date.parse(now);
  const ordered = [...versions].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  // OCI indexes, attestations and platform manifests can be untagged yet
  // reachable from a deployed or rollback image. Never delete untagged versions.
  const retainedIds = new Set(ordered.filter((version) => Array.isArray(version.metadata?.container?.tags) && version.metadata.container.tags.length > 0).slice(0, keepLatest).map((version) => String(version.id)));
  return ordered.map((version) => {
    const digest = version.name;
    const tags = version.metadata?.container?.tags;
    if (typeof digest !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(digest)
      || !Array.isArray(tags) || tags.some((tag) => typeof tag !== 'string') || !/^[1-9][0-9]*$/u.test(String(version.id)) || !Number.isFinite(Date.parse(version.created_at))) {
      throw new TypeError(`malformed GHCR version record: ${JSON.stringify(version)}`);
    }
    const ageMs = timestamp - Date.parse(version.created_at);
    const protectedByAge = ageMs < minimumAgeMs;
    const active = activeDigests.includes(digest);
    const newest = retainedIds.has(String(version.id));
    const eligible = tags.length > 0 && !active && !newest && !protectedByAge;
    return { id: String(version.id), digest, tags, createdAt: version.created_at, active, newest, eligible };
  });
};

const gh = (args, token) => JSON.parse(execFileSync('gh', ['api', ...args], {
  cwd: root,
  encoding: 'utf8',
  env: { ...process.env, GH_TOKEN: token },
  maxBuffer: 10 * 1024 * 1024,
}));

const activeDigests = () => {
  const targets = JSON.parse(readFileSync(resolve(root, 'infra/deployment/deployment-targets.json'), 'utf8'));
  const digests = new Set();
  for (const targetKey of Object.keys(targets.targets)) {
    const target = targets.targets[targetKey];
    const file = readFileSync(resolve(root, target.digestFile), 'utf8');
    for (const digest of Object.values(validateImageDigests(targetKey, file))) digests.add(digest);
  }
  if (digests.size === 0) {
    throw new Error('deployment targets have no publishable active image digests');
  }
  return [...digests];
};

const run = async () => {
  const apply = process.argv.includes('--apply');
  const fixtureIndex = process.argv.indexOf('--versions-json');
  if (apply && (fixtureIndex >= 0 || process.env.RETENTION_NOW !== undefined)) throw new Error('test inputs cannot authorize registry deletion');
  const now = process.env.RETENTION_NOW ?? new Date().toISOString();
  const active = activeDigests();
  const token = process.env.GH_TOKEN;
  if (!token) throw new Error('GH_TOKEN is required to inspect GHCR package versions');
  const plans = new Map();
  for (const packageName of packageNames) {
    const versions = fixtureIndex >= 0
      ? JSON.parse(process.argv[fixtureIndex + 1])
      : gh(['--paginate', '--slurp', `/users/chris-madsen/packages/container/${packageName}/versions?per_page=100`], token).flat();
    const plan = planPackageRetention({ versions, activeDigests: active, now });
    plans.set(packageName, plan);
    process.stdout.write(`${packageName}: ${plan.filter((entry) => entry.eligible).length} candidate(s)${apply ? ' to delete' : ' (dry-run)'}\n`);
    for (const entry of plan) {
      process.stdout.write(`  ${entry.eligible ? (apply ? 'DELETE' : 'WOULD DELETE') : 'KEEP'} ${entry.digest} tags=${JSON.stringify(entry.tags)} created=${entry.createdAt}${entry.active ? ' active-target' : ''}${entry.newest ? ' recent' : ''}\n`);
    }
  }
  if (!apply) return;
  // A registry listing alone cannot attest the OCI dependency closure, the
  // currently running cluster, or all rollback references. Until that separate
  // acceptance exists, a manual apply request is refused, not silently dry-run.
  throw new Error('deletion blocked: qualify OCI reachability and live/rollback references before enabling apply');
};

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : 'GHCR retention failed'}\n`);
    process.exitCode = 1;
  });
}
