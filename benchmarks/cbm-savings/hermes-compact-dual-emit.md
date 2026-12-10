# Native Hermes dual-emission compaction experiment

Candidate only. Do not apply to a deployed runner or change its pinned Hermes source. The upstream Hermes source is MIT licensed; see ../../patches/hermes/LICENSE. The two original files were checked byte-for-byte against raw upstream at 4d04303818b61bf3aa09278af48356315515965b (v0.22.4):
- tools/mcp_tool_handlers.py Git blob b93fb3b03ea54d564cc17a2efb30d34a36c913e3
- tests/tools/test_mcp_structured_content.py Git blob cd5bd4e25c240b90f43b89b2513081e798006d19

The native handler already deduplicates MCP text/structuredContent but normally embeds the remaining serialized JSON in a JSON string. The candidate uses one smaller multiline object envelope only for registered agent tools, one canonical text block with strictly equivalent structured content, no changed/sanitized/truncated text, valid JSON, no duplicate keys, no line beyond the native configured read limit, and at least 256 characters. Direct plugin calls, tiny results, errors, multiple blocks, noncanonical JSON, incompatible values, cap/truncation and long lines retain the upstream behavior. Native spillover is unchanged: a non-string result envelope is persisted verbatim; multiline serialization makes these selected results pageable. No trust wrapper or routing code is modified.

Patch SHA-256 c0665cb2cb72781f0577053bc6d40af5af863491e692bd3139370553ae71e110.

## Reproduction

In a disposable copy of the exact pinned Hermes checkout, using its own Python environment (never a live credential/profile):
```sh
git apply --check /path/to/Hybrid-RAG/benchmarks/cbm-savings/hermes-compact-dual-emit.patch
git apply /path/to/Hybrid-RAG/benchmarks/cbm-savings/hermes-compact-dual-emit.patch
PYTEST_DISABLE_PLUGIN_AUTOLOAD=1 python -m pytest --confcutdir tests/tools -q tests/tools/test_mcp_structured_content.py
HERMES_HOME=/new/private/probe-home PYTHONPATH="$PWD" python /path/to/Hybrid-RAG/benchmarks/cbm-savings/hermes-compact-dual-emit-probe.py
```

Local isolated results: 20/20 upstream structured-content tests pass (root conftest excluded; local fixture tests only). Exact changed native renderer, existing spillover and trust wrapper also exercised: 57,916 -> 52,916 bytes for a 1,000-row fixture, archive exactly 52,916 bytes, every line within the configured limit; parsed data, metadata, fallback shapes and untrusted-delimiter neutralization preserved. The full Hermes suite and live provider were not run.

## Historical D2 counterfactual, not a provider measurement

For the retained cbm-medium-20261210-d2dispatch013 CBM session, reconstruct single canonical dual-emits from the nine persisted JSON object results and run the actual candidate helper with the default 2,000-character line limit. The persisted wrapper remains in the byte total. The pre-render raw MCP envelopes are not retained, so this is a conditional serialization comparison, not observed provider tokens or proof of original per-call metadata.

| Tool | Original envelope bytes | Candidate bytes |
|---|---:|---:|
| list_projects | 190 | 190 |
| index_status | 3140 | 3034 |
| search_graph | 463 | 439 |
| trace_path | 1491 | 1455 |
| get_code_snippet | 1310 | 1243 |
| search_graph | 740 | 713 |
| get_code_snippet | 3909 | 3909 |
| get_code_snippet | 1098 | 1053 |
| check_index_coverage | 27462 | 27462 |

Six of nine qualify. Wrapped total 43,098 -> 42,793 bytes (305 bytes, 0.71% reduction). The large coverage result contains a very long nested diagnostic string and correctly stays unchanged. Two non-JSON search_code results are outside this calculation. The unconstrained JSON rewrite's larger theoretical saving does not justify breaking line pagination or data preservation.

**Disposition:** retain the tested patch as a separate experiment, not as a runtime dependency. Prioritize native scope reduction, accurate callable/alias resolution, and matched actual D2 quality and usage. Do not claim a token saving or 5x factor from these byte observations.
