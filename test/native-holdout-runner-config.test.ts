import assert from 'node:assert/strict';
import test from 'node:test';
import { assertNativeCandidateLimitEvidence } from '../scripts/native-holdout-runner-config.mjs';

test('release projection evidence can only record the default candidate limit', () => {
  assert.doesNotThrow(() => assertNativeCandidateLimitEvidence(6, 'frozen_multi_repository_holdout'));
  assert.throws(() => assertNativeCandidateLimitEvidence(undefined, 'frozen_multi_repository_holdout'), /integer from 1 to 20/u);
  assert.throws(() => assertNativeCandidateLimitEvidence(undefined, 'development_source_bound'), /integer from 1 to 20/u);
  assert.throws(
    () => assertNativeCandidateLimitEvidence(10, 'frozen_multi_repository_holdout'),
    /default candidate limit/u,
  );
  assert.doesNotThrow(() => assertNativeCandidateLimitEvidence(20, 'development_source_bound'));
  assert.throws(
    () => assertNativeCandidateLimitEvidence(21, 'development_source_bound'),
    /integer from 1 to 20/u,
  );
});
