import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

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

test('generated k3s and Docker units use pinned binaries and private persistent endpoints', {
  skip: !nixAvailable && 'Nix is not installed; evaluate after the reviewed bootstrap',
}, () => {
  const k3sUnit = buildUnit('ace-local-k3s-unit');
  const dockerUnit = buildUnit('ace-local-docker-unit');

  assert.match(k3sUnit, /ExecStart=\/nix\/store\/[a-z0-9]{32}-[^\s]+\/bin\/k3s server/u);
  assert.match(k3sUnit, /--data-dir=\/var\/lib\/rancher\/k3s/u);
  assert.match(k3sUnit, /--write-kubeconfig=\/var\/lib\/rancher\/k3s\/ace-local\.yaml/u);
  assert.match(k3sUnit, /Restart=always/u);

  assert.match(dockerUnit, /ExecStart=\/nix\/store\/[a-z0-9]{32}-[^\s]+\/bin\/dockerd/u);
  assert.match(dockerUnit, /--host=unix:\/\/\/run\/ace-docker\/docker\.sock/u);
  assert.match(dockerUnit, /--data-root=\/var\/lib\/docker/u);
  assert.match(dockerUnit, /Restart=always/u);
  assert.doesNotMatch(dockerUnit, /tcp:\/\//u);
});

test('Docker CLI wrapper requires an explicit local socket and rejects contexts and remote endpoints', {
  skip: !nixAvailable && 'Nix is not installed; evaluate after the reviewed bootstrap',
}, () => {
  const wrapperPath = buildOutput('ace-docker-cli');
  const wrapper = readFileSync(join(wrapperPath, 'bin', 'docker'), 'utf8');

  assert.match(wrapper, /ACE_LOCAL_DOCKER_ENDPOINT/u);
  assert.match(wrapper, /unix:\/\/\/run\/ace-docker\/docker\.sock/u);
  assert.match(wrapper, /DOCKER_CONTEXT/u);
  assert.match(wrapper, /DOCKER_HOST/u);
  assert.match(wrapper, /sudo .*docker/u);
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
});

test('local Make targets use the pinned flake shell and stay separate from project dependency installation', () => {
  const makefile = readFileSync(join(repositoryRoot, 'Makefile'), 'utf8');
  const localTargets = makefile.match(/^(?:install-local|uninstall-local):[^\n]*(?:\n[ \t].*)*/gmu)?.join('\n') ?? '';

  assert.match(makefile, /^\.PHONY:.*\binstall-local\b.*\buninstall-local\b/mu);
  assert.match(localTargets, /\$\((?:NIX|nix)\) .*develop.*--command bash scripts\/local-environment\.sh install/u);
  assert.match(localTargets, /\$\((?:NIX|nix)\) .*develop.*--command bash scripts\/local-environment\.sh uninstall/u);
  assert.doesNotMatch(localTargets, /npm (?:ci|install)/u);
});

test('local install verifies an explicitly selected external Docker socket as the operator', () => {
  const script = readFileSync(join(repositoryRoot, 'scripts', 'local-environment.sh'), 'utf8');

  assert.match(script, /ACE_LOCAL_DOCKER_ENDPOINT="\$selected_endpoint" docker info --format/u);
  assert.match(script, /selected_endpoint" != 'unix:\/\/\/run\/ace-docker\/docker\.sock'/u);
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
