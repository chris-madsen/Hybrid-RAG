#!/usr/bin/env bash
set -euo pipefail

repository_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
command -v kubectl >/dev/null

cluster_manifest="$(kubectl kustomize "$repository_root/infra/k8s/flux/clusters/local-k3s")"
grep -Fq 'kind: GitRepository' <<<"$cluster_manifest"
grep -Fq 'kind: Kustomization' <<<"$cluster_manifest"
grep -Fq 'path: ./infra/k8s/ace-local' <<<"$cluster_manifest"
grep -Fq 'ACE_IMAGE_PULL_POLICY: IfNotPresent' <<<"$cluster_manifest"
grep -Fq 'path: ./infra/k8s/harbor-sandbox' <<<"$cluster_manifest"
queue="$repository_root/infra/k8s/harbor-sandbox/runs/kustomization.yaml"
mapfile -t queued_runs < <(awk '$1 == "-" && $2 ~ /^[a-z0-9][a-z0-9-]*$/ { print $2 }' "$queue")
if (( ${#queued_runs[@]} > 1 )); then
  printf '%s\n' 'Harbor GitOps queue must contain at most one reviewed run.' >&2
  exit 1
fi
if (( ${#queued_runs[@]} == 0 )); then
  grep -Fq 'resources: []' "$queue"
else
  grep -Fxq 'resources:' "$queue"
  [[ -f "$repository_root/infra/k8s/harbor-sandbox/runs/${queued_runs[0]}/kustomization.yaml" ]]
fi
harbor_manifest="$(kubectl kustomize "$repository_root/infra/k8s/harbor-sandbox")"
grep -Fq 'name: ace-harbor-runner-values' <<<"$harbor_manifest"
grep -Fq 'kind: ClusterSecretStore' <<<"$harbor_manifest"
grep -Fq 'name: ace-openbao-harbor' <<<"$harbor_manifest"
grep -Fq 'kind: ExternalSecret' <<<"$harbor_manifest"
grep -Fq 'name: ace-harbor-pull' <<<"$harbor_manifest"
grep -Fq 'namespace: ace-harbor-trusted' <<<"$harbor_manifest"
harbor_helm_release_count="$(grep -c '^kind: HelmRelease

application_manifest="$(kubectl kustomize "$repository_root/infra/k8s/ace-local")"
[[ "$(grep -c '^kind: HelmRelease$' <<<"$application_manifest")" -eq 3 ]]
grep -Fq 'name: ace-local-state' <<<"$application_manifest"
grep -Fq 'name: falkordb' <<<"$application_manifest"
grep -Fq 'name: bifrost' <<<"$application_manifest"

secret_manifest="$(kubectl kustomize "$repository_root/infra/k8s/flux/secrets/local-k3s")"
[[ "$(grep -c '^kind: ExternalSecret$' <<<"$secret_manifest")" -eq 2 ]]
! grep -Fq 'name: ace-harbor-pull' <<<"$secret_manifest"
grep -Fq 'name: ace-harbor-pull' <<<"$harbor_manifest"
grep -Fq 'name: ace-openbao-harbor' <<<"$harbor_manifest"
grep -Fq -- '- ace-harbor-trusted' <<<"$harbor_manifest"
! grep -Fq 'name: ace-openbao-harbor' <<<"$secret_manifest"
grep -Fq 'namespace: ace-harbor-trusted' <<<"$harbor_manifest"
grep -Fq 'name: ace-ghcr-pull' <<<"$secret_manifest"
! grep -Fq 'namespace: ace-harbor-trusted' <<<"$secret_manifest"
grep -Fq 'conditions:' <<<"$secret_manifest"
grep -Fq 'namespaces:' <<<"$secret_manifest"
grep -Fq -- '- ace-local' <<<"$secret_manifest"
grep -Fq "c.imagePullPolicy == 'Never'" "$repository_root/infra/k8s/flux/clusters/local-k3s/harbor-candidate-admission.yaml"
grep -Fq 'type: kubernetes.io/dockerconfigjson' <<<"$secret_manifest"
grep -Fq 'key: ace/local/ghcr-pull' <<<"$secret_manifest"
grep -Fq '.dockerconfigjson:' <<<"$secret_manifest"
grep -Fq 'imagePullSecrets:' <<<"$application_manifest"
! grep -Fq 'imagePullSecrets:' "$repository_root/infra/k8s/ace-local/bifrost-values.yaml.in"
grep -Fq 'name: ace-ghcr-pull' <<<"$application_manifest"
! grep -Eq 'token:[[:space:]]+[[:alnum:]]{20,}' <<<"$secret_manifest"

source_controller_manifest="$(kubectl kustomize "$repository_root/infra/k8s/flux/clusters/local-k3s")"
grep -Fq 'name: source-controller' <<<"$source_controller_manifest"
grep -Fq 'memory: 256Mi' <<<"$source_controller_manifest"
grep -Fq 'memory: 2Gi' <<<"$source_controller_manifest"
grep -Fq 'name: GOMEMLIMIT' <<<"$source_controller_manifest"
grep -Fq 'value: "1610612736"' <<<"$source_controller_manifest"
grep -Fq 'cpu: 1000m' <<<"$source_controller_manifest"
grep -Fq 'cpu: 50m' <<<"$source_controller_manifest"
grep -Fq -- '--field-manager=kustomize-controller --force-conflicts' \
  "$repository_root/scripts/bootstrap-flux-local.sh"
grep -Fq -- 'apply --server-side' \
  "$repository_root/scripts/bootstrap-flux-local.sh"

flux_components_baseline="$(mktemp)"
flux_components_bootstrap="$(mktemp)"
source_controller_bootstrap="$(mktemp)"
trap 'rm -f -- "$flux_components_baseline" "$flux_components_bootstrap" "$source_controller_bootstrap"' EXIT
flux install --export --namespace=flux-system >"$flux_components_baseline"
cp "$flux_components_baseline" "$flux_components_bootstrap"
"$repository_root/scripts/apply-source-controller-memory-policy.sh" \
  "$flux_components_bootstrap"
[[ "$(grep -c '^apiVersion:' "$flux_components_baseline")" == \
  "$(grep -c '^apiVersion:' "$flux_components_bootstrap")" ]]
yq 'select(.kind == "Deployment" and .metadata.name == "source-controller")' \
  "$flux_components_bootstrap" >"$source_controller_bootstrap"
diff -u "$source_controller_bootstrap" \
  "$repository_root/infra/k8s/flux/clusters/local-k3s/source-controller-memory.yaml"
while IFS= read -r controller; do
  diff -u \
    <(yq -o=json "select(.kind == \"Deployment\" and .metadata.name == \"$controller\")" \
      "$flux_components_baseline") \
    <(yq -o=json "select(.kind == \"Deployment\" and .metadata.name == \"$controller\")" \
      "$flux_components_bootstrap")
done < <(yq -r 'select(.kind == "Deployment" and .metadata.name != "source-controller") | .metadata.name' "$flux_components_baseline")
grep -Fq 'prune: false' "$repository_root/infra/k8s/flux/clusters/local-k3s/flux-system/gotk-sync.yaml"
[[ "$(grep -c '^kind: GitRepository$' <<<"$cluster_manifest")" -eq 0 ]]
grep -Fq 'kind: GitRepository' "$repository_root/infra/k8s/flux/clusters/local-k3s/flux-system/gotk-sync.yaml"

printf '%s\n' 'Flux target and application Kustomizations render without live credentials or cluster access.'
 <<<"$harbor_manifest" || true)"
[[ "$harbor_helm_release_count" -eq "${#queued_runs[@]}" ]]

application_manifest="$(kubectl kustomize "$repository_root/infra/k8s/ace-local")"
[[ "$(grep -c '^kind: HelmRelease$' <<<"$application_manifest")" -eq 3 ]]
grep -Fq 'name: ace-local-state' <<<"$application_manifest"
grep -Fq 'name: falkordb' <<<"$application_manifest"
grep -Fq 'name: bifrost' <<<"$application_manifest"

secret_manifest="$(kubectl kustomize "$repository_root/infra/k8s/flux/secrets/local-k3s")"
[[ "$(grep -c '^kind: ExternalSecret$' <<<"$secret_manifest")" -eq 2 ]]
! grep -Fq 'name: ace-harbor-pull' <<<"$secret_manifest"
grep -Fq 'name: ace-harbor-pull' <<<"$harbor_manifest"
grep -Fq 'name: ace-openbao-harbor' <<<"$harbor_manifest"
grep -Fq -- '- ace-harbor-trusted' <<<"$harbor_manifest"
! grep -Fq 'name: ace-openbao-harbor' <<<"$secret_manifest"
grep -Fq 'namespace: ace-harbor-trusted' <<<"$harbor_manifest"
grep -Fq 'name: ace-ghcr-pull' <<<"$secret_manifest"
! grep -Fq 'namespace: ace-harbor-trusted' <<<"$secret_manifest"
grep -Fq 'conditions:' <<<"$secret_manifest"
grep -Fq 'namespaces:' <<<"$secret_manifest"
grep -Fq -- '- ace-local' <<<"$secret_manifest"
grep -Fq "c.imagePullPolicy == 'Never'" "$repository_root/infra/k8s/flux/clusters/local-k3s/harbor-candidate-admission.yaml"
grep -Fq 'type: kubernetes.io/dockerconfigjson' <<<"$secret_manifest"
grep -Fq 'key: ace/local/ghcr-pull' <<<"$secret_manifest"
grep -Fq '.dockerconfigjson:' <<<"$secret_manifest"
grep -Fq 'imagePullSecrets:' <<<"$application_manifest"
! grep -Fq 'imagePullSecrets:' "$repository_root/infra/k8s/ace-local/bifrost-values.yaml.in"
grep -Fq 'name: ace-ghcr-pull' <<<"$application_manifest"
! grep -Eq 'token:[[:space:]]+[[:alnum:]]{20,}' <<<"$secret_manifest"

source_controller_manifest="$(kubectl kustomize "$repository_root/infra/k8s/flux/clusters/local-k3s")"
grep -Fq 'name: source-controller' <<<"$source_controller_manifest"
grep -Fq 'memory: 256Mi' <<<"$source_controller_manifest"
grep -Fq 'memory: 2Gi' <<<"$source_controller_manifest"
grep -Fq 'name: GOMEMLIMIT' <<<"$source_controller_manifest"
grep -Fq 'value: "1610612736"' <<<"$source_controller_manifest"
grep -Fq 'cpu: 1000m' <<<"$source_controller_manifest"
grep -Fq 'cpu: 50m' <<<"$source_controller_manifest"
grep -Fq -- '--field-manager=kustomize-controller --force-conflicts' \
  "$repository_root/scripts/bootstrap-flux-local.sh"
grep -Fq -- 'apply --server-side' \
  "$repository_root/scripts/bootstrap-flux-local.sh"

flux_components_baseline="$(mktemp)"
flux_components_bootstrap="$(mktemp)"
source_controller_bootstrap="$(mktemp)"
trap 'rm -f -- "$flux_components_baseline" "$flux_components_bootstrap" "$source_controller_bootstrap"' EXIT
flux install --export --namespace=flux-system >"$flux_components_baseline"
cp "$flux_components_baseline" "$flux_components_bootstrap"
"$repository_root/scripts/apply-source-controller-memory-policy.sh" \
  "$flux_components_bootstrap"
[[ "$(grep -c '^apiVersion:' "$flux_components_baseline")" == \
  "$(grep -c '^apiVersion:' "$flux_components_bootstrap")" ]]
yq 'select(.kind == "Deployment" and .metadata.name == "source-controller")' \
  "$flux_components_bootstrap" >"$source_controller_bootstrap"
diff -u "$source_controller_bootstrap" \
  "$repository_root/infra/k8s/flux/clusters/local-k3s/source-controller-memory.yaml"
while IFS= read -r controller; do
  diff -u \
    <(yq -o=json "select(.kind == \"Deployment\" and .metadata.name == \"$controller\")" \
      "$flux_components_baseline") \
    <(yq -o=json "select(.kind == \"Deployment\" and .metadata.name == \"$controller\")" \
      "$flux_components_bootstrap")
done < <(yq -r 'select(.kind == "Deployment" and .metadata.name != "source-controller") | .metadata.name' "$flux_components_baseline")
grep -Fq 'prune: false' "$repository_root/infra/k8s/flux/clusters/local-k3s/flux-system/gotk-sync.yaml"
[[ "$(grep -c '^kind: GitRepository$' <<<"$cluster_manifest")" -eq 0 ]]
grep -Fq 'kind: GitRepository' "$repository_root/infra/k8s/flux/clusters/local-k3s/flux-system/gotk-sync.yaml"

printf '%s\n' 'Flux target and application Kustomizations render without live credentials or cluster access.'
