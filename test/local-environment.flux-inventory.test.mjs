import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assess } from '../scripts/platform-flux-inventory-preflight.mjs';

const revision = 'main@sha1:' + 'a'.repeat(40);
const family = name => [
  `_${name}_admissionregistration.k8s.io_ValidatingAdmissionPolicy`,
  `_${name}_admissionregistration.k8s.io_ValidatingAdmissionPolicyBinding`,
];
const candidate = family('ace-harbor-candidate-pods');
const trusted = [...family('ace-harbor-trusted-runner'),
  'ace-harbor-trusted_ace-harbor-artifact-reader_networking.k8s.io_NetworkPolicy'];
const isolation = family('ace-harbor-candidate-isolation');
const marker = 'flux-system_ace-platform-ownership__ConfigMap';
const bootstrap = '_ace-local__Namespace';
const owner = (name, prune, ids) => ({
  metadata: { name, generation: 2 },
  spec: { prune },
  status: { observedGeneration: 2, lastAppliedRevision: revision,
    conditions: [{ type: 'Ready', status: 'True' }],
    inventory: { entries: ids.map(id => ({ id, v: 'v1' })) } },
});
const fresh = (candidateMoved = false, trustedMoved = false) => ({ items: [
  owner('flux-system', false, [bootstrap, ...(candidateMoved ? [] : candidate), ...(trustedMoved ? [] : trusted)]),
  owner('ace-platform-security', true, [marker, ...isolation, ...(candidateMoved ? candidate : []), ...(trustedMoved ? trusted : [])]),
] });
test('ownership inventory distinguishes initial, partial and completed transfers without claiming live admission', () => {
  for (const [snapshot, stage] of [
    [fresh(), 'NOT_RUN'], [fresh(true), 'PARTIAL'], [fresh(false, true), 'PARTIAL'],
    [fresh(true, true), 'INVENTORY_OBSERVED'],
  ]) {
    const x = assess(snapshot);
    assert.equal(x.status, 'PASS');
    assert.equal(x.stageTwoTransfer, stage);
    assert.equal(x.admissionLiveProof, 'NOT_VERIFIED');
  }
});
test('overlap, duplicate IDs and prune inversion fail', () => {
  const x = fresh(); x.items[1].status.inventory.entries.push({ id: candidate[0] });
  assert.equal(assess(x).reason, 'overlapping-flux-inventories');
  const y = fresh(); y.items[0].status.inventory.entries.push({ id: candidate[0] });
  assert.equal(assess(y).reason, 'duplicate-inventory-id');
  const z = fresh(); z.items[0].spec.prune = true;
  assert.equal(assess(z).reason, 'unexpected-prune-boundary');
});
test('unreconciled generation, differing revisions, split or missing policy families and extra child objects block rollout', () => {
  const x = fresh(); x.items[1].status.observedGeneration = 1;
  assert.equal(assess(x).reason, 'stale-or-unready-owner');
  const y = fresh(); y.items[1].status.lastAppliedRevision = 'main@sha1:' + 'b'.repeat(40);
  assert.equal(assess(y).reason, 'owner-revisions-differ');
  const z = fresh(); z.items[0].status.inventory.entries = z.items[0].status.inventory.entries.filter(e => e.id !== candidate[0]);
  assert.equal(assess(z).reason, 'policy-family-missing-or-split');
  z.items[1].status.inventory.entries.push({ id: candidate[0] });
  assert.equal(assess(z).reason, 'policy-family-missing-or-split');
  const reader = fresh(true, true);
  reader.items[1].status.inventory.entries = reader.items[1].status.inventory.entries.filter(e => e.id !== trusted[2]);
  reader.items[0].status.inventory.entries.push({ id: trusted[2] });
  assert.equal(assess(reader).reason, 'policy-family-missing-or-split');
  const missingMarker = fresh(); missingMarker.items[1].status.inventory.entries = missingMarker.items[1].status.inventory.entries.filter(e => e.id !== marker);
  assert.equal(assess(missingMarker).reason, 'unexpected-child-inventory');
  const extra = fresh(); extra.items[1].status.inventory.entries.push({ id: 'extra_ConfigMap' });
  assert.equal(assess(extra).reason, 'unexpected-child-inventory');
  const unknown = fresh(true, true); unknown.items[0].status.inventory.entries.push({ id: family('unreviewed')[0] });
  assert.equal(assess(unknown).reason, 'unexpected-root-admission-inventory');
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
  assert.equal(assess(fresh()).status, 'PASS');
  const invalid = fresh();
  invalid.items[0].status.inventory.entries = invalid.items[0].status.inventory.entries.map(e =>
    candidate.includes(e.id) ? { id: e.id.substring(1) } : e);
  assert.equal(assess(invalid).reason, 'policy-family-missing-or-split');
});
