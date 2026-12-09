#!/usr/bin/env node
// Strictly read-only preflight for Flux F05. Never reads Secrets or mutates a cluster.
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const result = (status, reason, extra = {}) => ({ status, reason, ...extra });
export function assess(snapshot) {
  if (!Array.isArray(snapshot?.items)) return result('BLOCKED', 'invalid-kustomization-list');
  const found = snapshot.items.filter(x => ['flux-system', 'ace-platform-security'].includes(x?.metadata?.name));
  if (found.length !== 2 || new Set(found.map(x => x.metadata.name)).size !== 2)
    return result('BLOCKED', 'missing-or-duplicate-kustomizations');
  const root = found.find(x => x.metadata.name === 'flux-system');
  const child = found.find(x => x.metadata.name === 'ace-platform-security');
  if (root.spec?.prune !== false || child.spec?.prune !== true)
    return result('FAIL', 'unexpected-prune-boundary');
  for (const x of [root, child]) {
    const ready = x.status?.conditions?.some(c => c.type === 'Ready' && c.status === 'True');
    if (!Number.isInteger(x.metadata?.generation) || !Number.isInteger(x.status?.observedGeneration) ||
      x.status.observedGeneration !== x.metadata.generation || !ready)
      return result('BLOCKED', 'stale-or-unready-owner', { owner: x.metadata.name });
  }
  const revision = root.status?.lastAppliedRevision;
  if (typeof revision !== 'string' || !revision || child.status?.lastAppliedRevision !== revision)
    return result('BLOCKED', 'owner-revisions-differ');
  const inventories = [root, child].map(x => x.status?.inventory?.entries);
  if (inventories.some(a => !Array.isArray(a) || a.length === 0 || a.some(e => !e || typeof e.id !== 'string' || !e.id)))
    return result('BLOCKED', 'inventory-missing');
  const [a, b] = inventories.map(xs => xs.map(x => x.id));
  if (new Set(a).size !== a.length || new Set(b).size !== b.length)
    return result('FAIL', 'duplicate-inventory-id');
  if (b.some(id => a.includes(id))) return result('FAIL', 'overlapping-flux-inventories');
  // Every known policy family must be complete, nonoverlapping, and
  // owned by exactly one Kustomization. The isolation family is already
  // child-owned. During migration, either legacy family may be root- or
  // child-owned; the trusted reader NetworkPolicy follows its VAP/Binding.
  const marker = 'flux-system_ace-platform-ownership__ConfigMap';
  const family = name => [
    `_${name}_admissionregistration.k8s.io_ValidatingAdmissionPolicy`,
    `_${name}_admissionregistration.k8s.io_ValidatingAdmissionPolicyBinding`,
  ];
  const families = {
    candidate: family('ace-harbor-candidate-pods'),
    trusted: [...family('ace-harbor-trusted-runner'),
      'ace-harbor-trusted_ace-harbor-artifact-reader_networking.k8s.io_NetworkPolicy'],
    isolation: family('ace-harbor-candidate-isolation'),
  };
  const expectedChild = [marker];
  const owners = {};
  for (const [name, ids] of Object.entries(families)) {
    if (ids.every(id => b.includes(id))) {
      owners[name] = 'ace-platform-security';
      expectedChild.push(...ids);
    } else if (name !== 'isolation' && ids.every(id => a.includes(id))) {
      owners[name] = 'flux-system';
    } else {
      return result('BLOCKED', 'policy-family-missing-or-split', { family: name });
    }
  }
  if (b.length !== expectedChild.length || expectedChild.some(id => !b.includes(id)))
    return result('BLOCKED', 'unexpected-child-inventory');
  const expectedRootPolicyIds = Object.entries(families)
    .filter(([name]) => owners[name] === 'flux-system').flatMap(([, ids]) => ids);
  if (a.some(id => id.includes('_admissionregistration.k8s.io_') && !expectedRootPolicyIds.includes(id)))
    return result('BLOCKED', 'unexpected-root-admission-inventory');
  const transferred = ['candidate', 'trusted'].filter(name => owners[name] === 'ace-platform-security').length;
  return result('PASS', 'nonoverlapping-policy-families', {
    revision, rootResources: a.length, childResources: b.length, owners,
    stageTwoTransfer: transferred === 2 ? 'INVENTORY_OBSERVED' : transferred === 1 ? 'PARTIAL' : 'NOT_RUN',
    admissionLiveProof: 'NOT_VERIFIED',
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  try {
    let source;
    if (args.length === 2 && args[0] === '--snapshot') {
      source = readFileSync(args[1], 'utf8');
    } else if (args.length === 2 && args[0] === '--kubeconfig') {
      const r = spawnSync('kubectl', ['--kubeconfig', args[1], '--request-timeout=8s',
        '-n', 'flux-system', 'get', 'kustomizations.kustomize.toolkit.fluxcd.io', '-o', 'json'],
        { encoding: 'utf8', timeout: 15000, maxBuffer: 1024 * 1024 });
      if (r.status !== 0 || !r.stdout) throw new Error('cluster-inaccessible');
      source = r.stdout;
    } else throw new Error('explicit-source-required');
    const verdict = assess(JSON.parse(source));
    process.stdout.write(JSON.stringify(verdict) + '\n');
    process.exitCode = verdict.status === 'PASS' ? 0 : verdict.status === 'FAIL' ? 1 : 2;
  } catch {
    // Sanitized failure: do not log kubectl stderr, kubeconfig contents or raw snapshots.
    process.stdout.write(JSON.stringify(result('BLOCKED', 'source-unavailable')) + '\n');
    process.exitCode = 2;
  }
}
