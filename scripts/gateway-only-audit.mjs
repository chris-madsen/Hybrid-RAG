#!/usr/bin/env node
// Legacy tool-protocol inventory only. Gateway route enforcement has separate policy gates.
// Construct the obsolete token rather than embedding it in the guard source itself.
import { execFileSync } from 'node:child_process';
import { isAdvisoryDocumentation, readAuditPathBytes, selectAuditPaths } from './read-audit-path.mjs';
const removed = String.fromCharCode(109, 99, 112);
const paths = selectAuditPaths(execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean));
const results = [];
const matcher = new RegExp(removed, 'gi');
// Codebase Memory is a THIRD-PARTY native code-index CLI, not the retired
// model-invoked tool transport. Allow its exact binary name and pinned portable
// Linux release asset while rejecting every other occurrence of the retired token.
const approvedNativeCLI = new RegExp(`(?<![\\w-])codebase-memory-${removed}(?![\\w-])`, 'gi');
// The portable archive exception is the exact reviewed release URL, not
// a basename wildcard usable for another origin, version or suffix.
const approvedNativeRelease = new RegExp(
  String.raw`(?<![\w./-])https://github\.com/DeusData/codebase-memory-${removed}/releases/download/v0\.(?:12\.1|13\.0)/codebase-memory-${removed}-linux-amd64-portable\.tar\.gz(?=$|[\s"'\x60,;)])`,
  'g',
);
// Only maintained lockfiles and canonical, correctly sized SRI fields
// are exempt. Package names, URLs, other fields and malformed digests
// are still scanned. pnpm's canonical inline resolution mapping is a
// separate syntax; never exempt the entire YAML document.
// Exact reviewed upstream integration references only. No path-wide exception.
const nativeHermesReferences = {
  // Exact pinned native search source reference for disposable CBM ranking research only.
  "benchmarks/cbm-savings/apply-native-staged-semantic-repair-experiment.py": [
    'NATIVE_SEARCH_RELATIVE = "src/\u006dcp/\u006dcp.c"',
  ],
  "integrations/hermes/ace-workspace-routing/__init__.py": [
    "\"tools/\u006dcp_tool.py\": \"bd29e0f88dda93c35725323d228c1005aeefd89c\",",
    "\"tools/\u006dcp_tool_common.py\": \"8104ee628cc4658d164cd5a39c2a52e6f69e4ddc\",",
    "\"tools/\u006dcp_tool_scope.py\": \"8f8bf395396a1789f877b7263e88d398e6831206\",",
    "\"tools/\u006dcp_tool_discovery.py\": \"3eb3657d9979c84eb4aa261c2e9d8239b8fc8066\",",
    "\"tools/\u006dcp_tool_registration.py\": \"862a6964aa2a3a3b51e0aee58345169719350930\",",
    "\"tools/\u006dcp_tool_handlers.py\": \"b93fb3b03ea54d564cc17a2efb30d34a36c913e3\",",
    "\"tools/\u006dcp_tool_server_run.py\": \"10141145c39a3cc9f0c262e9db0485e71e4106dd\",",
  ],
  // The trusted Runner forwards only the original CBM stdio process to its task pod.
  // These are exact source lines, not permission for an ACE model-facing tool protocol.
  'scripts/harbor_kubernetes_exec_proxy.py': [
    'if mode not in {"\u006dcp", "hook", "cli", "snapshot"}:',
    'if mode == "\u006dcp":',
    'if mode == "\u006dcp" and input_done.is_set():',
    'parser.add_argument("mode", choices=("\u006dcp", "hook", "cli", "snapshot"))',
  ],
  'test/harbor_kubernetes_exec_proxy_test.py': [
    'def test_native_\u006dcp_runs_the_original_binary_in_the_workspace_with_only_cbm_environment(self):',
    'command = remote_command("\u006dcp", self.environment)',
    'remote_command("\u006dcp", {**self.environment, **mutation})',
  ],
  'scripts/real-provider-evidence.mjs': ["const nativeNames = '\u006dcp__codebase_memory_\u006dcp__';"],
  'test/native-execution-attribution.contracts.test.ts': ["const name = '\u006dcp__codebase_memory_\u006dcp__search_graph';"],
  ".github/workflows/ace-hermes-task-runtime.yml": [
    "uv sync --locked --no-dev --extra \u006dcp --python \"$(command -v python)\""
  ],
  "integrations/hermes/ace-workspace-routing/cbm_policy.py": [
    "_PREFIX = \"\u006dcp__codebase_memory_\u006dcp__\""
  ],
  "integrations/hermes/ace-workspace-routing/native_bootstrap.py": [
    "from tools import \u006dcp_tool",
    "# Hermes PluginContext.call_\u006dcp uses this same native handler factory",
    "from tools.\u006dcp_tool_handlers import _make_tool_handler",
    "if (is_multiplex_active() or \u006dcp_tool._\u006dcp_registry_scope() is not None",
    "config = load_config_readonly().get(\"\u006dcp_servers\", {}).get(NATIVE_ID)",
    "with \u006dcp_tool._lock:",
    "server = \u006dcp_tool._servers.get(NATIVE_ID)",
    "if (\u006dcp_tool._servers.get(NATIVE_ID) is not server",
    "NATIVE_TOOL_PREFIX = \"\u006dcp__codebase_memory_\u006dcp__\"",
    "entries = config.get(\"\u006dcp_servers\")",
    "save_config({\"\u006dcp_servers\": {NATIVE_ID: entry}}, merge_existing=True, strip_defaults=False)",
    "selected = effective[\"\u006dcp_servers\"][NATIVE_ID]",
    "if any(effective[\"\u006dcp_servers\"].get(name) != value",
    'return python, [proxy, "\u006dcp"], shlex.join([python, proxy, "hook"])',
    'save_config({"\u006dcp_servers": {NATIVE_ID: entry}, "hooks": hooks_config},'
  ],
  'scripts/harbor_kubernetes_exec_proxy.py': [
    'if mode not in {"\u006dcp", "hook", "cli", "snapshot"}:',
    'if mode == "\u006dcp":',
    'if mode == "\u006dcp" and input_done.is_set():',
    'parser.add_argument("mode", choices=("\u006dcp", "hook", "cli", "snapshot"))'
  ],
  'test/harbor_kubernetes_exec_proxy_test.py': [
    'def test_native_\u006dcp_runs_the_original_binary_in_the_workspace_with_only_cbm_environment(self):',
    'command = remote_command("\u006dcp", self.environment)',
    'remote_command("\u006dcp", {**self.environment, **mutation})',
    'def test_native_\u006dcp_does_not_wait_for_a_full_stdin_buffer(self):',
    'raise AssertionError("\u004dCP must not buffer until EOF or 64 KiB")',
    'self.assertEqual(_stdio(remote, "\u006dcp"), 0)',
  ],
  "test/hermes-responses-agent-e2e.contracts.test.ts": [
    '"\u006dcp_servers": {native_id: {',
    'effective["\u006dcp_servers"].clear()',
    'server = effective["\u006dcp_servers"][native_id]'
  ],
  "test/hermes_cbm_policy_test.py": [
    "PREFIX = \"\u006dcp__codebase_memory_\u006dcp__\""
  ],
  "test/hermes_native_cbm_probe.py": [
    "binary = Path(raw[\"\u006dcp_servers\"][NATIVE_ID][\"command\"]).resolve(strict=True)",
    "from tools.\u006dcp_tool_content import _truncate_\u006dcp_text_result, _\u004dCP_HARD_RESULT_CAP_CHARS",
    "cap = _\u004dCP_HARD_RESULT_CAP_CHARS",
    "assert _truncate_\u006dcp_text_result(at_cap) == at_cap",
    "capped = _truncate_\u006dcp_text_result(\"A\" + at_cap + \"Z\")",
    "from tools import \u006dcp_tool",
    "from tools.\u006dcp_tool_discovery import discover_\u006dcp_tools",
    "from tools.\u006dcp_tool_lifecycle import shutdown_\u006dcp_servers",
    "names = discover_\u006dcp_tools([NATIVE_ID])",
    "assert discover_\u006dcp_tools([NATIVE_ID]) == []",
    "assert bootstrap.NATIVE_TOOL_PREFIX + \"search_graph\" in discover_\u006dcp_tools([NATIVE_ID])",
    "matching = [server for server in \u006dcp_tool._servers.values() if server.name == NATIVE_ID]",
    "prefix = \"\u006dcp__codebase_memory_\u006dcp__\"",
    "shutdown_\u006dcp_servers(names={NATIVE_ID})",
    "effective = load_config_readonly()[\"\u006dcp_servers\"][NATIVE_ID]"
  ],
  "test/hermes_native_cbm_source_view.py": [
    "from tools.\u006dcp_tool_discovery import discover_\u006dcp_tools",
    "from tools.\u006dcp_tool_lifecycle import shutdown_\u006dcp_servers",
    "prefix = \"\u006dcp__codebase_memory_\u006dcp__\"",
    "assert prefix + \"search_graph\" in discover_\u006dcp_tools([NATIVE_ID])",
    "shutdown_\u006dcp_servers(names={NATIVE_ID})"
  ],
  'benchmarks/cbm-savings/typescript-d1-d5.json': [
    "\"delivery\": \"Hermes -> Bifröst native Responses via the pinned Gateway; original Codebase Memory tools, skill and hook through native Hermes stdio \u004d\u0043\u0050; local pre-indexed project\""
  ]
};
const lockfiles = new Set(['package-lock.json', 'typespec/package-lock.json', 'pnpm-lock.yaml']);
const opaqueIntegrity = (line, path) => {
  const match = path === 'pnpm-lock.yaml'
    ? /^[ \t]+resolution: \{integrity: sha(256|512)-([A-Za-z0-9+/]+={0,2})\}[ \t]*$/u.exec(line)
    : /^[ \t]*"integrity":[ \t]*"sha(256|512)-([A-Za-z0-9+/]+={0,2})"[ \t]*,?[ \t]*$/u.exec(line);
  if (!match) return false;
  const bytes = Buffer.from(match[2], 'base64');
  return bytes.length === (match[1] === '256' ? 32 : 64)
    && bytes.toString('base64') === match[2];
};
for (const path of paths) {
  const bytes = readAuditPathBytes(path);
  if (bytes === null) continue;
  const pathMatch = matcher.test(path);
  matcher.lastIndex = 0;
  const binary = bytes.includes(0);
  const lines = binary ? [] : bytes.toString('utf8').split('\n');
  const hits = [];
  for (let i = 0; i < lines.length; i++) {
    matcher.lastIndex = 0;
    // Pin integrity hashes are opaque bytes, not protocol references. Never
    // mutate a checked-in SRI digest solely because its base64 contains a
    // three-letter substring. The exception is restricted to this exact field.
    if (lockfiles.has(path) && opaqueIntegrity(lines[i], path)) continue;
    const nativeReferencesRemoved = lines[i]
      .replace(approvedNativeRelease, 'approved-native-release')
      .replace(approvedNativeCLI, 'codebase-memory-native-cli');
    if (matcher.test(nativeReferencesRemoved)
      && !nativeHermesReferences[path]?.includes(lines[i].trim())) hits.push(i + 1);
  }
  if (pathMatch || hits.length) results.push({
    path, fileNameMatch: pathMatch, count: hits.length, lines: hits.slice(0, 20),
    advisory: isAdvisoryDocumentation(path),
  });
}
const byArea = {};
for (const record of results) {
  const area = record.path.split('/')[0];
  byArea[area] = (byArea[area] ?? 0) + 1;
}
const blocking = results.filter((record) => !record.advisory);
const advisory = results.filter((record) => record.advisory);
console.log(JSON.stringify({ scanned: paths.length, matchingFiles: results.length, byArea, matches: results,
  blockingFiles: blocking.length, advisoryFiles: advisory.length, enforcement: 'report-only' }));
if (advisory.length) console.warn('[gateway-audit] Advisory documentation findings: ' + advisory.length);
// Owner decision: the obsolete protocol name is not a forbidden dependency,
// tool name or byte pattern. Real model egress is enforced by Bifrost/ACE
// per-send admission and native Responses route tests, not this inventory.
// Retain stable report fields for consumers; findings never fail this command.
if (blocking.length) console.warn('[gateway-audit] Informational legacy protocol findings: ' + blocking.length);
