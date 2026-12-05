import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const workflow = readFileSync('.github/workflows/ace-gitops-images.yml', 'utf8');
const runbook = readFileSync('docs/operations/gitops-deployment.md', 'utf8');

test('digest promotion reads the non-secret GitHub App ID from a repository variable', () => {
  assert.match(workflow, /app-id: \$\{\{ vars\.ACE_CICD_APP_ID \}\}/u);
  assert.doesNotMatch(workflow, /secrets\.ACE_CICD_APP_ID/u);
  assert.match(runbook, /Actions variable named `ACE_CICD_APP_ID`/u);
});

test('digest promotion keeps the GitHub App private key secret and checks setup before token creation', () => {
  assert.match(workflow, /ACE_CICD_APP_PRIVATE_KEY: \$\{\{ secrets\.ACE_CICD_APP_PRIVATE_KEY \}\}/u);
  assert.match(workflow, /Validate GitHub App configuration[\s\S]*Configure the ACE_CICD_APP_ID repository Actions variable/u);
  assert.match(runbook, /Actions secret named `ACE_CICD_APP_PRIVATE_KEY`/u);
});


// Execute the actual workflow shell with a controlled gh/sleep implementation.
// No network, credentials, or GitHub mutation are used by these fixtures.

const registrationStart = workflow.indexOf('          # Wait for the complete documented required-check baseline');
const registrationEnd = workflow.indexOf('          git fetch --no-tags origin main', registrationStart);
assert.ok(registrationStart >= 0 && registrationEnd > registrationStart);
const registration = workflow.slice(registrationStart, registrationEnd).split('\n')
  .map((line) => line.slice(10)).join('\n');

const required = [
  'no-optional-agent-tools', 'bifrost-only', 'reviewable-pr', 'pr-secret-scan',
  'workflow-security', 'Select affected PR language checks',
  'Focused TypeScript and contracts', 'docs-links', 'bifrost-connector',
  'Build pinned Bifröst ACE plugin',
];
const checkJson = (names, bucket = 'pass') => JSON.stringify(names.map(name => ({ name, bucket })));
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";

const simulate = (mode) => {
  const script = [
    'set -euo pipefail',
    'PR_URL=fixture PROMOTION_HEAD=expected SECONDS=0',
    'poll=0',
    'mode=' + quote(mode),
    'partial=' + quote(checkJson(required.slice(0, 1))),
    'all=' + quote(checkJson(required, 'pending')),
    'failed=' + quote(checkJson(required, 'fail')),
    'gh() {',
    '  case "$1 $2" in',
    '    "pr view") if [[ "$mode" == moved ]]; then echo wrong; else echo expected; fi ;;',
    '    "pr checks")',
    '      if [[ "$*" == *--watch* ]]; then',
    '        echo WATCH',
    '        [[ "$mode" != watch_failure ]]',
    '      elif [[ "$mode" == api_error ]]; then echo "HTTP 403" >&2; return 1',
    '      elif [[ "$mode" == failed ]]; then echo "$failed"',
    '      elif [[ "$mode" == malformed ]]; then echo "{}"',
    '      elif [[ "$mode" == timeout ]]; then echo "$partial"',
    '      elif [[ "$mode" == watch_failure ]]; then echo "$all"',
    "      elif (( poll == 0 )); then echo \"no checks reported on the 'fixture' branch\" >&2; return 1",
    "      elif (( poll == 1 )); then echo \"no required checks reported on the 'fixture' branch\" >&2; return 1",
    '      elif (( poll == 2 )); then echo "$partial"',
    '      else echo "$all"; fi ;;',
    '    *) return 99 ;;',
    '  esac',
    '}',
    'sleep() { poll=$((poll + 1)); echo RETRY; if [[ "$mode" == timeout ]]; then SECONDS=601; fi; }',
    registration,
    'echo READY_TO_MERGE',
  ].join('\n');
  return spawnSync('bash', ['-c', script], { encoding: 'utf8', timeout: 10000 });
};

test('digest promotion waits for absent and partially registered required checks', () => {
  const result = simulate('normal');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.match(/RETRY/gu)?.length, 3);
  assert.match(result.stdout, /WATCH\nREADY_TO_MERGE/u);
});

test('digest promotion fails closed on timeout, API errors, malformed status, failed checks and moved heads', () => {
  for (const mode of ['timeout', 'api_error', 'malformed', 'failed', 'moved', 'watch_failure']) {
    const result = simulate(mode);
    assert.equal(result.error, undefined, mode);
    assert.notEqual(result.status, 0, mode);
    assert.doesNotMatch(result.stdout, /READY_TO_MERGE/u, mode);
    if (mode !== 'watch_failure') assert.doesNotMatch(result.stdout, /^WATCH$/mu, mode);
  }
});

test('required registration baseline agrees with the documented branch protection policy', () => {
  const policy = readFileSync('docs/operations/testing-strategy.md', 'utf8');
  const section = policy.split('## Main branch protection')[1].split('## ')[0];
  const names = [...section.matchAll(/^\| \x60([^\x60]+)\x60 \|/gmu)].map(match => match[1]);
  assert.deepEqual(names, required);
  for (const name of required) assert.ok(registration.includes("'" + name + "'"), name);
  assert.match(registration, /check_run_deadline=\$\(\(SECONDS \+ 600\)\)/u);
  assert.match(workflow.slice(registrationEnd), /git rev-parse origin\/main[\s\S]*headRefOid[\s\S]*--match-head-commit/u);
});
