# Harbor Secret readiness vs immutable run queue (A-04 / F06)

The original combined Kustomization applied the trusted and run-specific
ExternalSecrets together with the HelmRelease that creates the Runner Job.
Kubernetes object ordering is not proof of ESO synchronization. The previous
stage-1 proposal gated only the trusted pull Secret, and could still start the
Runner before the candidate Secret existed.

## Corrected desired state

- Retain `infra/k8s/harbor-sandbox` as the immutable aggregate: Agent B's queue
  generator, archived runs, source and task hashes remain unchanged.
- `ace-harbor-benchmark-runs` renders the prerequisites overlay. It owns the
  existing stores, both trusted and per-run candidate ExternalSecrets, candidate
  namespace/RBAC/network/budget, and input/runner ConfigMaps. No workload is in
  this overlay. `wait:true` and the ExternalSecret health expression require
  `Ready=True` and `syncedResourceVersion` for the current ESO generation.
  A fresh run's uniquely named namespace prevents accepting a previous run's
  Secret. ESO Ready represents successful materialization; it is not an atomic
  guarantee against an administrator deleting a Secret after synchronization.
- `ace-harbor-run-queue` renders only the immutable HelmRelease and diagnostic
  reader, depends on the prerequisites, and keeps `wait:false` so a failed run
  remains evidence, not an obstacle to applying the next reviewed queue entry.
- The contract verifies complete disjoint resource identities, one-or-zero queued
  runs, empty queue behavior, and both ExternalSecrets before the workload.
- ESO's pinned controller records `syncedResourceVersion` as generation plus
  hash; a stale Ready from an earlier generation must not pass.

## Acceptance on disposable Flux/ESO or the trusted local cluster

Run `bash test/flux-manifests.sh` for the exact checkout. Publish the exact PR
commit, then run `bash test/flux-harbor-secret-gate-acceptance.sh <commit>`
with the intended Kubernetes context. The acceptance script creates a unique
namespace, an immutable public Git source, two fake ESO stores and a suspended
Job. It proves missing trusted/candidate Secret blocks creation, trusted alone
is insufficient, and the Job appears only after both materialized Secrets.
No Harbor Job, provider request, real credential or existing namespace is used.
The script deletes only its own namespace and Flux fixture objects.

## One-time ownership handoff (do not execute during another agent's run)

1. Record current `main`, active Job status, existing root and Harbor inventory,
   exact run HelmRelease and diagnostic reader UIDs, and retained PVC UIDs. Do
   not print Secret data. Require zero active model Jobs and coordinate with
   the queue owner before cutover.
2. The former combined owner temporarily sets `prune:false`; this protects the
   old HelmRelease and reader during transfer. Do not remove historical files
   or force-delete any retained PVC. Apply the corrected root at the reviewed
   revision, require prerequisites Ready/current, then allow the new dependent
   queue to reconcile. The unchanged HelmRelease and reader identities must be
   adopted without replacement. Check both inventories and live ownership labels.
3. Confirm no overlap or missing objects, exact HelmRelease/reader/PVC UIDs,
   and a healthy next-run transition. Restore the former owner's `prune:true`
   only in a separate reviewed follow-up after the moved IDs are absent from its
   inventory. Until then old prerequisites can remain after queue advancement;
   avoid leaving this transitional state indefinitely.
4. Rollback is a UID-aware ownership transfer, not a blind Git revert. Suspend
   the new queue if necessary, retain the old owner and claims, and only remove
   the new Kustomization after it has relinquished inventory without deleting
   adopted workloads. Do not disturb Agent B's active trial.

The readiness of `ace-harbor-benchmark-runs` now describes infrastructure, not
successful benchmark execution. Benchmark status comes from independent evidence.
The synthetic gate test is neither live provider acceptance nor token savings.

## Handoff verification (2026-12-09)

At main revision `f1918c47c59bde50f07c569b889b4d90a763dd46` all seven
Flux Kustomizations were Ready. The prerequisite inventory contained 13 IDs,
the new queue inventory contained two, and their intersection was empty.
All 42 recorded live resource UIDs were unchanged, including the HelmRelease,
diagnostic reader and retained PVCs. The HelmRelease and reader had the new
queue ownership label. No active Jobs were present. The isolated Flux ownership
fixture also preserved the exact suspended Job UID after restoring old-owner
pruning. The follow-up desired state therefore restores prerequisite pruning;
this does not certify a subsequent model run or its outcome.
