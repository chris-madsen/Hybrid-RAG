#!/usr/bin/env bash
# Real Flux/ESO acceptance; only a new temporary namespace and fake data.
set -euo pipefail
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
sha="${1:?Usage: flux-harbor-secret-gate-acceptance.sh <published-exact-commit>}"
[[ "$sha" =~ ^[a-f0-9]{40}$ && "$(git -C "$root" rev-parse HEAD)" == "$sha" ]]
ns="agent-a-f06-$(date +%s)-${RANDOM}"
expr="$(kubectl kustomize "$root/infra/k8s/flux/clusters/local-k3s" | yq -r 'select(.kind == "Kustomization" and .metadata.name == "ace-harbor-benchmark-runs") | .spec.healthCheckExprs[] | select(.kind == "ExternalSecret") | .current')"
[[ -n "$expr" && "$expr" != null ]]
# A distinct namespace and immutable public Git commit isolate this probe from
# the real queue, Helm releases, provider credentials and output claims.
kubectl create namespace "$ns" >/dev/null
cleanup() {
  status=$?
  trap - EXIT
  if ((status)); then
    kubectl -n "$ns" get gitrepositories,kustomizations,externalsecrets,jobs -o wide || true
  fi
  # Delete dependents first so Flux can finish inventory garbage collection.
  if ! kubectl -n "$ns" delete kustomization fixture-queue fixture-prerequisites --ignore-not-found --timeout=45s >/dev/null; then
    status=1
  fi
  if ! kubectl delete namespace "$ns" --ignore-not-found --timeout=60s >/dev/null; then
    status=1
  fi
  if ((status == 0)); then printf '%s\n' 'PASS: isolated probe cleanup'; fi
  exit "$status"
}
trap cleanup EXIT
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
# Generate the same health expression as the reviewed deployment, rather than
# reimplementing its semantics in the test. The suspended downstream Job does
# not run a Pod, call a provider or pull an image.
for name in fixture-prerequisites fixture-queue; do
  part="${name#fixture-}"
  jq -n --arg ns "$ns" --arg name "$name" --arg part "$part" --arg expr "$expr" '
    {apiVersion:"kustomize.toolkit.fluxcd.io/v1",kind:"Kustomization",metadata:{name:$name},spec:{interval:"10s",retryInterval:"5s",timeout:"90s",prune:true,targetNamespace:$ns,sourceRef:{kind:"GitRepository",name:"fixture-source"},path:("./test/fixtures/flux-harbor-secret-gate/"+$part),wait:($part=="prerequisites")}} |
    if $part=="prerequisites" then .spec.healthCheckExprs=[{apiVersion:"external-secrets.io/v1",kind:"ExternalSecret",current:$expr}]
    else .spec.dependsOn=[{name:"fixture-prerequisites"}] end' | kubectl -n "$ns" create -f - >/dev/null
done
wait_exists() {
  local kind="$1" name="$2" result
  for _ in $(seq 1 90); do
    result="$(kubectl -n "$ns" get "$kind" "$name" --ignore-not-found -o name)" || return 1
    if [[ -n "$result" ]]; then return 0; fi
    sleep 2
  done
  printf 'Timed out awaiting %s/%s\n' "$kind" "$name" >&2
  return 1
}
assert_no_job() {
  local result
  result="$(kubectl -n "$ns" get job readiness-fixture --ignore-not-found -o name)" || return 1
  [[ -z "$result" ]]
}
assert_no_secret() {
  local result
  result="$(kubectl -n "$ns" get secret "$1" --ignore-not-found -o name)" || return 1
  [[ -z "$result" ]]
}
create_store() {
  kubectl -n "$ns" create -f - >/dev/null <<YAML
apiVersion: external-secrets.io/v1
kind: SecretStore
metadata:
  name: $1
spec:
  provider:
    fake:
      data:
        - key: marker
          value: fixture-only
YAML
}
wait_exists externalsecret trusted-fixture-pull
wait_exists externalsecret candidate-fixture-pull
assert_no_secret trusted-fixture-pull
assert_no_secret candidate-fixture-pull
assert_no_job
printf '%s\n' 'PASS: absent trusted and candidate Secret blocks Job'
create_store trusted-fixture-store
kubectl -n "$ns" wait externalsecret/trusted-fixture-pull --for=condition=Ready --timeout=90s >/dev/null
wait_exists secret trusted-fixture-pull
for _ in $(seq 1 6); do
  assert_no_secret candidate-fixture-pull
  assert_no_job
  sleep 2
done
printf '%s\n' 'PASS: trusted Secret alone cannot release Job'
create_store candidate-fixture-store
kubectl -n "$ns" wait externalsecret/candidate-fixture-pull --for=condition=Ready --timeout=90s >/dev/null
wait_exists secret candidate-fixture-pull
kubectl -n "$ns" wait kustomization/fixture-prerequisites --for=condition=Ready --timeout=120s >/dev/null
wait_exists job readiness-fixture
kubectl -n "$ns" get job readiness-fixture -o json | jq -e '.spec.suspend == true and (.status.active // 0) == 0' >/dev/null
pods="$(kubectl -n "$ns" get pods -l job-name=readiness-fixture -o name)"
[[ -z "$pods" ]]
printf '%s\n' 'PASS: both materialized Secrets and current ESO status release only the suspended Job'
