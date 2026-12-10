---
date: 2026-12-10
repository: chris-madsen/Hybrid-RAG
branch: main
commit: 14ef0dcea9417876be118d3e23a74e4c786c8374
status: partial
---

# Research: native Hermes request replay, proactive pruning, and CBM re-export coverage

## Scope and provenance

Continue the retained-trajectory audit ([previous research](hermes-retained-trajectory-audit-20261210.md)) after its merge in #821. ACE main was 14ef0dcea9417876be118d3e23a74e4c786c8374 at both entry and exit; CBM main was 5bfa8b35a187cd32c9c72a8a6e44010a0af06939. Native CBM v0.13.0 semantic index version 28 static executable SHA-256 bd744e8a44aa4b2ac5fe0ebf369d0582e3461d749f3ddfa4c3447c5a2f4ef76c. The local native Hermes tool-search and Responses transport implementation was previously hash-matched to the retained Runner. Native upstream code was used unmodified.

Research only: existing read-only artifact readers, private temporary fixture/cache directories, no model requests, no Gateway changes, no runtime deployment, no modification of retained evidence, no shared worktree switch. Historical D1/D2 provenance is in the previous audit. No independent quality grade, measured provider token saving, or 5x acceptance.

## R-01. TypeScript static CALLS coverage on the latest native binary

First isolate a minimal case: leaf.ts exports target; barrel.ts re-exports target as renamed; main.ts imports both direct target and renamed via barrel. The native fast index returned a single CALLS edge direct -> target, not viaBarrel -> target, and unresolved_calls_count=1. Indexing and the query both returned exit 0. This independently reproduces #819's retained limitation.

Expanded matrix: eleven statically resolvable call sites. Run in an isolated temporary directory on the same host, with fresh HOME/XDG/CBM cache and runtime directories, using the exact pinned static binary. No existing workspace/index touched.

```python
files = {
    'package.json': '{"name":"fixture","type":"module","private":true,"workspaces":["packages/*"]}\n',
    'tsconfig.json': '{"compilerOptions":{"module":"ESNext","moduleResolution":"Bundler","baseUrl":".","paths":{"@fixture/leaf":["src/leaf.ts"],"@fixture/barrel":["src/renamed.ts"],"@fixture/pkg":["packages/pkg/src/index.ts"]}},"include":["src/**/*.ts","packages/**/*.ts"]}\n',
    'src/leaf.ts': 'export function target(): number { return 7; }\n',
    'src/same.ts': "export { target } from './leaf';\n",
    'src/renamed.ts': "export { target as renamed } from './leaf';\n",
    'src/star.ts': "export * from './leaf';\n",
    'src/hop.ts': "export { renamed as twice } from './renamed';\n",
    'packages/pkg/package.json': '{"name":"@fixture/pkg","version":"1.0.0","type":"module","exports":"./src/index.ts"}\n',
    'packages/pkg/src/impl.ts': 'export function packageTarget(): number { return 9; }\n',
    'packages/pkg/src/index.ts': "export { packageTarget as exposed } from './impl';\n",
    'src/main.ts': """import { target } from './leaf';
import { target as directAlias } from './leaf';
import { target as sameExport } from './same';
import { renamed } from './renamed';
import { target as starExport } from './star';
import { twice } from './hop';
import * as leafNs from './leaf';
import * as barrelNs from './renamed';
import { target as pathTarget } from '@fixture/leaf';
import { renamed as pathBarrel } from '@fixture/barrel';
import { exposed } from '@fixture/pkg';
export function direct() { return target(); }
export function viaImportAlias() { return directAlias(); }
export function viaSame() { return sameExport(); }
export function viaRename() { return renamed(); }
export function viaStar() { return starExport(); }
export function viaHop() { return twice(); }
export function viaNamespace() { return leafNs.target(); }
export function viaBarrelNamespace() { return barrelNs.renamed(); }
export function viaPath() { return pathTarget(); }
export function viaPathBarrel() { return pathBarrel(); }
export function viaPackage() { return exposed(); }
""",
}
```

