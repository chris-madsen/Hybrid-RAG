# Matched native Tool Search experiment

New Harbor runs default to native ATIF answers and eager-core-manifest Tool Search in both arms. Use the existing candidate packager with the immutable Runner and task metadata from the same attested publication. New packages bind the exact shared native binary and source commit; do not carry the historic task image or CBM binary forward. Explicit controls use `--tool-search-mode off` and, only when reproducing the old answer protocol, `--no-native-answer`. Historical manifests without an explicit mode must retain their original immutable Runner and driver; they are not replayed with the new default. The original task/source, benchmark order and historical files are unchanged. Both arms receive the same tool-search mode, which is frozen in the run manifest and job hashes. No queue entry is created by packaging.

## Offline validation

The actual pinned Hermes client and released native CBM v0.13.0 were exercised on an isolated public two-function Python fixture. The existing ACE native bootstrap configured all 12 approved single-project tools and its existing CbmFirstPolicy was attached via Hermes's native plugin context. Run with the pinned Hermes environment and source on PYTHONPATH:

```sh
PYTHONPATH=/path/to/pinned/hermes /path/to/venv/bin/python \
  test/hermes_native_tool_search_policy_probe.py --native /path/to/original/cbm
```

Local run: 12 tools discovered, direct and deferred search_graph result payloads identical (402 wrapped bytes), foreign-project request blocked by ACE policy, baseline bridge scope rejected CBM, pre/post outcomes correlated with zero pending calls. One native tool_describe result was 1,988 bytes. These measurements are not provider token usage or an estimate of end-to-end latency. The isolated native policy callbacks and native stdio server were real; no provider, Kubernetes task pod, Bifrost egress, live account or production deployment was involved.

The cohort and semantic review unit tests passed 21/21. New mode, original mode, hash-bound job parity, and a mismatch with recalculated hashes are covered. The review binds matched shared agent settings and reports a diagnostic ratio of Harbor input plus output tokens; an accepted-task ratio is emitted only when both answers receive a manual PASS. Reviewer independence remains unverified.

See the separate schema-footprint research PR #806: 25,380 to 12,993 bytes in the treatment tool array, 9,710 bytes unchanged in the baseline. Actual model tokens, cache behavior, semantic quality and cost must still be measured in matched live trials. No fivefold savings or production certification is claimed.
