import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const script = readFileSync('scripts/bootstrap-openbao-local.sh', 'utf8');
const start = script.indexOf('ensure_ghcr_kv_value() {');
const end = script.indexOf('\nwrite_eso_policy() {', start);
assert.ok(start >= 0 && end > start);
const helper = script.slice(start, end);
const fixture = 'synthetic-only-registry-value';

const run = (mode) => {
  const temp = mkdtempSync(join(tmpdir(), 'ace-ghcr-contract-'));
  const marker = join(temp, 'put-attempt');
  try {
    const shell = [
      'set -euo pipefail',
      'set +x +v +a',
      'mode="$1"; marker="$2"; ghcr_read_packages_token="$3"',
      'ghcr_username=fixture-user',
      'bao() {',
      '  [[ "$*" != *"$ghcr_read_packages_token"* ]] || return 91',
      '  [[ ! "$(env)" == *"$ghcr_read_packages_token"* ]] || return 92',
      '  case "$1 $2" in',
      '    "kv get")',
      '      [[ "$mode" == same || "$mode" == mismatch ]] || return 1',
      '      if [[ "$mode" == same ]]; then value="$ghcr_read_packages_token"; else value=other-value; fi',
      '      printf "%s" "$value" | jq -Rsc --arg username "$ghcr_username" \'{data:{data:{username:$username,token:.}}}\' ;;',
      '    "kv put")',
      '      printf attempted >"$marker"',
      '      [[ "$*" == "kv put -cas=0 -mount=kv ace/local/ghcr-pull username=fixture-user token=-" ]] || return 93',
      '      actual="$(cat)"; [[ "$actual" == "$ghcr_read_packages_token" ]] || return 94',
      '      [[ "$mode" == missing ]] ;;',
      '    *) return 95 ;;',
      '  esac',
      '}',
      helper,
      'ensure_ghcr_kv_value',
      '[[ ! -v ghcr_read_packages_token ]]',
      'echo SUCCESS',
    ].join('\n');
    const result = spawnSync('bash', ['-c', shell, 'ghcr-fixture', mode, marker, fixture], { encoding: 'utf8', timeout: 5000 });
    assert.equal(result.error, undefined);
    assert.ok(!result.stdout.includes(fixture) && !result.stderr.includes(fixture), 'fixture value escaped into output');
    return { status: result.status, stdout: result.stdout, stderr: result.stderr, put: existsSync(marker) };
  } finally { rmSync(temp, { recursive: true, force: true }); }
};

test('registry credential is written with create-only CAS via stdin, without secret argv or environment', () => {
  const result = run('missing');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.put, true, `expected credential write; status=${result.status}; stdout=${result.stdout}; stderr=${result.stderr}`);
  assert.match(result.stdout, /SUCCESS/u);
});

test('existing identical registry credential is retained; mismatch and failed CAS stop', () => {
  const same = run('same');
  assert.equal(same.status, 0, same.stderr);
  assert.equal(same.put, false);
  const mismatch = run('mismatch');
  assert.notEqual(mismatch.status, 0);
  assert.equal(mismatch.put, false);
  assert.match(mismatch.stderr, /differs from the entered PAT/u);
  const rejected = run('unavailable');
  assert.notEqual(rejected.status, 0);
  assert.equal(rejected.put, true);
  assert.match(rejected.stderr, /CAS zero/u);
});

test('credential-only migration does not regenerate host agent credentials', () => {
  const begin = script.indexOf('if [[ "$bootstrap_mode" == --add-ghcr-pull-credential ]]; then\n  # The healthy');
  const finish = script.indexOf('\nfi', begin);
  assert.ok(begin >= 0 && finish > begin);
  const mode = script.slice(begin, finish);
  assert.match(mode, /ensure_ghcr_kv_value[\s\S]*write_eso_policy[\s\S]*write_completion_marker[\s\S]*exit 0/u);
  assert.doesNotMatch(mode, /systemctl|auth\/approle|secret-id|auth\/kubernetes/u);
  assert.match(script, /^#!\/usr\/bin\/env bash\nset \+x \+v \+a/mu);
  assert.doesNotMatch(script, /ghcr-read-packages-token/u);
});

test('release App-key migration is explicit, host-only, mode-0600 and separate from ESO access', () => {
  assert.match(script, /--add-e2e-app-credential/u);
  assert.match(script, /--rotate-e2e-app-credential/u);
  assert.match(script, /openssl rsa -in .* -check -noout/u);
  assert.match(script, /bao kv put -cas=0 -mount=kv ace\/local\/release-github-app/u);
  assert.match(script, /release_destination_json=.*release_app_key/u);
  assert.match(script, /source = \$release_template_json/u);
  assert.match(script, /destination = \$release_destination_json/u);
  assert.match(script, /stat -c '%a' "\$release_app_key"\)" == 600/u);
  const eso = script.slice(script.indexOf('write_eso_policy() {'), script.indexOf('\nwrite_agent_policy() {'));
  assert.doesNotMatch(eso, /release-github-app/u);
  const agentPolicy = script.slice(script.indexOf('write_agent_policy() {'), script.indexOf('\nwrite_completion_marker() {'));
  assert.match(agentPolicy, /kv\/data\/ace\/local\/release-github-app/u);
});

test('registry secret is scoped to the Flux pod and namespace, not shared imperative Helm values', () => {
  const store = readFileSync('infra/k8s/flux/secrets/local-k3s/secret-store.yaml', 'utf8');
  const externalSecret = readFileSync('infra/k8s/flux/secrets/local-k3s/ghcr-pull-secret.yaml', 'utf8');
  const helm = readFileSync('infra/k8s/ace-local/flux/helmreleases.yaml', 'utf8');
  const shared = readFileSync('infra/k8s/ace-local/bifrost-values.yaml.in', 'utf8');
  assert.match(store, /conditions:\s*\n\s*- namespaces:\s*\n\s*- ace-local/u);
  assert.match(externalSecret, /namespace: ace-local/u);
  assert.match(externalSecret, /type: kubernetes.io\/dockerconfigjson/u);
  assert.match(externalSecret, /engineVersion: v2/u);
  assert.match(externalSecret, /\.token \| toJson/u);
  assert.match(helm.split(/name: bifrost\r?\n/u)[1], /imagePullSecrets:\s*\n\s*- name: ace-ghcr-pull/u);
  assert.doesNotMatch(shared, /imagePullSecrets:/u);
});
