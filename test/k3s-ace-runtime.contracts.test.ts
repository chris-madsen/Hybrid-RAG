import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('ACE image requires an operator-supplied pinned base and contains pinned local provider runtimes', async () => {
  const dockerfile = await readFile('Dockerfile.ace', 'utf8');
  assert.match(dockerfile, /^ARG ACE_NODE_IMAGE\nFROM \$\{ACE_NODE_IMAGE\}/mu);
  assert.doesNotMatch(dockerfile, /ACE_AST_GREP_COMMAND|ast-grep/u);
  const manifest = JSON.parse(await readFile('package.json', 'utf8')) as {
    readonly dependencies: Readonly<Record<string, string>>;
    readonly devDependencies: Readonly<Record<string, string>>;
  };
  assert.equal(manifest.dependencies['@ast-grep/cli'], undefined);
  assert.match(manifest.devDependencies['@ast-grep/cli'] ?? '', /^\d+\.\d+\.\d+$/u);
  assert.doesNotMatch(dockerfile, /fastembed|onnxruntime|historical-vector/u);
  const native = dockerfile.split('FROM ace-base AS native-cbm-runtime\n')[1]?.split('FROM native-cbm-runtime AS native-cbm-holdout\n')[0];
  assert.ok(native, 'native target must be independently buildable');
  assert.match(native, /npm install --global codebase-memory-mcp@0\.12\.1/u);
  assert.doesNotMatch(native, /ACE_CODE_RETRIEVAL_MODE|ACE_ENABLE_EXPERIMENTAL_QDRANT|ACE_RERANKER_MODE/u);
  assert.match(native, /USER node/u);
  assert.match(native, /codebase-memory-mcp daemon start; exec node/u);
  assert.doesNotMatch(native, /iproute2/u);
  assert.match(dockerfile.trimEnd(), /FROM native-cbm-runtime AS native-cbm$/u);
  assert.doesNotMatch(native, /python3|pip install|fastembed==|onnxruntime==/u);
  assert.match(dockerfile, /npm ci --ignore-scripts/u);
  assert.match(dockerfile, /npm prune --omit=dev --ignore-scripts/u);
  assert.match(dockerfile, /chmod -R a\+rX \/opt\/ace/u, 'the non-root runtime must read files copied from the private build context');
  assert.match(dockerfile, /USER node/u);
  assert.doesNotMatch(dockerfile, /(?:TOKEN|PASSWORD|PRIVATE_KEY)=\S+/u);
});


test('Bifröst-only deployment never falls back to a retired kubectl tool launcher', async () => {
  await assert.rejects(readFile('infra/k8s/ace-local/ace-' + String.fromCharCode(109, 99, 112) + '.yaml', 'utf8'), { code: 'ENOENT' });
  await assert.rejects(readFile('scripts/kubectl-ace-' + String.fromCharCode(109, 99, 112) + '.sh', 'utf8'), { code: 'ENOENT' });
  const localValues = await readFile('infra/k8s/ace-local/bifrost-values.yaml.in', 'utf8');
  assert.match(
    localValues,
    /initContainers:\n\s+- name: ace-state-permissions[\s\S]*?test ! -L \/var\/lib\/ace[\s\S]*?chmod 0755 \/var\/lib\/ace[\s\S]*?chmod 0700 \/var\/lib\/ace\/cbm-cache/u,
  );
  assert.match(
    localValues,
    /for directory in state artifacts cbm-cache native-home; do[\s\S]*?test ! -L "\$path"[\s\S]*?mkdir -p -- "\$path"[\s\S]*?test -d "\$path"/u,
  );
  assert.match(localValues, /name: ace-state-permissions[\s\S]*?runAsUser: 0/u);
  assert.match(
    localValues,
    /name: ace-state-permissions[\s\S]*?capabilities:[\s\S]*?drop:[\s\S]*?- ALL[\s\S]*?add:[\s\S]*?- CHOWN[\s\S]*?- FOWNER/u,
  );
  assert.match(localValues, /ACE_WORKSPACE_ID\n\s+value: "\$\{ACE_LOCAL_WORKSPACE_ID\}"/u);
  assert.match(localValues, /ACE_BIFROST_WORKSPACE_ID\n\s+value: "\$\{ACE_LOCAL_WORKSPACE_ID\}"/u);
  assert.match(localValues, /ACE_WORKSPACE_ROOT\n\s+value: "\$\{ACE_LOCAL_WORKSPACE_CONTAINER_ROOT\}"/u);
  assert.match(localValues, /ACE_ALLOWED_ROOTS\n\s+value: "\$\{ACE_LOCAL_WORKSPACE_CONTAINER_ROOT\}"/u);
  assert.match(localValues, /mountPath: "\$\{ACE_LOCAL_WORKSPACE_CONTAINER_ROOT\}"\n\s+readOnly: true/u);
  assert.doesNotMatch(localValues, /mountPath: \/workspace\s*$/mu);
  assert.match(localValues, /CBM_CACHE_DIR\n\s+value: \/var\/lib\/ace\/cbm-cache/u);
  assert.match(localValues, /name: ace-state\n\s+mountPath: \/var\/lib\/ace/u);
  assert.match(localValues, /name: ace-state\n\s+persistentVolumeClaim:\n\s+claimName: ace-local-state/u);
  assert.match(localValues, /CBM_RUNTIME_DIR\n\s+value: \/dev\/shm/u);
  assert.match(
    localValues,
    /umask 077[\s\S]*mkdir -p \/var\/lib\/ace\/cbm-cache[\s\S]*chmod 700 \/var\/lib\/ace\/cbm-cache/u,
  );
  assert.doesNotMatch(localValues, /\/dev\/shm\/ace-cbm/u);
  assert.match(localValues, /codebase-memory-mcp daemon start\n\s+exec node/u);
  assert.match(localValues, /startupProbe:/u);
  assert.match(localValues, /failureThreshold: 120/u);
  assert.match(localValues, /periodSeconds: 5/u);
  const http = await readFile('src/transport/context-rpc-http.ts', 'utf8');
  assert.match(http, /isLoopbackContextRpcHost/u);
  assert.match(http, /ACE_CONTEXT_RPC_HOST/u);
});
