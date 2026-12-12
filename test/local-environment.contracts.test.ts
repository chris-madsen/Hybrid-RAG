import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import test from 'node:test';

test('Nix local toolchain pins Helm, Graphiti Core and Harbor', () => {
  const flake = readFileSync(join(repositoryRoot, 'flake.nix'), 'utf8');
  const nixSource = readFileSync(join(repositoryRoot, 'nix', 'local-environment.nix'), 'utf8');
  const defaultShellStart = nixSource.indexOf('devShell = pkgs.mkShell');
  const defaultShellEnd = nixSource.indexOf('shellHook =', defaultShellStart);
  const defaultShell = nixSource.slice(defaultShellStart, defaultShellEnd);
  const makefile = readFileSync(join(repositoryRoot, 'Makefile'), 'utf8');
  const pyproject = readFileSync(join(repositoryRoot, 'pyproject.toml'), 'utf8');
  const lock = readFileSync(join(repositoryRoot, 'uv.lock'), 'utf8');

  assert.match(flake, /harbor-kubernetes\s*=\s*pkgs\.mkShell\s*\{[\s\S]*?packages\s*=\s*\[[^\n]*pkgs\.nix/u,
    'the Harbor build shell must include Nix because its runner image builder resolves the pinned CBM binary with nix build');
  assert.match(flake, /harbor-kubernetes\s*=\s*pkgs\.mkShell\s*\{[\s\S]*?packages\s*=\s*\[[^\n]*pkgs\.k3s_1_37/u,
    'the Harbor shell must provide the pinned k3s CLI for OCI import');
  assert.match(defaultShell, /pkgs\.nix/u,
    'the default Nix shell must provide Nix to image-build scripts that resolve pinned packages');
  assert.match(nixSource, /pkgs\.kubernetes-helm/u);
  assert.match(makefile, /uv sync [^\n]*--locked/u);
  assert.match(pyproject, /graphiti-core\[falkordb\]==0\.32\.1/u);
  assert.match(pyproject, /harbor==0\.28\.0/u);
  assert.match(lock, /name = "graphiti-core"[\s\S]*?version = "0\.32\.1"/u);
  assert.match(lock, /name = "harbor"[\s\S]*?version = "0\.28\.0"/u);
});

test('Harbor collision sentinel uses an existing namespace service account', () => {
  const script = readFileSync(join(repositoryRoot, 'test', 'harbor-kubernetes-acceptance.sh'), 'utf8');
  assert.match(script, /metadata:\{name:"foreign-sentinel"\},spec:\{serviceAccountName:"ace-harbor-task"/u);
});

test('Harbor k3s acceptance uses only Kubernetes task runtime without a Docker parity arm', () => {
  const workflow = readFileSync(join(repositoryRoot, '.github', 'workflows', 'ace-harbor-kubernetes.yml'), 'utf8');
  assert.match(workflow, /^        mode: \[helm, helm-rootless-builder\]$/mu,
    'scheduled and manual acceptance must run both Helm and rootless BuildKit');
  assert.doesNotMatch(workflow, /^  (pull_request|push):/mu,
    'disposable real k3s builds belong only to the full CI scope');
  assert.doesNotMatch(workflow, /mode: \[parity|ACE_HARBOR_DOCKER_REFERENCE|docker pull|Install exact contributor Harbor for reference trials|Compare real Docker and Kubernetes/u);
  assert.equal(workflow.match(/bash scripts\/resolve-harbor-kubernetes-task-image\.sh/gu)?.length, 1);
  const preloadStep = workflow.match(/- name: Preload the synthetic task image through containerd alone([\s\S]*?)(?=\n      - name:)/u)?.[1];
  assert.ok(preloadStep, 'the Kubernetes task image must be preloaded directly through k3s containerd');
  assert.match(preloadStep, /nix .*develop \.#harbor-kubernetes[\s\S]*--command bash -s[\s\S]*bash scripts\/resolve-harbor-kubernetes-task-image\.sh/u,
    'the Kubernetes runner must resolve the image inside the pinned Nix devshell that provides skopeo');
  const validationFragments = [...workflow.matchAll(/printf '([^']+)' "\$image" \| grep -Eq '([^']+)'/gu)];
  assert.equal(validationFragments.length, 1);
  for (const [, format, pattern] of validationFragments) {
    const formatted = spawnSync('printf', [format, 'public.ecr.aws/docker/library/ubuntu@sha256:' + 'a'.repeat(64)], { encoding: 'utf8' });
    assert.equal(formatted.status, 0, formatted.stderr || formatted.stdout);
    const checked = spawnSync('grep', ['-Eq', pattern], { encoding: 'utf8', input: formatted.stdout });
    assert.equal(checked.status, 0, 'workflow image validation rejected the ECR digest: ' + pattern);
  }

  const temporaryDirectory = mkdtempSync(join(tmpdir(), 'ace-harbor-image-resolver-'));
  const callLog = join(temporaryDirectory, 'skopeo-args');
  const skopeo = join(temporaryDirectory, 'skopeo');
  const digest = 'sha256:' + 'a'.repeat(64);
  const index = JSON.stringify({
    schemaVersion: 2,
    manifests: [
      { digest: 'sha256:' + 'b'.repeat(64), platform: { os: 'linux', architecture: 'arm64' } },
      { digest, platform: { os: 'linux', architecture: 'amd64' } },
    ],
  });
  writeFileSync(skopeo, '#!/usr/bin/env bash\nset -euo pipefail\nprintf "%s\\n" "$*" >> "$ACE_TEST_SKOPEO_LOG"\nprintf "%s\\n" "$ACE_TEST_SKOPEO_INDEX"\n', { mode: 0o700 });
  chmodSync(skopeo, 0o700);
  const environment = {
    PATH: temporaryDirectory + ':' + (process.env.PATH ?? ''),
    ACE_TEST_SKOPEO_LOG: callLog,
    ACE_TEST_SKOPEO_INDEX: index,
  };

  try {
    const resolver = join(repositoryRoot, 'scripts', 'resolve-harbor-kubernetes-task-image.sh');
    const result = spawnSync('bash', [resolver], { cwd: repositoryRoot, encoding: 'utf8', env: environment });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.equal(result.stdout.trim(), 'public.ecr.aws/docker/library/ubuntu@' + digest);
    assert.equal(readFileSync(callLog, 'utf8').trim(),
      'inspect --raw docker://public.ecr.aws/docker/library/ubuntu:24.04');

    const invalid = spawnSync('bash', [resolver], {
      cwd: repositoryRoot, encoding: 'utf8', env: {
        ...environment,
        ACE_TEST_SKOPEO_INDEX: JSON.stringify({ schemaVersion: 2, manifests: [] }),
      },
    });
    assert.notEqual(invalid.status, 0, 'an index without one Linux amd64 manifest must fail closed');
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
});

test('Harbor acceptance runs only a Helm-managed Kubernetes Runner', () => {
  const script = readFileSync(join(repositoryRoot, 'test', 'harbor-kubernetes-acceptance.sh'), 'utf8');
  const fetcher = readFileSync(join(repositoryRoot, 'scripts', 'fetch-harbor-kubernetes-source.sh'), 'utf8');
  assert.match(fetcher, /readonly revision='33e3a17b639bdb9b34a07f6418a9fe3d68fe7887'/u);
  assert.doesNotMatch(fetcher, /uv sync|\.venv|harbor --version/u);
  assert.match(script, /Usage: harbor-kubernetes-acceptance\.sh ADMIN_KUBECONFIG TASK_IMAGE_DIGEST NEW_OUTPUT_DIR RUNNER_IMAGE_DIGEST/u);
  assert.match(script, /helm .* install harbor-runner/u);
  for (const override of ['HELM_KUBEAPISERVER', 'HELM_KUBECAFILE', 'HELM_KUBECONTEXT',
    'HELM_KUBEINSECURE_SKIP_TLS_VERIFY', 'HELM_KUBETLS_SERVER_NAME', 'HELM_KUBETOKEN',
    'HELM_KUBEASUSER', 'HELM_KUBEASGROUPS']) {
    assert.ok(script.split('\n').some((line) => line.startsWith('unset ') && line.split(' ').includes(override)),
      'Helm must not override the admitted cluster/identity: ' + override);
  }
  assert.doesNotMatch(script, /CANDIDATE_DIR|candidate\/\.venv|\.venv\/bin\/harbor|ACE_HARBOR_DOCKER_REFERENCE|DOCKER_HOST|docker-job|\$harbor run/u);
});

test('Harbor acceptance rejects a stale or misbound task Pod admission policy', () => {
  const script = readFileSync(join(repositoryRoot, 'test', 'harbor-kubernetes-acceptance.sh'), 'utf8');
  assert.ok(script.includes("request.userInfo.username == 'system:serviceaccount:ace-harbor-trusted:ace-harbor-controller'"),
    'the controller identity is bound to the trusted namespace, not to the candidate task namespace');
  assert.match(script, /matchConditions/u);
  assert.match(script, /validationActions/u);
  assert.match(script, /Harbor may delete only pods labeled for its own run namespace/u);
});

test('candidate Harbor namespace limits fit a 2Gi task alongside its Runner', () => {
  const resources = readFileSync(join(repositoryRoot, 'infra', 'k8s', 'harbor-sandbox', 'candidate-namespace-resources.yaml'), 'utf8');
  const limitRange = resources.slice(resources.indexOf('kind: LimitRange'), resources.indexOf('kind: ResourceQuota'));
  const quota = resources.slice(resources.indexOf('kind: ResourceQuota'));
  const runner = readFileSync(join(repositoryRoot, 'infra', 'k8s', 'harbor-sandbox', 'runner-values.yaml'), 'utf8');
  const acceptance = readFileSync(join(repositoryRoot, 'test', 'harbor-kubernetes-acceptance.sh'), 'utf8');
  const quantityMi = (value: string): number => {
    const match = /^(\d+)(Gi|Mi)$/u.exec(value);
    assert.ok(match, 'expected binary memory/storage quantity: ' + value);
    return Number(match[1]) * (match[2] === 'Gi' ? 1024 : 1);
  };
  const quantity = (source: string, key: string): number => {
    const line = source.split('\n').find((entry) => entry.trimStart().startsWith(key + ':'));
    assert.ok(line, key);
    return quantityMi(line.slice(line.indexOf(':') + 1).trim());
  };
  const defaults = limitRange.slice(limitRange.indexOf('default:'), limitRange.indexOf('defaultRequest:'));
  const maxima = limitRange.slice(limitRange.indexOf('max:'));
  const runnerRequests = runner.slice(runner.indexOf('requests:'), runner.indexOf('limits:'));
  const runnerLimits = runner.slice(runner.indexOf('limits:'), runner.indexOf('persistence:'));
  const taskStorage = Number(/storage_mb = (\d+)/u.exec(acceptance)?.[1]);
  assert.equal(taskStorage, 2048, 'live acceptance must exercise D1 storage request');
  for (const resource of ['memory', 'ephemeral-storage']) {
    const maximum = quantity(maxima, resource);
    const taskLimit = quantity(defaults, resource);
    assert.ok(taskLimit <= maximum, resource);
    const taskRequest = resource === 'memory' ? Number(/memory_mb = (\d+)/u.exec(acceptance)?.[1]) : taskStorage;
    assert.ok(taskRequest <= taskLimit, resource);
    assert.ok(quantity(runnerRequests, resource) + taskRequest <= quantity(quota, 'requests.' + resource), resource);
    assert.ok(quantity(runnerLimits, resource) + taskLimit <= quantity(quota, 'limits.' + resource), resource);
  }
  assert.match(acceptance, /\.resources\.requests\["ephemeral-storage"\] == "2Gi" and \.resources\.limits\["ephemeral-storage"\] == "2Gi"/u);
});

test('Harbor preflight pins its kubeconfig and rejects unsafe effective node PID limits before mutation', () => {
  const script = join(repositoryRoot, 'test', 'harbor-kubernetes-acceptance.sh');
  const root = mkdtempSync(join(tmpdir(), 'ace-harbor-admission-'));
  const config = join(root, 'admin.json');
  const log = join(root, 'calls');
  const localConfig = {
    clusters: [{ name: 'local', cluster: { server: 'https://127.0.0.1:6443', 'certificate-authority-data': 'Y2E=' } }],
    contexts: [{ name: 'local', context: { cluster: 'local', user: 'operator' } }],
    users: [{ name: 'operator', user: { 'client-certificate-data': 'Y2VydA=', 'client-key-data': 'a2V5' } }],
    'current-context': 'local',
  };
  writeFileSync(join(root, 'helm'), '#!/usr/bin/env bash\nprintf "UNEXPECTED HELM\\n" >> "$ACE_TEST_CALLS"\nexit 99\n', { mode: 0o700 });
  writeFileSync(join(root, 'kubectl'), [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    'printf "%s\\n" "$*" >> "$ACE_TEST_CALLS"',
    '[[ "$1" == --kubeconfig ]] || exit 91',
    'config="$2"; shift 2',
    'if [[ "$*" == "config view --raw --flatten --minify -o json" ]]; then',
    '  [[ "$config" == "$ACE_TEST_CONFIG" ]] || exit 92',
    '  cat "$config"; exit 0',
    'fi',
    '[[ "$config" != "$ACE_TEST_CONFIG" && -f "$config" ]] || exit 93',
    '[[ "$(jq -r \'.clusters[0].cluster.server\' "$config")" == https://127.0.0.1:6443 ]] || exit 94',
    '[[ "$1" == --request-timeout=30s ]] || exit 95',
    'shift',
    'case "$*" in',
    '  "get nodes -o json")',
    '    printf "%s\\n" "$ACE_TEST_NODES"',
    '    printf "%s\\n" "replaced original config" > "$ACE_TEST_CONFIG";;',
    '  "get --raw /api/v1/nodes/alpha/proxy/configz") printf \'{"kubeletconfig":{"podPidsLimit":256}}\\n\';;',
    '  "get --raw /api/v1/nodes/beta/proxy/configz") printf "%s\\n" "$ACE_TEST_BETA";;',
    '  "get namespace ace-harbor-trusted -o json") printf "%s\\n" "$ACE_TEST_TRUSTED";;',
    '  "get clusterrole ace-harbor-tokenreview") :;;',
    '  "get clusterrolebinding ace-harbor-tokenreview") :;;',
    '  "get validatingadmissionpolicy ace-harbor-candidate-pods") echo "policy check reached" >&2; exit 97;;',
    '  *) echo "unexpected cluster operation: $*" >&2; exit 98;;',
    'esac',
    '',
  ].join('\n'), { mode: 0o700 });
  const image = 'docker.io/library/ubuntu@sha256:' + 'a'.repeat(64);
  const runner = 'ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:' + 'b'.repeat(64);
  const nodes = { items: [{ metadata: { name: 'alpha' } }, { metadata: { name: 'beta' } }] };
  const scenarios = [
    { name: 'proxy', config: { ...localConfig, clusters: [{ name: 'local', cluster: {
      ...localConfig.clusters[0]?.cluster, 'proxy-url': 'https://example.invalid:8443',
    } }] }, nodes, beta: { kubeletconfig: { podPidsLimit: 256 } }, expected: /without proxy or dynamic credential overrides/u, calls: 1 },
    { name: 'token-file', config: { ...localConfig, users: [{ name: 'operator', user: {
      tokenFile: '/tmp/rotating-token',
    } }] }, nodes, beta: {}, expected: /without proxy or dynamic credential overrides/u, calls: 1 },
    { name: 'no-nodes', config: localConfig, nodes: { items: [] }, beta: {}, expected: /no Kubernetes nodes/u, calls: 2 },
    { name: 'unlimited', config: localConfig, nodes, beta: { kubeletconfig: { podPidsLimit: -1 } }, expected: /requires effective podPidsLimit=256 on node beta/u, calls: 4 },
    { name: 'unknown', config: localConfig, nodes, beta: {}, expected: /requires effective podPidsLimit=256 on node beta/u, calls: 4 },
    { name: 'admitted', config: localConfig, nodes, beta: { kubeletconfig: { podPidsLimit: 256 } }, expected: /policy check reached/u, calls: 8 },
  ];
  try {
    for (const scenario of scenarios) {
      writeFileSync(config, JSON.stringify(scenario.config));
      writeFileSync(log, '');
      const result = spawnSync('bash', [script, config, image, join(root, scenario.name), runner], {
        cwd: repositoryRoot, encoding: 'utf8', env: {
          ...process.env, PATH: root + ':' + (process.env.PATH ?? ''),
          ACE_TEST_CONFIG: config, ACE_TEST_CALLS: log, ACE_TEST_NODES: JSON.stringify(scenario.nodes),
          ACE_TEST_BETA: JSON.stringify(scenario.beta),
          ACE_TEST_TRUSTED: JSON.stringify({ metadata: { labels: { 'ace-harbor-sandbox': 'trusted' } } }),
        },
      });
      assert.notEqual(result.status, 0, scenario.name);
      assert.match(result.stderr, scenario.expected, scenario.name);
      const calls = readFileSync(log, 'utf8').trim().split('\n');
      assert.equal(calls.length, scenario.calls, scenario.name + ': ' + calls.join('\n'));
      assert.ok(calls.every((line) => !/UNEXPECTED HELM| create | delete | patch /u.test(line)), scenario.name);
      if (scenario.name === 'admitted') {
        assert.equal(result.status, 97, 'both nodes were admitted through the pinned config');
        assert.equal(readFileSync(config, 'utf8').trim(), 'replaced original config');
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('ACE Bifrost sidecar mounts linked-worktree Git metadata read-only', () => {
  const values = readFileSync(join(repositoryRoot, 'infra', 'k8s', 'ace-local', 'bifrost-values.yaml.in'), 'utf8');
  const installer = readFileSync(join(repositoryRoot, 'scripts', 'local-helm-environment.sh'), 'utf8');

  assert.match(installer, /ACE_LOCAL_GIT_COMMON_DIR="\$\(git -C "\$ACE_LOCAL_WORKSPACE_ROOT" rev-parse --path-format=absolute --git-common-dir\)"/u);
  assert.match(installer, /envsubst "[^"\n]*\$ACE_LOCAL_GIT_COMMON_DIR/u);
  assert.match(values, /- name: ace-git-common\n\s+hostPath:\n\s+path: "\$\{ACE_LOCAL_GIT_COMMON_DIR\}"\n\s+type: Directory/u);
  assert.match(values, /- name: ace-git-common\n\s+mountPath: "\$\{ACE_LOCAL_GIT_COMMON_DIR\}"\n\s+readOnly: true/u);
  assert.match(values, /- name: ACE_WORKSPACE_ROOT\n\s+value: "\$\{ACE_LOCAL_WORKSPACE_CONTAINER_ROOT\}"/u);
  assert.match(values, /- name: ACE_ALLOWED_ROOTS\n\s+value: "\$\{ACE_LOCAL_WORKSPACE_CONTAINER_ROOT\}"/u);
});

test('local and Flux strategies share explicit Bifrost and ACE image repository inputs', () => {
  const values = readFileSync(join(repositoryRoot, 'infra', 'k8s', 'ace-local', 'bifrost-values.yaml.in'), 'utf8');
  const installer = readFileSync(join(repositoryRoot, 'scripts', 'local-helm-environment.sh'), 'utf8');

  assert.match(values, /repository: "\$\{ACE_BIFROST_IMAGE_REPOSITORY\}"/u);
  assert.match(values, /pullPolicy: "\$\{ACE_IMAGE_PULL_POLICY\}"/u);
  assert.match(values, /image: "\$\{ACE_ACE_IMAGE_REPOSITORY\}:\$\{ACE_LOCAL_IMAGE_TAG\}"/u);
  assert.equal((values.match(/imagePullPolicy: "\$\{ACE_IMAGE_PULL_POLICY\}"/gu) ?? []).length, 2);
  assert.match(installer, /ACE_BIFROST_IMAGE_REPOSITORY=['"]ace-local\/bifrost-subscriber['"]/u);
  assert.match(installer, /ACE_ACE_IMAGE_REPOSITORY=['"]ace-local\/ace['"]/u);
  assert.match(installer, /ACE_IMAGE_PULL_POLICY=Never/u);
  assert.match(installer, /envsubst "[^"\n]*ACE_BIFROST_IMAGE_REPOSITORY[^"\n]*ACE_ACE_IMAGE_REPOSITORY[^"\n]*ACE_IMAGE_PULL_POLICY/u);
});

test('FalkorDB and the standalone ACE claim use one pinned upstream chart', () => {
  const valuesRoot = join(repositoryRoot, 'infra', 'k8s', 'ace-local');
  const falkordb = readFileSync(join(valuesRoot, 'falkordb-values.yaml'), 'utf8');
  const state = readFileSync(join(valuesRoot, 'ace-state-values.yaml'), 'utf8');
  const installer = readFileSync(join(repositoryRoot, 'scripts', 'local-helm-environment.sh'), 'utf8');
  const chart = readFileSync(join(repositoryRoot, 'infra', 'k8s', 'app-template.oci-ref'), 'utf8').trim();
  const harborAcceptance = readFileSync(join(repositoryRoot, 'test', 'harbor-kubernetes-acceptance.sh'), 'utf8');
  assert.match(chart, /^oci:\/\/ghcr\.io\/bjw-s-labs\/helm\/app-template@sha256:[a-f0-9]{64}$/u);
  assert.match(installer, /app_template_chart="\$\(cat -- "\$repository_root\/infra\/k8s\/app-template\.oci-ref"\)"/u);
  assert.match(harborAcceptance, /app_template_chart="\$\(cat -- "\$root\/infra\/k8s\/app-template\.oci-ref"\)"/u);
  assert.match(installer, /upgrade --install falkordb "\$app_template_chart" --values "\$falkordb_values"/u);
  assert.match(installer, /upgrade --install ace-local-state "\$app_template_chart" --values "\$ace_state_values"/u);
  assert.match(falkordb, /forceRename: falkordb-data/u);
  assert.match(falkordb, /retain: true/u);
  assert.match(falkordb, /path: \/var\/lib\/falkordb\/data/u);
  assert.match(falkordb, /type: ClusterIP/u);
  assert.match(falkordb, /tag: v4\.20\.4-alpine/u);
  assert.match(falkordb, /networkpolicies:[\s\S]*?forceRename: ace-local-falkordb-ingress[\s\S]*?port: 6379/u);
  assert.match(state, /forceRename: ace-local-state/u);
  assert.match(state, /retain: true/u);
  assert.match(state, /networkpolicies:\n\s+bifrost-ingress:[\s\S]*?forceRename: ace-local-bifrost-ingress[\s\S]*?policyTypes:\n\s+- Ingress\n\s+rules:\n\s+ingress:[\s\S]*?ace-harbor-sandbox: candidate[\s\S]*?ace-harbor-run[\s\S]*?port: 8080/u);
  assert.ok(installer.indexOf('upgrade --install ace-local-state') < installer.indexOf('upgrade --install bifrost'),
    'the ingress policy must exist before the gateway is upgraded');
});

test('render the real pinned OCI chart and verify the actual storage and workload resources', {
  skip: process.env.ACE_TEST_HELM_RENDER !== '1' && 'set ACE_TEST_HELM_RENDER=1 to fetch and render the pinned upstream chart',
}, () => {
  const chart = readFileSync(join(repositoryRoot, 'infra', 'k8s', 'app-template.oci-ref'), 'utf8').trim();
  assert.match(chart, /^oci:\/\/ghcr\.io\/bjw-s-labs\/helm\/app-template@sha256:[a-f0-9]{64}$/u);
  const render = (release: string, values: string): string[] => {
    const result = spawnSync('helm', ['template', release, chart, '--namespace', 'ace-local',
      '--kube-version', '1.37.2', '--values', join(repositoryRoot, 'infra', 'k8s', 'ace-local', values)],
    { encoding: 'utf8', timeout: 120_000, maxBuffer: 2 * 1024 * 1024 });
    assert.equal(result.status, 0, result.stderr || String(result.error));
    return result.stdout.split(/^---\s*$/mu).filter((document) => /^kind: /mu.test(document));
  };
  const state = render('ace-local-state', 'ace-state-values.yaml');
  assert.equal(state.length, 2, 'state release owns its retained claim and gateway ingress policy');
  const stateClaim = state.find((document) => /^kind: PersistentVolumeClaim$/mu.test(document));
  const gatewayPolicy = state.find((document) => /^kind: NetworkPolicy$/mu.test(document));
  assert.ok(stateClaim && gatewayPolicy);
  assert.match(stateClaim, /^  name: ace-local-state$/mu);
  assert.match(stateClaim, /helm\.sh\/resource-policy:\s*["']?keep/u);
  assert.match(gatewayPolicy, /^  name: ace-local-bifrost-ingress$/mu);
  assert.match(gatewayPolicy, /^  podSelector:\n    matchLabels:\n      app\.kubernetes\.io\/component: server\n      app\.kubernetes\.io\/instance: bifrost\n      app\.kubernetes\.io\/name: bifrost$/mu);
  assert.match(gatewayPolicy, /^  policyTypes:\n {2,4}- Ingress$/mu);
  assert.match(gatewayPolicy, /namespaceSelector:[\s\S]*?ace-harbor-sandbox: candidate/u);
  assert.match(gatewayPolicy, /podSelector:[\s\S]*?key: ace-harbor-run[\s\S]*?operator: Exists/u);
  assert.match(gatewayPolicy, /port: 8080[\s\S]*?protocol: TCP/u);
  assert.doesNotMatch(gatewayPolicy, /^  egress:/mu);
  const db = render('falkordb', 'falkordb-values.yaml');
  assert.equal(db.length, 4, 'one claim, service, stateful controller and ingress isolation policy');
  const pvc = db.find((document) => /^kind: PersistentVolumeClaim$/mu.test(document));
  const service = db.find((document) => /^kind: Service$/mu.test(document));
  const workload = db.find((document) => /^kind: StatefulSet$/mu.test(document));
  const dbIngress = db.find((document) => /^kind: NetworkPolicy$/mu.test(document));
  assert.ok(pvc && service && workload && dbIngress);
  assert.match(pvc, /^  name: falkordb-data$/mu);
  assert.match(pvc, /helm\.sh\/resource-policy:\s*["']?keep/u);
  assert.match(service, /^  name: falkordb$/mu);
  assert.match(service, /^  type: ClusterIP$/mu);
  assert.match(workload, /^  name: falkordb$/mu);
  assert.match(workload, /claimName: falkordb-data/u);
  assert.match(workload, /mountPath:\s*\/var\/lib\/falkordb\/data/u);
  assert.match(workload, /image:\s*["']?falkordb\/falkordb:v4\.20\.4-alpine/u);
  assert.match(workload, /readinessProbe:/u);
  assert.match(workload, /livenessProbe:/u);
  assert.match(dbIngress, /^  name: ace-local-falkordb-ingress$/mu);
  assert.match(dbIngress, /app\.kubernetes\.io\/instance: falkordb/u);
  assert.match(dbIngress, /app\.kubernetes\.io\/instance: bifrost/u);
  assert.match(dbIngress, /app\.kubernetes\.io\/component: server/u);
  assert.match(dbIngress, /port: 6379[\s\S]*?protocol: TCP/u);
  assert.doesNotMatch(dbIngress, /^  egress:/mu);
});


test('dormant FalkorDB auth scaffold never leaks into active manifests', () => {
  const migration = 'infra/k8s/flux/migrations/falkordb-auth';
  const original = readFileSync(join(repositoryRoot, 'infra', 'k8s', 'ace-local', 'kustomization.yaml'), 'utf8');
  const external = readFileSync(join(repositoryRoot, migration, 'external-secret.yaml'), 'utf8');
  const overlay = readFileSync(join(repositoryRoot, migration, 'falkordb-values.auth.yaml'), 'utf8');
  assert.doesNotMatch(original, /migrations\/falkordb-auth/u);
  assert.match(external, /name: ace-falkordb-auth/u);
  assert.match(external, /key: ace\/local\/falkordb/u);
  assert.match(external, /property: password/u);
  assert.match(external, /REDIS_ARGS: '\{\{ printf/u);
  assert.match(overlay, /REDIS_ARGS:[\s\S]*?secretKeyRef:[\s\S]*?name: ace-falkordb-auth/u);
  assert.match(overlay, /REDISCLI_AUTH:[\s\S]*?secretKeyRef:/u);
  assert.doesNotMatch(overlay, /--requirepass\s+\S+/u);
});

test('read-only host readiness observer classifies sealed OpenBao and missing ESO', () => {
  const script = readFileSync(join(repositoryRoot, 'scripts', 'platform-host-readiness.sh'), 'utf8');
  assert.match(script, /hostnetwork_provider_egress UNKNOWN/u);
  assert.match(script, /offhost_restore UNKNOWN/u);
  const result = spawnSync('bash', ['test/platform-host-readiness.sh'], {
    cwd: repositoryRoot, encoding: 'utf8', timeout: 15_000,
  });
  assert.equal(result.status, 0, result.stderr || String(result.error));
});

test('Flux controller digest resolution validates GHCR index and linux/amd64 without network', () => {
  const result = spawnSync(process.execPath, ['--test', join(repositoryRoot, 'test', 'flux-controller-digest-probe.test.mjs')], {
    cwd: repositoryRoot, encoding: 'utf8', timeout: 15_000,
  });
  assert.equal(result.status, 0, result.stderr || String(result.error));
});

test('Flux stage-one ownership and stale-inventory preflight is fail closed', () => {
  const result = spawnSync(process.execPath, ['--test', join(repositoryRoot, 'test', 'local-environment.flux-inventory.test.mjs')], {
    cwd: repositoryRoot, encoding: 'utf8', timeout: 15_000,
  });
  assert.equal(result.status, 0, result.stderr || String(result.error));
});

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const nixVersion = spawnSync('nix', ['--version'], { cwd: repositoryRoot, encoding: 'utf8' });
const nixAvailable = nixVersion.status === 0;
const bashAvailable = process.platform !== 'win32'
  && spawnSync('bash', ['--version'], { encoding: 'utf8' }).status === 0;
const nixFeatures = ['--extra-experimental-features', 'nix-command flakes'];

const runNix = (args) => {
  const result = spawnSync('nix', [...nixFeatures, ...args], {
    cwd: repositoryRoot,
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  });
  assert.equal(result.status, 0, result.stderr || `nix ${args.join(' ')} failed`);
  return result.stdout.trim();
};

const buildUnit = (attribute) => {
  const output = runNix(['build', '--no-link', '--print-out-paths', `.#${attribute}`]);
  const storePath = output.split(/\r?\n/u).at(-1);
  assert.ok(storePath?.startsWith('/nix/store/'), `expected a Nix store output, got: ${output}`);
  return readFileSync(storePath, 'utf8');
};

const buildOutput = (attribute) => {
  const output = runNix(['build', '--no-link', '--print-out-paths', `.#${attribute}`]);
  const storePath = output.split(/\r?\n/u).at(-1);
  assert.ok(storePath?.startsWith('/nix/store/'), `expected a Nix store output, got: ${output}`);
  return storePath;
};

test('flake lock pins immutable Nix inputs with revisions and content hashes', () => {
  const lock = JSON.parse(readFileSync(join(repositoryRoot, 'flake.lock'), 'utf8'));
  assert.equal(lock.version, 7);
  assert.equal(lock.nodes.root.inputs.nixpkgs, 'nixpkgs');
  assert.equal(lock.nodes.root.inputs['nixpkgs-go'], 'nixpkgs-go');
  assert.equal(lock.nodes.nixpkgs.locked.rev, '2786a2a72088ecf32aea5b3ec52099e6a7cff78f');
  assert.equal(lock.nodes['nixpkgs-go'].locked.rev, '2578a3f6178e116798c9294895df1dba62eac78b');

  const inputs = Object.entries(lock.nodes).filter(([name]) => name !== 'root');
  assert.ok(inputs.length > 0, 'at least one external Nix input must be locked');
  for (const [name, node] of inputs) {
    assert.match(node.locked.rev, /^[a-f0-9]{40}$/u, `${name} must be pinned to an exact revision`);
    assert.match(node.locked.narHash, /^sha256-[A-Za-z0-9+/]+={0,2}$/u, `${name} must have a NAR integrity hash`);
  }
});

test('generated k3s unit is pinned and has no Docker dependency', {
  skip: !nixAvailable && 'Nix is not installed; evaluate after the reviewed bootstrap',
}, () => {
  const k3sUnit = buildUnit('ace-local-k3s-unit');

  assert.match(k3sUnit, /ExecStart=\/nix\/store\/[a-z0-9]{32}-[^\s]+\/bin\/k3s server/u);
  assert.match(k3sUnit, /--data-dir=\/var\/lib\/rancher\/k3s/u);
  assert.match(k3sUnit, /--write-kubeconfig=\/var\/lib\/rancher\/k3s\/ace-local\.yaml/u);
  assert.match(k3sUnit, /--kubelet-arg=pod-max-pids=256/u);
  assert.match(k3sUnit, /Restart=always/u);
  assert.doesNotMatch(k3sUnit, /docker|podman/iu);

});

test('Nix builds a single service bundle containing the exact generated units', {
  skip: !nixAvailable && 'Nix is not installed; evaluate after the reviewed bootstrap',
}, () => {
  const bundle = buildOutput('ace-local-service-bundle');
  assert.equal(readFileSync(join(bundle, 'ace-local-k3s.service'), 'utf8'), buildUnit('ace-local-k3s-unit'));
  assert.deepEqual(readdirSync(bundle), ['ace-local-k3s.service']);
});

test('Nix bootstrap is a no-op without network or sudo when Nix already works', {
  skip: !bashAvailable && 'Bash is required for the bootstrap contract test',
}, () => {
  const result = spawnSync('bash', [join(repositoryRoot, 'test', 'local-environment.bootstrap-noop.sh')], {
    cwd: repositoryRoot,
    encoding: 'utf8',
    maxBuffer: 1024 * 1024,
  });

  assert.equal(result.status, 0, result.stderr || 'bootstrap should accept an existing Nix installation');
  assert.match(result.stdout, /already available/iu);
});

test('Nix bootstrap pins the Ubuntu installer and bounds the systemd preflight', () => {
  const bootstrap = readFileSync(join(repositoryRoot, 'scripts', 'bootstrap-local-nix.sh'), 'utf8');

  assert.match(bootstrap, /nix-\$\{NIX_INSTALLER_VERSION\}\/nix-installer-x86_64-linux/u);
  assert.match(bootstrap, /NIX_INSTALLER_VERSION='2\.36\.0'/u);
  assert.match(bootstrap, /NIX_INSTALLER_SHA256='[a-f0-9]{64}'/u);
  assert.match(bootstrap, /sha256sum --check --status/u);
  assert.match(bootstrap, /timeout 5s systemctl/u);
  assert.doesNotMatch(bootstrap, /nix-latest|apt(-get)? install/iu);
});

test('pinned uv release is patched to use the Nix store ELF loader', () => {
  const nixSource = readFileSync(join(repositoryRoot, 'nix', 'local-environment.nix'), 'utf8');
  const uvPackageStart = nixSource.indexOf('  uv0123 =');
  const uvPackageEnd = nixSource.indexOf('\n\n  k3sUnit =', uvPackageStart);
  assert.ok(uvPackageStart >= 0 && uvPackageEnd > uvPackageStart, 'expected a pinned uv derivation');
  const uvPackage = nixSource.slice(uvPackageStart, uvPackageEnd);

  assert.match(uvPackage, /nativeBuildInputs = \[\s*pkgs\.autoPatchelfHook\s*\]/u);
  assert.match(uvPackage, /buildInputs = \[\s*pkgs\.glibc\s+pkgs\.stdenv\.cc\.cc\.lib\s*\]/u);
});

test('default Nix shell and immutable manager do not require a container daemon', () => {
  const nixSource = readFileSync(join(repositoryRoot, 'nix', 'local-environment.nix'), 'utf8');
  assert.match(nixSource, /pkgs\.buildkit/u);
  assert.doesNotMatch(nixSource, /pkgs\.(docker|podman)\b|dockerCli|dockerUnit/u);
});

test('Nix devShell exposes the pinned C++ runtime to Python provider extensions', () => {
  const nixSource = readFileSync(join(repositoryRoot, 'nix', 'local-environment.nix'), 'utf8');
  const shellHook = nixSource.match(/shellHook = ''([\s\S]*?)'';/u)?.[1];

  assert.ok(shellHook, 'expected a Nix devShell shellHook');
  assert.match(shellHook, /export LD_LIBRARY_PATH=\$\{pkgs\.stdenv\.cc\.cc\.lib\}\/lib/u);
  assert.match(shellHook, /LD_LIBRARY_PATH:\+/u);
});

test('Nix shell reports k3s package metadata without running the stateful binary', () => {
  const nixSource = readFileSync(join(repositoryRoot, 'nix', 'local-environment.nix'), 'utf8');
  const shellHook = nixSource.match(/shellHook = ''([\s\S]*?)'';/u)?.[1];
  assert.ok(shellHook, 'expected a Nix devShell shellHook');

  assert.match(shellHook, /pkgs\.k3s_1_37\.version/u);
  assert.doesNotMatch(shellHook, /k3s --version/u);
  assert.match(shellHook, /kubectl version --client --output=json/u);
});

test('Nix packages the immutable lifecycle manager with a serialized system mutation entrypoint', {
  skip: !nixAvailable && 'Nix is not installed; evaluate after the reviewed bootstrap',
}, () => {
  const managerPath = buildOutput('ace-local-environment-manager');
  const manager = readFileSync(join(managerPath, 'bin', 'ace-local-environment-manager'), 'utf8');

  assert.match(manager, /flock -x/u);
  assert.match(manager, /ACE_LOCAL_EXPECTED_K3S_UNIT=/u);
  assert.match(manager, /ace-local-k3s\.service/u);
  assert.match(manager, /persistent data was retained/u);
  assert.match(manager, /data-ownership\.manifest/u);
});
test('production service admission binds the unit path and contents to the flake outputs', () => {
  const source = readFileSync(join(repositoryRoot, 'scripts', 'local-environment-root.sh'), 'utf8');
  const nixSource = readFileSync(join(repositoryRoot, 'nix', 'local-environment.nix'), 'utf8');

  assert.match(source, /ACE_LOCAL_EXPECTED_K3S_UNIT_SHA256/u);
  assert.match(source, /unit is not the exact pinned Nix flake output/u);
  assert.match(nixSource, /builtins\.hashString "sha256" \(builtins\.readFile k3sUnit\)/u);
  assert.match(nixSource, /ACE_LOCAL_EXPECTED_K3S_VERSION=/u);
  assert.match(nixSource, /Type=notify/u);
  assert.match(source, /nix_store_run --verify-path/u);
  assert.match(nixSource, /serviceBundle = pkgs\.linkFarm "ace-local-services"/u);
  assert.match(source, /nix_env_run --profile "\$service_profile" --set "\$bundle"/u);
  assert.match(source, /nix_env_run --profile "\$service_profile" --switch-generation/u);
  assert.match(source, /nix_env_run --profile "\$service_profile" --delete-generations old/u);
  assert.doesNotMatch(source, /root_path_for\(|retiredRoots|add_gcroot\(/u);
  assert.doesNotMatch(source, /sed -n '\/\^ExecStart=/u);
  assert.doesNotMatch(source, /unit_version\(\)/u);
});

test('local Make targets stage the pinned flake for WSL and stay separate from project dependency installation', () => {
  const makefile = readFileSync(join(repositoryRoot, 'Makefile'), 'utf8');
  const localTargets = makefile.match(/^(?:install-local|uninstall-local):[^\n]*(?:\n[ \t].*)*/gmu)?.join('\n') ?? '';

  assert.match(makefile, /^\.PHONY:.*\binstall-local\b.*\buninstall-local\b/mu);
  assert.match(localTargets, /bash scripts\/local-environment-entrypoint\.sh install/u);
  assert.match(localTargets, /bash scripts\/local-environment-entrypoint\.sh uninstall/u);
  assert.doesNotMatch(localTargets, /npm (?:ci|install)/u);
});

test('local environment entrypoint stages a standalone pinned flake before entering its shell', {
  skip: !bashAvailable && 'Bash is required for the WSL flake staging contract test',
}, () => {
  const result = spawnSync('bash', [join(repositoryRoot, 'test', 'local-environment.flake-staging.sh')], {
    cwd: repositoryRoot,
    encoding: 'utf8',
    maxBuffer: 1024 * 1024,
    timeout: 30_000,
  });

  assert.equal(result.status, 0, result.stderr || result.stdout || 'local flake staging contract failed');
  assert.match(result.stdout, /local environment flake staging passed/u);
});

test('local install admits only the pinned k3s unit without a container daemon', () => {
  const script = readFileSync(join(repositoryRoot, 'scripts', 'local-environment.sh'), 'utf8');
  assert.match(script, /ace-local-k3s-unit/u);
  assert.doesNotMatch(script, /docker info|ACE_LOCAL_DOCKER_ENDPOINT|ace-local-docker-unit|git\.exe|wslpath/u);
});

test('local service lifecycle converges, fails closed on conflicts, and preserves data during uninstall', {
  skip: !bashAvailable && 'Bash is required for the temporary-root lifecycle harness',
}, () => {
  const result = spawnSync('bash', [join(repositoryRoot, 'test', 'local-environment.lifecycle.sh')], {
    cwd: repositoryRoot,
    encoding: 'utf8',
    maxBuffer: 2 * 1024 * 1024,
    timeout: 120_000,
  });

  assert.equal(result.status, 0, result.stderr || result.stdout || 'local lifecycle contract harness failed');
});

test('local k3s deploys pinned Bifrost and an internal loopback ACE sidecar with retained storage', () => {
  const gitmodules = readFileSync(join(repositoryRoot, '.gitmodules'), 'utf8');
  const bifrostValues = readFileSync(join(repositoryRoot, 'infra', 'k8s', 'ace-local', 'bifrost-values.yaml.in'), 'utf8');
  const bifrostPin = spawnSync('git', ['ls-files', '--stage', 'infra/upstream/bifrost'], { cwd: repositoryRoot, encoding: 'utf8' });
  const localHelm = readFileSync(join(repositoryRoot, 'scripts', 'local-helm-environment.sh'), 'utf8');
  const imageBuilder = readFileSync(join(repositoryRoot, 'scripts', 'build-local-images.sh'), 'utf8');
  const statePvc = readFileSync(join(repositoryRoot, 'infra', 'k8s', 'ace-local', 'ace-state-values.yaml'), 'utf8');

  assert.match(gitmodules, /path = infra\/upstream\/bifrost/u);
  assert.match(gitmodules, /url = https:\/\/github\.com\/chris-madsen\/bifrost\.git/u);
  assert.match(bifrostValues, /http:\/\/127\.0\.0\.1:8765\/internal\/ace-context\/v3\/project/u);
  assert.match(bifrostValues, /name: ace-context/u);
  assert.match(bifrostValues, /readOnly: true/u);
  assert.match(bifrostValues, /secretKeyRef:/u);
  assert.match(bifrostValues, /name: BIFROST_REQUIRED_PHYSICAL_SEND_PLUGIN\s+value: ace-bifrost-context/u);
  assert.match(bifrostValues, /name: BIFROST_CHATGPT_PASSTHROUGH_SUBSCRIPTION_ONLY\s+value: "true"/u);
  assert.match(bifrostValues, /^service:\n[ \t]+type: ClusterIP$/mu);
  assert.match(
    bifrostValues,
    /enforceAuthOnInference:[ \t]*false/u,
    'the in-cluster local gateway accepts Hermes subscription bearer without a separate Bifrost virtual key',
  );
  assert.match(
    bifrostValues,
    /^bifrost:\n(?:[ \t].*\n)*?^[ \t]{2}providers:\n^[ \t]{4}openai:\n^[ \t]{6}keys:\n^[ \t]{8}- name: ace-chatgpt-passthrough-placeholder\n^[ \t]{10}value: synthetic-unused\n^[ \t]{10}weight: 1\n^[ \t]{10}enabled: false\n^[ \t]{10}models: \[gpt-6-luna\][ \t]*$/mu,
    'the subscription passthrough needs an OpenAI queue with a disabled, non-secret placeholder key',
  );
  assert.match(bifrostValues, /name: ACE_WORKSPACE_ID\s+value: "\$\{ACE_LOCAL_WORKSPACE_ID\}"/u);
  assert.match(bifrostValues, /name: ACE_BIFROST_WORKSPACE_ID\s+value: "\$\{ACE_LOCAL_WORKSPACE_ID\}"/u);
  assert.match(bifrostValues, /sourceOfTruth: config\.json/u);
  assert.match(bifrostValues, /placement: post_builtin/u);
  assert.match(bifrostValues, /enableLogging: true/u);
  assert.match(bifrostValues, /disableContentLogging: true/u);
  assert.doesNotMatch(bifrostValues, /tcpSocket:/u);
  assert.equal((bifrostValues.match(/fetch\("http:\/\/127\.0\.0\.1:8765\/internal\/ace-context\/v3\/health"/gu) ?? []).length, 3);
  assert.ok(localHelm.indexOf('ensure-local-bifrost-source.sh') < localHelm.indexOf('chart_files='),
    'initialize the reviewed gitlink before checking for its chart');
  assert.doesNotMatch(bifrostValues, /ACE_ENABLE_GRAPHITI/u);
  assert.match(localHelm, /upgrade --install bifrost "\$bifrost_chart"/u);
  assert.match(localHelm, /ACE_LOCAL_IMAGE_TAG=[\s\S]*?ACE_LOCAL_WORKSPACE_ROOT=[\s\S]*?ACE_LOCAL_WORKSPACE_ID=[\s\S]*?ACE_LOCAL_WORKSPACE_CONTAINER_ROOT=[\s\S]*?ACE_LOCAL_GIT_COMMON_DIR=[\s\S]*?envsubst/u);
  assert.match(localHelm, /delete secret "\$secret_name" --ignore-not-found/u);
  assert.doesNotMatch(localHelm, /delete pvc/u);
  assert.match(statePvc, /retain:\s*true/u);
  assert.match(imageBuilder, /ctr --namespace k8s\.io images import/u);
  const nodeImageRef = readFileSync(join(repositoryRoot, 'infra', 'release', 'ace-node-image.ref'), 'utf8').trim();
  assert.match(nodeImageRef, /^node:22\.23\.5-bookworm-slim@sha256:[a-f0-9]{64}$/u);
  assert.match(imageBuilder, /infra\/release\/ace-node-image\.ref/u);
  assert.match(bifrostPin.stdout, /039f8964b3b8312170fbeb01d6fcbf7a556cdccd/u);
});


test('Nix pins a musl C compiler for local Alpine Bifrost images', () => {
  const nixSource = readFileSync(join(repositoryRoot, 'nix', 'local-environment.nix'), 'utf8');
  const bifrostBuild = readFileSync(join(repositoryRoot, 'nix', 'bifrost-build.nix'), 'utf8');
  const shellHook = bifrostBuild.match(/shellHook = ''([\s\S]*?)'';/u)?.[1];
  assert.match(bifrostBuild, /muslCompiler = pkgs\.pkgsMusl\.stdenv\.cc/u);
  assert.match(nixSource, /bifrostMuslCompiler = bifrostBuild\.muslCompiler/u);
  assert.match(shellHook ?? '', /ACE_BIFROST_CGO_CC=/u);
});

test('ace-image Make target preserves the shell digest regex terminator', () => {
  const result = spawnSync('make', [
    '--dry-run',
    'ace-image',
    'ACE_IMAGE_TAG=docker.io/ace-local/ace:test',
    'ACE_IMAGE_OUTPUT=/tmp/ace-image-dry-run',
  ], { cwd: repositoryRoot, encoding: 'utf8' });

  assert.equal(result.status, 0, result.stderr || result.stdout || 'make ace-image dry run failed');
  assert.match(result.stdout, /grep -Eq '\^\.\+@sha256:\[a-f0-9\]\{64\}\$'/u);
});

test('application packaging has no Docker fallback and uses the pinned trusted builder', () => {
  const builder = readFileSync(join(repositoryRoot, 'scripts', 'build-local-images.sh'), 'utf8');
  const ace = readFileSync(join(repositoryRoot, 'scripts', 'build-ace-oci.sh'), 'utf8');
  const pin = readFileSync(join(repositoryRoot, 'infra', 'k8s', 'harbor-sandbox', 'buildkit-image.ref'), 'utf8').trim();
  assert.match(pin, /^docker\.io\/moby\/buildkit@sha256:[a-f0-9]{64}$/u);
  assert.match(ace, /git -C "\$repository_root" archive "\$source_commit"/u);
  assert.match(ace, /npm run build/u);
  assert.match(builder, /build-ace-oci\.sh/u);
  assert.match(builder, /build-harbor-runner-image\.sh/u);
  assert.match(builder, /ACE_LOCAL_WITH_HARBOR:-0/u);
  assert.match(builder, /if \[\[ "\$with_harbor" == '1' \]\]; then[\s\S]*?build-harbor-runner-image\.sh/u);
  const lifecycle = readFileSync(join(repositoryRoot, 'scripts', 'local-environment.sh'), 'utf8');
  assert.match(lifecycle, /--no-install-package harbor/u);
  assert.match(lifecycle, /--graphiti-only/u);
  assert.match(builder, /filename=Dockerfile\.bifrost/u);
  assert.match(ace, /type=oci,name=/u);
  assert.match(builder, /images import --digests/u);
  assert.match(builder, /\$1 == ref && \$3 == digest/u);
  assert.match(builder, /preconditions:\{uid:\$uid\}/u);
  assert.doesNotMatch(builder, /\bdocker (build|save|info|image)\b/u);
  assert.doesNotMatch(ace, /\bdocker (build|save|info|image)\b/u);
});

test('Harbor Kubernetes Nix shell exposes the pinned k3s CLI required for OCI import', {
  skip: (!nixAvailable || process.env.ACE_TEST_HARBOR_SHELL !== '1') && 'set ACE_TEST_HARBOR_SHELL=1 to build and exercise the real pinned shell',
}, () => {
  const result = spawnSync('nix', [...nixFeatures, 'develop', '--no-write-lock-file', '.#harbor-kubernetes', '-c', 'k3s', '--version'], {
    cwd: repositoryRoot,
    encoding: 'utf8',
    timeout: 120_000,
  });

  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, 0, result.stderr || result.stdout || 'Harbor Kubernetes shell did not expose k3s');
  assert.match(result.stdout, /k3s version v1\.37\.2\+k3s1/u);
});

test('Harbor Runner Python pin satisfies the pinned Hermes runtime requirement', () => {
  const inputs = JSON.parse(readFileSync(join(repositoryRoot, 'infra', 'k8s', 'harbor-sandbox', 'runner-image-inputs.json'), 'utf8')) as {
    readonly pythonVersion?: string; readonly pythonImage?: string;
  };
  const builder = readFileSync(join(repositoryRoot, 'scripts', 'build-harbor-runner-image.sh'), 'utf8');
  const dockerfile = readFileSync(join(repositoryRoot, 'infra', 'k8s', 'harbor-sandbox', 'Dockerfile.runner'), 'utf8');
  assert.equal(inputs.pythonVersion, '3.14');
  assert.match(inputs.pythonImage ?? '', /^docker\.io\/library\/python@sha256:[a-f0-9]{64}$/u);
  assert.match(builder, /\.python-version/u);
  assert.match(builder, /PYTHON_VERSION=\$python_version/u);
  assert.match(dockerfile, /ARG PYTHON_VERSION/u);
  assert.match(dockerfile, /sys\.version_info\.minor/u);
  const hermesInstall = dockerfile.match(/RUN UV_PROJECT_ENVIRONMENT=\/opt\/hermes([\s\S]*?)\nFROM/u)?.[1] ?? '';
  assert.doesNotMatch(hermesInstall, /--no-editable/u,
    'the pinned Hermes source rejects wheel builds; keep the supported editable source install');
  assert.match(dockerfile, /COPY --from=build \/src\/hermes \/src\/hermes/u,
    'the final image must retain the exact source tree targeted by Hermes editable metadata');
  assert.match(dockerfile, /\/src\/hermes\/install-stamp\.json/u,
    'Hermes install provenance belongs beside its executing source tree');
  assert.match(dockerfile, /get_version_info\(\)\.commit == '\$HERMES_REVISION'/u,
    'the unprivileged final image smoke must confirm the pinned Hermes commit is actually resolved');
});

test('Harbor Runner build inputs serialize the versioned OCI manifest consumed by paired preflight', () => {
  const builder = readFileSync(join(repositoryRoot, 'scripts', 'build-harbor-runner-image.sh'), 'utf8');
  const outputMarker = '> "$output/inputs.json"';
  const outputIndex = builder.indexOf(outputMarker);
  assert.notEqual(outputIndex, -1, 'Runner image builder must write its input manifest');
  const writerStart = builder.lastIndexOf('jq -n', outputIndex);
  assert.notEqual(writerStart, -1, 'Runner input manifest must be generated as JSON');
  const writer = builder.slice(writerStart, outputIndex);
  const expressionStart = writer.indexOf("'{");
  const expressionEnd = writer.lastIndexOf("}'");
  assert.ok(expressionStart >= 0 && expressionEnd > expressionStart, 'Runner input manifest must have a jq object expression');
  const expression = writer.slice(expressionStart + 1, expressionEnd + 1);
  const args = [
    '-n', '--arg', 'revision', 'a'.repeat(40),
    '--arg', 'hermesRevision', 'b'.repeat(40),
    '--arg', 'hermesRepository', 'https://github.com/chris-madsen/hermes-agent.git',
    '--arg', 'hermesTree', 'a'.repeat(40),
    '--arg', 'python', 'docker.io/library/python@sha256:' + 'c'.repeat(64),
    '--arg', 'pythonVersion', '3.14',
    '--arg', 'uv', 'ghcr.io/astral-sh/uv@sha256:' + 'd'.repeat(64),
    '--arg', 'digest', 'sha256:' + 'e'.repeat(64),
    '--arg', 'aceSourceCommit', 'f'.repeat(40),
    '--arg', 'codebaseMemorySourceCommit', 'c'.repeat(40),
    '--arg', 'nativeBinarySha256', '1'.repeat(64),
    '--arg', 'agentAdapterSha256', '2'.repeat(64),
    '--arg', 'openBaoClientSha256', '3'.repeat(64),
    '--arg', 'oauthLeaseSha256', '4'.repeat(64),
    '--arg', 'terminalTransportSha256', '5'.repeat(64),
    '--arg', 'terminalPluginSha256', '6'.repeat(64),
    '--arg', 'terminalPluginManifestSha256', '7'.repeat(64),
    '--arg', 'kubernetesExecProxySha256', '9'.repeat(64),
    '--arg', 'activationHelperSha256', '7'.repeat(64),
    '--arg', 'hermesSearchFixCommit', '9'.repeat(40),
    '--arg', 'hermesSearchPatchSha256', 'a'.repeat(64),
    '--arg', 'hermesFileSearchSha256', 'b'.repeat(64),
    '--arg', 'hermesPrunePatchSha256', 'c'.repeat(64),
    '--arg', 'hermesCompressorSha256', 'd'.repeat(64),
    '--arg', 'hermesPruneMixinSha256', 'e'.repeat(64),
    '--arg', 'hermesAuxPatchSha256', 'f'.repeat(64),
    '--arg', 'hermesStateUsageSha256', '0'.repeat(64),
    '--arg', 'hermesToolSearchPatchSha256', '1'.repeat(64),
    '--arg', 'hermesToolSearchSha256', '2'.repeat(64),
    '--arg', 'hermesEagerBridgeRecoveryPatchSha256', '5'.repeat(64),
    '--arg', 'hermesModelToolsSha256', '6'.repeat(64),
    '--arg', 'hermesToolsetsSha256', 'a'.repeat(64),
    '--arg', 'hermesToolExecutorSha256', '7'.repeat(64),
    '--arg', 'hermesRequestProfilePatchSha256', '3'.repeat(64),
    '--arg', 'hermesRequestProfileSha256', '4'.repeat(64),
    '--arg', 'nativeUsageHelperSha256', '1'.repeat(64),
    '--arg', 'nativeBootstrapSha256', '8'.repeat(64),
    '--arg', 'workspaceRoutingPluginSha256', 'a'.repeat(64),
    '--arg', 'workspaceRoutingPluginManifestSha256', 'b'.repeat(64),
    expression,
  ];
  const generated = spawnSync('jq', args, { cwd: repositoryRoot, encoding: 'utf8' });
  assert.equal(generated.status, 0, generated.stderr || generated.stdout || 'Runner manifest serialization failed');
  const manifest = JSON.parse(generated.stdout) as { schemaVersion?: number; manifestDigest?: string; hermesRevision?: string; hermesRepository?: string; hermesTree?: string; codebaseMemorySourceCommit?: string; hermesSearchFixCommit?: string; hermesSearchPatchSha256?: string; hermesFileSearchSha256?: string; hermesPrunePatchSha256?: string; hermesCompressorSha256?: string; hermesPruneMixinSha256?: string; hermesAuxPatchSha256?: string; hermesStateUsageSha256?: string; hermesToolSearchPatchSha256?: string; hermesToolSearchSha256?: string; hermesEagerBridgeRecoveryPatchSha256?: string; hermesModelToolsSha256?: string; hermesToolsetsSha256?: string; hermesToolExecutorSha256?: string; hermesRequestProfilePatchSha256?: string; hermesRequestProfileSha256?: string; nativeUsageHelperSha256?: string };
  assert.equal(manifest.schemaVersion, 2);
  assert.equal(manifest.hermesRevision, 'b'.repeat(40));
  assert.equal(manifest.hermesRepository, 'https://github.com/chris-madsen/hermes-agent.git');
  assert.equal(manifest.hermesTree, 'a'.repeat(40));
  assert.equal(manifest.codebaseMemorySourceCommit, 'c'.repeat(40));
  assert.equal(manifest.hermesSearchFixCommit, '9'.repeat(40));
  assert.equal(manifest.hermesSearchPatchSha256, 'a'.repeat(64));
  assert.equal(manifest.hermesFileSearchSha256, 'b'.repeat(64));
  assert.equal(manifest.hermesPrunePatchSha256, 'c'.repeat(64));
  assert.equal(manifest.hermesCompressorSha256, 'd'.repeat(64));
  assert.equal(manifest.hermesPruneMixinSha256, 'e'.repeat(64));
  assert.equal(manifest.hermesAuxPatchSha256, 'f'.repeat(64));
  assert.equal(manifest.hermesStateUsageSha256, '0'.repeat(64));
  assert.equal(manifest.hermesToolSearchPatchSha256, '1'.repeat(64));
  assert.equal(manifest.hermesToolSearchSha256, '2'.repeat(64));
  assert.equal(manifest.hermesEagerBridgeRecoveryPatchSha256, '5'.repeat(64));
  assert.equal(manifest.hermesModelToolsSha256, '6'.repeat(64));
  assert.equal(manifest.hermesToolsetsSha256, 'a'.repeat(64));
  assert.equal(manifest.hermesToolExecutorSha256, '7'.repeat(64));
  assert.equal(manifest.hermesRequestProfilePatchSha256, '3'.repeat(64));
  assert.equal(manifest.hermesRequestProfileSha256, '4'.repeat(64));
  assert.equal(manifest.nativeUsageHelperSha256, '1'.repeat(64));
  assert.equal(manifest.manifestDigest, 'sha256:' + 'e'.repeat(64));
});

test('Harbor OAuth never stages auth in the task pod and runs Hermes in the trusted Runner', () => {
  const adapter = readFileSync(join(repositoryRoot, 'scripts', 'harbor_hermes_codex_oauth.py'), 'utf8');
  assert.ok(!adapter.includes('_stage_hermes_auth'));
  assert.ok(!adapter.includes('_sync_hermes_auth'));
  assert.ok(adapter.includes('OpenBaoOAuthStoreSession'));
  assert.ok(adapter.includes('KubernetesLeaseLock'));
  assert.ok(adapter.includes('HarborTaskExecBroker'));
  assert.ok(adapter.includes('create_subprocess_exec'));
  assert.ok(adapter.includes('ACE_HARBOR_TASK_POD_UID'));
  assert.ok(adapter.includes('/run/ace/hermes'));
  assert.match(adapter, /trusted Harbor Runner with OpenBao OAuth/u);
  assert.doesNotMatch(adapter, /staging a dedicated host Hermes auth store into the ephemeral task container/u);
});

test('Harbor runner image carries the Nix-pinned native CBM treatment runtime', () => {
  const builder = readFileSync(join(repositoryRoot, 'scripts', 'build-harbor-runner-image.sh'), 'utf8');
  const dockerfile = readFileSync(join(repositoryRoot, 'infra', 'k8s', 'harbor-sandbox', 'Dockerfile.runner'), 'utf8');
  assert.match(builder, /nix build .*ace-codebase-memory-cli/u);
  assert.match(builder, /hermesRevision/u);
  assert.ok(builder.includes('harbor_task_terminal/transport.py'));
  assert.ok(builder.includes('harbor_oauth_lease.py'));
  assert.match(builder, /harbor_hermes_codex_oauth\.py/u);
  assert.match(builder, /activate_harbor_native_cbm\.py/u);
  assert.match(builder, /native_bootstrap\.py/u);
  assert.match(builder, /nativeBinarySha256/u);
  assert.match(builder, /kubernetesExecProxySha256/u);
  assert.match(builder, /terminalPluginManifestSha256/u);
  assert.match(dockerfile, /COPY ace \/opt\/ace/u);
  assert.match(dockerfile, /PYTHONPATH=.*\/opt\/ace/u);
  assert.ok(builder.includes('chmod -R a+rX "$context/ace" "$context/hermes"'),
    'the pinned editable Hermes source must be readable by the runtime UID');
  assert.ok(dockerfile.includes('COPY --from=build /opt/hermes /opt/hermes'));
  assert.ok(dockerfile.includes('/opt/hermes/bin/hermes --version'));
  assert.match(dockerfile, /write_install_stamp.py/u);
  const runtimeIdentityCheck = dockerfile.indexOf('test -r /opt/ace/runtime-manifest.json');
  assert.ok(runtimeIdentityCheck > dockerfile.indexOf('USER 10001:10001'), 'native CBM payload must be readable by the Harbor runtime UID');
});

test('disposable BuildKit reclaims only its own cache after verified image imports and diagnoses failure before cleanup', () => {
  const builder = readFileSync(join(repositoryRoot, 'scripts', 'build-local-images.sh'), 'utf8');
  const workflow = readFileSync(join(repositoryRoot, '.github', 'workflows', 'ace-harbor-kubernetes.yml'), 'utf8');
  const values = readFileSync(join(repositoryRoot, 'infra', 'k8s', 'harbor-sandbox', 'buildkit-values.yaml'), 'utf8');
  const reclaim = builder.slice(builder.indexOf('reclaim_owned_builder_cache() {'), builder.indexOf('BIFROST_SOURCE_ROOT='));
  assert.match(reclaim, /if \[\[ -n "\$builder_uid" \]\]; then/u);
  assert.match(reclaim, /jsonpath='\{\.metadata\.uid\}'\)" == "\$builder_uid"/u);
  assert.match(reclaim, /buildctl --addr "\$BUILDKIT_HOST" prune --all/u);
  assert.match(builder, /import_verified "\$build_directory\/ace\/image\.oci\.tar"[^\n]*\nrm --[^\n]*\nreclaim_owned_builder_cache/u);
  assert.match(builder, /import_verified "\$build_directory\/bifrost\.oci\.tar"[^\n]*\nrm --[^\n]*\nreclaim_owned_builder_cache/u);
  const harbor = builder.slice(builder.indexOf('# Harbor acceptance is explicit'));
  assert.match(harbor, /awk -v ref="\$harbor_image"[\s\S]*?\n  rm -- "\$build_directory\/harbor-oci\/runner\.oci\.tar"\n  reclaim_owned_builder_cache/u);
  assert.match(builder, /wait --for=delete "namespace\/\$builder_namespace" --timeout=300s/u);
  assert.match(builder, /conditions:\[\.status\.conditions\[\]\? \| \{type,status,reason\}\]/u);
  assert.ok(builder.indexOf('then diagnose_builder; fi') < builder.indexOf('delete --raw'));
  assert.match(builder, /restartCount,state,lastState/u);
  assert.match(values, /failureThreshold: 6/u);
  assert.match(values, /limits:[\s\S]*?ephemeral-storage:\s*24Gi/u);
  const rootless = workflow.slice(workflow.indexOf('      - name: Build all local OCI images'), workflow.indexOf('      - name: Execute Helm-managed Harbor Runner Job'));
  assert.match(rootless, /ACE_LOCAL_WITH_HARBOR=1 bash scripts\/build-local-images\.sh/u);
  assert.doesNotMatch(rootless, /bash scripts\/build-harbor-runner-image\.sh/u);
  assert.match(rootless, /harbor-runner-oci\/image\.txt/u);
  assert.match(rootless, /if docker info[^\n]*then exit 1/u);
});


test('native workspace trust is an explicit fail-closed Helm input', () => {
  const values = readFileSync(join(repositoryRoot, 'infra', 'k8s', 'ace-local', 'bifrost-values.yaml.in'), 'utf8');
  const installer = readFileSync(join(repositoryRoot, 'scripts', 'local-helm-environment.sh'), 'utf8');
  assert.ok(installer.includes('ACE_CONTEXT_NATIVE_TRUSTED_WORKSPACE:-false'));
  assert.ok(installer.includes('ACE_CONTEXT_NATIVE_TRUSTED_WORKSPACE must be true or false'));
  assert.ok(installer.includes('ACE_CONTEXT_NATIVE_TRUSTED_WORKSPACE="$native_trusted_workspace"'));
  assert.ok(values.includes('name: ACE_CONTEXT_NATIVE_TRUSTED_WORKSPACE\n        value: "${ACE_CONTEXT_NATIVE_TRUSTED_WORKSPACE}"'));
});

test('local Bifröst egress settings default closed and render only explicit allowlists', () => {
  const values = readFileSync(join(repositoryRoot, 'infra', 'k8s', 'ace-local', 'bifrost-values.yaml.in'), 'utf8');
  const installer = readFileSync(join(repositoryRoot, 'scripts', 'local-helm-environment.sh'), 'utf8');
  const sharedPolicy = readFileSync(join(repositoryRoot, 'scripts', 'local-context-policy.sh'), 'utf8');
  const flux = readFileSync(join(repositoryRoot, 'scripts', 'bootstrap-flux-local.sh'), 'utf8');
  assert.match(installer, /source .*local-context-policy\.sh[\s\S]*load_local_context_policy/u);
  assert.match(flux, /source .*local-context-policy\.sh[\s\S]*load_local_context_policy/u);
  const variables = [
    'ACE_CONTEXT_EXTERNAL_LLM_OPT_IN',
    'ACE_CONTEXT_ALLOWED_LLM_PROVIDERS_JSON',
    'ACE_CONTEXT_ALLOWED_LLM_MODELS_BY_PROVIDER_JSON',
    'ACE_CONTEXT_ALLOWED_LLM_DESTINATIONS_JSON',
    'ACE_CONTEXT_ALLOWED_LLM_DATA_CLASSES_JSON',
    'ACE_CONTEXT_ALLOWED_LLM_STREAMING_ROUTES_JSON',
  ];
  assert.ok(sharedPolicy.includes('ACE_CONTEXT_EXTERNAL_LLM_OPT_IN:-false'));
  assert.ok(sharedPolicy.includes('ACE_CONTEXT_ALLOWED_LLM_PROVIDERS_JSON:-[]'));
  assert.ok(sharedPolicy.includes('context_allowed_llm_models_json="${ACE_CONTEXT_ALLOWED_LLM_MODELS_BY_PROVIDER_JSON:-}"'));
  assert.ok(sharedPolicy.includes("context_allowed_llm_models_json='{}'"));
  assert.ok(sharedPolicy.includes('ACE_CONTEXT_ALLOWED_LLM_DESTINATIONS_JSON:-[]'));
  assert.ok(sharedPolicy.includes('ACE_CONTEXT_ALLOWED_LLM_DATA_CLASSES_JSON:-[]'));
  assert.ok(sharedPolicy.includes('ACE_CONTEXT_ALLOWED_LLM_STREAMING_ROUTES_JSON:-[]'));
  assert.match(sharedPolicy, /ACE_CONTEXT_ALLOWED_LLM_PROVIDERS_JSON[\s\S]*jq -e/u);
  assert.match(installer, /envsubst[\s\S]*ACE_CONTEXT_ALLOWED_LLM_STREAMING_ROUTES_JSON/u);
  const sidecar = values.slice(values.indexOf('extraContainers:'));
  for (const name of variables) {
    assert.ok(flux.includes('--from-literal="' + name + '='),
      'Flux target must supply ' + name);
    assert.match(sidecar, new RegExp(`name: ${name}\\n\\s+value: "\\$\\{${name}\\}"`, 'u'),
      `the ACE context sidecar must receive ${name}`);
  }
  assert.doesNotMatch(values, /name: ACE_CONTEXT_EXTERNAL_LLM_OPT_IN\s+value: "true"/u,
    'repository defaults must not opt into provider egress');
});


test('local Helm policy rejects multiple JSON documents before reaching workspace or cluster mutation', () => {
  const installer = join(repositoryRoot, 'scripts', 'local-helm-environment.sh');
  const home = mkdtempSync(join(tmpdir(), 'ace-egress-input-'));
  try {
    for (const raw of ['[]\n["openai"]', 'null\n[]', '   ']) {
      const result = spawnSync('bash', [installer, 'install'], {
        cwd: repositoryRoot, encoding: 'utf8', env: {
          PATH: process.env.PATH ?? '', HOME: home,
          ACE_LOCAL_WORKSPACE_ROOT: join(home, 'must-not-exist'),
          ACE_CONTEXT_ALLOWED_LLM_PROVIDERS_JSON: raw,
        },
      });
      assert.equal(result.status, 2, result.stderr || result.stdout);
      assert.match(result.stderr, /Invalid JSON policy input: ACE_CONTEXT_ALLOWED_LLM_PROVIDERS_JSON/u);
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
