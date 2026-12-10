import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

const script = resolve('scripts/gateway-only-audit.mjs');
const retiredToken = String.fromCharCode(109, 99, 112);
const retiredGatewayToken = ['ace.gateway', 'v2'].join('.');
const exec = (command, args, cwd, env = {}) => {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', env: { ...process.env, ...env } });
  assert.equal(result.error, undefined);
  return result;
};

test('Legacy protocol inventory reports content and filenames without blocking Gateway', () => {
  const root = mkdtempSync(join(tmpdir(), 'ace-gateway-audit-'));
  try {
    assert.equal(exec('git', ['init', '--quiet'], root).status, 0);
    mkdirSync(join(root, 'src'));
    mkdirSync(join(root, 'docs'));
    writeFileSync(join(root, 'src', 'gateway.ts'), 'export const gateway = true;\n');
    assert.equal(exec('git', ['add', '.'], root).status, 0);
    const clean = exec(process.execPath, [script], root);
    assert.equal(clean.status, 0, clean.stderr || clean.stdout);
    assert.equal(JSON.parse(clean.stdout).matchingFiles, 0);

    const removed = join(root, 'docs', 'removed.md');
    writeFileSync(removed, 'unrelated historical note\n');
    assert.equal(exec('git', ['add', '.'], root).status, 0);
    rmSync(removed);
    const deletedTracked = exec(process.execPath, [script], root);
    assert.equal(deletedTracked.status, 0, deletedTracked.stderr || deletedTracked.stdout);
    assert.equal(JSON.parse(deletedTracked.stdout).matchingFiles, 0);

    const violation = join(root, 'src', 'unwanted-tool.ts');
    writeFileSync(violation, "export const rejected = '"+retiredToken+"';\n");
    assert.equal(exec('git', ['add', '.'], root).status, 0);
    const badContent = exec(process.execPath, [script], root);
    assert.equal(badContent.status, 0, badContent.stdout);
    assert.equal(JSON.parse(badContent.stdout).matchingFiles, 1);

    rmSync(violation);
    writeFileSync(join(root, 'docs', 'obsolete-'+retiredToken+'.md'), '# Archived protocol\n');
    assert.equal(exec('git', ['add', '-A'], root).status, 0);
    const badPath = exec(process.execPath, [script], root);
    assert.equal(badPath.status, 0, badPath.stdout);
    assert.equal(JSON.parse(badPath.stdout).advisoryFiles, 1);
    assert.equal(JSON.parse(badPath.stdout).blockingFiles, 0);
    assert.equal(JSON.parse(badPath.stdout).matches.some((x) => x.fileNameMatch), true);

    // A third-party local indexing CLI must not be misclassified as an
    // obsolete model-invoked transport. Only its exact brand is exempt.
    rmSync(join(root, 'docs', 'obsolete-'+retiredToken+'.md'));
    writeFileSync(join(root, 'src', 'native-code-index.ts'),
      "export const executable = 'codebase-memory-" + retiredToken + "';\n");
    assert.equal(exec('git', ['add', '-A'], root).status, 0);
    const nativeCliAllowed = exec(process.execPath, [script], root);
    assert.equal(nativeCliAllowed.status, 0, nativeCliAllowed.stdout);
    assert.equal(JSON.parse(nativeCliAllowed.stdout).matchingFiles, 0);

    mkdirSync(join(root, 'benchmarks', 'cbm-savings'), { recursive: true });
    const candidatePatch = join(root, 'benchmarks', 'cbm-savings', 'apply-native-staged-semantic-repair-experiment.py');
    const exactNativeSearchSource = 'NATIVE_SEARCH_RELATIVE = "src/' + retiredToken + '/' + retiredToken + '.c"';
    writeFileSync(candidatePatch, exactNativeSearchSource + '\n');
    assert.equal(exec('git', ['add', '-A'], root).status, 0);
    assert.equal(exec(process.execPath, [script], root).status, 0);
    writeFileSync(candidatePatch, exactNativeSearchSource + '\n# ' + retiredToken + ' server\n');
    assert.equal(exec(process.execPath, [script], root).status, 0);
    rmSync(candidatePatch);
    assert.equal(exec('git', ['add', '-A'], root).status, 0);
    const cbmEvaluation = join(root, 'benchmarks', 'cbm-savings', 'typescript-d1-d5.json');
    const nativeHermesDelivery = '  "delivery": "Hermes -> Bifröst native Responses via the pinned Gateway; original Codebase Memory tools, skill and hook through native Hermes stdio '
      + String.fromCharCode(77, 67, 80) + '; local pre-indexed project"\n';
    writeFileSync(cbmEvaluation, nativeHermesDelivery);
    assert.equal(exec('git', ['add', '-A'], root).status, 0);
    const approvedNativeCbmReference = exec(process.execPath, [script], root);
    assert.equal(approvedNativeCbmReference.status, 0, approvedNativeCbmReference.stdout);
    writeFileSync(cbmEvaluation, 'delivery: model-invoked ' + retiredToken + '\n');
    const modelInvokedCbmToolsRejected = exec(process.execPath, [script], root);
    assert.equal(modelInvokedCbmToolsRejected.status, 0, modelInvokedCbmToolsRejected.stdout);

    writeFileSync(cbmEvaluation, nativeHermesDelivery);
    const releaseAssetPath = join(root, 'src', 'cbm-runtime.nix');
    writeFileSync(releaseAssetPath,
      "asset = 'https://github.com/DeusData/codebase-memory-mcp/releases/download/v0.13.0/codebase-memory-mcp-linux-amd64-portable.tar.gz';\n");
    assert.equal(exec('git', ['add', '-A'], root).status, 0);
    const pinnedNativeReleaseAsset = exec(process.execPath, [script], root);
    assert.equal(pinnedNativeReleaseAsset.status, 0, pinnedNativeReleaseAsset.stdout);
    assert.equal(JSON.parse(pinnedNativeReleaseAsset.stdout).matchingFiles, 0);

    const nativeRelease = 'https://github.com/DeusData/codebase-memory-' + retiredToken
      + '/releases/download/v0.13.0/codebase-memory-' + retiredToken + '-linux-amd64-portable.tar.gz';
    for (const invalidRelease of [
      nativeRelease.replace('github.com/DeusData/', 'example.invalid/DeusData/'),
      nativeRelease.replace('/v0.13.0/', '/v0.13.1/'),
      nativeRelease + '.unexpected',
    ]) {
      writeFileSync(releaseAssetPath, "asset = '" + invalidRelease + "';\n");
      const invalid = exec(process.execPath, [script], root);
      assert.equal(invalid.status, 0, invalid.stdout);
      assert.equal(JSON.parse(invalid.stdout).matches.some((entry) => entry.path === 'src/cbm-runtime.nix'), true);
    }
    writeFileSync(releaseAssetPath, "asset = '" + nativeRelease + "';\n");

    writeFileSync(join(root, 'src', 'unapproved-cbm-artifact.nix'),
      "asset = 'codebase-memory-" + retiredToken + "-linux-amd64-plugin.tar.gz';\n");
    assert.equal(exec('git', ['add', '.'], root).status, 0);
    const unapprovedNativeArtifact = exec(process.execPath, [script], root);
    assert.equal(unapprovedNativeArtifact.status, 0, unapprovedNativeArtifact.stdout);
    rmSync(join(root, 'src', 'unapproved-cbm-artifact.nix'));
    assert.equal(exec('git', ['add', '-A'], root).status, 0);

    writeFileSync(join(root, 'src', 'retired-provider.ts'),
      "export const obsoleteToolProtocol = '" + retiredToken + "';\n");
    assert.equal(exec('git', ['add', '.'], root).status, 0);
    const stillRejected = exec(process.execPath, [script], root);
    assert.equal(stillRejected.status, 0, stillRejected.stdout);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Legacy protocol inventory scans opaque dependency metadata without blocking installs', () => {
  const root = mkdtempSync(join(tmpdir(), 'ace-gateway-sri-'));
  try {
    assert.equal(exec('git', ['init', '--quiet'], root).status, 0);
    mkdirSync(join(root, 'typespec'));
    mkdirSync(join(root, 'src'));
    // 64 bytes with the retired token in canonical base64, not a package name.
    const encoded = retiredToken + 'A'.repeat(83) + '==';
    assert.equal(Buffer.from(encoded, 'base64').length, 64);
    const lock = (integrity, name = 'safe-package') => JSON.stringify({
      name, packages: { 'node_modules/safe-package': { integrity } },
    }, null, 2);
    const sri = 'sha512-' + encoded;
    for (const path of ['package-lock.json', 'typespec/package-lock.json']) {
      writeFileSync(join(root, path), lock(sri));
    }
    assert.equal(exec('git', ['add', '.'], root).status, 0);
    assert.equal(exec(process.execPath, [script], root).status, 0);
    const yaml = (integrity, name = 'safe-package') =>
      "lockfileVersion: '9.0'\npackages:\n  " + name + "@1.0.0:\n    resolution: {integrity: " + integrity + "}\n";
    writeFileSync(join(root, 'pnpm-lock.yaml'), yaml(sri));
    assert.equal(exec('git', ['add', '.'], root).status, 0);
    assert.equal(exec(process.execPath, [script], root).status, 0);
    for (const [path, body] of [
      ['pnpm-lock.yaml', yaml(sri, retiredToken)],
      ['pnpm-lock.yaml', yaml('sha512-' + retiredToken)],
      ['pnpm-lock.yaml', yaml(sri).replace('}', ', tarball: https://example.invalid/' + retiredToken + '}')],
      ['src/other.yaml', yaml(sri)],
      ['typespec/package-lock.json', lock(sri, retiredToken)],
      ['typespec/package-lock.json', lock('sha512-' + retiredToken)],
      ['src/other.json', lock(sri)],
    ]) {
      writeFileSync(join(root, path), body);
      assert.equal(exec('git', ['add', '.'], root).status, 0);
      const result = exec(process.execPath, [script], root);
      assert.equal(result.status, 0, result.stdout);
      assert.equal(JSON.parse(result.stdout).matches.some((entry) => entry.path === path), true);
      if (path.startsWith('src/')) rmSync(join(root, path));
      else writeFileSync(join(root, path), path === 'pnpm-lock.yaml' ? yaml(sri) : lock(sri));
      assert.equal(exec('git', ['add', '-A'], root).status, 0);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test('Dependency names do not block Gateway-only architecture', () => {
  const root = mkdtempSync(join(tmpdir(), 'ace-legacy-inventory-'));
  try {
    assert.equal(exec('git', ['init', '--quiet'], root).status, 0);
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, 'uv.lock'), '[[package]]\\nname = "' + retiredToken + '"\\nversion = "2.3.0"\\n');
    writeFileSync(join(root, 'pyproject.toml'), 'dependencies = ["fast' + retiredToken + '"]\\n');
    writeFileSync(join(root, 'src', 'tool.ts'), 'export const tool = "' + retiredToken + '";\\n');
    assert.equal(exec('git', ['add', '-A'], root).status, 0);
    const inventory = exec(process.execPath, [script], root);
    assert.equal(inventory.status, 0, inventory.stderr || inventory.stdout);
    const report = JSON.parse(inventory.stdout);
    assert.equal(report.enforcement, 'report-only');
    assert.equal(report.matchingFiles, 3);
    assert.equal(report.blockingFiles, 3); // legacy report field, not CI enforcement
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('Gateway-only audit skips tracked submodule directories', () => {
  const root = mkdtempSync(join(tmpdir(), 'ace-gateway-submodule-'));
  try {
    assert.equal(exec('git', ['init', '--quiet'], root).status, 0);
    mkdirSync(join(root, 'infra', 'upstream', 'bifrost'), { recursive: true });
    writeFileSync(join(root, 'infra', 'upstream', 'bifrost', 'README.md'), 'pinned upstream content\n');
    assert.equal(exec('git', ['update-index', '--add', '--cacheinfo',
      '160000,' + 'a'.repeat(40) + ',infra/upstream/bifrost'], root).status, 0);
    const result = exec(process.execPath, [script], root);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.equal(JSON.parse(result.stdout).matchingFiles, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('policy audits inspect tracked symlink targets without reading external files', () => {
  const root = mkdtempSync(join(tmpdir(), 'ace-gateway-audit-symlink-'));
  const outsideRoot = mkdtempSync(join(tmpdir(), `ace-audit-target-${retiredToken}-${retiredGatewayToken}-`));
  try {
    assert.equal(exec('git', ['init', '--quiet'], root).status, 0);
    mkdirSync(join(root, 'src'));
    const externalFile = join(outsideRoot, 'payload.txt');
    writeFileSync(externalFile, 'safe external content\n');
    const link = join(root, 'src', 'external.txt');
    symlinkSync(externalFile, link);
    assert.equal(exec('git', ['add', '.'], root).status, 0);

    const bifrostAudit = resolve('scripts/bifrost-single-gateway-audit.mjs');
    const gatewayAudit = exec(process.execPath, [script], root);
    assert.equal(gatewayAudit.status, 0, gatewayAudit.stdout);
    assert.equal(JSON.parse(gatewayAudit.stdout).matches.some((item) => item.path === 'src/external.txt'), true);

    const bifrost = exec(process.execPath, [bifrostAudit], root);
    assert.equal(bifrost.status, 1, bifrost.stdout);
    assert.equal(JSON.parse(bifrost.stdout).violations.some((item) => item.path === 'src/external.txt'), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outsideRoot, { recursive: true, force: true });
  }
});

test('prose findings are advisory even in mixed changes; executable and authority inputs still block', () => {
  const root = mkdtempSync(join(tmpdir(), 'ace-doc-advisory-'));
  const scripts = [script, resolve('scripts/bifrost-single-gateway-audit.mjs'),
    resolve('scripts/reviewable-pr-policy-audit.mjs')];
  const body = [retiredToken, retiredGatewayToken, ['dr', 'aft'].join('')].join(' ') + '\n';
  try {
    assert.equal(exec('git', ['init', '--quiet'], root).status, 0);
    for (const dir of ['docs/operations', 'src', '.agents']) mkdirSync(join(root, dir), {recursive: true});
    writeFileSync(join(root, '.agents/matt-pocock-skills-v1.3.2-manifest.json'), '{"schemaVersion":1,"files":[]}');
    writeFileSync(join(root, 'docs/operations/note.md'), body);
    writeFileSync(join(root, 'README.md'), body);
    assert.equal(exec('git', ['add', '.'], root).status, 0);
    for (const audit of scripts) {
      const result = exec(process.execPath, [audit], root);
      assert.equal(result.status, 0, result.stderr || result.stdout);
      const report = JSON.parse(result.stdout);
      assert.ok((report.matches ?? report.violations).some((entry) => entry.advisory === true));
    }
    for (const path of ['src/legacy.txt', 'docs/operations/AGENTS.md', 'docs/operations/run.md']) {
      const file = join(root, path);
      writeFileSync(file, body);
      if (path.endsWith('run.md')) chmodSync(file, 0o755);
      assert.equal(exec('git', ['add', '.'], root).status, 0);
      for (const audit of scripts) {
        const result = exec(process.execPath, [audit], root);
        assert.equal(result.status, audit === script ? 0 : 1, result.stderr || result.stdout);
        assert.ok((JSON.parse(result.stdout).matches ?? JSON.parse(result.stdout).violations)
          .some((entry) => entry.path === path && entry.advisory === false));
      }
      rmSync(file);
      assert.equal(exec('git', ['add', '-A'], root).status, 0);
    }
    // A symlink with a prose extension is not a prose exception.
    symlinkSync(retiredToken + '-' + retiredGatewayToken + '-' + ['dr','aft'].join(''), join(root, 'docs/operations/link.md'));
    assert.equal(exec('git', ['add', '.'], root).status, 0);
    for (const audit of scripts) assert.equal(exec(process.execPath, [audit], root).status, audit === script ? 0 : 1);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('documentation-only PRs do not inherit unrelated implementation audit failures', () => {
  const root = mkdtempSync(join(tmpdir(), 'ace-doc-scope-'));
  const scripts = [script, resolve('scripts/bifrost-single-gateway-audit.mjs'),
    resolve('scripts/reviewable-pr-policy-audit.mjs')];
  const body = [retiredToken, retiredGatewayToken, ['dr', 'aft'].join('')].join(' ') + '\n';
  const git = (...args) => {
    const result = exec('git', args, root);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const commit = (message) => { git('add', '-A'); git('commit', '-qm', message); return git('rev-parse', 'HEAD'); };
  try {
    git('init', '--quiet'); git('config', 'user.name', 'Test'); git('config', 'user.email', 'test@example.invalid');
    for (const dir of ['src', 'docs/operations', '.agents']) mkdirSync(join(root, dir), {recursive: true});
    writeFileSync(join(root, '.agents/matt-pocock-skills-v1.3.2-manifest.json'), '{"schemaVersion":1,"files":[]}');
    writeFileSync(join(root, 'src/legacy.txt'), body);
    const base = commit('unrelated preexisting source finding');
    writeFileSync(join(root, 'docs/operations/note.md'), body);
    const docs = commit('prose only');
    const verify = (head, expected) => {
      for (const audit of scripts) {
        const run = spawnSync(process.execPath, [audit], {cwd: root, encoding: 'utf8',
          env: {...process.env, ACE_AUDIT_PR_BASE_SHA: base, ACE_AUDIT_PR_HEAD_SHA: head}});
        assert.equal(run.status, audit === script && expected === 1 ? 0 : expected, run.stderr || run.stdout);
      }
    };
    verify(docs, 0);
    writeFileSync(join(root, 'src/new.txt'), body);
    const mixed = commit('mixed source change');
    verify(mixed, 1);
    git('reset', '--hard', docs);
    // A mode change or rename out of a source tree is not documentation-only.
    chmodSync(join(root, 'docs/operations/note.md'), 0o755);
    verify(commit('executable mode'), 1);
    git('reset', '--hard', docs);
    git('mv', 'src/legacy.txt', 'docs/operations/moved.md');
    // Keep an independent runtime finding so a full audit is observable.
    writeFileSync(join(root, 'src/another.txt'), body);
    verify(commit('rename from source'), 1);
  } finally { rmSync(root, {recursive: true, force: true}); }
});

test('PR audit scope remains bound to its head when the merge base advances after the event', () => {
  const root = mkdtempSync(join(tmpdir(), 'ace-doc-merge-base-'));
  const scripts = [script, resolve('scripts/bifrost-single-gateway-audit.mjs'),
    resolve('scripts/reviewable-pr-policy-audit.mjs')];
  const git = (...args) => {
    const result = exec('git', args, root);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const commit = (message) => { git('add', '-A'); git('commit', '-qm', message); return git('rev-parse', 'HEAD'); };
  try {
    git('init', '--quiet'); git('config', 'user.name', 'Test'); git('config', 'user.email', 'test@example.invalid');
    mkdirSync(join(root, 'docs/operations'), {recursive: true});
    mkdirSync(join(root, 'src'), {recursive: true});
    mkdirSync(join(root, '.agents'), {recursive: true});
    writeFileSync(join(root, '.agents/matt-pocock-skills-v1.3.2-manifest.json'), '{"schemaVersion":1,"files":[]}');
    writeFileSync(join(root, 'docs/operations/note.md'), 'initial prose\n');
    const eventBase = commit('initial base');
    git('branch', '-M', 'main');

    git('switch', '-c', 'pr-docs');
    writeFileSync(join(root, 'docs/operations/note.md'), 'updated prose\n');
    const prHead = commit('docs-only pull request');

    git('switch', 'main');
    writeFileSync(join(root, 'src/main-change.ts'), 'export const mainChange = true;\n');
    const advancedBase = commit('base advances while PR is open');
    git('merge', '--no-ff', '--no-edit', 'pr-docs');
    assert.deepEqual(git('show', '-s', '--format=%P', 'HEAD').split(' '), [advancedBase, prHead]);

    const auditEnv = { ACE_AUDIT_PR_BASE_SHA: eventBase, ACE_AUDIT_PR_HEAD_SHA: prHead };
    for (const audit of scripts) {
      const result = exec(process.execPath, [audit], root, auditEnv);
      assert.equal(result.status, 0, result.stderr || result.stdout);
      const report = JSON.parse(result.stdout);
      assert.equal(report.scanned ?? report.checkedFiles, 1, JSON.stringify(report));
    }
    const wrongHead = exec(process.execPath, [script], root, {
      ...auditEnv,
      ACE_AUDIT_PR_HEAD_SHA: advancedBase,
    });
    assert.equal(wrongHead.status, 1);
    assert.match(wrongHead.stderr, /Audit checkout does not match PR head/u);

    // A merge with the expected second parent alone is insufficient:
    // an unrelated first parent can absorb arbitrary source differences.
    const tree = git('rev-parse', 'HEAD^{tree}');
    // Direct-head checkout against an advanced event base must still
    // isolate only the PR's documentation change.
    git('checkout', '--detach', prHead);
    for (const audit of scripts) {
      const result = exec(process.execPath, [audit], root, {
        ...auditEnv, ACE_AUDIT_PR_BASE_SHA: advancedBase,
      });
      assert.equal(result.status, 0, result.stderr || result.stdout);
      const report = JSON.parse(result.stdout);
      assert.equal(report.scanned ?? report.checkedFiles, 1, JSON.stringify(report));
    }
    const unrelated = git('commit-tree', tree, '-m', 'unrelated root');
    for (const audit of scripts) {
      const result = exec(process.execPath, [audit], root, {
        ...auditEnv, ACE_AUDIT_PR_BASE_SHA: unrelated,
      });
      assert.equal(result.status, 1, result.stdout);
      assert.match(result.stderr, /Audit direct head has no verified common ancestor/u);
    }
    const forgedMerge = git('commit-tree', tree, '-p', unrelated, '-p', prHead, '-m', 'unbound merge');
    git('checkout', '--detach', forgedMerge);
    for (const audit of scripts) {
      const result = exec(process.execPath, [audit], root, auditEnv);
      assert.equal(result.status, 1, result.stdout);
      assert.match(result.stderr, /Audit merge base is not a verified descendant/u);
    }
  } finally { rmSync(root, {recursive: true, force: true}); }
});


test('native CBM selectors remain inventory-visible with either legacy or advisory enforcement', () => {
  const root = mkdtempSync(join(tmpdir(), 'ace-native-cbm-stdio-audit-'));
  const git = (...args) => {
    const result = exec('git', args, root);
    assert.equal(result.status, 0, result.stderr);
  };
  const proxy = join(root, 'scripts', 'harbor_kubernetes_exec_proxy.py');
  const regression = join(root, 'test', 'harbor_kubernetes_exec_proxy_test.py');
  try {
    git('init', '--quiet');
    mkdirSync(join(root, 'scripts'));
    mkdirSync(join(root, 'test'));
    const selectors = [
      'if mode not in {"' + retiredToken + '", "hook", "cli", "snapshot"}:',
      'if mode == "' + retiredToken + '":',
      'if mode == "' + retiredToken + '" and input_done.is_set():',
      'parser.add_argument("mode", choices=("' + retiredToken + '", "hook", "cli", "snapshot"))',
    ];
    const checks = [
      'def test_native_' + retiredToken + '_runs_the_original_binary_in_the_workspace_with_only_cbm_environment(self):',
      'command = remote_command("' + retiredToken + '", self.environment)',
      'remote_command("' + retiredToken + '", {**self.environment, **mutation})',
    ];
    writeFileSync(proxy, selectors.join('\n') + '\n');
    writeFileSync(regression, checks.join('\n') + '\n');
    git('add', '.');
    const exact = exec(process.execPath, [script], root);
    assert.equal(exact.status, 0, exact.stdout);
    for (const [file, original] of [[proxy, selectors], [regression, checks]]) {
      writeFileSync(file, [...original, 'mode = "extra_' + retiredToken + '_server"'].join('\n') + '\n');
      const unexpected = exec(process.execPath, [script], root);
      assert.equal(unexpected.status, JSON.parse(unexpected.stdout).enforcement === 'report-only' ? 0 : 1, unexpected.stdout);
      assert.ok(JSON.parse(unexpected.stdout).matches.some((x) => x.path ===
        (file === proxy ? 'scripts/harbor_kubernetes_exec_proxy.py' : 'test/harbor_kubernetes_exec_proxy_test.py')));
      writeFileSync(file, original.join('\n') + '\n');
    }
    writeFileSync(proxy, selectors.map((line) => line.replace('if mode == "' + retiredToken + '":',
      'if mode == "' + retiredToken + '": # unreviewed alternate')).join('\n') + '\n');
    const comment = exec(process.execPath, [script], root);
    assert.equal(comment.status, JSON.parse(comment.stdout).enforcement === 'report-only' ? 0 : 1);
    assert.ok(JSON.parse(comment.stdout).matches.some((x) => x.path === 'scripts/harbor_kubernetes_exec_proxy.py'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
