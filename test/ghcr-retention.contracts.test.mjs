import assert from 'node:assert/strict';
import test from 'node:test';
import { assertUnchangedInventory, deletionOrder, planPackageRetention } from '../scripts/ghcr-retention.mjs';

const version = (id, day, tags = [`commit-${id}`]) => ({
  id,
  name: `sha256:${String(id).padStart(64, '0')}`,
  created_at: `2026-12-${String(day).padStart(2, '0')}T00:00:00Z`,
  metadata: { container: { tags } },
});

test('retention keeps recent versions and every digest still deployed by any target', () => {
  const plan = planPackageRetention({
    versions: [version(1, 1), version(2, 2), version(3, 3), version(4, 4)],
    activeDigests: ['sha256:'.concat('0'.repeat(63), '1')],
    now: '2026-12-05T00:00:00Z',
  });
  assert.deepEqual(plan.map(({ id, eligible, active, newest }) => ({ id, eligible, active, newest })), [
    { id: '4', eligible: false, active: false, newest: true },
    { id: '3', eligible: false, active: false, newest: true },
    { id: '2', eligible: false, active: false, newest: true },
    { id: '1', eligible: false, active: true, newest: false },
  ]);
});

test('retention candidates must be older than the minimum age and outside the recent window', () => {
  const plan = planPackageRetention({
    versions: [version(1, 1), version(2, 2), version(3, 3), version(4, 4)],
    activeDigests: [],
    now: '2026-12-05T00:00:00Z',
  });
  assert.equal(plan.find((entry) => entry.id === '1').eligible, true);
  assert.equal(plan.find((entry) => entry.id === '4').eligible, false);
});

test('malformed package records fail closed', () => {
  assert.throws(() => planPackageRetention({
    versions: [{ id: 1, name: 'latest', created_at: 'yesterday', metadata: {} }],
    activeDigests: [],
    now: '2026-12-05T00:00:00Z',
  }), /malformed GHCR version record/u);
});


test('untagged platform manifests and attestations remain protected regardless of age', () => {
  const versions = [version(1, 1, []), version(2, 1), version(3, 2), version(4, 3), version(5, 4), version(6, 4, [])];
  const plan = planPackageRetention({ versions, activeDigests: [], now: '2026-12-05T00:00:00Z' });
  assert.equal(plan.find((entry) => entry.id === '1').eligible, false);
  assert.equal(plan.find((entry) => entry.id === '6').eligible, false);
  assert.equal(plan.find((entry) => entry.id === '2').eligible, true);
});

test('verified graph retains active and recent OCI descendants but collects orphan manifests', () => {
  const versions = [version(1, 1, []), version(2, 1), version(3, 1, []), version(4, 2),
    version(5, 3), version(6, 4), version(7, 1, [])];
  const [child, old, orphan, recentA, recentB, recentC, attestation] = versions.map((item) => item.name);
  const graph = new Map(versions.map((item) => [item.name, { children: [] }]));
  graph.set(recentA, { children: [child] });
  graph.set(old, { children: [orphan] });
  graph.set(attestation, { children: [], subject: recentA });
  const plan = planPackageRetention({ versions, activeDigests: [], now: '2026-12-05T00:00:00Z', manifestGraph: graph });
  assert.equal(plan.find((entry) => entry.digest === child).eligible, false);
  assert.equal(plan.find((entry) => entry.digest === attestation).eligible, false);
  assert.deepEqual(deletionOrder(plan, graph).map((entry) => entry.digest), [old, orphan]);
  graph.delete(child);
  assert.throws(() => planPackageRetention({ versions, activeDigests: [], now: '2026-12-05T00:00:00Z', manifestGraph: graph }), /incomplete OCI graph/u);
});

test('recently updated old image versions remain protected', () => {
  const old = { ...version(1, 1), updated_at: '2026-12-04T20:00:00Z' };
  const plan = planPackageRetention({ versions: [old, version(2, 2), version(3, 3), version(4, 4)], activeDigests: [], now: '2026-12-05T00:00:00Z' });
  assert.equal(plan.find((entry) => entry.id === '1').eligible, false);
});

test('retention aborts if another version or parent appears or changes before deletion', () => {
  const versions = [version(1, 1, []), version(2, 2), version(3, 3)];
  assert.doesNotThrow(() => assertUnchangedInventory(versions, [...versions].reverse()));
  assert.throws(() => assertUnchangedInventory(versions, [...versions, version(4, 4)]), /inventory changed/u);
  assert.throws(() => assertUnchangedInventory(versions, versions.slice(1)), /inventory changed/u);
  assert.throws(() => assertUnchangedInventory(versions, [versions[0], {...versions[1], updated_at: '2026-12-05T00:00:00Z'}, versions[2]]), /inventory changed/u);
  assert.throws(() => assertUnchangedInventory(versions, [versions[0], version(2, 2, ['new-tag']), versions[2]]), /inventory changed/u);
});

test('incomplete graph for even an unprotected candidate stops retention', () => {
  const versions = [version(1, 1, []), version(2, 2), version(3, 3), version(4, 4)];
  const graph = new Map(versions.slice(1).map((item) => [item.name, { children: [] }]));
  assert.throws(() => planPackageRetention({ versions, activeDigests: [], now: '2026-12-05T00:00:00Z', manifestGraph: graph }), /incomplete OCI graph/u);
  assert.throws(() => planPackageRetention({ versions: [...versions, versions[0]], activeDigests: [], now: '2026-12-05T00:00:00Z' }), /duplicate registry/u);
});
