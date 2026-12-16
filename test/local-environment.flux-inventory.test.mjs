import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assess } from '../scripts/platform-flux-inventory-preflight.mjs';

const revision = 'main@sha1:' + 'a'.repeat(40);
const marker = 'flux-system_ace-platform-ownership__ConfigMap';
const reader = 'ace-harbor-trusted_ace-harbor-artifact-reader_networking.k8s.io_NetworkPolicy';
const candidatePolicy = '_ace-harbor-candidate-isolation_admissionregistration.k8s.io_ValidatingAdmissionPolicy';
const bootstrap = '_ace-local__Namespace';
const owner = (name, prune, ids) => ({
  metadata: { name, generation: 2 },
  spec: { prune },
  status: { observedGeneration: 2, lastAppliedRevision: revision,
    conditions: [{ type: 'Ready', status: 'True' }],
    inventory: { entries: ids.map(id => ({ id, v: 'v1' })) } },
});
const fresh = () => ({ items: [
  owner('flux-system', false, [bootstrap]),
  owner('ace-platform-security', true, [marker, reader]),
] });
test('retired admission policies leave only the pruning owner and artifact-reader NetworkPolicy', () => {
  const x = assess(fresh());
  assert.equal(x.status, 'PASS');
  assert.equal(x.reason, 'harbor-admission-policies-retired');
  assert.equal(x.stageTwoTransfer, 'RETIRED');
  assert.equal(x.admissionLiveProof, 'NOT_VERIFIED');
  assert.deepEqual(x.owners, { artifactReader: 'ace-platform-security' });
});
test('overlap, duplicate IDs and prune inversion fail', () => {
  const x = fresh(); x.items[0].status.inventory.entries.push({ id: reader });
  assert.equal(assess(x).reason, 'overlapping-flux-inventories');
  const y = fresh(); y.items[1].status.inventory.entries.push({ id: marker });
  assert.equal(assess(y).reason, 'duplicate-inventory-id');
  const z = fresh(); z.items[0].spec.prune = true;
  assert.equal(assess(z).reason, 'unexpected-prune-boundary');
});
test('stale owners, residual admission policies and unexpected child resources block rollout', () => {
  const x = fresh(); x.items[1].status.observedGeneration = 1;
  assert.equal(assess(x).reason, 'stale-or-unready-owner');
  const y = fresh(); y.items[1].status.lastAppliedRevision = 'main@sha1:' + 'b'.repeat(40);
  assert.equal(assess(y).reason, 'owner-revisions-differ');
  const z = fresh(); z.items[1].status.inventory.entries.push({ id: candidatePolicy });
  assert.equal(assess(z).reason, 'harbor-admission-policy-removal-pending');
  const missing = fresh(); missing.items[1].status.inventory.entries = missing.items[1].status.inventory.entries.filter(e => e.id !== reader);
  assert.equal(assess(missing).reason, 'unexpected-child-inventory');
  const extra = fresh(); extra.items[1].status.inventory.entries.push({ id: 'extra_ConfigMap' });
  assert.equal(assess(extra).reason, 'unexpected-child-inventory');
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
test('real Flux inventory uses namespace-qualified artifact-reader NetworkPolicy identity', () => {
  assert.equal(assess(fresh()).status, 'PASS');
  const invalid = fresh();
  invalid.items[1].status.inventory.entries = invalid.items[1].status.inventory.entries.map(e =>
    e.id === reader ? { id: '_ace-harbor-artifact-reader_networking.k8s.io_NetworkPolicy' } : e);
  assert.equal(assess(invalid).reason, 'unexpected-child-inventory');
});
