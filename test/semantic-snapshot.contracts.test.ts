import assert from 'node:assert/strict';
import test from 'node:test';
import { semanticSnapshotIdentity } from '../src/application/semantic-snapshot.js';

test('semantic snapshot identity changes when configuration, declarations, lock inputs or provider changes', () => {
  const base = {
    indexKey: 'a'.repeat(64),
    tsconfigIdentity: 'tsconfig:a',
    projectReferencesIdentity: 'refs:a',
    moduleResolutionIdentity: 'node-next',
    declarationsIdentity: 'decl:a',
    packageLockIdentity: 'lock:a',
    providerIdentity: 'typescript/5.9.3',
  };
  const original = semanticSnapshotIdentity(base);
  assert.notEqual(original, semanticSnapshotIdentity({ ...base, tsconfigIdentity: 'tsconfig:b' }));
  assert.notEqual(original, semanticSnapshotIdentity({ ...base, projectReferencesIdentity: 'refs:b' }));
  assert.notEqual(original, semanticSnapshotIdentity({ ...base, moduleResolutionIdentity: 'bundler' }));
  assert.notEqual(original, semanticSnapshotIdentity({ ...base, declarationsIdentity: 'decl:b' }));
  assert.notEqual(original, semanticSnapshotIdentity({ ...base, packageLockIdentity: 'lock:b' }));
  assert.notEqual(original, semanticSnapshotIdentity({ ...base, providerIdentity: 'typescript/next' }));
});
