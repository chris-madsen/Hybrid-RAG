import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path) => readFileSync(join(repositoryRoot, path), 'utf8');

test('r5 current-main CBM pins are the sole active queue and preserve retained r2/r3/r4', () => {
  const prior = 'infra/k8s/harbor-sandbox/runs/cbm-medium-v28-20261210-r2';
  const direct = 'infra/k8s/harbor-sandbox/runs/cbm-medium-v28-20261211-r3-direct';
  const before = JSON.parse(read(prior + '/run-manifest.json'));
  const after = JSON.parse(read(direct + '/run-manifest.json'));
  assert.equal(before.toolSearchMode, 'eager-core-manifest');
  assert.equal(after.toolSearchMode, 'off');
  for (const key of ['runnerImage', 'taskImage', 'nativeCbmSourceCommit',
    'preregistrationSha256', 'taskSourceRevision', 'taskSourceTree']) {
    assert.equal(after[key], before[key], key);
  }
  assert.notEqual(after.outputClaim, before.outputClaim);
  assert.notEqual(after.taskNamespace, before.taskNamespace);
  const queue = read('infra/k8s/harbor-sandbox/runs/kustomization.yaml');
  assert.ok(!queue.includes(before.runId));
  assert.ok(!queue.includes(after.runId), 'retained r3 must not execute a second time');
  const latest = 'infra/k8s/harbor-sandbox/runs/cbm-medium-v30-20261211-r4-fresh';
  const r4 = JSON.parse(read(latest + '/run-manifest.json'));
  assert.ok(!queue.includes(r4.runId), 'retained r4 must not execute a second time');
  assert.equal(queue.match(/^  - /gmu)?.length, 1, 'never run old and fresh cohorts together');
  assert.equal(r4.toolSearchMode, 'off');
  assert.equal(r4.runnerSourceCommit, 'c3c6b8b905d7a0fea58691ddc7e7839ccae50dd6');
  assert.equal(r4.nativeCbmSourceCommit, 'c04e6bdb9b74ff684d86a5615c28043b2b333dc2');
  assert.equal(r4.nativeCbm.binary_sha256,
    'c1c82753af0a00591566187698ba6185d1fec6909c96214792dab82fe8677234');
  assert.equal(r4.runnerImage,
    'ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:3d827ef4bcbc04f7e34b589c6a4acdf758eb3efa7b272aabffbc9b581624d0d1');
  assert.equal(r4.taskImage,
    'ghcr.io/chris-madsen/hybrid-rag-cbm-trpc-task@sha256:0ce70dcb14f4891e7545465a37c67203d20ac023b7da4995af73e4d0d3d05071');
  for (const key of ['preregistrationSha256', 'taskSourceRevision', 'taskSourceTree']) {
    assert.equal(r4[key], before[key], key);
  }
  assert.notEqual(r4.outputClaim, before.outputClaim);
  assert.notEqual(r4.outputClaim, after.outputClaim);
  assert.notEqual(r4.taskNamespace, after.taskNamespace);
  const fresh = 'infra/k8s/harbor-sandbox/runs/cbm-medium-v34-20261211-r5-fresh';
  const r5 = JSON.parse(read(fresh + '/run-manifest.json'));
  const runner = JSON.parse(read(fresh + '/runner-inputs.json'));
  const taskImage = JSON.parse(read(fresh + '/task-image-inputs.json'));
  assert.ok(queue.includes('  - ' + r5.runId), 'only r5 is queued');
  assert.equal(r5.toolSearchMode, r4.toolSearchMode);
  assert.equal(r5.runnerSourceCommit, '5c799739a4d6b82c34bd00aef299da23edc9fca0');
  assert.equal(r5.runnerPublication, 'https://github.com/chris-madsen/Hybrid-RAG/actions/runs/48766535848');
  assert.equal(r5.nativeCbmSourceCommit, 'ffee2350ad529cfe72290977523fb7cbfa994c42');
  assert.equal(r5.nativeCbm.binary_sha256,
    '43b59a2c3d7f3277a809179ed72f58842963e4f1e6924404829fcf24c9d06498');
  for (const meta of [runner, taskImage]) {
    assert.equal(meta.aceSourceCommit, r5.runnerSourceCommit);
    assert.equal(meta.codebaseMemorySourceCommit, r5.nativeCbmSourceCommit);
    assert.equal(meta.nativeBinarySha256, r5.nativeCbm.binary_sha256);
  }
  assert.equal(r5.runnerImage, 'ghcr.io/chris-madsen/hybrid-rag-harbor-runner@' + runner.manifestDigest);
  assert.equal(r5.taskImage, taskImage.imageRepository + '@' + taskImage.manifestDigest);
  assert.notEqual(r5.runnerImage, r4.runnerImage);
  assert.notEqual(r5.taskImage, r4.taskImage);
  assert.notEqual(r5.outputClaim, r4.outputClaim);
  assert.notEqual(r5.taskNamespace, r4.taskNamespace);
  assert.equal(r5.parentTaskManifestSha256, r4.taskManifestSha256);
  for (const key of ['preregistrationSha256', 'taskSourceRevision', 'taskSourceTree', 'model', 'reasoningEffort', 'answerSource']) {
    assert.equal(r5[key], r4[key], key);
  }
  for (const name of ['questions.json', 'preregistration.json']) {
    assert.equal(read(fresh + '/' + name), read(latest + '/' + name), name);
  }
  const exactRebind = spawnSync('python3', ['-c', [
    'import hashlib,json,sys,tarfile',
    'a,b=sys.argv[1:]; old,new=(json.load(open(p+"/run-manifest.json")) for p in (a,b))',
    'ta,tb=(tarfile.open(p+"/task.tar") for p in (a,b))',
    'assert set(ta.getnames())==set(tb.getnames())',
    'rows=[json.load(open(p+"/order.json")) for p in (a,b)]',
    'assert len(rows[0])==len(rows[1])==30',
    'for x,y in zip(*rows):',
    ' assert {k:v for k,v in x.items() if k!="sha256"}=={k:v for k,v in y.items() if k!="sha256"}',
    ' p=x["path"]; ar=ta.extractfile(p).read(); br=tb.extractfile(p).read()',
    ' assert hashlib.sha256(ar).hexdigest()==x["sha256"] and hashlib.sha256(br).hexdigest()==y["sha256"]',
    ' cfg=json.loads(ar); e=cfg["environment"]["kwargs"]; e["namespace"]=new["taskNamespace"]; e["pod_labels"]["ace-harbor-run"]=new["taskNamespace"]',
    ' if x["arm"]=="ace_optional": cfg["agents"][0]["kwargs"]["cbm_native"]=new["nativeCbm"]',
    ' assert cfg==json.loads(br)',
    'for name in ta.getnames():',
    ' if not name.startswith("tasks/"): continue',
    ' x,y=(t.extractfile(name).read() for t in (ta,tb))',
    ' if name.endswith("/task.toml"): x=x.replace(old["taskImage"].encode(),new["taskImage"].encode())',
    ' assert x==y,name',
    'print("EXACT_REBIND_30")',
  ].join('\n'), join(repositoryRoot, latest), join(repositoryRoot, fresh)], { encoding: 'utf8' });
  assert.equal(exactRebind.status, 0, exactRebind.stderr);
  assert.match(exactRebind.stdout, /EXACT_REBIND_30/u);
  const r4Order = JSON.parse(read(latest + '/order.json'));
  assert.equal(r4Order.length, 30);
  const checked = spawnSync('python3', ['-c', [
    'import hashlib,json,sys,tarfile',
    'p=sys.argv[1];t=tarfile.open(p+"/task.tar")',
    'for row in json.load(open(p+"/order.json")):',
    ' raw=t.extractfile(row["path"]).read()',
    ' assert hashlib.sha256(raw).hexdigest()==row["sha256"]',
    ' assert json.loads(raw)["agents"][0]["kwargs"]["tool_search_mode"]=="off"',
    'print("DIRECT_30")',
  ].join('\n'), join(repositoryRoot, latest)], { encoding: 'utf8' });
  assert.equal(checked.status, 0, checked.stderr);
  assert.match(checked.stdout, /DIRECT_30/u);
  const order = JSON.parse(read(direct + '/order.json'));
  assert.equal(order.length, 30);
  const check = spawnSync('python3', ['-c', [
    'import hashlib,json,sys,tarfile',
    'p=sys.argv[1];t=tarfile.open(p+"/task.tar")',
    'for row in json.load(open(p+"/order.json")):',
    ' raw=t.extractfile(row["path"]).read()',
    ' assert hashlib.sha256(raw).hexdigest()==row["sha256"]',
    ' assert json.loads(raw)["agents"][0]["kwargs"]["tool_search_mode"]=="off"',
    'print("DIRECT_30")',
  ].join('\n'), join(repositoryRoot, direct)], { encoding: 'utf8' });
  assert.equal(check.status, 0, check.stderr);
  assert.match(check.stdout, /DIRECT_30/u);
});

test('Harbor Runner can be pulled from immutable GHCR with the trusted pull secret', () => {
  const values = read('infra/k8s/harbor-sandbox/runner-values.yaml');
  assert.ok(values.includes('repository: ghcr.io/chris-madsen/hybrid-rag-harbor-runner'));
  assert.ok(values.includes('pullPolicy: IfNotPresent'));
  assert.ok(values.includes('name: ace-harbor-pull'));

  const policy = read('infra/k8s/flux/platform/local-k3s/harbor-trusted-admission.yaml');
  assert.ok(policy.includes('ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:'));
  assert.ok(policy.includes("imagePullPolicy == 'IfNotPresent'"));
  assert.ok(policy.includes('!c.image.endsWith'));
  assert.ok(policy.includes("object.metadata.name == 'artifact-reader'"));
  assert.ok(policy.includes("'ace-harbor-runner' in object.metadata.labels"),
    'the collector must not turn a missing Runner label into a CEL evaluation error');
  assert.ok(policy.includes("v.persistentVolumeClaim.readOnly == true"));
  assert.ok(policy.includes("has(v.persistentVolumeClaim.readOnly)"),
    'omitted false PVC readOnly must deny rather than cause a CEL evaluation error');
  assert.ok(policy.includes("has(m.readOnly)"),
    'omitted false volume mount readOnly must deny rather than cause a CEL evaluation error');
  assert.ok(policy.includes("m.mountPath == '/output' && has(m.readOnly) && m.readOnly == true"));
  assert.ok(policy.includes("object.spec.automountServiceAccountToken == false"));
  assert.ok(policy.includes("kind: NetworkPolicy"));
  assert.ok(policy.includes('ace-harbor-artifact-reader: "true"'));
  const acceptance = read('test/harbor-kubernetes-acceptance.sh');
  assert.ok(acceptance.includes('artifact-reader-policy-check.log'));
  assert.ok(acceptance.includes("'.spec.volumes[0].persistentVolumeClaim.readOnly = false'"));
});

