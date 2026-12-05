export const inspectProtectedPullRequest = ({ expectedHead, currentHead, expectedBase, currentBase, requiredChecks, checks }) => {
  if (!/^[a-f0-9]{40}$/u.test(expectedHead ?? '') || currentHead !== expectedHead) {
    throw new Error('deployment result PR head changed during checks');
  }
  if (!/^[a-f0-9]{40}$/u.test(expectedBase ?? '') || currentBase !== expectedBase) {
    throw new Error('main advanced during deployment result checks');
  }
  if (!Array.isArray(requiredChecks) || requiredChecks.length === 0 || new Set(requiredChecks).size !== requiredChecks.length
    || !Array.isArray(checks) || checks.some((check) => typeof check?.name !== 'string' || !['pass', 'fail', 'pending', 'skipping', 'cancel'].includes(check?.bucket))) {
    throw new TypeError('protected PR check snapshot is invalid');
  }
  if (checks.some((check) => check.bucket === 'fail' || check.bucket === 'cancel')) {
    throw new Error('a required check failed or was cancelled; leaving the deployment result PR open');
  }
  const observed = new Set(checks.map((check) => check.name));
  if (requiredChecks.some((name) => !observed.has(name))) return false;
  return checks.filter((check) => requiredChecks.includes(check.name)).every((check) => check.bucket === 'pass' || check.bucket === 'skipping');
};

export const assertRuntimeIdentityStable = (before, after) => {
  if (before === null || typeof before !== 'object' || after === null || typeof after !== 'object'
    || JSON.stringify(before) !== JSON.stringify(after)) {
    throw new Error('runtime artifact identity drifted during the E2E suite');
  }
  return true;
};