Fixture SHA-256 of Python json.dumps(files, sort_keys=True).encode(): 9488269043a62ba319acff4219b67dbe7ec0356dda9efa7b53180c2070b52f49. Materialize those files into a new repo directory. Use the actual CBM binary with --ui=false cli --quiet index_repository and JSON args {"repo_path": "<isolated repo>", "name": "fixture", "mode": "fast"}. Then query_graph with args {"project":"fixture","query":"MATCH (a)-[:CALLS]->(b) RETURN a.qualified_name, b.qualified_name","format":"json","max_rows":100}. Both exited 0; returned=4, total=4, total_relation=eq, has_more=false, truncated=false. The indexed status reports 14 files, 35 nodes, 52 total edges, zero skipped/partial/unusable files and one unresolved call.

| Caller (fixture.src.main.*) | Expected callee | Observed |
| --- | --- | --- |
| direct | fixture.src.leaf.target | present |
| viaImportAlias | fixture.src.leaf.target | present |
| viaSame | fixture.src.leaf.target | missing |
| viaRename | fixture.src.leaf.target | missing |
| viaStar | fixture.src.leaf.target | missing |
| viaHop | fixture.src.leaf.target | missing |
| viaNamespace | fixture.src.leaf.target | present |
| viaBarrelNamespace | fixture.src.leaf.target | missing |
| viaPath | fixture.src.leaf.target | present |
| viaPathBarrel | fixture.src.leaf.target | missing |
| viaPackage | fixture.packages.pkg.src.impl.packageTarget | missing |

All four returned CALLS rows were among the expected rows; seven expected edges were absent. This is a deliberately difficult static fixture, not a population-wide recall estimate, nor proof of full call-graph precision. The single unresolved_calls_count cannot be treated as an exhaustive missing-edge counter here. The underlying resolver cause and exact semantics of that diagnostic counter have not been traced yet. No compiler execution, alternate index modes, ambiguous/cyclic exports or worker parity tests were run in this slice. The package case includes an explicit tsconfig mapping; it is not evidence that bare workspace package resolution without paths fails.

## R-02. Counterfactual request projection on the retained D1 trajectory

Run cbm-medium-20261210-fork-latest, D1 CBM trial jobs/cbm-medium-01-d1-r1-cbm/r1__WK4jUCw/agent/hermes-session.jsonl, SHA-256 236a70c915316c3e62dca95e1b21fd0faff3d23f7bb74a2040973375c00ba130. Read through the existing read-only artifact reader for claim ace-harbor-output-1e5bd98c116cf338; verified hash before parsing. No raw session or credential fields republished.

Native CBM v28 schema discovery and conversion use the existing [schema probe](hermes-tool-search-schema-probe.py) unchanged except for an in-memory replay extension immediately before its report print. The original probe verifies all 12 tools, scope unwrap and byte-equivalent six-tool baseline. The replay uses the actual stored system_prompt, messages and tool_names metadata. All rows use the same stored prompt; only role, content, tool_calls and tool_call_id fields are retained for this replay, with no opaque reasoning items observed in D1. The stored prompt excludes ephemeral skill content; full original HTTP payload, request overrides, transport metadata and provider tokenization are not reproduced.

Replay definition, using the probe's already constructed all_defs, cbm_names, assembly and native ResponsesApiTransport:

