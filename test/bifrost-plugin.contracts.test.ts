import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const auditedBifrostGoModSum = 'github.com/go-openapi/runtime/server-middleware v0.30.0/go.mod h1:OYNT/TxNvB/VK5oe4htM2jDTwlEXuejVJmu0DVZfAMs=';

async function runPinnedBuildPreflightWithGoSum(goSumLine: string) {
  const tempRoot = await mkdtemp(join(tmpdir(), 'ace-bifrost-build-preflight-'));
  try {
    const bifrostRoot = join(tempRoot, 'bifrost');
    const fakeBin = join(tempRoot, 'bin');
    const npmCalls = join(tempRoot, 'npm-calls.txt');

    const buildScript = (await readFile('scripts/build-bifrost-subscriber-server.sh', 'utf8')).replace(/\r\n/gu, '\n');
    await writeFile(join(tempRoot, 'build.sh'), buildScript);
    const goSumPath = join(bifrostRoot, 'transports', 'go.sum');
    const uiPath = join(bifrostRoot, 'ui');
    await mkdir(join(bifrostRoot, 'transports'), { recursive: true });
    await mkdir(uiPath, { recursive: true });
    await writeFile(goSumPath, goSumLine);

    execFileSync('git', ['init', '--quiet', bifrostRoot]);
    execFileSync('git', ['-C', bifrostRoot, 'config', 'user.email', 'ace-build-fixture@example.invalid']);
    execFileSync('git', ['-C', bifrostRoot, 'config', 'user.name', 'ACE Build Fixture']);
    execFileSync('git', ['-C', bifrostRoot, 'add', 'transports/go.sum']);
    execFileSync('git', ['-C', bifrostRoot, 'commit', '--quiet', '-m', 'pinned build fixture']);
    const commit = execFileSync('git', ['-C', bifrostRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();

    await mkdir(fakeBin, { recursive: true });
    const fakeGo = join(fakeBin, 'go');
    const fakeNpm = join(fakeBin, 'npm');
    await writeFile(fakeGo, '#!/bin/sh\nprintf "go version go1.27.4 linux/amd64\\n"\n', { mode: 0o755 });
    await writeFile(fakeNpm, '#!/bin/sh\nprintf "%s\\n" "$*" >> "$NPM_CALL_MARKER"\nexit 77\n', { mode: 0o755 });

    const buildEnv = {
      ...process.env,
      BIFROST_SOURCE_ROOT: bifrostRoot,
      BIFROST_COMMIT: commit,
      GO_BIN: fakeGo,
      OUTPUT: join(tempRoot, 'output', 'bifrost-subscriber-server'),
      NPM_CALL_MARKER: npmCalls,
      PATH: `${fakeBin}:${process.env.PATH ?? ''}`,
    };
    const result = spawnSync('bash', [join(tempRoot, 'build.sh')], {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: buildEnv,
    });
    const calls = await readFile(npmCalls, 'utf8').catch(() => '');
    return { result, calls };
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
}

test('pinned Bifrost build accepts the exact audited checksum from a CRLF checkout', async () => {
  const { result, calls } = await runPinnedBuildPreflightWithGoSum(`${auditedBifrostGoModSum}\r\n`);
  assert.equal(result.status, 77, result.stderr);
  assert.equal(calls, 'ci --no-audit --no-fund\n');
});

test('pinned Bifrost build still rejects a different checksum in a CRLF checkout', async () => {
  const { result, calls } = await runPinnedBuildPreflightWithGoSum('github.com/go-openapi/runtime/server-middleware v0.30.0/go.mod h1:different-checksum=\r\n');
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stderr, /missing its audited go\.mod checksum/u);
  assert.equal(calls, '');
});

test('pinned Bifröst ACE plugin requires per-attempt native Responses authorization', async () => {
  const script = await readFile('scripts/build-bifrost-ace-plugin.sh', 'utf8');
  const plugin = await readFile('integrations/bifrost/ace-connector/plugin/main.go', 'utf8');
  const workflow = await readFile('.github/workflows/ace-contracts.yml', 'utf8');
  assert.match(script, /BIFROST_COMMIT:=039f8964b3b8312170fbeb01d6fcbf7a556cdccd/u);
  assert.match(script, /OUTPUT:=\$temp_root\/ace-bifrost-context\.so/u);
  assert.match(script, /mktemp -d "\$temp_root\/ace-bifrost-plugin\./u);
  assert.match(script, /status --porcelain --untracked-files=all/u);
  assert.match(script, /Bifrost source checkout must be clean/u);
  assert.match(script, /go 1\.27\.4/u);
  assert.match(script, /rev-parse HEAD/u);
  assert.match(script, /plugin\/\*\.go/u);
  assert.match(workflow, /BIFROST_SOURCE_ROOT:\s+\$\{\{\s*runner\.temp\s*\}\}\/bifrost-src/u);
  assert.match(workflow, /git -C "\$source_root" fetch --no-tags --depth=1 origin "\$BIFROST_COMMIT"/u);
  // A build-script change selects both language lanes; an unrelated edit to
  // the verification recipe must not force a full Go plugin compile.
  assert.match(workflow, /scripts\/build-bifrost-ace-plugin\.sh\)\s*node=true; go=true\s*;;/u);
  assert.match(workflow, /\.github\/workflows\/ace-contracts\.yml\)[\s\S]*?node=true; local_environment=true; cbm_policy=true\s*;;/u);
  assert.match(workflow, /integrations\/bifrost\/ace-connector\/\*\)\s*go=true\s*;;/u);
  assert.match(script, /test -tags=bifrost_plugin -count=1/u);
  assert.match(script, /-buildmode=plugin/u);
  assert.match(script, /-X main\.aceSourceCommit=\$ace_commit/u);
  assert.match(script, /-X main\.aceBifrostCommit=\$actual/u);
  assert.match(plugin, /ACE Bifröst source commit provenance is unavailable/u);
  assert.match(plugin, /aceSourceCommit \+ ":" \+ aceBifrostCommit/u);
  assert.doesNotMatch(plugin, /pinnedBifrostCommit/u);
  assert.match(plugin, /ACE plugin source commit provenance is unavailable/u);
  assert.match(plugin, /ace-bifrost-plugin:" \+ aceSourceCommit/u);
  assert.match(plugin, /func HTTPTransportPreHook\(/u);
  assert.match(plugin, /case chatGPTResponsesIngress:/u);
  assert.doesNotMatch(plugin, /case "\/v1\/responses"/u);
  assert.match(plugin, /chatGPTResponsesIngress = "\/chatgpt_passthrough\/backend-api\/codex\/responses"/u);
  assert.match(plugin, /chatGPTModelsIngress/u);
  assert.match(plugin, /func prepareNativeResponses\(/u);
  assert.match(plugin, /ProjectNativeResponses/u);
  assert.match(plugin, /AuthorizeNativeResponsesAttempt/u);
  assert.match(plugin, /ctx\.SetPhysicalSendGuard\(guard\)/u);
  assert.match(plugin, /AuthorizationDeadline:\s+time\.UnixMilli/u);
  assert.match(plugin, /PreparedBodySHA256: binding\.preparedBodySHA256/u);
  assert.doesNotMatch(plugin, /PreparedBodySemanticSHA256|req\.Body\s*=/u);
  assert.match(plugin, /Provider: string\(attempt\.Provider\), Model: attempt\.Model/u);
  assert.match(plugin, /ExpectedProvider: binding\.provider, ExpectedModel: binding\.model/u);
  assert.match(plugin, /Do not decide a route-changing fallback from normalized request fields here/u);
  assert.match(plugin, /ctx\.TrustedValue\(projectionBindingKey\{\}\)/u);
  assert.match(plugin, /Bifröst native Responses route is unsupported by the ACE context extension/u);
  assert.match(plugin, /func PreLLMHook\(/u);
  assert.match(plugin, /req\.PassthroughRequest/u);
  assert.match(plugin, /p\.UpstreamURL != chatGPTProviderOrigin/u);
  assert.match(plugin, /requestBoundIdentityForProvider/u);
  assert.match(plugin, /req\.Path != chatGPTResponsesIngress/u);
  assert.doesNotMatch(plugin, /OAuthKeyConfig|NewOAuth|refreshToken/u);
  assert.match(plugin, /LLMPluginShortCircuit/u);
  assert.match(plugin, /AllowFallbacks:\s*&allowFallbacks/u);
  assert.match(plugin, /ACE physical-send authorization guard is unavailable/u);

  assert.doesNotMatch(plugin, /projectionClient\.Project\(/u);
  assert.doesNotMatch(plugin, /context\.Background\(\)/u);
  assert.doesNotMatch(plugin, /ACE_CONTEXT_STRICT/u);
});

test('local Bifröst host keeps dynamic loading enabled for the ACE Go plugin', async () => {
  const script = await readFile('scripts/build-bifrost-subscriber-server.sh', 'utf8');
  assert.match(script, /CGO_ENABLED=1/u);
  assert.doesNotMatch(script, /-extldflags ['"]?-static/u);
  assert.match(script, /common_build_flags=\(-a -trimpath\)/u);
  assert.match(script, /local_server_ldflags=.*-linkmode=external/u);
  assert.match(script, /--dynamic-linker=\/lib\/ld-musl-x86_64\.so\.1/u);
  assert.match(script, /local_server_build_flags=\(-ldflags "\$local_server_ldflags" "\$\{common_build_flags\[@\]\}"\)/u);
  assert.match(script, /build -mod=readonly "\$\{common_build_flags\[@\]\}" -tags "\$build_tags" \\\n\s+-buildmode=plugin/u);
});

test('native plugin retains truthful request-bound identity helpers', async () => {
  const plugin = await readFile('integrations/bifrost/ace-connector/plugin/main.go', 'utf8');
  assert.match(plugin, /crypto\/rand/u);
  assert.match(plugin, /newPhysicalRequestID/u);
  assert.match(plugin, /sessionCorrelationFromRequest/u);
  assert.match(plugin, /schemas\.HarnessSessionHeaders/u);
  assert.match(plugin, /schemas\.NormalizeSessionID/u);
  assert.match(plugin, /schemas\.ParseModelString\(rawModel, expectedProvider\)/u);
  assert.match(plugin, /durableActiveTranscriptDigest/u);
  assert.match(plugin, /"hostTranscriptAttested"\s*:\s*false/u);
  assert.match(plugin, /"hostCompactionEpoch"\s*:\s*"unknown"/u);
  assert.match(plugin, /bifrost-visible-request-only/u);
});

test('native Bifröst metadata never claims authenticated multi-tenant workspace or known provider history', async () => {
  const source = await readFile('integrations/bifrost/ace-connector/plugin/main.go', 'utf8');
  assert.match(source, /ACE_BIFROST_TENANCY_MODE/u);
  assert.match(source, /singleWorkspaceAllowed/u);
  assert.match(source, /"providerManagedHistoryCapability"\s*:\s*"unknown"/u);
});


test('single-gateway audit skips tracked submodule directory entries', async () => {
  const tempRoot = await mkdtemp(join(tmpdir(), 'ace-bifrost-audit-submodule-'));
  try {
    await mkdir(join(tempRoot, 'infra', 'upstream', 'bifrost'), { recursive: true });
    await writeFile(join(tempRoot, 'infra', 'upstream', 'bifrost', 'README.md'), 'pinned upstream content\n');
    execFileSync('git', ['init', '--quiet'], { cwd: tempRoot });
    execFileSync('git', ['update-index', '--add', '--cacheinfo',
      '160000,' + 'a'.repeat(40) + ',infra/upstream/bifrost'], { cwd: tempRoot });
    const audit = join(process.cwd(), 'scripts', 'bifrost-single-gateway-audit.mjs');
    const result = spawnSync(process.execPath, [audit], { cwd: tempRoot, encoding: 'utf8' });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.equal(JSON.parse(result.stdout).violations.length, 0);
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});


test('local Bifröst image build uses a musl compiler with dynamic plugin loading', async () => {
  const nixSource = await readFile('nix/local-environment.nix', 'utf8');
  const bifrostBuildShell = await readFile('nix/bifrost-build.nix', 'utf8');
  const flakeSource = await readFile('flake.nix', 'utf8');
  const buildScript = await readFile('scripts/build-bifrost-subscriber-server.sh', 'utf8');
  const localImageBuild = await readFile('scripts/build-local-images.sh', 'utf8');
  const bifrostDockerfile = await readFile('infra/k8s/ace-local/Dockerfile.bifrost', 'utf8');
  assert.ok(nixSource.includes('export ACE_BIFROST_CGO_CC='));
  assert.ok(bifrostBuildShell.includes('goPkgs.go_1_27'));
  assert.ok(bifrostBuildShell.includes('pkgs.pkgsMusl.stdenv.cc'));
  assert.ok(flakeSource.includes('bifrost-build = localEnvironment.bifrostBuild.devShell'));
  assert.ok(buildScript.includes('BIFROST_CGO_CC'));
  assert.ok(buildScript.includes('ACE_BIFROST_CGO_CC'), 'the pinned Nix shell compiler must be consumed by the Bifröst image build');
  assert.ok(buildScript.includes('BIFROST_CGO_CC must target a musl C compiler'));
  assert.ok(buildScript.includes('CGO_ENABLED=1'));
  assert.doesNotMatch(buildScript, /-extldflags ['"]?-static/u);
  assert.ok(localImageBuild.includes('BIFROST_CGO_CC="${ACE_BIFROST_CGO_CC:?'));
  assert.ok(bifrostDockerfile.includes('apk add --no-cache ca-certificates musl=1.2.5-r24 musl-dev=1.2.5-r24 libgcc zlib'));
  assert.doesNotMatch(bifrostDockerfile, /libc_runtime/u);
  assert.match(bifrostDockerfile, /&& adduser -D -s \/bin\/sh appuser \\\n  && mkdir -p \/app\/data\/logs/u);
});

test('pinned Bifrost source initializer uses supported Git submodule update flags', async () => {
  const script = await readFile('scripts/ensure-local-bifrost-source.sh', 'utf8');
  assert.match(script, /submodule update --init --depth 1 --filter=blob:none/u);
  assert.doesNotMatch(script, /--no-checkout/u);
});
