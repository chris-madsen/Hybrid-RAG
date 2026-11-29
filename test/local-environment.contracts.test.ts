import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

test('Nix local toolchain pins Helm, Graphiti Core and Harbor', () => {
  const nixSource = readFileSync(join(repositoryRoot, 'nix', 'local-environment.nix'), 'utf8');
  const makefile = readFileSync(join(repositoryRoot, 'Makefile'), 'utf8');
  const pyproject = readFileSync(join(repositoryRoot, 'pyproject.toml'), 'utf8');
  const lock = readFileSync(join(repositoryRoot, 'uv.lock'), 'utf8');

  assert.match(nixSource, /pkgs\.kubernetes-helm/u);
  assert.match(makefile, /uv sync [^\n]*--locked/u);
  assert.match(pyproject, /graphiti-core\[falkordb\]==0\.31\.2/u);
  assert.match(pyproject, /harbor==0\.24\.0/u);
  assert.match(lock, /name = "graphiti-core"[\s\S]*?version = "0\.31\.2"/u);
  assert.match(lock, /name = "harbor"[\s\S]*?version = "0\.24\.0"/u);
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
  assert.match(state, /forceRename: ace-local-state/u);
  assert.match(state, /retain: true/u);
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
  assert.equal(state.length, 1, 'state release owns only its persistent claim');
  assert.match(state[0]!, /^kind: PersistentVolumeClaim$/mu);
  assert.match(state[0]!, /^  name: ace-local-state$/mu);
  assert.match(state[0]!, /helm\.sh\/resource-policy:\s*["']?keep/u);
  const db = render('falkordb', 'falkordb-values.yaml');
  assert.equal(db.length, 3, 'one claim, one service, one stateful controller');
  const pvc = db.find((document) => /^kind: PersistentVolumeClaim$/mu.test(document));
  const service = db.find((document) => /^kind: Service$/mu.test(document));
  const workload = db.find((document) => /^kind: StatefulSet$/mu.test(document));
  assert.ok(pvc && service && workload);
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

test('generated k3s unit is pinned and Docker integration checks the existing system daemon', {
  skip: !nixAvailable && 'Nix is not installed; evaluate after the reviewed bootstrap',
}, () => {
  const k3sUnit = buildUnit('ace-local-k3s-unit');
  const dockerUnit = buildUnit('ace-local-docker-unit');

  assert.match(k3sUnit, /ExecStart=\/nix\/store\/[a-z0-9]{32}-[^\s]+\/bin\/k3s server/u);
  assert.match(k3sUnit, /--data-dir=\/var\/lib\/rancher\/k3s/u);
  assert.match(k3sUnit, /--write-kubeconfig=\/var\/lib\/rancher\/k3s\/ace-local\.yaml/u);
  assert.match(k3sUnit, /Restart=always/u);

  assert.match(dockerUnit, /Type=oneshot/u);
  assert.match(dockerUnit, /Requires=docker\.service/u);
  assert.match(dockerUnit, /After=docker\.service/u);
  assert.match(dockerUnit, /ExecStart=\/nix\/store\/[a-z0-9]{32}-[^\s]+\/bin\/docker --host=unix:\/\/\/run\/docker\.sock info/u);
  assert.match(dockerUnit, /RemainAfterExit=yes/u);
  assert.doesNotMatch(dockerUnit, /dockerd|data-root|exec-root|pidfile|Restart=/u);
  assert.doesNotMatch(dockerUnit, /tcp:\/\//u);
});

test('Nix builds a single service bundle containing the exact generated units', {
  skip: !nixAvailable && 'Nix is not installed; evaluate after the reviewed bootstrap',
}, () => {
  const bundle = buildOutput('ace-local-service-bundle');
  assert.equal(readFileSync(join(bundle, 'ace-local-k3s.service'), 'utf8'), buildUnit('ace-local-k3s-unit'));
  assert.equal(readFileSync(join(bundle, 'ace-local-docker.service'), 'utf8'), buildUnit('ace-local-docker-unit'));
});

test('Docker CLI wrapper uses the existing system socket through sudo and rejects remote contexts', {
  skip: !nixAvailable && 'Nix is not installed; evaluate after the reviewed bootstrap',
}, () => {
  const wrapperPath = buildOutput('ace-docker-cli');
  const wrapper = readFileSync(join(wrapperPath, 'bin', 'docker'), 'utf8');

  assert.match(wrapper, /ACE_LOCAL_DOCKER_ENDPOINT/u);
  assert.match(wrapper, /unix:\/\/\/run\/docker\.sock/u);
  assert.match(wrapper, /DOCKER_CONTEXT/u);
  assert.match(wrapper, /DOCKER_HOST/u);
  assert.match(wrapper, /exec \/usr\/bin\/sudo -n -- .*\/bin\/docker --host/u);
  assert.doesNotMatch(wrapper, /ace-docker|dockerd/u);
  assert.doesNotMatch(wrapper, /docker group|usermod|chmod.*docker\.sock/iu);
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
  const uvPackageEnd = nixSource.indexOf('\n\n  dockerCli =', uvPackageStart);
  assert.ok(uvPackageStart >= 0 && uvPackageEnd > uvPackageStart, 'expected a pinned uv derivation');
  const uvPackage = nixSource.slice(uvPackageStart, uvPackageEnd);

  assert.match(uvPackage, /nativeBuildInputs = \[\s*pkgs\.autoPatchelfHook\s*\]/u);
  assert.match(uvPackage, /buildInputs = \[\s*pkgs\.glibc\s+pkgs\.stdenv\.cc\.cc\.lib\s*\]/u);
});

test('ACE Docker integration never starts or configures a second daemon', () => {
  const nixSource = readFileSync(join(repositoryRoot, 'nix', 'local-environment.nix'), 'utf8');
  const dockerUnitStart = nixSource.indexOf('  dockerUnit =');
  const managerStart = nixSource.indexOf('\n\n  manager =', dockerUnitStart);
  assert.ok(dockerUnitStart >= 0 && managerStart > dockerUnitStart, 'expected a Docker systemd unit declaration');
  const dockerUnit = nixSource.slice(dockerUnitStart, managerStart);

  assert.match(dockerUnit, /\/run\/docker\.sock/u);
  assert.doesNotMatch(dockerUnit, /dockerd|data-root|exec-root|pidfile|\/run\/ace-docker/u);
});

test('Docker CLI wrapper uses only the existing Docker socket and keeps host permissions unchanged', () => {
  const nixSource = readFileSync(join(repositoryRoot, 'nix', 'local-environment.nix'), 'utf8');
  const dockerCliStart = nixSource.indexOf('  dockerCli =');
  const k3sUnitStart = nixSource.indexOf('\n\n  k3sUnit =', dockerCliStart);
  assert.ok(dockerCliStart >= 0 && k3sUnitStart > dockerCliStart, 'expected a Docker CLI wrapper declaration');
  const dockerCli = nixSource.slice(dockerCliStart, k3sUnitStart);

  assert.match(dockerCli, /managed_endpoint="unix:\/\/\/run\/docker\.sock"/u);
  assert.match(dockerCli, /exec \/usr\/bin\/sudo -n -- \$\{pkgs\.docker\}\/bin\/docker --host/u);
  assert.doesNotMatch(dockerCli, /ace-docker\.sock|dockerd|usermod|chmod.*docker\.sock/u);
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
  assert.match(manager, /ACE_LOCAL_EXPECTED_DOCKER_UNIT=/u);
  assert.match(manager, /ace-local-k3s\.service/u);
  assert.match(manager, /ace-local-docker\.service/u);
  assert.match(manager, /persistent data was retained/u);
  assert.match(manager, /data-ownership\.manifest/u);
});
test('production service admission binds both unit paths and contents to the flake outputs', () => {
  const source = readFileSync(join(repositoryRoot, 'scripts', 'local-environment-root.sh'), 'utf8');
  const nixSource = readFileSync(join(repositoryRoot, 'nix', 'local-environment.nix'), 'utf8');

  assert.match(source, /ACE_LOCAL_EXPECTED_K3S_UNIT_SHA256/u);
  assert.match(source, /ACE_LOCAL_EXPECTED_DOCKER_UNIT_SHA256/u);
  assert.match(source, /unit is not the exact pinned Nix flake output/u);
  assert.match(nixSource, /builtins\.hashString "sha256" \(builtins\.readFile k3sUnit\)/u);
  assert.match(nixSource, /builtins\.hashString "sha256" \(builtins\.readFile dockerUnit\)/u);
  assert.match(nixSource, /ACE_LOCAL_EXPECTED_K3S_VERSION=/u);
  assert.match(nixSource, /ACE_LOCAL_EXPECTED_DOCKER_VERSION=/u);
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

test('local install verifies the existing system Docker socket through the wrapper before mutations', () => {
  const script = readFileSync(join(repositoryRoot, 'scripts', 'local-environment.sh'), 'utf8');

  assert.match(script, /selected_endpoint="\$\{ACE_LOCAL_DOCKER_ENDPOINT:-unix:\/\/\/run\/docker\.sock\}"/u);
  assert.match(script, /ACE_LOCAL_DOCKER_ENDPOINT="\$selected_endpoint" docker info --format/u);
  assert.match(script, /selected_endpoint" != 'unix:\/\/\/run\/docker\.sock'/u);
  assert.doesNotMatch(script, /git\.exe|wslpath/u);
});

test('local service lifecycle converges, fails closed on conflicts, and preserves data during uninstall', {
  skip: !bashAvailable && 'Bash is required for the temporary-root lifecycle harness',
}, () => {
  const result = spawnSync('bash', [join(repositoryRoot, 'test', 'local-environment.lifecycle.sh')], {
    cwd: repositoryRoot,
    encoding: 'utf8',
    maxBuffer: 2 * 1024 * 1024,
    timeout: 60_000,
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
  assert.match(bifrostValues, /name: ACE_WORKSPACE_ID\s+value: ace-local/u);
  assert.match(bifrostValues, /name: ACE_BIFROST_WORKSPACE_ID\s+value: ace-local/u);
  assert.match(bifrostValues, /sourceOfTruth: config\.json/u);
  assert.match(bifrostValues, /placement: post_builtin/u);
  assert.match(bifrostValues, /enableLogging: false/u);
  assert.match(bifrostValues, /disableContentLogging: true/u);
  assert.doesNotMatch(bifrostValues, /tcpSocket:/u);
  assert.equal((bifrostValues.match(/fetch\("http:\/\/127\.0\.0\.1:8765\/internal\/ace-context\/v3\/health"/gu) ?? []).length, 2);
  assert.ok(localHelm.indexOf('ensure-local-bifrost-source.sh') < localHelm.indexOf('chart_files='),
    'initialize the reviewed gitlink before checking for its chart');
  assert.doesNotMatch(bifrostValues, /ACE_ENABLE_GRAPHITI/u);
  assert.match(localHelm, /upgrade --install bifrost "\$bifrost_chart"/u);
  assert.match(localHelm, /env \\\n\s*ACE_LOCAL_IMAGE_TAG=.*\\\n\s*ACE_LOCAL_WORKSPACE_ROOT=.*\\\n\s*envsubst/u);
  assert.match(localHelm, /delete secret "\$secret_name" --ignore-not-found/u);
  assert.doesNotMatch(localHelm, /delete pvc/u);
  assert.match(statePvc, /retain:\s*true/u);
  assert.match(imageBuilder, /ctr --namespace k8s\.io images import/u);
  assert.match(imageBuilder, /node:22\.23\.5-bookworm-slim@sha256:/u);
  assert.match(bifrostPin.stdout, /039f8964b3b8312170fbeb01d6fcbf7a556cdccd/u);
});


test('Nix pins a musl C compiler for local Alpine Bifrost images', () => {
  const nixSource = readFileSync(join(repositoryRoot, 'nix', 'local-environment.nix'), 'utf8');
  const shellHook = nixSource.match(/shellHook = ''([\s\S]*?)'';/u)?.[1];
  assert.match(nixSource, /pkgs\.pkgsMusl\.stdenv\.cc/u);
  assert.match(nixSource, /inherit bifrostMuslCompiler/u);
  assert.match(shellHook ?? '', /ACE_BIFROST_CGO_CC=/u);
});

// Candidate acceptance stays separate from the legacy host lifecycle until #408.
test('native application image packaging uses existing Dockerfiles and OCI digests, not the Docker API', () => {
  const builder = readFileSync(join(repositoryRoot, 'scripts', 'build-local-images.sh'), 'utf8');
  const native = builder.slice(builder.indexOf('if [[ "$image_builder" == buildkit ]]; then'), builder.indexOf('\nelse\n  docker build'));
  assert.ok(native.length > 0);
  assert.match(native, /git -C "\$repository_root" archive "\$source_commit"/u);
  assert.match(native, /npm run build/u);
  assert.match(native, /build_and_import "\$ace_context" Dockerfile\.ace/u);
  assert.match(native, /build_and_import "\$bifrost_context" Dockerfile\.bifrost/u);
  assert.match(native, /type=oci,name=/u);
  assert.match(native, /images import --digests/u);
  assert.match(native, /\$1 == ref && \$3 == digest/u);
  assert.doesNotMatch(native, /\bdocker (build|save|info|image)\b/u);
});
