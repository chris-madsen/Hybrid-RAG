# Harbor secret-readiness vs immutable run queue (A-04 / F06)

**Migration state:** desired-state change prepared, **not approved for live rollout**.
The old `ace-harbor-benchmark-runs` Kustomization currently owns both the
trusted GHCR `ExternalSecret` and the immutable per-run `HelmRelease`.
Kubernetes creating both in one apply is not an ESO readiness guarantee.

## Desired-state separation

1. Preserve the existing `ace-harbor-benchmark-runs` resource **name and owner**
   while changing its kustomize path output to *only* Harbor
   `ClusterSecretStore`, `ExternalSecret`, and the trusted runner values
   ConfigMap. It remains dependent on `ace-local-infrastructure`.
2. Its `healthChecks` require both `ace-harbor-pull` `ExternalSecret`
   (with `status.conditions[type=Ready].status=True`) **and** the actual
   `Secret/ace-harbor-pull` to exist in `ace-harbor-trusted`.
   `healthCheckExprs` explicitly interpret ESO readiness.
3. The **new** `ace-harbor-run-queue` child owns only `runs/` and
   has `dependsOn: ace-harbor-benchmark-runs`. On a fresh cluster, it
   cannot apply the immutable Job HelmRelease before the Secret is ready.
4. For the one-time transfer, keep old owner's `prune:false`, while
   new queue uses `prune:true`. This intentionally preserves historical
   resources. **Do not leave the old owner at prune:false indefinitely**.

## Mandatory preflight before merge

- Verify that no live Harbor run or provider billable job is active. Record
  `kubectl -n flux-system get kustomizations -o json` inventory entries for
  both old and new names, including source SHA; exclude secret values.
- Check external-secret `Ready=True` and pull Secret present, without
  `kubectl get secret -o yaml`; verify ESO installed and OpenBao is unsealed.
- Render root and queue kustomizations from the exact PR head with kubectl;
  assert zero HelmReleases in prerequisite build and at most one in the queue.
- Exercise **clean bootstrap** and **missing→late Secret** in disposable
  k3s/ESO with bogus credentials, proving *no Job object* exists until the
  actual Secret is Ready, and that replay uses a **new immutable run name**.
- Confirm Flux installed version supports `healthCheckExprs` for
  `external-secrets.io/v1`. Reconcile prerequisite and then queue in this
  order; check no old run HelmRelease/ConfigMap was pruned or adopted
  unexpectedly. If ownership conflicts, stop. Do not force them.
- Because names and inventory changed, Coordinate the monitoring/evidence
  contract with Agent B before merging. Existing release reporting for
  `ace-harbor-benchmark-runs` now means **prerequisite readiness**, not
  successful benchmark completion.

## Follow-up owner-only phase

After migration inventories, UIDs, readiness and task negative tests PASS,
return old prerequisite owner's `prune:true` in a **second** PR only after
confirming the historical Job/Secret entries are absent from its inventory.
Do not delete retained PVCs, rewrite historical R9–R18 input or silently
replace immutable Job identities.

**Runtime impact:** REQUIRES_OWNER_ROLLOUT. **Not executed.**
**Rollback:** do not blindly revert the two Kustomizations while the
run queue has been created; record previous inventory and use reviewed
UID-aware migration of old owner + queue. Explicitly preserve secrets/PVCs.

## Post-cutover evidence

Check both the ExternalSecret Ready condition and existence of the underlying kubernetes.io/dockerconfigjson Secret by metadata only. Record old/new Flux inventory UIDs; never expose or copy .dockerconfigjson values to logs.

## Explicit residual gap — candidate namespace task-pull Secret

This **stage-1 PR gates only the trusted namespace** `ExternalSecret/ace-harbor-pull`
and its materialized Kubernetes Secret before allowing the run queue to reconcile.
Each queued run defines a separate *candidate-namespace* `ExternalSecret` and
`Secret` alongside the immutable `HelmRelease` under `runs/`. Those may still
race during a fresh reconciliation. Do **not** assert F06 fully solved until
Agent B supplies the missing→late candidate Secret negative acceptance and the
run queue enforces candidate-pull readiness before Job creation, without
rewriting historical run directories. Any such change requires coordination
with B's exclusive ownership of `runs/**`.

The Flux CEL `current` expression deliberately uses
`has(status.conditions)` to return false while ESO status is initially absent.
The Flux CEL reference explicitly says `has(status)` cannot test a missing
*top-level* property. This PR now omits that invalid guard. The static
manifest contract checks its spelling; its runtime readiness behaviour must
still be proven against pinned Flux/ESO in disposable k3s.