test('Kubernetes acceptance binds granular candidate admission rules and native storage limits', () => {
  const policy = read('infra/k8s/flux/platform/local-k3s/harbor-candidate-admission.yaml');
  const acceptance = read('test/harbor-kubernetes-acceptance.sh');
  const messages = [
    ['identity', 'Candidate tasks require the run namespace label, task service account, and no host namespaces.'],
    ['token', 'Candidate tasks require API-token automount disabled and exactly the ace-harbor-pull image secret.'],
    ['shape', 'Candidate tasks require one container with no init containers or volumes.'],
    ['image', 'Candidate tasks require one digest-pinned container with Never or IfNotPresent pull policy.'],
    ['resources', 'Candidate task containers require CPU, memory, and ephemeral-storage limits.'],
  ];
  for (const [name, message] of messages) {
    assert.ok(policy.includes('message: ' + message), 'the VAP must explain its ' + name + ' denial');
    assert.ok(acceptance.includes("--arg " + name + "_message '" + message + "'"),
      'real k3s preflight must validate the current ' + name + ' policy message');
  }
  assert.ok(policy.includes("'ephemeral-storage' in c.resources.limits"),
    'the CEL guard validates the ephemeral-storage limit defaulted by LimitRange');
  const resources = read('infra/k8s/harbor-sandbox/candidate-namespace-resources.yaml');
  assert.equal(Array.from(resources.matchAll(/ephemeral-storage: 2Gi/g)).length, 2,
    'LimitRange must default and cap task ephemeral storage at 2Gi');
  assert.ok(resources.includes('requests.ephemeral-storage: 4Gi'));
  assert.ok(resources.includes('limits.ephemeral-storage: 4Gi'));
});

test('optional Harbor changed-path diagnostic selects rootless BuildKit for its inputs', async () => {
  const { selectHarborK3sModes } = await import('../scripts/select-harbor-k3s-modes.mjs');
  assert.deepEqual(selectHarborK3sModes(['infra/k8s/harbor-sandbox/runs/run-1/values.yaml']), ['helm']);
  for (const path of [
    'scripts/harbor_hermes_codex_oauth.py',
    'scripts/harbor_openbao_oauth.py',
    'scripts/harbor_oauth_lease.py',
    'scripts/harbor_kubernetes_exec_proxy.py',
    'scripts/activate_harbor_native_cbm.py',
    'scripts/build-local-images.sh',
    'scripts/build-ace-oci.sh',
    'scripts/build-bifrost-subscriber-server.sh',
    'scripts/build-bifrost-ace-plugin.sh',
    'scripts/ensure-local-bifrost-source.sh',
    'infra/k8s/harbor-sandbox/buildkit-values.yaml',
    'infra/k8s/harbor-sandbox/buildkit-image.ref',
    'infra/upstream/bifrost',
    'integrations/bifrost/ace-connector/plugin/main.go',
    'scripts/build-harbor-runner-image.sh',
    'infra/k8s/ace-local/Dockerfile.bifrost',
    'infra/k8s/harbor-sandbox/runner-image-inputs.json',
    'Dockerfile.ace',
    'infra/release/ace-node-image.ref',
    'nix/local-environment.nix',
    'integrations/hermes/ace-workspace-routing/native_bootstrap.py',
    '.github/workflows/ace-harbor-kubernetes.yml',
    'test/harbor-gitops.contracts.test.mjs',
    'scripts/build-ace-oci.sh',
    'scripts/build-bifrost-subscriber-server.sh',
    'scripts/build-bifrost-ace-plugin.sh',
    'scripts/ensure-local-bifrost-source.sh',
    'infra/upstream/bifrost',
    'integrations/bifrost/ace-connector/**',
  ]) {
    assert.deepEqual(selectHarborK3sModes([path]), ['helm', 'helm-rootless-builder'], path);
  }
  assert.deepEqual(selectHarborK3sModes(['infra/k8s/harbor-sandbox/runs/run-1/values.yaml', 'scripts/build-local-images.sh']),
    ['helm', 'helm-rootless-builder']);
  for (const invalid of [[], [''], [undefined]]) assert.throws(() => selectHarborK3sModes(invalid), /BLOCKED/u);

});

test('real-k3s mode selector binds to exact Git commits and rejects invalid identities', () => {
  const working = mkdtempSync(join(tmpdir(), 'ace-harbor-k3s-modes-'));
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: working, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const script = resolve(repositoryRoot, 'scripts/select-harbor-k3s-modes.mjs');
  const select = (base, head) => spawnSync(process.execPath, [script, base, head],
    { cwd: working, encoding: 'utf8' });
  try {
    git('init', '-q');
    git('config', 'user.email', 'ci-fixture@example.invalid');
    git('config', 'user.name', 'CI Fixture');
    writeFileSync(join(working, 'notes.txt'), 'original\n');
    git('add', '.');
    git('commit', '-qm', 'base');
    const base = git('rev-parse', 'HEAD');

    writeFileSync(join(working, 'notes.txt'), 'changed\n');
    git('commit', '-qam', 'non-rootless');
    const ordinary = git('rev-parse', 'HEAD');
    const minimal = select(base, ordinary);
    assert.equal(minimal.status, 0, minimal.stderr);
    assert.deepEqual(JSON.parse(minimal.stdout), ['helm']);

    mkdirSync(join(working, 'scripts'));
    writeFileSync(join(working, 'scripts/build-local-images.sh'), 'echo test-only\n');
    git('add', '.');
    git('commit', '-qm', 'rootless image build changed');
    const rootless = select(ordinary, git('rev-parse', 'HEAD'));
    assert.equal(rootless.status, 0, rootless.stderr);
    assert.deepEqual(JSON.parse(rootless.stdout), ['helm', 'helm-rootless-builder']);

    const absent = select(base, base);
    assert.notEqual(absent.status, 0);
    assert.match(absent.stderr, /nonempty changed-path set/u);
    assert.notEqual(select('bad-commit', ordinary).status, 0);
  } finally {
    rmSync(working, { recursive: true, force: true });
  }
});

test('full Harbor acceptance is nightly/manual only, with both real k3s modes', () => {
  const workflow = read('.github/workflows/ace-harbor-kubernetes.yml');
  const triggers = workflow.slice(workflow.indexOf('\non:'), workflow.indexOf('\npermissions:'));
  assert.match(triggers, /^\non:\n  schedule:\n    - cron: "[^"]+"\n  workflow_dispatch:\n$/u);
  assert.match(workflow, /^        mode: \[helm, helm-rootless-builder\]$/mu);
  for (const step of [
    'Stop Docker before Kubernetes acceptance',
    'Bootstrap pinned Nix',
    'Build all local OCI images using automatic rootless BuildKit provisioning',
    'Execute Helm-managed Harbor Runner Job without Docker or host Harbor',
    'Execute the BuildKit-built task image in the Helm Runner',
    'Stop disposable k3s',
  ]) assert.ok(workflow.includes(step), 'full scope lost acceptance step: ' + step);
  assert.doesNotMatch(workflow, /continue-on-error|pull_request|select-harbor-k3s-modes/u);

  const contracts = read('.github/workflows/ace-contracts.yml');
  assert.ok(contracts.includes('Run Harbor Python runtime unit tests'));
  for (const testPath of [
    'test/harbor_kubernetes_exec_proxy_test.py',
    'test/harbor_oauth_lease_test.py',
    'test/harbor_openbao_oauth_test.py',
    'test/harbor_task_terminal_test.py',
  ]) assert.ok(contracts.includes(testPath), 'required Python test missing: ' + testPath);
  assert.ok(contracts.includes('.github/workflows/ace-harbor-kubernetes.yml|.github/workflows/ace-harbor-runner-publish.yml'));
  assert.match(contracts, /- name: Install pinned native Codebase Memory code-intelligence provider\n        if: github.event_name == 'schedule' \|\| github.event_name == 'workflow_dispatch'/u);
  assert.match(contracts, /- name: Bootstrap pinned Nix for full verification\n        if: github.event_name == 'schedule' \|\| github.event_name == 'workflow_dispatch'/u);
  assert.match(contracts, /- name: Render Flux target manifests without applying them to a cluster/u);
  assert.match(contracts, /- name: Full nightly deterministic TypeScript, architecture, build and property suite\n        if: github.event_name == 'schedule' \|\| github.event_name == 'workflow_dispatch'/u);

  const graph = read('.github/workflows/ace-hermes-sdlc-native-graph.yml');
  const graphTriggers = graph.slice(graph.indexOf('\non:'), graph.indexOf('\npermissions:'));
  assert.match(graphTriggers, /^\non:\n  schedule:\n    - cron: "[^"]+"\n  workflow_dispatch:$/u);
  assert.match(graph, /uv sync --locked/u);
  assert.match(graph, /ACE_HERMES_KANBAN_NATIVE_TEST=1/u);
  assert.match(graph, /sudo unshare --net/u);
  const policy = read('.github/workflows/ace-hermes-sdlc-policy.yml');
  for (const path of ['test/hermes_sdlc_runtime_test.py', 'test/hermes_sdlc_kanban_test.py']) {
    assert.ok(policy.includes('python -B ' + path), 'offline PR regression missing: ' + path);
    assert.ok(policy.includes("- '" + path + "'"), 'offline PR path missing: ' + path);
  }
  assert.doesNotMatch(policy, /uv sync|ACE_HERMES_KANBAN_NATIVE_TEST=1/u);
});

test('controller ownership denial is isolated from the universal candidate sandbox guard', () => {
  const script = read('test/harbor-kubernetes-acceptance.sh');
  // Universal F11 admission must pass this fixture. Only the original
  // Harbor-controller run-ownership rule should deny the unlabeled Pod.
  assert.ok(script.includes('metadata:{name:"unowned-create"},spec:{serviceAccountName:"ace-harbor-task",restartPolicy:"Never",automountServiceAccountToken:false'));
  assert.ok(script.includes("grep -Fq 'Candidate tasks require the run namespace label'"));
});

test('disposable k3s acceptance checks cross-actor admission without creating Pods', () => {
  const script = read('test/harbor-kubernetes-acceptance.sh');
  assert.ok(script.includes("name: ace-harbor-candidate-isolation"));
  assert.ok(script.includes('admin get validatingadmissionpolicybinding ace-harbor-candidate-isolation'));
  assert.ok(script.includes('cross-actor-token-deny.log'));
  assert.ok(script.includes('cross-actor-image-deny.log'));
  assert.ok(script.includes('create --dry-run=server -f -'));
  assert.ok(script.includes('Cross-actor isolation policy not yet committed; F11 negative tests NOT_RUN'));
});


