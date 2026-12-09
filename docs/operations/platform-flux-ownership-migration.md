# Platform Flux ownership migration — two gated phases

**Finding:** F05 / A-03. **State:** stage-two policy transfer prepared; inventory and live acceptance must be observed after rollout.

The bootstrap `flux-system` Kustomization intentionally uses `prune: false`. It also applies the trusted Harbor namespace, RBAC, ValidatingAdmissionPolicies/Bindings, Flux sources and the source-controller Deployment. Removing a YAML from the Git tree does not imply the old live object is deleted.

## Stage 1: historical non-overlapping child inventory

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

## Stage 2: admission ownership transfer — operator window

1. Require a verified exact-head, current-cluster inventory, a working owner rollback procedure and no active Harbor run; save UIDs and both Flux inventories.
2. Inspect server-side apply field managers and controller ownership labels for each family. Candidate and trusted policy/binding pairs and the trusted reader NetworkPolicy are moved unchanged to the existing pruning child in the same reviewed revision. The previously added candidate isolation pair already belongs to that child. No namespace or RBAC object moves. Check admission positive/negative cases in disposable k3s first.
3. The root and child renders contain each policy exactly once. Keep root `prune:false`; do not modify any policy name, namespace selector, validation expression, binding or reader network rule during transfer. Harbor prerequisites depend on the security child so new bootstrap cannot queue a run before the policy owner is Ready.
4. Reconcile only the two Kustomizations in controlled order, then compare UID, spec, active Binding/Deny and child inventory. Confirm no ambiguous overlapping owners. If conflict, **stop**, leave old owner in place and use the explicit migration/rollback process rather than forcing adoption.
5. Exercise a noncritical test policy/binding in an isolated Flux child: verify transfer preserves its UID, then remove the fixture from desired state and verify pruning removes only those test objects. Do not remove live Harbor policies to prove pruning.
6. Preserve bootstrap root `prune:false`. Never turn on root pruning as a shortcut; it owns cluster bootstrap objects. Remove stale resources only by reviewed UID/precondition-aware cleanup after ownership proof.

### Acceptance

Run `bash test/flux-policy-ownership-acceptance.sh <published-exact-commit>`
against an isolated or trusted local Flux cluster. The fixture scopes admission
to a unique temporary namespace and uses only synthetic ConfigMaps. It checks
UID preservation, ownership labels, live denial after transfer, and actual
pruning of the test policy and binding without deleting the old owner marker.

`child-inventory=PASS`, `no-overlap=PASS`, `admission-positive=PASS`,
`admission-negative=PASS`, `stale-VAP=ABSENT`, `rollback=TESTED`.
The stage-two manifest contract proves the policy partition and dependency. The inventory preflight reports `NOT_RUN`, `PARTIAL` or `INVENTORY_OBSERVED` independently of live admission and rollback proof. Do not mark the rollout complete from a render or preflight alone.

**Runtime impact:** REQUIRES_OWNER_ROLLOUT.
**Rollback:** do not blindly revert the move while child pruning is enabled. First suspend the child and stop queue advancement; use a reviewed Git revision with child pruning disabled during handback, restore root desired ownership, verify exact UIDs and both inventories, then restore child pruning and resume. Never delete or recreate a live VAP/Binding as a shortcut.

## Source identity and evidence retention

Record the exact Flux GitRepository revision and each policy/Binding UID before and after the ownership transfer. A matching YAML file without matching observed inventory and admission behaviour is not a successful migration.
