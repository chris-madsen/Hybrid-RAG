#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateImageDigests } from './deployment-plan.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const packages = { ace: 'hybrid-rag-ace', bifrost: 'hybrid-rag-bifrost' };
const digestPattern = /^sha256:[a-f0-9]{64}$/u;
const repository = 'chris-madsen/Hybrid-RAG';

export const planPackageRetention = ({ versions, activeDigests, now, keepLatest = 3, minimumAgeMs = 24 * 60 * 60 * 1000, manifestGraph }) => {
  if (!Array.isArray(versions) || !Array.isArray(activeDigests) || !Number.isFinite(Date.parse(now))) {
    throw new TypeError('versions, activeDigests and a valid now timestamp are required');
  }
  if (!Number.isSafeInteger(keepLatest) || keepLatest < 1 || !Number.isSafeInteger(minimumAgeMs) || minimumAgeMs < 0) throw new TypeError('invalid retention bounds');
  if (activeDigests.some((digest) => typeof digest !== 'string' || !digestPattern.test(digest))) {
    throw new TypeError('invalid active OCI digest');
  }
  if (new Set(versions.map((v) => String(v.id))).size !== versions.length
      || new Set(versions.map((v) => v.name)).size !== versions.length) throw new Error('duplicate registry inventory identity');
  const timestamp = Date.parse(now);
  const ordered = [...versions].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  // Keep the latest tagged release versions, not the latest platform children.
  const retainedIds = new Set(ordered.filter((version) => Array.isArray(version.metadata?.container?.tags) && version.metadata.container.tags.length > 0).slice(0, keepLatest).map((version) => String(version.id)));
  const plan = ordered.map((version) => {
    const digest = version.name;
    const tags = version.metadata?.container?.tags;
    if (typeof digest !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(digest)
      || !Array.isArray(tags) || tags.some((tag) => typeof tag !== 'string') || !/^[1-9][0-9]*$/u.test(String(version.id)) || !Number.isFinite(Date.parse(version.created_at))) {
      throw new TypeError(`malformed GHCR version record: ${JSON.stringify(version)}`);
    }
    const lastChange = version.updated_at === undefined ? Date.parse(version.created_at) : Date.parse(version.updated_at);
    if (!Number.isFinite(lastChange)) throw new TypeError('malformed version update timestamp');
    const ageMs = timestamp - Math.max(Date.parse(version.created_at), lastChange);
    const protectedByAge = ageMs < minimumAgeMs;
    const active = activeDigests.includes(digest);
    const newest = retainedIds.has(String(version.id));
    const eligible = (manifestGraph !== undefined || tags.length > 0) && !active && !newest && !protectedByAge;
    return { id: String(version.id), digest, tags, createdAt: version.created_at, active, newest, eligible };
  });
  if (manifestGraph === undefined) return plan;
  for (const digest of [...plan.map((entry) => entry.digest), ...activeDigests]) {
    const manifest = manifestGraph.get(digest);
    if (!manifest || !Array.isArray(manifest.children)
        || manifest.children.some((child) => !digestPattern.test(child) || !manifestGraph.has(child))
        || (manifest.subject !== undefined && (!digestPattern.test(manifest.subject) || !manifestGraph.has(manifest.subject)))) {
      throw new Error('incomplete OCI graph for ' + digest);
    }
  }
  // Protect all OCI children of every retained root, plus attestations
  // attached to a retained subject. Missing inventory is an error, not
  // permission to delete. Without a verified graph, callers only inventory.
  const protectedDigests = new Set([...activeDigests, ...plan.filter((entry) => !entry.eligible).map((entry) => entry.digest)]);
  const stack = [...protectedDigests];
  while (stack.length > 0) {
    const digest = stack.pop();
    const manifest = manifestGraph.get(digest);
    if (!manifest) throw new Error('incomplete OCI graph for ' + digest);
    const referrers = [...manifestGraph].filter(([, value]) => value.subject === digest).map(([key]) => key);
    for (const reference of [...manifest.children, ...(manifest.subject ? [manifest.subject] : []), ...referrers]) {
      if (!protectedDigests.has(reference)) {
        protectedDigests.add(reference);
        stack.push(reference);
      }
    }
  }
  return plan.map((entry) => ({ ...entry, eligible: entry.eligible && !protectedDigests.has(entry.digest) }));
};