test('Flux watches a Git-backed run queue with at most one explicitly pinned request', () => {
  const flux = read('infra/k8s/flux/clusters/local-k3s/kustomizations.yaml');
  assert.ok(flux.includes('name: ace-harbor-benchmark-runs'));
  assert.ok(flux.includes('path: ./infra/k8s/flux/harbor-sandbox-overlays/prerequisites'));
  assert.ok(flux.includes('path: ./infra/k8s/flux/harbor-sandbox-overlays/queue'));
  assert.ok(flux.includes('name: ace-harbor-run-queue'));
  assert.match(flux, /prune: true/u);
  const harborKustomization = flux.slice(flux.indexOf('name: ace-harbor-benchmark-runs'));
  assert.match(harborKustomization, /\n  wait: false\n/u,
    'a failed one-off Harbor run must not block Flux from applying the next reviewed queue entry');
  assert.ok(harborKustomization.includes('name: ace-local-infrastructure'));
  assert.ok(!harborKustomization.includes('name: ace-local-secrets'));
  assert.ok(!harborKustomization.includes('targetNamespace:'),
    'the Harbor GitOps queue spans trusted and per-run candidate namespaces');
  const trustedPull = read('infra/k8s/harbor-sandbox/harbor-ghcr-pull-secret.yaml');
  assert.ok(trustedPull.includes('namespace: ace-harbor-trusted'));
  const candidatePull = read('infra/k8s/harbor-sandbox/runs/run-task-pull-secret.yaml.example');
  assert.ok(candidatePull.includes('namespace: ${TASK_NAMESPACE}'));
  const rootKustomization = read('infra/k8s/harbor-sandbox/kustomization.yaml');
  assert.ok(rootKustomization.includes('    namespace: ace-harbor-trusted'));

  const queue = read('infra/k8s/harbor-sandbox/runs/kustomization.yaml');
  const runIds = Array.from(queue.matchAll(/^\s+- ([a-z0-9][a-z0-9-]*)\s*$/gmu), (match) => match[1]);
  assert.ok(runIds.length <= 1, 'only one reviewed Harbor run may be queued on the owner cluster');
  for (const runId of runIds) {
    const path = `infra/k8s/harbor-sandbox/runs/${runId}`;
    const request = read(`${path}/kustomization.yaml`);
    for (const required of ['task-namespace.yaml', 'task-resources.yaml', 'task-pull-secret.yaml', 'input-configmap.yaml', 'run-helmrelease.yaml']) {
      assert.ok(request.includes(required), `queued run ${runId} must include ${required}`);
    }
    const release = read(`${path}/run-helmrelease.yaml`);
    assert.match(release, /digest: sha256:[a-f0-9]{64}/u);
    assert.match(release, /retain: true/u);
    const input = read(`${path}/input-configmap.yaml`);
    const inputConfigMapName = input.match(/^  name: ([^\n]+)$/mu)?.[1];
    const mountedInputConfigMapName = release.match(/^ {6}input:\n {8}name: ([^\n]+)$/mu)?.[1];
    assert.ok(inputConfigMapName, `queued run ${runId} must name its input ConfigMap`);
    assert.ok(mountedInputConfigMapName, `queued run ${runId} must configure its input volume`);
    assert.equal(
      mountedInputConfigMapName,
      inputConfigMapName,
      `queued run ${runId} must mount the ConfigMap it actually creates`,
    );
    assert.match(input, /^binaryData:\n  task\.tar: [A-Za-z0-9+/=]+$/mu,
      "the Harbor task archive must be mounted as binary bytes, not base64 text");
    assert.ok(input.includes('run-manifest.json:'));
    const manifest = read(`${path}/run-manifest.json`);
    const runManifest = JSON.parse(manifest);
    const runnerDigest = release.match(/^ {14}digest: sha256:([a-f0-9]{64})$/mu)?.[1];
    assert.ok(runnerDigest, 'queued run ' + runId + ' must pin the Runner container digest');
    assert.equal(
      runManifest.runnerImage,
      'ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:' + runnerDigest,
      'queued run ' + runId + ' must record the exact Runner digest that Flux deploys',
    );
    if (runManifest.purpose === 'harbor-native-cbm-medium-cohort') {
      // The serial driver owns per-job validation; the ordinary queue contract
      // binds what is actually mounted and invoked, just as for one-off smokes.
      for (const [file, hash] of [
        ['task-manifest.json', runManifest.taskManifestSha256],
        ['preregistration.json', runManifest.preregistrationSha256],
        ['order.json', runManifest.orderSha256],
        ['run_harbor_cbm_cohort.py', runManifest.driverSha256],
        ['questions.json', JSON.parse(read(path + '/preregistration.json')).questionManifest.sha256],
      ]) {
        const bytes = read(path + '/' + file);
        const key = '  ' + file + ': |\n';
        const start = input.indexOf(key);
        assert.ok(start >= 0, 'missing serial input ' + file);
        const block = input.slice(start + key.length).match(/^(?:    .*\n|\n)+/u)?.[0];
        assert.equal(block?.split('\n').map((line) => line.slice(4)).join('\n'), bytes);
        assert.equal(createHash('sha256').update(bytes).digest('hex'), hash);
      }
      const runBlock = input.match(/^  run-manifest\.json: \|\n((?:    .*\n)+)/mu)?.[1];
      assert.deepEqual(JSON.parse(runBlock.split('\n').map((line) => line.slice(4)).join('\n')), runManifest);
      const archive = Buffer.from(input.match(/^  task\.tar: ([A-Za-z0-9+/=]+)$/mu)[1], 'base64');
      assert.equal(createHash('sha256').update(archive).digest('hex'), runManifest.taskArchiveSha256);
      assert.equal(JSON.parse(read(path + '/task-manifest.json')).tasks.length, 15);
      assert.equal(JSON.parse(read(path + '/order.json')).length, 30);
      // The mounted driver is bound by its frozen manifest digest above. The
      // canonical driver may evolve for future packages without rewriting a run.
      assert.ok(release.includes('args: ["/input/run_harbor_cbm_cohort.py"]'));
      assert.ok(release.includes('command: ["/opt/harbor/bin/python"]'));
      assert.ok(release.includes(runManifest.outputClaim));
      assert.ok(release.includes('ace.local/task-manifest-sha256: ' + runManifest.taskManifestSha256));
      assert.ok(read(path + '/task-resources.yaml').includes('policyTypes: [Ingress, Egress]'));
      assert.ok(read(path + '/task-resources.yaml').includes('name: deny-all'));
      assert.ok(read(path + '/task-resources.yaml').includes('podSelector: {}'));
      continue;
    }
    const jobConfigText = read(`${path}/job.json`);
    const jobConfig = JSON.parse(jobConfigText);
    const embeddedJobConfigBlock = input.match(/^  job\.json: \|\n((?:    .*\n)+)/mu)?.[1];
    assert.ok(embeddedJobConfigBlock, "the input ConfigMap must carry the Harbor job config");
    const embeddedJobConfigText = embeddedJobConfigBlock
      .split("\n")
      .map((line) => line.slice(4))
      .join("\n");
    assert.deepEqual(
      JSON.parse(embeddedJobConfigText),
      jobConfig,
      "the ConfigMap Harbor actually reads must match the reviewed job config",
    );
    assert.equal(
      createHash("sha256").update(embeddedJobConfigText, "utf8").digest("hex"),
      runManifest.jobConfigSha256,
      "the job config digest must bind the mounted ConfigMap bytes",
    );
    const embeddedRunManifestBlock = input.match(/^  run-manifest\.json: \|\n((?:    .*\n)+)/mu)?.[1];
    assert.ok(embeddedRunManifestBlock, "the input ConfigMap must carry the run manifest");
    const embeddedRunManifestText = embeddedRunManifestBlock
      .split("\n")
      .map((line) => line.slice(4))
      .join("\n");
    assert.deepEqual(
      JSON.parse(embeddedRunManifestText),
      runManifest,
      "the Runner's mounted run manifest must match the reviewed manifest",
    );
    assert.equal(
      createHash("sha256").update(jobConfigText, "utf8").digest("hex"),
      runManifest.jobConfigSha256,
      "the recorded Job config SHA must match the mounted Harbor config",
    );
    assert.equal(
      jobConfig.environment.kwargs.pod_labels["ace-harbor-run"],
      runManifest.taskNamespace,
      "Harbor cleanup admission binds the task Pod label to its dedicated namespace",
    );
    const taskArchiveBase64 = input.match(/^binaryData:\n  task\.tar: ([A-Za-z0-9+/=]+)$/mu)?.[1];
    assert.ok(taskArchiveBase64, "task.tar must be stored as ConfigMap binaryData");
    assert.equal(
      createHash("sha256").update(Buffer.from(taskArchiveBase64, "base64")).digest("hex"),
      runManifest.taskArchiveSha256,
      "the mounted task archive must match its recorded digest",
    );
    assert.match(runManifest.outputClaim, /^ace-harbor-output-[a-f0-9]{16}$/u);
    const taskManifestSha = input.match(/^    ace.local\/task-manifest-sha256: ([a-f0-9]{64})$/mu)?.[1];
    const taskManifestText = read(`${path}/task-manifest.json`);
    const embeddedTaskManifestBlock = input.match(/^  task-manifest.json: \|\n((?:    .*\n)+)/mu)?.[1];
    assert.ok(embeddedTaskManifestBlock, "the input ConfigMap must carry the task manifest");
    const embeddedTaskManifestText = embeddedTaskManifestBlock
      .split("\n")
      .map((line) => line.slice(4))
      .join("\n");
    assert.deepEqual(JSON.parse(embeddedTaskManifestText), JSON.parse(taskManifestText));
    assert.equal(
      createHash("sha256").update(taskManifestText, "utf8").digest("hex"),
      taskManifestSha,
      "the annotation must hash the task manifest, not the binary task archive",
    );
    assert.equal(taskManifestSha, runManifest.taskManifestSha256);
    assert.equal(JSON.parse(taskManifestText).taskArchiveSha256, runManifest.taskArchiveSha256);
    const taskManifest = JSON.parse(taskManifestText);
    const solution = read(path + "/task/solution/solve.sh");
    assert.ok(
      solution.includes("expected_commit=" + taskManifest.source.revision),
      "the oracle must verify the exact source revision in the task manifest",
    );
    assert.ok(release.includes("ace.local/task-manifest-sha256: " + taskManifestSha));
    assert.ok(release.includes(runManifest.outputClaim), "the release must retain the named output claim");
    assert.ok(release.includes("find /output/jobs"));
    assert.ok(release.includes("python3 - /input/job.json /input/run-manifest.json"), "reviewed Harbor smoke must check result evidence before successful Job completion");
    assert.ok(release.includes("*/agent/oracle.txt"));
    assert.ok(release.includes('cat "$oracle_log"'));
    assert.ok(!release.includes("cat /output/jobs"),
      "the diagnostic Runner may emit only the Oracle command output, not the retained job artifacts");
    assert.match(manifest, /"queueBaseCommit":\s*"[a-f0-9]{40}"/u);
    assert.match(manifest, /"taskArchiveSha256":\s*"[a-f0-9]{64}"/u);
    assert.match(manifest, /"jobConfigSha256":\s*"[a-f0-9]{64}"/u);
    const task = read(`${path}/task/task.toml`);
    assert.match(task, /^name = "[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+"$/mu, "Harbor task package names must be namespaced");
    assert.match(task, /^network_mode = "public"$/mu);
    assert.match(task, /^cpus = 1$/mu, "the Harbor task must request bounded CPU");
    assert.match(task, /^memory_mb = 2048$/mu, "the Harbor task must request bounded memory");
    assert.match(task, /^storage_mb = 1024$/mu, "the Harbor task must request bounded ephemeral storage");
    assert.ok(task.includes(runManifest.taskImage), 'the frozen task manifest must use the recorded task image digest');
    // A correct task.tar hash alone does not prove that the reviewer-checked
    // standalone verifier, task metadata, or instructions were actually packed.
    // Read the mounted archive's regular file entries without extracting it.
    const archive = Buffer.from(taskArchiveBase64, 'base64');
    const archiveEntry = (expected) => {
      let offset = 0;
      while (offset + 512 <= archive.length) {
        const name = archive.subarray(offset, offset + 100).toString('utf8').split('\0', 1)[0];
        if (!name) return null;
        const sizeText = archive.subarray(offset + 124, offset + 136)
          .toString('ascii').split('\0', 1)[0].trim();
        assert.match(sizeText, /^[0-7]+$/u, 'task tar has malformed octal file size');
        const size = Number.parseInt(sizeText, 8);
        const start = offset + 512;
        const end = start + size;
        assert.ok(Number.isSafeInteger(size) && end <= archive.length,
          'task tar member exceeds the recorded archive length');
        if (name === expected) return archive.subarray(start, end).toString('utf8');
        offset = start + Math.ceil(size / 512) * 512;
      }
      return null;
    };
    assert.match(runManifest.taskPath, /^\/work\/tasks\/[A-Za-z0-9._-]+$/u);
    const taskPrefix = runManifest.taskPath.slice('/work/'.length);
    for (const member of ['task.toml', 'instruction.md', 'solution/solve.sh', 'tests/test.sh']) {
      assert.equal(archiveEntry(taskPrefix + '/' + member), read(path + '/task/' + member),
        'mounted task.tar must contain the reviewed ' + member + ' bytes');
    }
    const verifier = read(path + "/task/tests/test.sh");
    if (runManifest.purpose === 'harbor-native-cbm-live-smoke') {
      assert.ok(verifier.includes('Path("/logs/verifier/reward.txt").write_text'));
      assert.ok(verifier.includes('initTRPC'));
      if (runManifest.questionId === 'D1' && runManifest.runId !== 'trpc-image-smoke-20261209-r11-live-d1') {
        assert.equal(verifier, read('infra/k8s/harbor-sandbox/runs/d1-verifier.sh'),
          'new queued D1 smokes must copy the exact source-bound verifier before hashing the archive');
      }
    } else {
      assert.ok(verifier.includes("echo 1 > /logs/verifier/reward.txt"));
      assert.ok(verifier.includes("echo 0 > /logs/verifier/reward.txt"));
    }
    const taskResources = read(`${path}/task-resources.yaml`);
    assert.ok(taskResources.includes('name: deny-all'));
    assert.ok(taskResources.includes('policyTypes: [Ingress, Egress]'));
    assert.ok(taskResources.includes('podSelector: {}'));
  }
});
test('D1 live Harbor smoke queues only the preregistered CBM-first arm through Bifrost', () => {
  const path = 'infra/k8s/harbor-sandbox/runs/trpc-image-smoke-20261209-r11-live-d1';
  const runManifest = JSON.parse(read(`${path}/run-manifest.json`));
  const taskManifest = JSON.parse(read(`${path}/task-manifest.json`));
  const job = JSON.parse(read(`${path}/job.json`));
  const endpoint = 'http://bifrost.ace-local.svc.cluster.local:8080/chatgpt_passthrough/backend-api/codex';
  const endpointSha256 = createHash('sha256').update(endpoint).digest('hex');
  const preregistration = JSON.parse(read('benchmarks/cbm-savings/native-d1-d5-preregistration-v2.json'));
  const firstPair = preregistration.trialOrder.find((item) => item.taskId === 'D1' && item.repetitionIndex === 1);
  assert.deepEqual(firstPair.armOrder, ['ace_optional', 'native']);
  assert.equal(runManifest.purpose, 'harbor-native-cbm-live-smoke');
  assert.equal(runManifest.runId, 'trpc-image-smoke-20261209-r11-live-d1');
  assert.equal(runManifest.taskImage, taskManifest.taskImage);
  assert.equal(taskManifest.source.revision, '05ad118fd697c28a596690cb6b071b6d5cb6dbd5');
  assert.deepEqual(job.tasks.map((task) => task.path), ['/work/tasks/D1']);
  assert.equal(runManifest.executedArm, firstPair.armOrder[0]);
  assert.equal(job.agents.length, 1, 'stop after a provider failure before sending the matched second arm');
  const [cbm] = job.agents;
  assert.equal(cbm.import_path, 'scripts.harbor_hermes_codex_oauth:HermesCodexOAuth');
  assert.equal(cbm.model_name, 'openai-codex/gpt-6-luna');
  assert.equal(cbm.kwargs.reasoning_effort, 'xhigh');
  assert.equal(cbm.kwargs.bifrost_endpoint_sha256, endpointSha256);
  assert.equal(cbm.kwargs.cbm_native.enabled, true);
  assert.equal(cbm.kwargs.cbm_native.binary_sha256, taskManifest.nativeCbm.binarySha256);
  assert.match(read(`${path}/run-helmrelease.yaml`), /ACE_AGENT_GATEWAY_BASE_URL: "http:\/\/bifrost\.ace-local\.svc\.cluster\.local:8080\/chatgpt_passthrough\/backend-api\/codex"/u);
  assert.match(
    read(`${path}/run-helmrelease.yaml`),
    /^ {12}image:\n {14}digest: sha256:[0-9a-f]{64}\n {12}env:\n {14}ACE_AGENT_GATEWAY_BASE_URL:/mu,
    'container environment must be a sibling of image, as required by app-template schema',
  );
  assert.match(read(`${path}/run-helmrelease.yaml`), /ACE_AGENT_GATEWAY_ALLOWED_HOSTS: bifrost\.ace-local\.svc\.cluster\.local/u);
  assert.doesNotMatch(read(`${path}/run-helmrelease.yaml`), /HERMES_CODEX_BASE_URL/u);
  const task = read(`${path}/task/instruction.md`);
  const question = JSON.parse(read('benchmarks/cbm-savings/typescript-d1-d5.json')).questions.find((item) => item.id === 'D1');
  assert.ok(task.includes(question.prompt), 'D1 must use the unchanged upstream question');
  const verifier = read(`${path}/task/tests/test.sh`);
  for (const expected of [
    'initTRPC', 'packages/server/src/unstable-core-do-not-import/initTRPC.ts',
    'TRPCError', 'packages/server/src/unstable-core-do-not-import/error/TRPCError.ts',
    'callProcedure', 'packages/server/src/unstable-core-do-not-import/router.ts',
  ]) assert.ok(verifier.includes(expected), `D1 verifier must bind ${expected} to the pinned source oracle`);
});

