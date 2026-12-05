import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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

test('digest promotion waits for PR check-runs to appear before watching required checks', () => {
  const waitStart = workflow.lastIndexOf('check_run_deadline=', workflow.indexOf('gh api "$check_runs_path"'));
  const checkRunQuery = workflow.indexOf('gh api "$check_runs_path" --jq \'.total_count\'');
  const requiredCheckWatch = workflow.indexOf('gh pr checks "$PR_URL" --required --watch');

  assert.notEqual(waitStart, -1);
  assert.notEqual(checkRunQuery, -1);
  assert.ok(requiredCheckWatch > checkRunQuery);
  const waitForChecks = workflow.slice(waitStart, requiredCheckWatch);
  assert.match(waitForChecks, /check_run_deadline=\$\(\(SECONDS \+ 600\)\)/u);
  assert.match(waitForChecks, /check_run_count > 0/u);
  assert.match(waitForChecks, /sleep 5/u);
  assert.match(waitForChecks, /leaving the promotion open/u);
});
