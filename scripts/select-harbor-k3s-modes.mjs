import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// The normal Harbor OCI/k3s path is mandatory for every selected PR. The
// install-local rootless BuildKit path is additionally mandatory whenever
// changed inputs can affect its build, image contents or verification.
const rootlessInputs = [
  '.github/workflows/ace-harbor-kubernetes.yml',
  '.github/workflows/ace-harbor-runner-publish.yml',
  'test/harbor-gitops.contracts.test.mjs',
  'test/harbor_native_gateway_profile_test.py',
  'scripts/select-harbor-k3s-modes.mjs',
  'scripts/build-local-images.sh',
  'scripts/build-ace-oci.sh',
  'scripts/build-bifrost-subscriber-server.sh',
  'scripts/build-bifrost-ace-plugin.sh',
  'scripts/ensure-local-bifrost-source.sh',
  'scripts/build-harbor-runner-image.sh',
  'scripts/harbor_hermes_codex_oauth.py',
  'scripts/harbor_native_usage.py',
  'scripts/harbor_openbao_oauth.py',
  'scripts/harbor_oauth_lease.py',
  'scripts/harbor_kubernetes_exec_proxy.py',
  'scripts/activate_harbor_native_cbm.py',
  'scripts/build-harbor-cbm-trpc-task-image.sh',
  'scripts/fetch-harbor-kubernetes-source.sh',
  'scripts/fetch-hermes-runtime-source.sh',
  'scripts/fetch-cbm-trpc-source.sh',
  'scripts/bootstrap-local-nix.sh',
  'infra/k8s/app-template.oci-ref',
  'infra/k8s/harbor-sandbox/buildkit-values.yaml',
  'infra/k8s/harbor-sandbox/buildkit-image.ref',
  'infra/upstream/bifrost',
  'infra/k8s/ace-local/Dockerfile.bifrost',
  'infra/k8s/harbor-sandbox/Dockerfile.runner',
  'infra/k8s/harbor-sandbox/Dockerfile.cbm-trpc-task',
  'infra/k8s/harbor-sandbox/runner-image-inputs.json',
  'benchmarks/cbm-savings/task-image-inputs.json',
  'infra/release/ace-node-image.ref',
  'Dockerfile.ace',
  '.dockerignore',
  'flake.nix',
  'flake.lock',
];

const rootlessPrefixes = [
  'nix/',
  'integrations/bifrost/ace-connector/',
  'integrations/hermes/harbor_task_terminal/',
  'integrations/hermes/ace-workspace-routing/',
];

export const selectHarborK3sModes = (changedPaths) => {
  if (!Array.isArray(changedPaths) || changedPaths.length === 0
    || changedPaths.some((path) => typeof path !== 'string' || path.length === 0)) {
    throw new Error('BLOCKED: PR Harbor k3s mode selection requires a nonempty changed-path set');
  }
  const includeRootless = changedPaths.some((path) =>
    rootlessInputs.includes(path) || rootlessPrefixes.some((prefix) => path.startsWith(prefix)));
  return includeRootless ? ['helm', 'helm-rootless-builder'] : ['helm'];
};

const entry = process.argv[1];
if (entry && resolve(entry) === fileURLToPath(import.meta.url)) {
  const [base, head] = process.argv.slice(2);
  if (!base || !head || !/^[a-f0-9]{40}$/u.test(base) || !/^[a-f0-9]{40}$/u.test(head)) {
    throw new Error('Usage: node scripts/select-harbor-k3s-modes.mjs BASE_SHA HEAD_SHA');
  }
  // Diff the PR's exact source commits, not the ephemeral GitHub merge tree.
  // NUL delimiters keep arbitrary path whitespace from changing selection.
  const changed = execFileSync('git',
    ['diff', '--no-renames', '--name-only', '--diff-filter=ACDMRT', '-z', base, head],
    { encoding: 'utf8' }).split('\0').filter(Boolean);
  process.stdout.write(JSON.stringify(selectHarborK3sModes(changed)) + '\n');
}
