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
  // The Harbor admission policies have been retired. Keep the separately
  // scoped artifact-reader NetworkPolicy under the pruning security owner.
  const marker = 'flux-system_ace-platform-ownership__ConfigMap';
  const reader = 'ace-harbor-trusted_ace-harbor-artifact-reader_networking.k8s.io_NetworkPolicy';
  const admissionIds = [...a, ...b].filter(id => id.includes('_admissionregistration.k8s.io_'));
  if (admissionIds.length > 0) return result('BLOCKED', 'harbor-admission-policy-removal-pending', { count: admissionIds.length });
  if (b.length !== 2 || !b.includes(marker) || !b.includes(reader))
    return result('BLOCKED', 'unexpected-child-inventory');
  if (a.some(id => id === reader)) return result('FAIL', 'overlapping-flux-inventories');
  return result('PASS', 'harbor-admission-policies-retired', {
    revision, rootResources: a.length, childResources: b.length,
    owners: { artifactReader: 'ace-platform-security' },
    stageTwoTransfer: 'RETIRED',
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