export const deletionOrder = (plan, graph) => {
  const candidates = new Map(plan.filter((entry) => entry.eligible).map((entry) => [entry.digest, entry]));
  const parents = new Map([...candidates.keys()].map((digest) => [digest, 0]));
  const references = (digest) => {
    const manifest = graph.get(digest);
    if (!manifest) throw new Error('missing OCI manifest for ' + digest);
    return [...new Set([...manifest.children, ...(manifest.subject ? [manifest.subject] : [])])].filter((child) => candidates.has(child));
  };
  for (const digest of candidates.keys()) for (const child of references(digest)) parents.set(child, parents.get(child) + 1);
  const ready = [...parents].filter(([, count]) => count === 0).map(([digest]) => digest);
  const result = [];
  while (ready.length > 0) {
    const digest = ready.pop();
    result.push(candidates.get(digest));
    for (const child of references(digest)) {
      parents.set(child, parents.get(child) - 1);
      if (parents.get(child) === 0) ready.push(child);
    }
  }
  if (result.length !== candidates.size) throw new Error('cyclic OCI manifest graph');
  return result;
};

// Compare the entire remaining package inventory, not merely the version
// about to be deleted: a newly pushed or retagged parent can reference it.
export const inventoryFingerprint = (versions) => JSON.stringify(versions.map((version) => ({
  id: String(version.id), name: version.name, created: version.created_at,
  updated: version.updated_at ?? null, tags: [...version.metadata.container.tags].sort(),
})).sort((a, b) => a.id.localeCompare(b.id)));

export const assertUnchangedInventory = (expected, observed) => {
  if (inventoryFingerprint(expected) !== inventoryFingerprint(observed)) {
    throw new Error('registry inventory changed during retention; rerun');
  }
};

const gh = (args, token) => JSON.parse(execFileSync('gh', ['api', ...args], {
  cwd: root,
  encoding: 'utf8',
  env: { ...process.env, GH_TOKEN: token },
  maxBuffer: 10 * 1024 * 1024,
}));

const activeDigests = (token, main) => {
  const targets = JSON.parse(readFileSync(resolve(root, 'infra/deployment/deployment-targets.json'), 'utf8'));
  const protectedByImage = new Map(Object.keys(packages).map((image) => [image, new Set()]));
  const add = (digests) => {
    for (const [image, digest] of Object.entries(digests)) {
      if (!protectedByImage.has(image)) throw new Error('unregistered retention image: ' + image);
      protectedByImage.get(image).add(digest);
    }
  };
  const pulls = gh(['--paginate', '--slurp', '/repos/' + repository + '/pulls?state=open&per_page=100'], token).flat();
  const promotionHeads = pulls.filter((pr) => pr.head?.repo?.full_name === repository && /^automation\/image-digests(?:-|$)/u.test(pr.head.ref)).map((pr) => pr.head.sha);
  for (const targetKey of Object.keys(targets.targets)) {
    const target = targets.targets[targetKey];
    add(validateImageDigests(targetKey, readFileSync(resolve(root, target.digestFile), 'utf8')));
    for (const head of promotionHeads) {
      if (!/^[a-f0-9]{40}$/u.test(head)) throw new Error('invalid pending promotion head');
      const file = gh(['/repos/' + repository + '/contents/' + target.digestFile + '?ref=' + head], token);
      if (file.encoding !== 'base64') throw new Error('unreadable pending promotion');
      // A pending first promotion may contain zero markers: keep the current
      // complete deployment and defer cleanup until that promotion is resolved.
      add(validateImageDigests(targetKey, Buffer.from(file.content, 'base64').toString('utf8')));
    }
  }
  return { protectedByImage, fingerprint: JSON.stringify([main, [...promotionHeads].sort()]) };
};