test('the run template invokes Harbor and logs only Oracle results', () => {
  const template = read('infra/k8s/harbor-sandbox/runs/run-helmrelease.yaml.example');
  assert.ok(template.includes('command: ["/bin/bash", "-ec"]'));
  assert.ok(template.includes('tar -xf /input/task.tar -C /work'));
  assert.ok(template.includes('/opt/harbor/bin/harbor run --config /input/job.json'));
  assert.ok(template.includes("find /output/jobs -type f -path '*/agent/oracle.txt'"));
  assert.ok(template.includes('cat "$oracle_log"'));
  assert.ok(!template.includes('cat /output/jobs'));
});

test('future Harbor Job success requires one exception-free task with reward 1.0', () => {
  const template = read('infra/k8s/harbor-sandbox/runs/run-helmrelease.yaml.example');
  const startMarker = "                python3 - /input/job.json /input/run-manifest.json <<'PY'\n";
  const start = template.indexOf(startMarker);
  const end = template.indexOf('\n                PY', start + startMarker.length);
  assert.ok(start !== -1 && end > start, 'the Runner must verify Harbor results in-place');
  const pythonCode = template.slice(start + startMarker.length, end)
    .split('\n').map((line) => line.startsWith('                ') ? line.slice(16) : line).join('\n');
  const directory = mkdtempSync(join(tmpdir(), 'ace-harbor-result-'));
  const jobsDir = join(directory, 'jobs');
  const resultDir = join(jobsDir, 'one-task', 'trial-1');
  const resultPath = join(resultDir, 'result.json');
  const configPath = join(directory, 'job.json');
  const manifestPath = join(directory, 'run-manifest.json');
  try {
    mkdirSync(resultDir, { recursive: true });
    writeFileSync(configPath, JSON.stringify({
      job_name: 'one-task', jobs_dir: jobsDir, tasks: [{}],
      agents: [{ name: 'oracle' }], n_attempts: 1, n_concurrent_trials: 1,
    }));
    writeFileSync(manifestPath, JSON.stringify({
      purpose: 'harbor-kubernetes-private-cbm-task-image-smoke',
    }));
    const verify = () => spawnSync('python3', ['-c', pythonCode, configPath, manifestPath],
      { encoding: 'utf8' });
    assert.notEqual(verify().status, 0, 'missing result must not pass');
    const accepted = { exception_info: null, verifier_result: { rewards: { reward: 1 } } };
    writeFileSync(resultPath, JSON.stringify(accepted));
    assert.equal(verify().status, 0, 'the single accepted task must pass');
    writeFileSync(resultPath, JSON.stringify({
      exception_info: null, verifier_result: { rewards: { reward: 0 } },
    }));
    assert.notEqual(verify().status, 0, 'zero reward must not pass a smoke');
    writeFileSync(manifestPath, JSON.stringify({ purpose: 'harbor-paired-benchmark' }));
    assert.equal(verify().status, 0, 'a recorded zero reward is valid benchmark evidence');
    writeFileSync(manifestPath, JSON.stringify({ purpose: 'harbor-native-cbm-live-smoke' }));
    assert.notEqual(verify().status, 0, 'zero reward must not pass a live integration smoke');
    writeFileSync(resultPath, JSON.stringify(accepted));
    assert.equal(verify().status, 0, 'a successful live integration smoke must require reward 1.0');
    writeFileSync(manifestPath, JSON.stringify({
      purpose: 'harbor-kubernetes-private-cbm-task-image-smoke',
    }));
    writeFileSync(resultPath, JSON.stringify({
      exception_info: { message: 'task failed' },
      verifier_result: { rewards: { reward: 1 } },
    }));
    assert.notEqual(verify().status, 0, 'a task exception must not pass');
    writeFileSync(resultPath, JSON.stringify(accepted));
    mkdirSync(join(jobsDir, 'one-task', 'trial-2'), { recursive: true });
    writeFileSync(join(jobsDir, 'one-task', 'trial-2', 'result.json'),
      JSON.stringify(accepted));
    assert.notEqual(verify().status, 0, 'multiple results must not pass');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('Each reviewed GitOps run pins its own image, Helm Job and retained output claim', () => {
  const root = read('infra/k8s/harbor-sandbox/kustomization.yaml');
  const template = read('infra/k8s/harbor-sandbox/runs/run-helmrelease.yaml.example');
  assert.ok(root.includes('name: ace-harbor-runner-values'));
  assert.ok(root.includes('  - harbor-ghcr-pull-secret.yaml'));
  assert.ok(root.includes('  - harbor-secret-store.yaml'));
  assert.ok(root.includes('  - harbor-task-pull-secret-store.yaml'));
  const harborStore = read('infra/k8s/harbor-sandbox/harbor-secret-store.yaml');
  assert.ok(harborStore.includes('name: ace-openbao-harbor'));
  assert.ok(harborStore.includes('        - ace-harbor-trusted'));
  assert.ok(!harborStore.includes('        - ace-local'));
  const harborSecret = read('infra/k8s/harbor-sandbox/harbor-ghcr-pull-secret.yaml');
  assert.ok(harborSecret.includes('name: ace-openbao-harbor'));

  const sharedSecrets = read('infra/k8s/flux/secrets/local-k3s/kustomization.yaml');
  assert.ok(!sharedSecrets.includes('harbor-ghcr-pull-secret.yaml'),
    'missing Harbor GHCR credentials must not gate ACE core secrets');
  assert.ok(root.includes('disableNameSuffixHash: true'));
  assert.ok(template.includes('releaseName: ace-harbor-run-${RUN_ID}'));
  assert.ok(template.includes('digest: ${RUNNER_IMAGE_DIGEST}'));
  assert.ok(template.includes('forceRename: ace-harbor-run-${RUN_ID}'));
  assert.ok(template.includes('forceRename: ace-harbor-output-${RUN_ID}'));
  assert.ok(template.includes('retain: true'));
});

test('Runner publication is main-only, digest-preserving and attested', () => {
  const workflow = read('.github/workflows/ace-harbor-runner-publish.yml');
  assert.ok(workflow.includes('push:\n    branches: [main]'));
  assert.match(workflow, /^permissions:\n  contents: read$/mu);
  assert.ok(!workflow.includes('pull_request:'));
  assert.ok(workflow.includes('packages: write'));
  assert.ok(workflow.includes('skopeo copy --all --preserve-digests'));
  assert.ok(workflow.includes('ghcr.io/chris-madsen/hybrid-rag-harbor-runner'));
  assert.ok(workflow.includes('attest-build-provenance'));
  assert.ok(workflow.toLowerCase().includes('sbom'));
  assert.ok(workflow.includes('scripts/build-harbor-runner-image.sh'));
  assert.ok(workflow.includes('--group \"$(id -gn)\" --addr \"$BUILDKIT_HOST\"'),
    'the BuildKit Unix socket must be owned by the caller group');
  const builder = read('scripts/build-harbor-runner-image.sh');
  assert.ok(builder.includes('! -e "$output" && ! -L "$output"'),
    'the image builder must reject an existing output directory');
  assert.ok(builder.includes('mkdir -- "$output"'),
    'the image builder must create its own new output directory');
  assert.doesNotMatch(workflow, /mkdir[^\n]*ace-harbor-runner-oci/u,
    'the publisher must not precreate the image builder output directory');
  const bootstrapStep = workflow.slice(workflow.indexOf('- name: Bootstrap pinned Nix'), workflow.indexOf('- name: Fetch exact Harbor and Hermes source'));
  assert.ok(bootstrapStep.includes('echo "/nix/var/nix/profiles/default/bin" >> "$GITHUB_PATH"'));
  assert.ok(workflow.includes('nix develop .#harbor-kubernetes'));
  const loginStart = workflow.indexOf('- name: Login to GHCR for provenance publication');
  const attestStart = workflow.indexOf('- name: Attest the published image digest');
  const loginStep = workflow.slice(loginStart, attestStart);
  assert.ok(loginStart >= 0 && attestStart > loginStart
    && loginStep.includes('uses: docker/login-action@8aa5831fb8d48d8f76594c7ddde61ae58019f550')
    && loginStep.includes('registry: ghcr.io')
    && loginStep.includes('username: ${{ github.actor }}')
    && loginStep.includes('password: ${{ secrets.GITHUB_TOKEN }}'),
  'the provenance action must inherit GHCR authentication from the pinned login action');
  assert.ok(workflow.includes('steps.publish.outputs.digest'));
});

test('Runner fetches the exact reviewed Hermes fork tree without build-time patches', () => {
  const inputs = JSON.parse(read('infra/k8s/harbor-sandbox/runner-image-inputs.json'));
  assert.equal(inputs.hermesRepository, 'https://github.com/chris-madsen/hermes-agent.git');
  assert.match(inputs.hermesRevision, /^[a-f0-9]{40}$/u);
  assert.match(inputs.hermesTree, /^[a-f0-9]{40}$/u);
  const fetcher = read('scripts/fetch-hermes-runtime-source.sh');
  const builder = read('scripts/build-harbor-runner-image.sh');
  assert.ok(fetcher.includes('runner-image-inputs.json'));
  assert.ok(fetcher.includes('rev-parse HEAD^{tree}'));
  assert.ok(builder.includes('rev-parse HEAD^{tree}'));
  assert.ok(builder.includes('remote get-url origin'));
  assert.ok(builder.includes('hermesRepository:$hermesRepository'));
  assert.ok(builder.includes('hermesTree:$hermesTree'));
  assert.doesNotMatch(builder, /\bgit[^\n]*\bapply\b/u);
  assert.ok(read('infra/k8s/harbor-sandbox/Dockerfile.runner').includes('io.ace.hermes.source="https://github.com/chris-madsen/hermes-agent"'));
  const adapter = read('scripts/harbor_hermes_codex_oauth.py');
  assert.ok(adapter.includes(inputs.hermesRevision));
  assert.ok(adapter.includes(inputs.hermesTree));
  assert.ok(read('integrations/hermes/ace-workspace-routing/__init__.py').includes(inputs.hermesRevision));
});

test('each GitOps run mounts the run-specific task input ConfigMap', () => {
  const template = read('infra/k8s/harbor-sandbox/runs/run-helmrelease.yaml.example');
  assert.ok(template.includes('name: ace-harbor-input-${RUN_ID}'));
});

test('candidate tasks pull only the pinned task image through a kubelet-only secret', () => {
  const namespace = read('infra/k8s/harbor-sandbox/candidate-namespace-resources.yaml');
  assert.match(namespace, /imagePullSecrets:\n\s+- name: ace-harbor-pull/u);
  const admission = read('infra/k8s/flux/platform/local-k3s/harbor-candidate-admission.yaml');
  assert.ok(admission.includes("c.imagePullPolicy == 'IfNotPresent'"));
  assert.ok(admission.includes("c.imagePullPolicy == 'Never'"));
  assert.ok(admission.includes("object.spec.imagePullSecrets[0].name == 'ace-harbor-pull'"));
  assert.equal(namespace.includes('automountServiceAccountToken: false'), true);
  assert.equal(namespace.includes('imagePullSecrets:'), true);
  const taskStore = read('infra/k8s/harbor-sandbox/harbor-task-pull-secret-store.yaml');
  assert.ok(taskStore.includes('ace-harbor-sandbox: candidate'));
  const namespaceTemplate = read('infra/k8s/harbor-sandbox/runs/run-task-namespace.yaml.example');
  assert.ok(namespaceTemplate.includes('ace-harbor-sandbox: candidate'));
  const pullSecret = read('infra/k8s/harbor-sandbox/runs/run-task-pull-secret.yaml.example');
  assert.ok(pullSecret.includes('name: ace-harbor-pull'));
  assert.ok(pullSecret.includes('name: ace-openbao-harbor-task-pull'));
  assert.ok(pullSecret.includes('key: ace/local/ghcr-pull'));
  const values = read('infra/k8s/harbor-sandbox/runner-values.yaml');
  assert.ok(values.includes('activeDeadlineSeconds: 43200'));
});

test('main-only Runner publication builds and attests the pinned CBM task image', () => {
  const workflow = read('.github/workflows/ace-harbor-runner-publish.yml');
  assert.ok(workflow.includes('scripts/fetch-cbm-trpc-source.sh'));
  assert.ok(workflow.includes('scripts/build-harbor-cbm-trpc-task-image.sh'));
  assert.ok(workflow.includes('Attest the published CBM task image digest'));
  assert.ok(workflow.includes('image: ghcr.io/chris-madsen/hybrid-rag-cbm-trpc-task@${{ steps.publish.outputs.task_digest }}'));
  assert.ok(workflow.includes('task-image-inputs.json'));
  const taskInputs = JSON.parse(read('benchmarks/cbm-savings/task-image-inputs.json'));
  assert.equal(taskInputs.imageRepository, 'ghcr.io/chris-madsen/hybrid-rag-cbm-trpc-task');
  assert.equal(taskInputs.sourceRevision, '05ad118fd697c28a596690cb6b071b6d5cb6dbd5');
  const taskBuilder = read('scripts/build-harbor-cbm-trpc-task-image.sh');
  assert.ok(taskBuilder.includes('type=oci,name=$tag'));
  assert.ok(taskBuilder.includes('TRPC_TREE'));
  assert.ok(taskBuilder.includes('ace-codebase-memory-cli'));
  assert.ok(taskBuilder.includes('nativeBinarySha256'));
  assert.ok(taskBuilder.includes('PINNED_LINUX_AMD64_SHA256'));
  const runnerBuilder = read('scripts/build-harbor-runner-image.sh');
  assert.ok(runnerBuilder.includes('ace-workspace-routing/__init__.py'));
  assert.ok(runnerBuilder.includes('workspaceRoutingPluginSha256'));
  assert.ok(runnerBuilder.includes('workspaceRoutingPluginManifestSha256'));
  const runnerDockerfile = read('infra/k8s/harbor-sandbox/Dockerfile.runner');
  assert.ok(runnerDockerfile.includes('apt-get install -y --no-install-recommends bash'),
    'the Runner image must install bash because the Flux Job executes /bin/bash');
  assert.ok(runnerDockerfile.includes('test -x /bin/bash'),
    'the built Runner image must verify the shell required by its Job command');
  assert.ok(runnerDockerfile.includes('/opt/ace/integrations/hermes/ace-workspace-routing/__init__.py'));
  const runnerAdapter = read('scripts/harbor_hermes_codex_oauth.py');
  assert.ok(runnerAdapter.includes('"ace_harbor_task", "ace-workspace-routing"'));
  assert.ok(runnerAdapter.includes('read_workspace_routing_key'));
  const runnerOpenBaoBootstrap = read('scripts/bootstrap-harbor-oauth-local.sh');
  assert.ok(runnerOpenBaoBootstrap.includes('path "kv/data/ace/local/hermes-routing"'));
  const taskDockerfile = read('infra/k8s/harbor-sandbox/Dockerfile.cbm-trpc-task');
  assert.ok(taskDockerfile.includes("Harbor Kubernetes task Pods run as root"));
  assert.ok(taskDockerfile.includes('test "$(stat -c') && taskDockerfile.includes('/workspace/trpc)" = "0:0"'));
  assert.ok(taskDockerfile.includes('/usr/local/bin/codebase-memory-mcp'));
  assert.ok(!taskDockerfile.includes('/tmp/hermes/native/codebase-memory-mcp'));
  assert.ok(taskDockerfile.includes('codebase-memory-mcp 0.13.0'));
  const taskProxy = read('scripts/harbor_kubernetes_exec_proxy.py');
  assert.ok(taskProxy.includes('_REMOTE_BINARY = "/usr/local/bin/codebase-memory-mcp"'));
  assert.ok(!taskDockerfile.includes('chown -R 10001:10001 /home/agent /workspace/trpc'),
    'the task image must not change the Git workspace owner away from Harbor task runtime UID 0');
});


test('future D1 verifier refuses incorrect source, dirty checkout and missing answer', () => {
  const script = read('infra/k8s/harbor-sandbox/runs/d1-verifier.sh');
  const root = mkdtempSync(join(tmpdir(), 'ace-harbor-d1-oracle-'));
  try {
    const bin = join(root, 'bin');
    const checkout = join(root, 'checkout');
    const answer = join(root, 'answer.md');
    const reward = join(root, 'logs', 'verifier', 'reward.txt');
    mkdirSync(bin);
    mkdirSync(checkout);
    const verifier = script
      .replace('answer=/tmp/ace-d1-answer.md', 'answer=' + answer)
      .replace('root=/workspace/trpc', 'root=' + checkout)
      .replaceAll('/logs/verifier', join(root, 'logs', 'verifier'));
    assert.notEqual(verifier, script);
    const fakeGit = join(bin, 'git');
    writeFileSync(fakeGit, [
      '#!/bin/sh',
      'for arg in "$@"; do',
      '  case "$arg" in',
      '    --show-toplevel) printf "%s\\n" "$FAKE_TOP"; exit 0 ;;',
      '    HEAD) printf "%s\\n" "$FAKE_HEAD"; exit 0 ;;',
      '    HEAD^{tree}) printf "%s\\n" "$FAKE_TREE"; exit 0 ;;',
      '    --porcelain=v1) if [ "$FAKE_STATUS_FAIL" = 1 ]; then exit 2; fi; printf "%s" "$FAKE_DIRTY"; exit 0 ;;',
      '  esac',
      'done',
      'exit 2',
      '',
    ].join('\n'));
    chmodSync(fakeGit, 0o755);
    const fullAnswer = [
      'initTRPC const builder',
      'packages/server/src/unstable-core-do-not-import/initTRPC.ts',
      'TRPCError class',
      'packages/server/src/unstable-core-do-not-import/error/TRPCError.ts',
      'callProcedure function',
      'packages/server/src/unstable-core-do-not-import/router.ts',
      '',
    ].join('\n');
    const goodHead = '05ad118fd697c28a596690cb6b071b6d5cb6dbd5';
    const goodTree = 'ad7627ec2208b0d37965e53c6fba996fe520ef2c';
    const run = (options = {}) => {
      if (options.answer !== false) writeFileSync(answer, fullAnswer);
      else rmSync(answer, { force: true });
      const result = spawnSync('bash', ['-c', verifier], {
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: bin + ':' + process.env.PATH,
          FAKE_TOP: options.top ?? checkout,
          FAKE_HEAD: options.head ?? goodHead,
          FAKE_TREE: options.tree ?? goodTree,
          FAKE_DIRTY: options.dirty ?? '',
          FAKE_STATUS_FAIL: options.statusFail ? '1' : '0',
        },
      });
      assert.equal(result.status, 0, result.stderr);
      return readFileSync(reward, 'utf8').trim();
    };
    assert.equal(run(), '1', 'correct answer on clean pinned checkout should pass');
    assert.equal(run({ head: '0'.repeat(40) }), '0', 'wrong HEAD must fail');
    assert.equal(run({ tree: '0'.repeat(40) }), '0', 'wrong tree must fail');
    assert.equal(run({ top: '/wrong/workspace' }), '0', 'wrong repository root must fail');
    assert.equal(run({ dirty: ' M changed.ts' }), '0', 'modified tracked files must fail');
    assert.equal(run({ dirty: '?? extra.ts' }), '0', 'untracked files must fail');
    assert.equal(run({ statusFail: true }), '0', 'Git status errors must fail closed');
    assert.equal(run({ answer: false }), '0', 'missing answer must fail');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('R13 artifact reader mounts only its retained output claim read-only', () => {
  const path = 'infra/k8s/harbor-sandbox/runs/trpc-image-smoke-20261209-r13-live-d1';
  const manifest = JSON.parse(read(path + '/run-manifest.json'));
  const request = read(path + '/kustomization.yaml');
  const reader = read(path + '/artifact-reader.yaml');
  assert.match(reader, /^kind: Pod$/mu);
  assert.match(reader, /^  name: artifact-reader$/mu);
  assert.ok(reader.includes(manifest.runnerImage));
  assert.ok(reader.includes('claimName: ' + manifest.outputClaim));
  assert.ok(reader.includes('automountServiceAccountToken: false'));
  assert.ok(reader.includes('command: ["sleep", "120"]'));
  assert.ok(reader.includes('mountPath: /output'));
  assert.equal((reader.match(/readOnly: true/gu) ?? []).length, 2);
  assert.doesNotMatch(reader, /^\s+env(From)?:/mu);
});

test('R15 diagnostic reader mounts only its retained output claim read-only', () => {
  const path = 'infra/k8s/harbor-sandbox/runs/trpc-image-smoke-20261209-r15-live-d1';
  const manifest = JSON.parse(read(path + '/run-manifest.json'));
  const request = read(path + '/kustomization.yaml');
  const reader = read(path + '/artifact-reader.yaml');
  assert.ok(request.includes('artifact-reader.yaml'));
  assert.match(reader, /^kind: Pod$/mu);
  assert.match(reader, /^  name: artifact-reader$/mu);
  assert.match(reader, /^  namespace: ace-harbor-trusted$/mu);
  assert.ok(reader.includes('ace.local/benchmark-run: trpc-image-smoke-20261209-r15-live-d1'));
  assert.ok(reader.includes(manifest.runnerImage));
  assert.ok(reader.includes('claimName: ' + manifest.outputClaim));
  assert.ok(reader.includes('automountServiceAccountToken: false'));
  assert.ok(reader.includes('command: ["sleep", "120"]'));
  assert.ok(reader.includes('mountPath: /output'));
  assert.equal((reader.match(/readOnly: true/gu) ?? []).length, 2);
  assert.doesNotMatch(reader, /^\s+env(From)?:/mu);
});

test('R17 diagnostic reader matches the trusted-reader admission contract', () => {
  const path = 'infra/k8s/harbor-sandbox/runs/trpc-image-smoke-20261209-r17-live-d1';
  const manifest = JSON.parse(read(path + '/run-manifest.json'));
  const request = read(path + '/kustomization.yaml');
  const reader = read(path + '/artifact-reader.yaml');
  const trustedPolicy = read('infra/k8s/flux/platform/local-k3s/harbor-trusted-admission.yaml');
  assert.ok(request.includes('artifact-reader.yaml'));
  assert.ok(trustedPolicy.includes("object.metadata.name == 'artifact-reader'"));
  assert.ok(trustedPolicy.includes("c.command == ['sleep', '120']"));
  assert.match(reader, /^  name: artifact-reader$/mu);
  assert.ok(reader.includes('ace.local/benchmark-run: trpc-image-smoke-20261209-r17-live-d1'));
  assert.ok(reader.includes(manifest.runnerImage));
  assert.ok(reader.includes('claimName: ' + manifest.outputClaim));
  assert.ok(reader.includes('automountServiceAccountToken: false'));
  assert.ok(reader.includes('command: ["sleep", "120"]'));
  assert.ok(reader.includes('mountPath: /output'));
  assert.equal((reader.match(/readOnly: true/gu) ?? []).length, 2);
  assert.doesNotMatch(reader, /^\s+env(From)?:/mu);
});

test('R14 diagnostic reader mounts only its retained output claim read-only', () => {
  const path = 'infra/k8s/harbor-sandbox/runs/trpc-image-smoke-20261209-r14-live-d1';
  const manifest = JSON.parse(read(path + '/run-manifest.json'));
  const request = read(path + '/kustomization.yaml');
  const reader = read(path + '/artifact-reader.yaml');
  assert.ok(request.includes('artifact-reader.yaml'));
  assert.match(reader, /^kind: Pod$/mu);
  assert.match(reader, /^  name: artifact-reader$/mu);
  assert.match(reader, /^  namespace: ace-harbor-trusted$/mu);
  assert.ok(reader.includes('ace.local/benchmark-run: trpc-image-smoke-20261209-r14-live-d1'));
  assert.ok(reader.includes(manifest.runnerImage));
  assert.ok(reader.includes('claimName: ' + manifest.outputClaim));
  assert.ok(reader.includes('automountServiceAccountToken: false'));
  assert.ok(reader.includes('command: ["sleep", "120"]'));
  assert.ok(reader.includes('mountPath: /output'));
  assert.equal((reader.match(/readOnly: true/gu) ?? []).length, 2);
  assert.doesNotMatch(reader, /^\s+env(From)?:/mu);
});

test('R12 artifact reader mounts only its retained output claim read-only', () => {
  const path = 'infra/k8s/harbor-sandbox/runs/trpc-image-smoke-20261209-r12-live-d1';
  const manifest = JSON.parse(read(path + '/run-manifest.json'));
  const reader = read(path + '/artifact-reader.yaml');
  assert.match(reader, /^kind: Pod$/mu);
  assert.match(reader, /^  name: artifact-reader$/mu);
  assert.ok(reader.includes(manifest.runnerImage));
  assert.ok(reader.includes('claimName: ' + manifest.outputClaim));
  assert.ok(reader.includes('automountServiceAccountToken: false'));
  assert.ok(reader.includes('command: ["sleep", "120"]'));
  assert.ok(reader.includes('mountPath: /output'));
  assert.equal((reader.match(/readOnly: true/gu) ?? []).length, 2);
  assert.doesNotMatch(reader, /^\s+env(From)?:/mu);
});


test('R23 queues the fixed native CBM D1 smoke with retained diagnostic access', () => {
  const path = 'infra/k8s/harbor-sandbox/runs/trpc-image-smoke-20261209-r23-live-d1';
  const manifest = JSON.parse(read(path + '/run-manifest.json'));
  const request = read(path + '/kustomization.yaml');
  const job = JSON.parse(read(path + '/job.json'));
  const reader = read(path + '/diagnostic-reader.yaml');
  const trustedPolicy = read('infra/k8s/flux/platform/local-k3s/harbor-trusted-admission.yaml');
  assert.match(trustedPolicy, /c\.command == \['sleep', '120'\]\s*\|\|\s*c\.command == \['sleep', '21600'\]/u);
  assert.ok(request.includes('diagnostic-reader.yaml'));
  assert.match(reader, /^  name: artifact-reader-r24$/mu);
  assert.ok(reader.includes(manifest.runnerImage));
  assert.ok(reader.includes('claimName: ' + manifest.outputClaim));
  assert.ok(reader.includes('automountServiceAccountToken: false'));
  assert.ok(reader.includes('command: ["sleep", "21600"]'));
  assert.ok(reader.includes('mountPath: /output'));
  assert.equal((reader.match(/readOnly: true/gu) ?? []).length, 2);
  assert.doesNotMatch(reader, /^\s+env(From)?:/mu);
  assert.equal(job.job_name, 'harbor-d1-cbm-live-smoke-r23-20261209');
  assert.equal(job.agents[0].kwargs.cbm_native.enabled, true);
  assert.equal(job.agents[0].kwargs.reasoning_effort, 'xhigh');
  assert.equal(manifest.sourceCommit, '13347d6720e47a768a8c2ad039e1376a25ebb455');
  assert.equal(manifest.questionId, 'D1');
  assert.equal(manifest.runnerImage, 'ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:38ca2c8909739f80f6635331eb1d625697efdc7e272c4a0b7550a3d29c48f2ac');
  assert.equal(manifest.taskImage, 'ghcr.io/chris-madsen/hybrid-rag-cbm-trpc-task@sha256:df8fce16cab8fa5bcdcc2e89b2a2b718e72e98c90a8b704e59fcc1e0819485c8');
  assert.equal(manifest.taskArchiveSha256, '6ff672e02a7f2cda52545ce3acda0585d2f4a4ab2016e4c8b3de1ba7443c95e0');
});
test('R24 pins the observed native CBM session project', () => {
  const path = 'infra/k8s/harbor-sandbox/runs/trpc-image-smoke-20261209-r24-live-d1';
  const job = JSON.parse(read(path + '/job.json'));
  const manifest = JSON.parse(read(path + '/task-manifest.json'));
  const activeQueue = read('infra/k8s/harbor-sandbox/runs/kustomization.yaml');
  assert.equal(job.agents[0].kwargs.cbm_native.project_name, 'workspace-trpc');
  assert.equal(manifest.nativeCbm.projectName, 'workspace-trpc');
  assert.ok(!activeQueue.includes('trpc-image-smoke-20261209-r24-live-d1'));
});


test('R26 retries native CBM D1 through the current Runner digest and retained evidence PVC', () => {
  const path = 'infra/k8s/harbor-sandbox/runs/trpc-image-smoke-20261209-r26-live-d1';
  const manifest = JSON.parse(read(path + '/run-manifest.json'));
  const job = JSON.parse(read(path + '/job.json'));
  const taskManifest = JSON.parse(read(path + '/task-manifest.json'));
  const input = read(path + '/input-configmap.yaml');
  const release = read(path + '/run-helmrelease.yaml');
  const reader = read(path + '/diagnostic-reader.yaml');
  const activeQueue = read('infra/k8s/harbor-sandbox/runs/kustomization.yaml');
  const previous = JSON.parse(read(
    'infra/k8s/harbor-sandbox/runs/trpc-image-smoke-20261209-r25-live-d1/run-manifest.json'));
  assert.ok(!activeQueue.includes('trpc-image-smoke-20261209-r26-live-d1'));
  assert.ok(!activeQueue.includes('trpc-image-smoke-20261209-r25-live-d1'));
  assert.equal(manifest.queueBaseCommit, 'abfeb6892712f276c65739e15559c08fe128917f');
  assert.equal(manifest.sourceCommit, manifest.queueBaseCommit);
  assert.match(manifest.runnerImage, /^ghcr\.io\/chris-madsen\/hybrid-rag-harbor-runner@sha256:[a-f0-9]{64}$/u);
  const runnerDigest = manifest.runnerImage.split('@')[1];
  assert.ok(release.includes('digest: ' + runnerDigest));
  assert.equal(manifest.taskImage, previous.taskImage);
  assert.equal(manifest.taskArchiveSha256, previous.taskArchiveSha256);
  assert.equal(createHash('sha256').update(read(path + '/job.json')).digest('hex'), manifest.jobConfigSha256);
  assert.equal(createHash('sha256').update(read(path + '/task-manifest.json')).digest('hex'), manifest.taskManifestSha256);
  assert.equal(job.environment.kwargs.namespace, manifest.taskNamespace);
  assert.notEqual(manifest.outputClaim, previous.outputClaim);
  assert.equal(job.agents[0].kwargs.cbm_native.project_name, 'workspace-trpc');
  assert.equal(job.agents[0].kwargs.cbm_native.enabled, true);
  assert.match(release, /retain: true/u);
  assert.match(reader, /^  name: artifact-reader-r27$/mu);
  assert.ok(reader.includes(manifest.runnerImage));
  assert.ok(reader.includes('claimName: ' + manifest.outputClaim));
  assert.ok(input.includes(manifest.runnerImage));
  assert.ok(input.includes(manifest.jobConfigSha256));
});


test('R27 retries the frozen native CBM D1 smoke through the attested Runner', () => {
  const path = 'infra/k8s/harbor-sandbox/runs/trpc-image-smoke-20261209-r27-live-d1';
  const manifest = JSON.parse(read(path + '/run-manifest.json'));
  const taskManifest = JSON.parse(read(path + '/task-manifest.json'));
  const job = JSON.parse(read(path + '/job.json'));
  const input = read(path + '/input-configmap.yaml');
  const release = read(path + '/run-helmrelease.yaml');
  const reader = read(path + '/diagnostic-reader.yaml');
  const activeQueue = read('infra/k8s/harbor-sandbox/runs/kustomization.yaml');
  assert.ok(!activeQueue.includes('trpc-image-smoke-20261209-r27-live-d1'));
  assert.ok(!activeQueue.includes('trpc-image-smoke-20261209-r26-live-d1'));
  assert.equal(manifest.queueBaseCommit, 'f935d99663d2bff74b1facb1c24b2ef6c7c6bfcb');
  assert.equal(manifest.sourceCommit, manifest.queueBaseCommit);
  assert.equal(manifest.runnerImage, 'ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:94ddedf9ad198abbf016ce76010632562731a8137df73ee2a363613d01f4b267');
  assert.equal(manifest.taskImage, 'ghcr.io/chris-madsen/hybrid-rag-cbm-trpc-task@sha256:df8fce16cab8fa5bcdcc2e89b2a2b718e72e98c90a8b704e59fcc1e0819485c8');
  assert.equal(manifest.taskArchiveSha256, '6ff672e02a7f2cda52545ce3acda0585d2f4a4ab2016e4c8b3de1ba7443c95e0');
  assert.equal(createHash('sha256').update(read(path + '/job.json')).digest('hex'), manifest.jobConfigSha256);
  assert.equal(createHash('sha256').update(read(path + '/task-manifest.json')).digest('hex'), manifest.taskManifestSha256);
  assert.equal(job.environment.kwargs.namespace, manifest.taskNamespace);
  assert.equal(job.agents[0].model_name, manifest.model);
  assert.equal(job.agents[0].kwargs.reasoning_effort, 'xhigh');
  assert.equal(job.agents[0].kwargs.cbm_native.project_name, 'workspace-trpc');
  assert.equal(job.agents[0].kwargs.cbm_native.source_commit, manifest.taskSourceRevision);
  assert.equal(taskManifest.nativeCbm.projectName, 'workspace-trpc');
  assert.equal(read(path + '/task/tests/test.sh'), read('infra/k8s/harbor-sandbox/runs/d1-verifier.sh'));
  assert.match(release, /retain: true/u);
  assert.ok(release.includes('digest: ' + manifest.runnerImage.split('@')[1]));
  assert.ok(input.includes(manifest.runnerImage));
  assert.ok(input.includes(manifest.jobConfigSha256));
  assert.match(reader, /^  name: artifact-reader-r28$/mu);
  assert.ok(reader.includes(manifest.runnerImage));
  assert.ok(reader.includes('claimName: ' + manifest.outputClaim));
});

test('R25 pins the safe Runner digest and observed native CBM project', () => {
  const path = 'infra/k8s/harbor-sandbox/runs/trpc-image-smoke-20261209-r25-live-d1';
  const manifest = JSON.parse(read(path + '/run-manifest.json'));
  const job = JSON.parse(read(path + '/job.json'));
  const reader = read(path + '/diagnostic-reader.yaml');
  const activeQueue = read('infra/k8s/harbor-sandbox/runs/kustomization.yaml');
  assert.ok(!activeQueue.includes('trpc-image-smoke-20261209-r25-live-d1'));
  assert.equal(manifest.sourceCommit, '0c0447fa14b11efaa0555c2c3b7dc586877664e2');
  assert.equal(manifest.runnerImage, 'ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:ea6c3bcc9e11203b171ede4d8254f9f2841e0aa6dbbca3b7dcae38f2abdc108a');
  assert.equal(manifest.taskImage, 'ghcr.io/chris-madsen/hybrid-rag-cbm-trpc-task@sha256:df8fce16cab8fa5bcdcc2e89b2a2b718e72e98c90a8b704e59fcc1e0819485c8');
  assert.equal(job.agents[0].kwargs.cbm_native.project_name, 'workspace-trpc');
  assert.equal(manifest.taskArchiveSha256, '6ff672e02a7f2cda52545ce3acda0585d2f4a4ab2016e4c8b3de1ba7443c95e0');
  assert.match(reader, /^  name: artifact-reader-r26$/mu);
  assert.ok(reader.includes('claimName: ' + manifest.outputClaim));
});

test('native Harbor smoke evidence separates task reward, activation, visible calls and physical usage', async () => {
  const { assessSmokeEvidence } = await import('../scripts/inspect-harbor-smoke-evidence.mjs');
  const path = 'infra/k8s/harbor-sandbox/runs/trpc-image-smoke-20261209-r27-live-d1';
  const manifest = JSON.parse(read(path + '/run-manifest.json'));
  const jobBytes = Buffer.from(read(path + '/job.json'));
  const taskBytes = Buffer.from(read(path + '/task-manifest.json'));
  const job = JSON.parse(jobBytes);
  const cbm = job.agents[0].kwargs.cbm_native;
  const result = {
    trial_name: 'fixture-trial', finished_at: '2026-12-09T00:00:00Z',
    reward_valid: true, exception_info: null, verifier_result: { rewards: { reward: 1 } },
    config: { agent: job.agents[0], task: job.tasks[0], environment: job.environment },
    agent_result: { n_input_tokens: 10, n_output_tokens: 1 },
  };
  const activation = {
    schemaVersion: 1, status: 'READY', integration: 'upstream-native-hermes',
    version: cbm.version, binarySha256: cbm.binary_sha256, projectName: cbm.project_name,
    sourceCommit: cbm.source_commit, representativeSymbol: cbm.representative_symbol,
    representativeQuery: 'PASS', indexStatus: 'ready', diagnosticsEnabled: true,
    upstreamSkillPresent: true, upstreamHookApproved: true,
    workspaceRootSha256: createHash('sha256').update(cbm.workspace_root).digest('hex'),
    nativeTools: ['search_graph'],
    indexResponseSha256: 'a'.repeat(64), statusResponseSha256: 'b'.repeat(64),
    representativeResponseSha256: 'c'.repeat(64),
  };
  const session = {
    id: 'fixture-session', input_tokens: 10, output_tokens: 1, api_call_count: 2,
    messages: [
      { role: 'user', content: 'fixture question' },
      { role: 'assistant', tool_calls: [{ id: 'call-1', function: { name: 'mcp__codebase_memory_mcp__search_graph' } }] },
      { role: 'tool', tool_call_id: 'call-1', content: 'fixture result' },
      { role: 'assistant', content: 'fixture answer' },
    ],
  };
  const sessionBytes = Buffer.from(JSON.stringify(session) + '\n');
  const assess = overrides => assessSmokeEvidence(manifest, jobBytes, taskBytes, {
    name: result.trial_name, result, activation, sessionBytes, ...overrides,
  });
  const candidate = assess({});
  assert.equal(candidate.status, 'CANDIDATE');
  assert.equal(candidate.taskQuality, 'PASSED');
  assert.equal(candidate.nativeActivation, 'RECEIPT_MATCHED');
  assert.equal(candidate.nativeToolVisibility, 'OBSERVED_UNATTESTED');
  assert.equal(candidate.nativeNamedCallsWithVisibleResult, 1);
  assert.equal(candidate.physicalProviderUsage, 'UNKNOWN');
  assert.equal(candidate.nativeExecutionAttribution, 'UNKNOWN');
  assert.equal(candidate.providerDelivery, 'UNKNOWN');
  assert.equal(candidate.fiveXClaimAllowed, false);
  assert.doesNotMatch(JSON.stringify(candidate), /fixture question|fixture answer|fixture result|fixture-session/u);

  const rewardOnly = assess({ activation: undefined, sessionBytes: undefined });
  assert.equal(rewardOnly.taskQuality, 'PASSED');
  assert.equal(rewardOnly.status, 'BLOCKED');
  assert.equal(assess({ sessionBytes: undefined }).nativeToolVisibility, 'NOT_RUN');
  assert.equal(assess({ activation: { ...activation, sourceCommit: 'f'.repeat(40) } }).status, 'BLOCKED');
  assert.equal(assess({ result: { ...result, exception_info: {} } }).status, 'FAILED');
  assert.equal(assess({ result: { ...result, reward_valid: false } }).taskQuality, 'BLOCKED');
  assert.equal(assess({ result: { ...result, verifier_result: { rewards: { reward: 0 } } } }).status, 'FAILED');
  assert.equal(assess({ result: { ...result, trial_name: 'wrong-trial' } }).reason, 'RESULT_BINDING_INVALID');
  assert.equal(assessSmokeEvidence({ ...manifest, jobConfigSha256: 'a'.repeat(64) }, jobBytes, taskBytes, {}).reason,
    'CONFIG_BINDING_INVALID');
  const noNative = structuredClone(session);
  noNative.messages[1].tool_calls[0].function.name = 'read_file';
  assert.equal(assess({ sessionBytes: Buffer.from(JSON.stringify(noNative)) }).status, 'BLOCKED');
  const incomplete = { ...session, messages: session.messages.slice(0, 2) };
  assert.equal(assess({ sessionBytes: Buffer.from(JSON.stringify(incomplete)) }).status, 'BLOCKED');
  const wrongTool = structuredClone(session);
  wrongTool.messages[1].tool_calls[0].function.name = 'mcp__codebase_memory_mcp__not_installed';
  assert.equal(assess({ sessionBytes: Buffer.from(JSON.stringify(wrongTool)) }).status, 'BLOCKED');
});

test('native smoke inspector rejects an absent or ambiguous retained trial directory', () => {
  const config = join(repositoryRoot, 'infra/k8s/harbor-sandbox/runs/trpc-image-smoke-20261209-r27-live-d1');
  const job = JSON.parse(readFileSync(join(config, 'job.json'), 'utf8'));
  const root = mkdtempSync(join(tmpdir(), 'ace-smoke-evidence-'));
  const output = join(root, job.job_name);
  const cli = join(repositoryRoot, 'scripts/inspect-harbor-smoke-evidence.mjs');
  try {
    mkdirSync(output);
    const inspect = path => spawnSync(process.execPath, [cli, config, path], { encoding: 'utf8' });
    const missing = inspect(output);
    assert.equal(missing.status, 2);
    assert.equal(JSON.parse(missing.stdout).reason, 'TRIAL_COUNT_INVALID');
    mkdirSync(join(output, 'fixture-1'));
    mkdirSync(join(output, 'fixture-2'));
    assert.equal(JSON.parse(inspect(output).stdout).reason, 'TRIAL_COUNT_INVALID');
    assert.equal(JSON.parse(inspect(root).stdout).reason, 'JOB_OUTPUT_IDENTITY_INVALID');
    rmSync(join(output, 'fixture-2'), { recursive: true });
    const outside = join(root, 'outside-result.json');
    writeFileSync(outside, '{}');
    symlinkSync(outside, join(output, 'fixture-1', 'result.json'));
    const linked = inspect(output);
    assert.equal(linked.status, 2);
    assert.equal(JSON.parse(linked.stdout).reason, 'EVIDENCE_UNAVAILABLE');

  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('R28 preserves the frozen D1 task and pins the corrected published Runner', () => {
  const prior = 'infra/k8s/harbor-sandbox/runs/trpc-image-smoke-20261209-r27-live-d1';
  const next = 'infra/k8s/harbor-sandbox/runs/trpc-image-smoke-20261209-r28-live-d1';
  const manifest = JSON.parse(read(next + '/run-manifest.json'));
  const previous = JSON.parse(read(prior + '/run-manifest.json'));
  assert.ok(!read('infra/k8s/harbor-sandbox/runs/kustomization.yaml').includes(manifest.runId));
  assert.equal(manifest.runnerSourceCommit, '1062d503283a9d1810ae6ea0de14e6b955bf88b1');
  assert.equal(manifest.runnerImage, 'ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:4e3ba62c40af429016e870b984035be0305d592f02db973e6f6fe001ee7605a8');
  assert.equal(manifest.runnerPublication, 'https://github.com/chris-madsen/Hybrid-RAG/actions/runs/48408563751');
  assert.notEqual(manifest.runnerImage, previous.runnerImage);
  assert.notEqual(manifest.outputClaim, previous.outputClaim);
  assert.equal(manifest.taskArchiveSha256, previous.taskArchiveSha256);
  assert.equal(manifest.taskManifestSha256, previous.taskManifestSha256);
  assert.equal(manifest.taskImage, previous.taskImage);
  for (const file of ['task.tar', 'task-manifest.json', 'task/task.toml', 'task/instruction.md', 'task/solution/solve.sh', 'task/tests/test.sh']) {
    assert.deepEqual(readFileSync(join(repositoryRoot, next, file)), readFileSync(join(repositoryRoot, prior, file)));
  }
  const job = JSON.parse(read(next + '/job.json'));
  const oldJob = JSON.parse(read(prior + '/job.json'));
  assert.deepEqual(job.agents, oldJob.agents);
  assert.deepEqual(job.tasks, oldJob.tasks);
  assert.equal(job.n_attempts, 1);
  assert.equal(job.n_concurrent_trials, 1);
  assert.equal(job.environment.kwargs.namespace, manifest.taskNamespace);
  assert.match(read(next + '/diagnostic-reader.yaml'), /^  name: artifact-reader-r29$/mu);
  assert.ok(read(next + '/diagnostic-reader.yaml').includes(manifest.outputClaim));
});

test('R29 preserves the frozen D1 task and pins the corrected published Runner', () => {
  const prior = 'infra/k8s/harbor-sandbox/runs/trpc-image-smoke-20261209-r28-live-d1';
  const next = 'infra/k8s/harbor-sandbox/runs/trpc-image-smoke-20261209-r29-live-d1';
  const manifest = JSON.parse(read(next + '/run-manifest.json'));
  const previous = JSON.parse(read(prior + '/run-manifest.json'));
  assert.ok(!read('infra/k8s/harbor-sandbox/runs/kustomization.yaml').includes(manifest.runId));
  assert.equal(manifest.runnerSourceCommit, 'e6536209b9918a97bcebfa8437129d579a240483');
  assert.equal(manifest.runnerImage, 'ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:cf60bd91e85b8e83f33f8589ddaabef140e29fa52dcd08da73002b258edef5bc');
  assert.equal(manifest.runnerPublication, 'https://github.com/chris-madsen/Hybrid-RAG/actions/runs/48433238605');
  assert.notEqual(manifest.runnerImage, previous.runnerImage);
  assert.notEqual(manifest.outputClaim, previous.outputClaim);
  assert.equal(manifest.taskArchiveSha256, previous.taskArchiveSha256);
  assert.equal(manifest.taskManifestSha256, previous.taskManifestSha256);
  assert.equal(manifest.taskImage, previous.taskImage);
  for (const file of ['task.tar', 'task-manifest.json', 'task/task.toml', 'task/instruction.md', 'task/solution/solve.sh', 'task/tests/test.sh']) {
    assert.deepEqual(readFileSync(join(repositoryRoot, next, file)), readFileSync(join(repositoryRoot, prior, file)));
  }
  const job = JSON.parse(read(next + '/job.json'));
  const oldJob = JSON.parse(read(prior + '/job.json'));
  assert.equal(manifest.model, 'openai-codex/gpt-6-luna');
  assert.equal(manifest.reasoningEffort, 'medium');
  assert.deepEqual(job.agents, oldJob.agents.map((agent) => ({
    ...agent, model_name: manifest.model,
    kwargs: { ...agent.kwargs, reasoning_effort: manifest.reasoningEffort },
  })));
  assert.deepEqual(job.tasks, oldJob.tasks);
  assert.equal(job.n_attempts, 1);
  assert.equal(job.n_concurrent_trials, 1);
  assert.equal(job.environment.kwargs.namespace, manifest.taskNamespace);
  assert.match(read(next + '/diagnostic-reader.yaml'), /^  name: artifact-reader-r30$/mu);
  assert.ok(read(next + '/diagnostic-reader.yaml').includes(manifest.outputClaim));
});

test('R30 preserves D1 bytes and uses the separately frozen medium protocol and quota-diagnostic Runner', () => {
  const prior = 'infra/k8s/harbor-sandbox/runs/trpc-image-smoke-20261209-r29-live-d1';
  const next = 'infra/k8s/harbor-sandbox/runs/trpc-image-smoke-20261210-r30-live-d1';
  const previous = JSON.parse(read(prior + '/run-manifest.json'));
  const manifest = JSON.parse(read(next + '/run-manifest.json'));
  assert.ok(!read('infra/k8s/harbor-sandbox/runs/kustomization.yaml').includes(manifest.runId));
  assert.equal(manifest.runnerSourceCommit, 'ad56db6b5ef182ff98af9d2032a5dfcbb9a779bb');
  assert.equal(manifest.runnerImage, 'ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:cecf5c7fdcb4014c294b32ac4c2fabbee97b5e497073faace15baa292c2d6441');
  assert.equal(manifest.runnerPublication, 'https://github.com/chris-madsen/Hybrid-RAG/actions/runs/48445495813');
  assert.notEqual(manifest.outputClaim, previous.outputClaim);
  assert.notEqual(manifest.taskNamespace, previous.taskNamespace);
  assert.equal(manifest.taskArchiveSha256, previous.taskArchiveSha256);
  assert.equal(manifest.taskImage, previous.taskImage);
  for (const file of ['task.tar', 'task/task.toml', 'task/instruction.md', 'task/solution/solve.sh', 'task/tests/test.sh']) {
    assert.deepEqual(readFileSync(join(repositoryRoot, next, file)), readFileSync(join(repositoryRoot, prior, file)));
  }
  const task = JSON.parse(read(next + '/task-manifest.json'));
  const oldTask = JSON.parse(read(prior + '/task-manifest.json'));
  const medium = readFileSync(join(repositoryRoot, 'benchmarks/cbm-savings/native-d1-d5-preregistration-medium-v1.json'));
  assert.deepEqual(task, { ...oldTask, preregistrationSha256: createHash('sha256').update(medium).digest('hex') });
  const job = JSON.parse(read(next + '/job.json'));
  const oldJob = JSON.parse(read(prior + '/job.json'));
  assert.deepEqual(job.agents, oldJob.agents);
  assert.deepEqual(job.tasks, oldJob.tasks);
  assert.equal(job.n_attempts, 1);
  assert.equal(job.n_concurrent_trials, 1);
  assert.equal(job.environment.kwargs.namespace, manifest.taskNamespace);
  assert.equal(manifest.reasoningEffort, 'medium');
  assert.match(read(next + '/diagnostic-reader.yaml'), /^  name: artifact-reader-r31$/mu);
  assert.ok(read(next + '/diagnostic-reader.yaml').includes(manifest.outputClaim));
});

test('all current native image builders bind the same immutable fork source and binary', () => {
  const bootstrap = read('integrations/hermes/ace-workspace-routing/native_bootstrap.py');
  const source = /^PINNED_SOURCE_COMMIT = "([a-f0-9]{40})"$/mu.exec(bootstrap)?.[1];
  assert.ok(source);
  assert.match(bootstrap, /^PINNED_LINUX_AMD64_SHA256 = "[a-f0-9]{64}"$/mu);
  assert.ok(read('nix/codebase-memory.nix').includes('/tar.gz/' + source));
  assert.ok(read('nix/local-environment.nix').includes('import ./codebase-memory.nix'));
  for (const path of ['scripts/build-harbor-runner-image.sh', 'scripts/build-harbor-cbm-trpc-task-image.sh']) {
    const builder = read(path);
    assert.ok(builder.includes('PINNED_SOURCE_COMMIT'));
    assert.ok(builder.includes('codebaseMemorySourceCommit:$codebaseMemorySourceCommit'));
    assert.ok(builder.includes('PINNED_LINUX_AMD64_SHA256'));
  }
  assert.ok(read('Dockerfile.ace').includes('sha256sum --check --status'));
  assert.ok(read('scripts/build-ace-oci.sh').includes('pinned-native-cbm-path.sh'));
});