```python
import copy
j = json.loads(raw)  # hash-verified retained D1 session above
msgs = [{k: m[k] for k in ('role','content','tool_calls','tool_call_id')
         if m.get(k) is not None} for m in j['messages']]
historical = json.loads(j['tool_names'])['tools']
_, deferred = assembly(all_defs, 'on', 'auto', [])
assert [m['role'] for m in msgs] == [
    'user','assistant','tool','assistant','tool','assistant','tool',
    'assistant','tool','tool','tool','assistant','tool','tool','assistant']
skip_search = [msgs[0]] + msgs[5:]
direct = copy.deepcopy([msgs[0]] + msgs[7:])
for m in direct:
    for c in m.get('tool_calls', []):
        f = c['function']
        if f['name'] == 'tool_call':
            calls = json.loads(f['arguments'])['calls']
            assert len(calls) == 1 and calls[0]['name'] in cbm_names
            f.update(name=calls[0]['name'],
                     arguments=json.dumps(calls[0]['arguments'],
                                          separators=(',', ':'), ensure_ascii=False))
def compact(x):
    return json.dumps(x, ensure_ascii=False, separators=(',', ':')).encode()
def replay(rows, defs):
    totals, keys, old = [], set(), None
    for i, m in enumerate(rows):
        if m['role'] != 'assistant': continue
        request = ResponsesApiTransport().build_kwargs(
            'gpt-6-luna', rows[:i], tools=defs, instructions=j['system_prompt'],
            provider='openai-codex',
            base_url='http://bifrost.invalid/chatgpt_passthrough/backend-api/codex',
            is_codex_backend=True, reasoning_config={'effort':'medium','enabled':True},
            session_id='offline-replay')
        assert request['store'] is False
        items = request['input']
        if old is not None: assert items[:len(old)] == old
        keys.add(request.get('prompt_cache_key'))
        totals.append(len(compact({k:request[k] for k in ('instructions','input','tools')})))
        old = items
    assert len(keys) == 1 and None not in keys
    return totals
```

The executed probe additionally normalized each substantive call into (call ID, underlying name, arguments) and asserted identical ordered lists across all three histories, identical tool result content keyed by call ID, and identical final answer. There were five substantive calls. All twelve v28 CBM schemas recover, and baseline wire tools remain unchanged. The native transport projected the following compact JSON sizes (UTF-8 bytes), not measured tokens:

| Variant | Logical model calls | Per-request projection bytes | Sum |
| --- | ---: | --- | ---: |
| Historical stored deferred schemas | 6 | 24689, 25520, 28135, 33322, 37217, 42487 | 191370 |
| v28 deferred, same history | 6 | 24079, 24910, 27525, 32712, 36607, 41877 | 187710 |
| v28 deferred, omit both search rounds | 4 | 24079, 29266, 33161, 38431 | 124937 |
| v28 eager direct, omit all discovery/describe | 3 | 36451, 40160, 45364 | 121975 |

Latest matched projection: removing the two search rounds reduces cumulative bytes by 33.44%; eager direct by 35.02%. Eager direct is only 2.37% below the optimized deferred replay despite its larger static tool array (25,347 vs 12,975 bytes). Both alternative histories are counterfactual, with model actions held fixed; a real model may choose different tools, calls and answers. The deferred replay deliberately retains the original historical describe result (including the unused snippet schema). No simulated provider response or token estimator was used. No network request was performed.

## R-03. Native prompt-cache behavior in the replay

Each variant's native Responses build_kwargs kept a single stable prompt_cache_key over all requests. Each next projected input array contained the entire previous input array as an identical prefix. The original Hermes transport implements a content-addressed key over scope, instructions and name-sorted tool schemas; native source agent/transports/codex.py:428-447, 750-805. Tool schema or instruction changes can change that key; stable within-variant keys do not imply shared cache across modes or sessions. The retained D1 already reported 77.37% cached gross input. No actual provider cache hits or physical per-send prefix hashes were observed in the counterfactual. This native stateless projection uses store:false and does not rely on previous_response_id.

## R-04. Native deterministic proactive pruning on three retained sessions

Native source hermes_cli/config_defaults.py:601-646, agent/context_compressor.py:3153-3323, agent/context_compressor_prune.py:28-134. Defaults: proactive_prune_tokens=0 (disabled), protect_last_n=20, min_result_chars=8000, min_reclaim_tokens=4096. Proactive pruning is independent of full compression. It may demote old unique results into summaries and break the prompt-cache prefix. Micro-compaction is off by default; full summarizer compaction and server compaction were not executed here.

