import assert from 'node:assert/strict';
import test from 'node:test';
import { assertRuntimeIdentityStable, inspectProtectedPullRequest } from '../infra/deployment/protected-pr-contract.mjs';

const sha = (char) => char.repeat(40);
const required = ['checks', 'security'];
const snapshot = (checks = [
  { name: 'checks', bucket: 'pass' },
  { name: 'security', bucket: 'skipping' },
]) => ({ expectedHead: sha('a'), currentHead: sha('a'), expectedBase: sha('b'), currentBase: sha('b'), requiredChecks: required, checks });

test('protected deployment PR advances only for the exact checked head and unchanged base', () => {
  assert.equal(inspectProtectedPullRequest(snapshot()), true);
  assert.equal(inspectProtectedPullRequest(snapshot([{ name: 'checks', bucket: 'pass' }])), false);
  assert.throws(() => inspectProtectedPullRequest({ ...snapshot(), currentHead: sha('c') }), /head changed/u);
  assert.throws(() => inspectProtectedPullRequest({ ...snapshot(), currentBase: sha('c') }), /main advanced/u);
});

test('failed or cancelled required checks and malformed check snapshots fail closed', () => {
  assert.throws(() => inspectProtectedPullRequest(snapshot([
    { name: 'checks', bucket: 'fail' },
    { name: 'security', bucket: 'pass' },
  ])), /failed or was cancelled/u);
  assert.throws(() => inspectProtectedPullRequest(snapshot([
    { name: 'checks', bucket: 'pass' },
    { name: 'security', bucket: 'cancel' },
  ])), /failed or was cancelled/u);
  assert.throws(() => inspectProtectedPullRequest({ ...snapshot(), checks: [{ name: 'checks', bucket: 'unknown' }] }), /snapshot is invalid/u);
});

test('deployment E2E refuses runtime artifact drift between preflight and the completed suite', () => {
  const before = { version: '0.1.0', imageID: 'containerd://before', configSha: sha('d') };
  assert.equal(assertRuntimeIdentityStable(before, { ...before }), true);
  assert.throws(() => assertRuntimeIdentityStable(before, { ...before, imageID: 'containerd://after' }), /identity drifted/u);
  assert.throws(() => assertRuntimeIdentityStable(before, undefined), /identity drifted/u);
});
