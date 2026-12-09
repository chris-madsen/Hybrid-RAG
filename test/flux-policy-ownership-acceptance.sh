#!/usr/bin/env bash
# Exact-revision Flux ownership/pruning probe. No real Harbor object is touched.
set -euo pipefail
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
sha="${1:?Usage: flux-policy-ownership-acceptance.sh <published-exact-commit>}"
[[ "$sha" =~ ^[a-f0-9]{40}$ && "$(git -C "$root" rev-parse HEAD)" == "$sha" ]]
ns="ace-f05-$(date +%s)-${RANDOM}"
# Refuse to adopt or delete any pre-existing cluster-scoped fixture identity.
for kind in validatingadmissionpolicy validatingadmissionpolicybinding; do
  existing="$(kubectl get "$kind" "$ns" --ignore-not-found -o name)"
  [[ -z "$existing" ]]
done
kubectl create namespace "$ns" >/dev/null
cleanup() {
  local status=$?
  trap - EXIT
  if ((status)); then
    kubectl -n "$ns" get kustomizations -o wide || true
  fi
  # Only delete the unique test identities created for this invocation.
  kubectl -n "$ns" delete kustomization probe-child probe-root --ignore-not-found --timeout=45s >/dev/null || status=1
  kubectl delete validatingadmissionpolicybinding "$ns" --ignore-not-found >/dev/null || status=1
  kubectl delete validatingadmissionpolicy "$ns" --ignore-not-found >/dev/null || status=1
  kubectl delete namespace "$ns" --ignore-not-found --timeout=60s >/dev/null || status=1
  if ((status == 0)); then printf '%s\n' 'PASS: isolated policy probe cleanup'; fi
  exit "$status"
}
trap cleanup EXIT
kubectl label namespace "$ns" "ace.local/flux-ownership-probe=$ns" >/dev/null
kubectl -n "$ns" create -f - >/dev/null <<YAML
apiVersion: source.toolkit.fluxcd.io/v1
kind: GitRepository
metadata:
  name: fixture-source
spec:
  interval: 20s
  url: https://github.com/chris-madsen/Hybrid-RAG.git
  ref:
    commit: $sha
  timeout: 60s
YAML
create_owner() {
  local owner="$1" path="$2" prune="$3"
  jq -n --arg ns "$ns" --arg owner "$owner" --arg path "$path" --argjson prune "$prune" '
    {apiVersion:"kustomize.toolkit.fluxcd.io/v1",kind:"Kustomization",metadata:{name:$owner},
     spec:{interval:"10s",retryInterval:"5s",timeout:"60s",prune:$prune,wait:true,targetNamespace:$ns,
           sourceRef:{kind:"GitRepository",name:"fixture-source"},
           path:("./test/fixtures/flux-policy-ownership/"+$path),
           postBuild:{substitute:{PROBE_NAME:$ns}}}}' | kubectl -n "$ns" create -f - >/dev/null
}
await_owner() {
  local owner="$1" snapshot
  for _ in $(seq 1 60); do
    snapshot="$(kubectl -n "$ns" get kustomization "$owner" -o json)"
    if jq -e --arg sha "$sha" '
      .metadata.generation == .status.observedGeneration and
      (.status.lastAppliedRevision | endswith($sha)) and
      any(.status.conditions[]?; .type == "Ready" and .status == "True")' <<<"$snapshot" >/dev/null; then
      printf '%s\n' "$snapshot"
      return 0
    fi
    sleep 2
  done
  printf 'Timed out awaiting %s\n' "$owner" >&2
  return 1
}
assert_admission() {
  local denied
  kubectl -n "$ns" create configmap allowed-probe --dry-run=server >/dev/null
  for _ in $(seq 1 30); do
    if denied="$(kubectl -n "$ns" create configmap forbidden-probe --dry-run=server 2>&1)"; then
      sleep 1
    elif grep -Fq 'Isolated Flux ownership probe denied this ConfigMap.' <<<"$denied"; then
      return 0
    else
      printf '%s\n' 'Unexpected admission error (not the fixture policy)' >&2
      return 1
    fi
  done
  printf '%s\n' 'Expected fixture denial not observed' >&2
  return 1
}
uids() {
  for kind in validatingadmissionpolicy validatingadmissionpolicybinding; do
    kubectl get "$kind" "$ns" -o jsonpath='{.metadata.uid}{"\n"}'
  done
}
create_owner probe-root policy false
await_owner probe-root >/dev/null
before="$(uids)"
assert_admission
# Old owner relinquishes the policy inventory without pruning it.
kubectl -n "$ns" patch kustomization probe-root --type=merge -p '{"spec":{"path":"./test/fixtures/flux-policy-ownership/marker"}}' >/dev/null
old="$(await_owner probe-root)"
jq -e '.status.inventory.entries | length == 1 and all(.[]; .id | endswith("__ConfigMap"))' <<<"$old" >/dev/null
[[ "$(uids)" == "$before" ]]
create_owner probe-child policy true
new="$(await_owner probe-child)"
jq -e '.status.inventory.entries | length == 2 and all(.[]; .id | contains("_admissionregistration.k8s.io_"))' <<<"$new" >/dev/null
[[ "$(uids)" == "$before" ]]
for kind in validatingadmissionpolicy validatingadmissionpolicybinding; do
  kubectl get "$kind" "$ns" -o json | jq -e --arg ns "$ns" '
    .metadata.labels["kustomize.toolkit.fluxcd.io/name"] == "probe-child" and
    .metadata.labels["kustomize.toolkit.fluxcd.io/namespace"] == $ns' >/dev/null
done
assert_admission
printf '%s\n' 'PASS: policy and binding UID preserved; ownership transferred; admission still enforced'
# Remove only the child's test desired state. Do not delete the live policy.
kubectl -n "$ns" patch kustomization probe-child --type=merge -p '{"spec":{"path":"./test/fixtures/flux-policy-ownership/empty"}}' >/dev/null
await_owner probe-child >/dev/null
for kind in validatingadmissionpolicy validatingadmissionpolicybinding; do
  existing="$(kubectl get "$kind" "$ns" --ignore-not-found -o name)"
  [[ -z "$existing" ]]
done
kubectl -n "$ns" get configmap ownership-probe-marker >/dev/null
for _ in $(seq 1 30); do
  if kubectl -n "$ns" create configmap forbidden-probe --dry-run=server >/dev/null 2>&1; then
    printf '%s\n' 'PASS: stale fixture policy and binding pruned; unrelated marker retained; denial removed'
    exit 0
  fi
  sleep 1
done
exit 1
