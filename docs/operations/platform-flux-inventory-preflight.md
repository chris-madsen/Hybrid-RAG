# F05 Flux policy ownership inventory preflight

Before scheduling transfer of admission policies into the new prune-owned Flux
child, observe the existing ownership with an explicit kubeconfig:

```bash
node scripts/platform-flux-inventory-preflight.mjs --kubeconfig "$HOME/.config/ace/local-kubeconfig"
```

This command is **read-only**. The optional `--snapshot FILE` mode works with
sanitized `kubectl -n flux-system get kustomizations -o json` inventory fixtures.
It checks root `prune:false`, child `prune:true`, current
`observedGeneration`, matching applied revisions, non-overlapping inventory
IDs, exact policy/binding families and the trusted artifact-reader NetworkPolicy.
The existing candidate isolation family must belong to the child. Both legacy
families may be root- or child-owned during transfer. The child inventory must
contain only its marker and the expected complete families. Missing or split
pairs, unknown admission policies, stale revisions and overlap fail closed.

**PASS proves only the observed inventory partition**. The transfer state
(`NOT_RUN`, `PARTIAL`, `INVENTORY_OBSERVED`) is reported separately from
live admission and rollback proof. Inspect actual UIDs, specs and SSA field
managers and prove positive/negative admission and isolated pruning before
claiming rollout acceptance. Do not merge a migration on preflight alone.

Offline regression: `node --test test/local-environment.flux-inventory.test.mjs`.
Runtime impact: NO_RUNTIME_EFFECT.

**Observed live regression (2026-12-09):** Flux encodes cluster-scoped VAP/Binding inventory IDs with an initial underscore for the absent namespace. Earlier fixture data omitted that underscore, producing a false BLOCKED result on an otherwise current, nonoverlapping cluster. This parser now matches actual Flux inventory IDs and rejects the malformed old fixture.
