# Native Hermes Tool Search: offline D2 schema-footprint probe

## Question

Can native progressive tool disclosure remove the recurring CBM tool-schema overhead without changing the existing baseline tools or adding an ACE tool server?

The historical D2 run used native Hermes v0.22.4, CBM v0.13.0 and a fixed six-tool baseline plus 12 authorized single-project CBM tools. The trusted adapter explicitly disables Tool Search in both arms. The reference experiment uses the original pinned Hermes source/environment from the skill-wire audit and the released CBM v0.13.0 binary, rather than a new agent runtime. It does not modify the Harbor adapter or its config.

## Reproduction

Use a disposable, pinned Hermes Python environment with the Hermes source directory on PYTHONPATH and the original CBM release executable. The environment must contain the pinned Hermes dependencies; the local probe needed the locked snowballstemmer 3.1.1 and psutil 7.2.2 wheels in its isolated dependency directory.

```sh
PYTHONPATH=/path/to/pinned/hermes /path/to/venv/bin/python \
  benchmarks/cbm-savings/hermes-tool-search-schema-probe.py \
  --cbm-binary /path/to/pinned/codebase-memory-mcp
```

The probe obtains the actual native MCP `tools/list` response, filters the original analysis surface to the single-project authorized 12 tools (excluding cross-project `compare_graphs`), converts via the upstream Hermes schema converter, and assembles the actual terminal/file schemas. Its temporary profile uses `defer: []`. Registry handlers deliberately refuse execution. The probe uses upstream Responses transport to measure its projected tools array; it does not call the SDK/provider, Bifrost, or an MCP tool handler. It checks every CBM deferred description and parameter schema, baseline byte-equivalent tool-array projection for eager-core settings, and native unwrap/scope behavior in isolated treatment and baseline registries.

## Measured result

Local offline run, 2026-12-10, context length 500,000. Compact UTF-8 bytes of the projected Responses tools array (not provider tokens or a full HTTP body):

| Mode | Baseline bytes | CBM bytes | Deferred CBM / total |
| --- | ---: | ---: | ---: |
| Off (existing) | 9,710 | 25,380 | 0 / 0 |
| Default on, manifest auto | 10,395 | 11,570 | 12 / 13 |
| Default on, manifest off | 10,082 | 10,083 | 12 / 13 |
| Eager core (defer: []), manifest auto | 9,710 | 12,993 | 12 / 12 |
| Eager core (defer: []), manifest off | 9,710 | 11,608 | 12 / 12 |

Default assembly also defers process_manage, so it changes the baseline surface. The eager-core configuration retains the existing six baseline tools byte-equivalently. With its normal manifest the incremental CBM schema footprint falls from 15,670 to 3,283 bytes (79.0%); the complete treatment schema array falls by 48.8%. Turning off the manifest reduces the array further, but may impose additional tool discovery calls and should not be assumed preferable.

The scope probe verified that a deferred search_graph call unwraps to the original MCP tool name and args in the authorized treatment session, and is blocked by native session scope in the baseline. This is not a real ACE authorization or live tool-dispatch test. The original source also aliases the reserved Responses tool_search name on the wire and unwraps single local calls before plugin hooks. The native bridge refuses local multi-tool batches; no new parallel batch behavior is assumed.

## Recommendation and acceptance boundaries

Use the native eager-core manifest variant as the first research candidate, with identical configuration in both matched benchmark arms. Do not silently enable it in the runtime. First verify real approved and rejected CBM project calls through Hermes's native bridge and the actual ACE scope/guard hooks, error handling, spillover, physical final-wire admission and tool-call correlation. Then run the existing Harbor matched D2 task and its independent semantic review, counting all model and tool calls including discovery/describe, cached and uncached input, output/reasoning, latency, and accepted-task cost. The baseline must remain strong and no CBM tool can be removed or graph evidence truncated for the comparison.

This is research evidence only. No dependency, production setting, deployment, provider route, historical benchmark artifact or acceptance contract changes. No token-savings claim; the observed schema footprint reduction may be offset by additional discovery turns or caching.
