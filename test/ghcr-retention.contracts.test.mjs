import assert from 'node:assert/strict';
import test from 'node:test';
import { planPackageRetention } from '../scripts/ghcr-retention.mjs';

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
