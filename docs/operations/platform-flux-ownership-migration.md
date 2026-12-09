# Platform Flux ownership migration — two gated phases

**Finding:** F05 / A-03. **State:** stage-1 preparation only, NOT a completed policy transfer. Source SHA must be refreshed before rollout.

The bootstrap `flux-system` Kustomization intentionally uses `prune: false`. It also applies the trusted Harbor namespace, RBAC, ValidatingAdmissionPolicies/Bindings, Flux sources and the source-controller Deployment. Removing a YAML from the Git tree does not imply the old live object is deleted.

## Stage 1: non-overlapping child inventory (this PR)

- Add `ace-platform-security` as a child Flux Kustomization with `prune: true`, a unique path and **only one newly created** `ace-platform-ownership` ConfigMap.
- Keep all existing policies and their bindings under the root's unchanged inventory. Do **not** copy existing VAP/Bindings into the child while they have a different live owner.
- Confirm child Ready and inventory contains **exactly** its new marker, with no existing VAP or Secret.
- Check candidate admission independently; no new run or paid task.

Read-only on the owner host (with the approved kubeconfig and devShell):

```bash
flux get kustomizations -A
kubectl -n flux-system get kustomization ace-platform-security -o json \
  | jq '{ready:[.status.conditions[]? | select(.type=="Ready") | .status], inventory:.status.inventory.entries}'
kubectl -n flux-system get cm ace-platform-ownership -o json \
  | jq '{uid:.metadata.uid,labels:.metadata.labels}'
kubectl get validatingadmissionpolicies,validatingadmissionpolicybindings -o name
```

Record source revision and object UIDs; **do not** print Secrets, token data or Pod environment.

## Stage 2: resource-by-resource transfer — separate future PR / operator window

1. Require a verified exact-head, current-cluster inventory, a working owner rollback procedure and no active Harbor run; save UIDs and both Flux inventories.
2. Choose one immutable security resource family (policy **and** binding), inspect server-side apply field managers and controller ownership labels. Check admission positive/negative cases in disposable k3s first.
3. In one reviewed change, move its YAML from root to the child directory, avoiding duplicate copies and keeping root `prune:false`. Do not modify its name, namespace selector or validation expression during ownership transfer.
4. Reconcile only the two Kustomizations in controlled order, then compare UID, spec, active Binding/Deny and child inventory. Confirm no ambiguous overlapping owners. If conflict, **stop**, leave old owner in place and use the explicit migration/rollback process rather than forcing adoption.
5. Rename/remove a noncritical test object under the **child** and verify `prune:true` actually removes only that child-owned object. Repeat for real resources in small batches.
6. Preserve bootstrap root `prune:false`. Never turn on root pruning as a shortcut; it owns cluster bootstrap objects. Remove stale resources only by reviewed UID/precondition-aware cleanup after ownership proof.

### Acceptance

`child-inventory=PASS`, `no-overlap=PASS`, `admission-positive=PASS`,
`admission-negative=PASS`, `stale-VAP=ABSENT`, `rollback=TESTED`.
This stage-1 PR proves only the manifest structure and a safe new child boundary.
Stage 2 and real cluster results remain `BLOCKED` without operator access.

**Runtime impact:** REQUIRES_OWNER_ROLLOUT (even though the stage-1 child adds only a marker).
**Rollback:** revert this PR after confirming child inventory; if Flux root still has
`prune:false`, the marker/child may require a UID-checked manual removal.

## Source identity and evidence retention

Record the exact Flux GitRepository revision and each policy/Binding UID before and after the ownership transfer. A matching YAML file without matching observed inventory and admission behaviour is not a successful migration.