const loadManifestGraph = (packageName, roots) => {
  const graph = new Map();
  const queue = [...roots];
  while (queue.length > 0) {
    const digest = queue.pop();
    if (graph.has(digest)) continue;
    if (!digestPattern.test(digest)) throw new Error('invalid OCI digest');
    const manifest = JSON.parse(execFileSync('docker', ['buildx', 'imagetools', 'inspect', '--raw', 'ghcr.io/chris-madsen/' + packageName + '@' + digest], {
      encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: 60_000,
    }));
    if (manifest.schemaVersion !== 2) throw new Error('unsupported OCI manifest: ' + digest);
    const children = (manifest.manifests ?? []).map((item) => item.digest);
    const subject = manifest.subject?.digest;
    if (children.some((child) => !digestPattern.test(child)) || (subject !== undefined && !digestPattern.test(subject))) throw new Error('invalid OCI reference');
    graph.set(digest, { children, subject });
    queue.push(...children, ...(subject ? [subject] : []));
  }
  return graph;
};

const currentMain = (token) => gh(['/repos/' + repository + '/git/ref/heads/main'], token).object.sha;

const run = async () => {
  const apply = process.argv.includes('--apply');
  const fixtureIndex = process.argv.indexOf('--versions-json');
  if (apply && (fixtureIndex >= 0 || process.env.RETENTION_NOW !== undefined)) throw new Error('test inputs cannot authorize registry deletion');
  const now = process.env.RETENTION_NOW ?? new Date().toISOString();
  const token = process.env.GH_TOKEN;
  if (!token) throw new Error('GH_TOKEN is required to inspect GHCR package versions');
  const main = currentMain(token);
  const checkout = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  if (checkout !== main) throw new Error('retention must use current protected main');
  const { protectedByImage, fingerprint } = activeDigests(token, main);
  const pending = [];
  for (const [image, packageName] of Object.entries(packages)) {
    const endpoint = '/users/chris-madsen/packages/container/' + packageName + '/versions';
    const versions = fixtureIndex >= 0
      ? JSON.parse(process.argv[fixtureIndex + 1])
      : gh(['--paginate', '--slurp', endpoint + '?per_page=100'], token).flat();
    const active = [...protectedByImage.get(image)];
    // Validate inventory before querying manifests; no external fixture may authorize deletion.
    planPackageRetention({ versions, activeDigests: active, now });
    const graph = fixtureIndex >= 0 ? undefined : loadManifestGraph(packageName, [...versions.map((version) => version.name), ...active]);
    const plan = planPackageRetention({ versions, activeDigests: active, now, manifestGraph: graph });
    process.stdout.write(packageName + ': ' + plan.filter((entry) => entry.eligible).length + ' candidate(s)' + (apply ? ' for deletion' : ' (dry-run)') + '\n');
    for (const entry of plan) {
      process.stdout.write('  ' + (entry.eligible ? 'CANDIDATE' : 'KEEP') + ' ' + entry.digest + ' tags=' + JSON.stringify(entry.tags) + ' created=' + entry.createdAt + '\n');
    }
    if (apply) pending.push({ endpoint, entries: deletionOrder(plan, graph), versions });
  }
  if (!apply) return;
  for (const { endpoint, entries, versions } of pending) {
    let remaining = versions;
    for (const entry of entries) {
      const inventory = gh(['--paginate', '--slurp', endpoint + '?per_page=100'], token).flat();
      planPackageRetention({ versions: inventory, activeDigests: [], now });
      assertUnchangedInventory(remaining, inventory);
      const latest = currentMain(token);
      if (latest !== main || activeDigests(token, latest).fingerprint !== fingerprint) throw new Error('deployment or pending promotion changed; rerun retention');
      const current = gh([endpoint + '/' + entry.id], token);
      const observed = versions.find((version) => String(version.id) === entry.id);
      if (current.name !== observed.name || current.updated_at !== observed.updated_at
          || JSON.stringify(current.metadata?.container?.tags) !== JSON.stringify(observed.metadata?.container?.tags)) {
        throw new Error('registry version changed during retention; rerun');
      }
      execFileSync('gh', ['api', '--method', 'DELETE', endpoint + '/' + entry.id], {
        cwd: root, env: { ...process.env, GH_TOKEN: token }, stdio: 'inherit',
      });
      remaining = remaining.filter((version) => String(version.id) !== entry.id);
      process.stdout.write('DELETED ' + entry.digest + '\n');
    }
  }
};

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : 'GHCR retention failed'}\n`);
    process.exitCode = 1;
  });
}
