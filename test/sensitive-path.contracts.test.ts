import assert from 'node:assert/strict';
import test from 'node:test';
import { isSensitiveSourcePath } from '../src/domain/sensitive-path.js';

test('sensitive source path policy covers high-confidence credential artifacts without hiding ordinary secret-related code', () => {
  for (const path of [
    '.env',
    '.env.production',
    'config/.env.local',
    'secrets/app.ts',
    '.ssh/id_ed25519',
    'id_rsa',
    'certs/client.pem',
    'certs/client.key',
    'certs/client.p12',
    'certs/client.pfx',
    '.npmrc',
    'config/credentials.json',
    'config/service-account-prod.yaml',
    '.aws/credentials',
    '.kube/config',
    '.azure/accessTokens.json',
    '.config/gcloud/application_default_credentials.json',
    '.docker/config.json',
    '.gnupg/private-keys-v1.d/key.key',
    '.envrc',
    '.vault-token',
    'terraform.tfstate',
    'infra/terraform.tfstate.backup',
    'application_default_credentials.json',
  ]) assert.equal(isSensitiveSourcePath(path), true, path);

  for (const path of [
    'src/secret-service.ts',
    'src/credentials-provider.ts',
    'src/key-store.ts',
    'docs/secrets-design.md',
  ]) assert.equal(isSensitiveSourcePath(path), false, path);
});