Read the D1 and two D2 retained sessions from the existing readers. Verify SHA-256 before parsing (D2 baseline 20c7abf2c61e5b37cf901b6684542a39b3056cbe1e518e88ebd89260e01d8c38; D2 CBM 9dce3ece03c3f6a1a331ce2b02fc1b35bd34c63a1f58addbf0679466ea02ad91). Strip the final assistant row to represent the last pre-answer history. Use native ContextCompressor.prune_tool_results_only, with the native constructor's context length mocked at 500,000, in a fresh temporary Hermes profile without a session DB. All original rows remained unmodified and call envelopes/IDs identical. Only native rough history estimates are used to quantify reclaim, not provider tokens.

```python
from unittest.mock import patch
from agent.context_compressor import ContextCompressor, _estimate_msg_budget_tokens
rows = [{k:m[k] for k in ('role','content','tool_calls','tool_call_id','api_content')
         if m.get(k) is not None} for m in j['messages']][:-1]
anchor = json.loads(j['model_config']).get('_usage_anchor', {}).get('prompt_tokens')
for kwargs, usage in [
    ({}, anchor),
    ({'proactive_prune_tokens':48000}, anchor),
    ({'proactive_prune_tokens':48000}, 120000),
    ({'proactive_prune_tokens':1,'proactive_prune_min_result_chars':200,
      'proactive_prune_min_reclaim_tokens':0,'protect_last_n':4}, 120000),
]:
    with patch('agent.context_compressor.get_model_context_length', return_value=500000):
        c = ContextCompressor(model='gpt-6-luna', quiet_mode=True, **kwargs)
    out, n = c.prune_tool_results_only(rows, current_tokens=usage)
    reclaimed = sum(map(_estimate_msg_budget_tokens,rows))-sum(map(_estimate_msg_budget_tokens,out))
    print(n, reclaimed)
```

| Retained pre-answer history | Rows | Maximum tool result chars | Last prompt anchor | Default / opt-in actual / opt-in forced 120k (changed rows) | Aggressive diagnostic: changed rows / content bytes / native rough token estimate reclaimed |
| --- | ---: | ---: | ---: | --- | --- |
| D1 CBM | 14 | 4302 | 11327 | 0 / 0 / 0 | 5 / 8237 / 2058 |
| D2 baseline | 27 | 4320 | 12449 | 0 / 0 / 0 | 9 / 20309 / 5076 |
| D2 CBM | 19 | 10779 | 19110 | 0 / 0 / 0 | 10 / 23916 / 5982 |

The ordinary opt-in configuration does not fire on these histories even when the usage input is artificially raised to 120k. The aggressive settings are intentionally not a deployment candidate or measured improvement: they replace distinct source evidence and search/coverage results with short summaries, e.g. D2 CBM's 10779-character result becomes a 140-character summary. This demonstrates possible loss of unique in-context evidence and a cache-breaking rewrite, not lossless compression. No summary-based model call, task success or cache reacquisition measured.

## Evidence ledger / unresolved items

| Experiment | Status | Limits |
| --- | --- | --- |
| v28 minimal and 11-case isolated native fast index / exact CALLS query | PASS execution; 7 expected edges missing | Synthetic fixture, no general recall claim; resolver cause unverified |
| Native v28 schema and Responses replay | PASS offline; assertions and byte sums observed | No provider tokens, live actions or physical wire |
| Native proactive prune replay | PASS execution | Only three short sessions; aggressive variant lossy |
| Long task compression, matched live eager/deferred comparison, semantic grading, broader holdouts | NOT-RUN | Requires distinct frozen inputs and new trial evidence |
| Current Gateway startup fix / provider metering | Out of scope | Other worker owns Gateway work |

All historical files remain immutable. The companion experiment plan is separate from these factual findings.
