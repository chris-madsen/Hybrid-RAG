import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assess } from '../scripts/platform-flux-inventory-preflight.mjs';

const vap = '_ace-harbor-candidate-pods_admissionregistration.k8s.io_ValidatingAdmissionPolicy';
const binding = '_ace-harbor-candidate-pods_admissionregistration.k8s.io_ValidatingAdmissionPolicyBinding';
const owner = (name, prune, ids) => ({
  metadata: { name, generation: 2 },
  spec: { prune },
  status: { observedGeneration: 2, conditions: [{ type: 'Ready', status: 'True' }],
    inventory: { entries: ids.map(id => ({ id, v: 'v1' })) } },
});
const fresh = () => ({ items: [
  owner('flux-system', false, [vap, binding]),
  owner('ace-platform-security', true, ['flux-system_ace-platform-ownership__ConfigMap']),
] });
test('stage-one ownership passes only disjoint and current inventories', () => {
  const x = assess(fresh());
  assert.equal(x.status, 'PASS');
  assert.equal(x.stageTwoTransfer, 'NOT_RUN');
  assert.equal(x.admissionLiveProof, 'NOT_VERIFIED');
});
test('overlap, duplicate IDs and prune inversion fail', () => {
  const x = fresh(); x.items[1].status.inventory.entries.push({ id: vap });
  assert.equal(assess(x).reason, 'overlapping-flux-inventories');
  const y = fresh(); y.items[0].status.inventory.entries.push({ id: vap });
  assert.equal(assess(y).reason, 'duplicate-inventory-id');
  const z = fresh(); z.items[0].spec.prune = true;
  assert.equal(assess(z).reason, 'unexpected-prune-boundary');
});
test('unreconciled generation, unobserved policies and missing marker block phase two', () => {
  const x = fresh(); x.items[1].status.observedGeneration = 1;
  assert.equal(assess(x).reason, 'stale-or-unready-owner');
  const y = fresh(); y.items[0].status.inventory.entries = [];
  assert.equal(assess(y).status, 'BLOCKED');
  const z = fresh(); z.items[0].status.inventory.entries = [{ id: 'random_ConfigMap' }];
  assert.equal(assess(z).reason, 'root-policy-owner-not-observed');
  const impostor = fresh();
  impostor.items[0].status.inventory.entries = [
    { id: 'unrelated-policy_admissionregistration.k8s.io_ValidatingAdmissionPolicy' },
    { id: 'unrelated-policy_admissionregistration.k8s.io_ValidatingAdmissionPolicyBinding' },
  ];
  assert.equal(assess(impostor).reason, 'root-policy-owner-not-observed');
  const unrelatedMarker = fresh();
  unrelatedMarker.items[1].status.inventory.entries = [
    { id: 'flux-system_ace-platform-ownership-other__ConfigMap' },
  ];
  assert.equal(assess(unrelatedMarker).reason, 'stage-one-marker-not-exclusive');
  const w = fresh(); w.items[1].status.inventory.entries.push({ id: 'extra_ConfigMap' });
  assert.equal(assess(w).reason, 'stage-one-marker-not-exclusive');
});
test('CLI is read-only, needs explicit source and sanitizes invalid JSON', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'flux-owner-'));
  const cli = new URL('../scripts/platform-flux-inventory-preflight.mjs', import.meta.url).pathname;
  try {
    const path = join(tmp, 'data.json'); writeFileSync(path, JSON.stringify(fresh()));
    const ok = spawnSync(process.execPath, [cli, '--snapshot', path], { encoding: 'utf8' });
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(JSON.parse(ok.stdout).status, 'PASS');
    const no = spawnSync(process.execPath, [cli], { encoding: 'utf8' });
    assert.equal(no.status, 2);
    writeFileSync(path, 'not JSON');
    const bad = spawnSync(process.execPath, [cli, '--snapshot', path], { encoding: 'utf8' });
    assert.equal(bad.status, 2);
    assert.equal(JSON.parse(bad.stdout).reason, 'source-unavailable');
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('real Flux inventory uses leading empty-namespace field for cluster-wide VAPs', () => {
  const real = fresh();
  assert.equal(assess(real).status, 'PASS');
  const invalid = fresh();
  invalid.items[0].status.inventory.entries = [
    { id: vap.substring(1) }, { id: binding.substring(1) },
  ];
  assert.equal(assess(invalid).reason, 'root-policy-owner-not-observed');
});
