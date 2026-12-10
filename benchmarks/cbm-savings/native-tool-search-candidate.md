# Matched native Tool Search experiment

This is an opt-in Harbor R&D candidate. The existing default is off. Use the existing candidate packager with `--native-answer --tool-search-mode eager-core-manifest` and an immutable published Runner containing the change. The original task/source, benchmark order and historical files are unchanged. Both arms receive the same tool-search mode, which is frozen in the run manifest and job hashes. No queue entry is created by packaging.

## Offline validation

The actual pinned Hermes client and released native CBM v0.13.0 were exercised on an isolated public two-function Python fixture. The existing ACE native bootstrap configured all 12 approved single-project tools and its existing CbmFirstPolicy was attached via Hermes's native plugin context. Run with the pinned Hermes environment and source on PYTHONPATH:

```sh
PYTHONPATH=/path/to/pinned/hermes /path/to/venv/bin/python \
  test/hermes_native_tool_search_policy_probe.py --native /path/to/original/cbm
```

Local run: 12 tools discovered, direct and deferred search_graph result payloads identical (402 wrapped bytes), foreign-project request blocked by ACE policy, baseline bridge scope rejected CBM, pre/post outcomes correlated with zero pending calls. One native tool_describe result was 1,988 bytes. These measurements are not provider token usage or an estimate of end-to-end latency. The isolated native policy callbacks and native stdio server were real; no provider, Kubernetes task pod, Bifrost egress, live account or production deployment was involved.

The cohort and semantic review unit tests passed 21/21. New mode, original mode, hash-bound job parity, and a mismatch with recalculated hashes are covered. The review binds matched shared agent settings and reports a diagnostic ratio of Harbor input plus output tokens; an accepted-task ratio is emitted only when both answers receive a manual PASS. Reviewer independence remains unverified.

See the separate schema-footprint research PR #806: 25,380 to 12,993 bytes in the treatment tool array, 9,710 bytes unchanged in the baseline. Actual model tokens, cache behavior, semantic quality and cost must still be measured in matched live trials. No fivefold savings or production certification is claimed.
