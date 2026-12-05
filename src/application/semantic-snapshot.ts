import { createHash } from 'node:crypto';

export interface SemanticSnapshotIdentityInput {
  readonly indexKey: string;
  readonly tsconfigIdentity: string;
  readonly projectReferencesIdentity: string;
  readonly moduleResolutionIdentity: string;
  readonly declarationsIdentity: string;
  readonly packageLockIdentity: string;
  readonly providerIdentity: string;
}

/**
 * Semantic evidence is valid only for the complete dependency/configuration
 * identity, not merely for the set of source files that happened to produce
 * symbols.  Callers should use explicit `absent` identities for files which
 * do not exist, so deletion invalidates the snapshot as well.
 */
export const semanticSnapshotIdentity = (input: SemanticSnapshotIdentityInput): string => createHash('sha256')
  .update(JSON.stringify(input), 'utf8')
  .digest('hex');
