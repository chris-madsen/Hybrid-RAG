# F05 Flux stage-one inventory preflight

Before scheduling transfer of admission policies into the new prune-owned Flux
child, observe the existing ownership with an explicit kubeconfig:

```bash
node scripts/platform-flux-inventory-preflight.mjs --kubeconfig "$HOME/.config/ace/local-kubeconfig"
```

This command is **read-only**. The optional `--snapshot FILE` mode works with
sanitized `kubectl -n flux-system get kustomizations -o json` inventory fixtures.
It checks root `prune:false`, child `prune:true`, current `observedGeneration`,
non-overlapping inventory resource IDs, root ownership of a ValidatingAdmissionPolicy
and Binding, and a single child-owned ConfigMap marker. It fails closed for
stale/missing objects or unexpected inventory overlap.

**PASS proves only clean phase one**, never actual phase-two transfer, verified
admission, Kubernetes runtime readiness, or completed rollback. Before moving a
VAP/Binding, separately inspect live UIDs and server-side field managers, prove
the admission deny/allow cases in disposable k3s, and check no Harbor run is active.
Do not merge or automatically apply a destructive migration on PASS alone.

Offline regression: `node --test test/local-environment.flux-inventory.test.mjs`.
Runtime impact: NO_RUNTIME_EFFECT.

**Observed live regression (2026-12-09):** Flux encodes cluster-scoped VAP/Binding inventory IDs with an initial underscore for the absent namespace. Earlier fixture data omitted that underscore, producing a false BLOCKED result on an otherwise current, nonoverlapping cluster. This parser now matches actual Flux inventory IDs and rejects the malformed old fixture.
