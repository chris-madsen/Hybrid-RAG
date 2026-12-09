#!/usr/bin/env bash
set -euo pipefail

repository_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
command -v kubectl >/dev/null

# `! grep` is exempt from Bash errexit: a forbidden match could be ignored.
# Return an ordinary failure, including grep I/O/regex errors, so CI stops.
assert_absent() {
  local result
  if grep "$@"; then
    printf '%s\n' 'Unexpected forbidden match in Flux manifest contract.' >&2
    return 1
  else
    result=$?
    [[ "$result" == 1 ]]
  fi
}

cluster_manifest="$(kubectl kustomize "$repository_root/infra/k8s/flux/clusters/local-k3s")"
grep -Fq 'kind: GitRepository' <<<"$cluster_manifest"
grep -Fq 'kind: Kustomization' <<<"$cluster_manifest"
grep -Fq 'path: ./infra/k8s/ace-local' <<<"$cluster_manifest"
grep -Fq 'ACE_IMAGE_PULL_POLICY: IfNotPresent' <<<"$cluster_manifest"
grep -Fq 'path: ./infra/k8s/flux/harbor-sandbox-overlays/prerequisites' <<<"$cluster_manifest"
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
harbor_helm_release_count="$(grep -c '^kind: HelmRelease$' <<<"$harbor_manifest" || true)"
[[ "$harbor_helm_release_count" -eq "${#queued_runs[@]}" ]]

# Preserve the immutable aggregate run manifests; partition their resource IDs
# into disjoint readiness and workload overlays. Reject unexpected kinds.
check_harbor_partition() (
  set -euo pipefail
  local k8s_root="$1" expected_runs="$2" tmp
  tmp="$(mktemp -d)"
  trap 'rm -rf -- "$tmp"' EXIT
  kubectl kustomize "$k8s_root/harbor-sandbox" >"$tmp/all.yaml"
  kubectl kustomize "$k8s_root/flux/harbor-sandbox-overlays/prerequisites" >"$tmp/pre.yaml"
  kubectl kustomize "$k8s_root/flux/harbor-sandbox-overlays/queue" >"$tmp/queue.yaml"
  for part in all pre queue; do
    yq -o=json -I=0 '.' "$tmp/$part.yaml" | jq -sr 'map(select(type == "object" and has("kind"))) | .[] | [.apiVersion,.kind,(.metadata.namespace // ""),.metadata.name] | @tsv' | sort >"$tmp/$part.ids"
  done
  [[ ! -s "$tmp/queue.ids" || "$expected_runs" -eq 1 ]]
  [[ "$(grep -c $'\tHelmRelease\t' "$tmp/queue.ids" || true)" -eq "$expected_runs" ]]
  [[ "$(grep -c $'\tExternalSecret\t' "$tmp/pre.ids" || true)" -eq "$((expected_runs + 1))" ]]
  if grep -Eq $'\t(HelmRelease|Pod|Job|Deployment|StatefulSet)\t' "$tmp/pre.ids"; then
    printf '%s\n' 'Workload leaked into Harbor prerequisites.' >&2
    exit 1
  fi
  awk -F '\t' '$2 != "HelmRelease" && $2 != "Pod" { exit 1 }' "$tmp/queue.ids"
  [[ -z "$(comm -12 "$tmp/pre.ids" "$tmp/queue.ids")" ]]
  cat "$tmp/pre.ids" "$tmp/queue.ids" | sort >"$tmp/combined.ids"
  diff -u "$tmp/all.ids" "$tmp/combined.ids"
  grep -Fq $'external-secrets.io/v1\tExternalSecret\tace-harbor-trusted\tace-harbor-pull' "$tmp/pre.ids"
  if ((expected_runs)); then
    awk -F '\t' '$2 == "ExternalSecret" && $3 != "ace-harbor-trusted" && $4 == "ace-harbor-pull" { found=1 } END { exit !found }' "$tmp/pre.ids"
  fi
)
check_harbor_partition "$repository_root/infra/k8s" "${#queued_runs[@]}"
# Empty queue is also valid; exercise it in a private copy, never in the checkout.
(
  empty="$(mktemp -d)"
  trap 'rm -rf -- "$empty"' EXIT
  mkdir -p "$empty/flux"
  cp -a "$repository_root/infra/k8s/harbor-sandbox" "$empty/harbor-sandbox"
  cp -a "$repository_root/infra/k8s/flux/harbor-sandbox-overlays" "$empty/flux/harbor-sandbox-overlays"
  printf '%s\n' 'apiVersion: kustomize.config.k8s.io/v1beta1' 'kind: Kustomization' 'resources: []' >"$empty/harbor-sandbox/runs/kustomization.yaml"
  check_harbor_partition "$empty" 0
)
# ESO's pinned controller records the generation in syncedResourceVersion.
# The queue must not be gated on the outcome of an earlier benchmark.
prerequisites_json="$(yq -o=json 'select(.kind == "Kustomization" and .metadata.name == "ace-harbor-benchmark-runs")' <<<"$cluster_manifest")"
run_queue_json="$(yq -o=json 'select(.kind == "Kustomization" and .metadata.name == "ace-harbor-run-queue")' <<<"$cluster_manifest")"
jq -e '.spec.wait == true and .spec.prune == false and (.spec.healthCheckExprs | any(.kind == "ExternalSecret" and (.current | contains("Ready") and contains("syncedResourceVersion") and contains("metadata.generation"))))' <<<"$prerequisites_json" >/dev/null
jq -e '.spec.wait == false and .spec.prune == true and (.spec.dependsOn | any(.name == "ace-harbor-benchmark-runs"))' <<<"$run_queue_json" >/dev/null

application_manifest="$(kubectl kustomize "$repository_root/infra/k8s/ace-local")"
[[ "$(grep -c '^kind: HelmRelease$' <<<"$application_manifest")" -eq 3 ]]
grep -Fq 'name: ace-local-state' <<<"$application_manifest"
grep -Fq 'name: falkordb' <<<"$application_manifest"
grep -Fq 'name: bifrost' <<<"$application_manifest"

secret_manifest="$(kubectl kustomize "$repository_root/infra/k8s/flux/secrets/local-k3s")"
[[ "$(grep -c '^kind: ExternalSecret$' <<<"$secret_manifest")" -eq 2 ]]
assert_absent -Fq 'name: ace-harbor-pull' <<<"$secret_manifest"
grep -Fq 'name: ace-harbor-pull' <<<"$harbor_manifest"
grep -Fq 'name: ace-openbao-harbor' <<<"$harbor_manifest"
grep -Fq -- '- ace-harbor-trusted' <<<"$harbor_manifest"
assert_absent -Fq 'name: ace-openbao-harbor' <<<"$secret_manifest"
grep -Fq 'namespace: ace-harbor-trusted' <<<"$harbor_manifest"
grep -Fq 'name: ace-ghcr-pull' <<<"$secret_manifest"
assert_absent -Fq 'namespace: ace-harbor-trusted' <<<"$secret_manifest"
grep -Fq 'conditions:' <<<"$secret_manifest"
grep -Fq 'namespaces:' <<<"$secret_manifest"
grep -Fq -- '- ace-local' <<<"$secret_manifest"
grep -Fq "c.imagePullPolicy == 'Never'" "$repository_root/infra/k8s/flux/platform/local-k3s/harbor-candidate-admission.yaml"
grep -Fq 'type: kubernetes.io/dockerconfigjson' <<<"$secret_manifest"
grep -Fq 'key: ace/local/ghcr-pull' <<<"$secret_manifest"
grep -Fq '.dockerconfigjson:' <<<"$secret_manifest"
grep -Fq 'imagePullSecrets:' <<<"$application_manifest"
assert_absent -Fq 'imagePullSecrets:' "$repository_root/infra/k8s/ace-local/bifrost-values.yaml.in"
grep -Fq 'name: ace-ghcr-pull' <<<"$application_manifest"
assert_absent -Eq 'token:[[:space:]]+[[:alnum:]]{20,}' <<<"$secret_manifest"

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
node "$repository_root/scripts/pin-flux-controller-images.mjs" "$flux_components_bootstrap"
[[ "$(grep -c '^apiVersion:' "$flux_components_baseline")" == \
  "$(grep -c '^apiVersion:' "$flux_components_bootstrap")" ]]
yq 'select(.kind == "Deployment" and .metadata.name == "source-controller")' \
  "$flux_components_bootstrap" >"$source_controller_bootstrap"
diff -u "$source_controller_bootstrap" \
  "$repository_root/infra/k8s/flux/clusters/local-k3s/source-controller-memory.yaml"
# Every non-source controller must differ only in the pinned digest.
for controller in helm-controller kustomize-controller notification-controller; do
  baseline_json="$(yq -o=json "select(.kind == \"Deployment\" and .metadata.name == \"$controller\")" "$flux_components_baseline")"
  pinned_json="$(yq -o=json "select(.kind == \"Deployment\" and .metadata.name == \"$controller\")" "$flux_components_bootstrap")"
  baseline_image="$(jq -er '.spec.template.spec.containers[] | select(.name == "manager") | .image' <<<"$baseline_json")"
  index_digest="$(jq -er --arg name "$controller" '.controllers[] | select(.name == $name) | .indexDigest' "$repository_root/infra/k8s/flux/controller-image-pins.json")"
  jq -e --arg image "$baseline_image@$index_digest" \
    '.spec.template.spec.containers[] | select(.name == "manager") | .image == $image' <<<"$pinned_json" >/dev/null
  diff -u \
    <(jq -S . <<<"$baseline_json") \
    <(jq -S --arg tag "$baseline_image" '.spec.template.spec.containers |= map(if .name == "manager" then .image = $tag else . end)' <<<"$pinned_json")
done
grep -Fq 'prune: false' "$repository_root/infra/k8s/flux/clusters/local-k3s/flux-system/gotk-sync.yaml"
[[ "$(grep -c '^kind: GitRepository$' <<<"$cluster_manifest")" -eq 0 ]]
grep -Fq 'kind: GitRepository' "$repository_root/infra/k8s/flux/clusters/local-k3s/flux-system/gotk-sync.yaml"

# Root prune stays disabled until deliberate UID-aware migration.
grep -Fq 'prune: false' "$repository_root/infra/k8s/flux/clusters/local-k3s/flux-system/gotk-sync.yaml"
platform_child_json="$(yq -o=json 'select(.kind == "Kustomization" and .metadata.name == "ace-platform-security")' <<<"$cluster_manifest")"
jq -e '
  .spec.path == "./infra/k8s/flux/platform/local-k3s" and
  .spec.prune == true and
  .spec.wait == true and
  .spec.sourceRef.name == "hybrid-rag"
' <<<"$platform_child_json" >/dev/null
platform_manifest="$(kubectl kustomize "$repository_root/infra/k8s/flux/platform/local-k3s")"
grep -Fq 'kind: ConfigMap' <<<"$platform_manifest"
grep -Fq 'name: ace-platform-ownership' <<<"$platform_manifest"
[[ "$(grep -c '^kind: ValidatingAdmissionPolicy$' <<<"$platform_manifest")" -eq 3 ]]
[[ "$(grep -c '^kind: ValidatingAdmissionPolicyBinding$' <<<"$platform_manifest")" -eq 3 ]]
# No admission policy may remain under the non-pruning root.
assert_absent -Fxq 'kind: ValidatingAdmissionPolicy' <<<"$cluster_manifest"
assert_absent -Fxq 'kind: ValidatingAdmissionPolicyBinding' <<<"$cluster_manifest"
for name in ace-harbor-candidate-isolation ace-harbor-candidate-pods ace-harbor-trusted-runner; do
  policy="$(yq -o=json "select(.kind == \"ValidatingAdmissionPolicy\" and .metadata.name == \"$name\")" <<<"$platform_manifest")"
  binding="$(yq -o=json "select(.kind == \"ValidatingAdmissionPolicyBinding\" and .metadata.name == \"$name\")" <<<"$platform_manifest")"
  jq -e --arg name "$name" '.metadata.name == $name and .spec.failurePolicy == "Fail"' <<<"$policy" >/dev/null
  jq -e --arg name "$name" '.spec.policyName == $name and .spec.validationActions == ["Deny"]' <<<"$binding" >/dev/null
done
reader_network="$(yq -o=json 'select(.kind == "NetworkPolicy" and .metadata.name == "ace-harbor-artifact-reader")' <<<"$platform_manifest")"
jq -e '.metadata.namespace == "ace-harbor-trusted" and (.spec.policyTypes | sort) == ["Egress","Ingress"]' <<<"$reader_network" >/dev/null
assert_absent -Fq 'name: ace-harbor-artifact-reader' <<<"$cluster_manifest"
jq -e '(.spec.dependsOn | any(.name == "ace-platform-security"))' <<<"$prerequisites_json" >/dev/null

# Candidate network/token/OCI safety applies to ALL creators, including admin;
# controller-specific run-label checks remain in the original VAP.
candidate_policy_json="$(yq -o=json 'select(.kind == "ValidatingAdmissionPolicy" and .metadata.name == "ace-harbor-candidate-isolation")' <<<"$platform_manifest")"
candidate_binding_json="$(yq -o=json 'select(.kind == "ValidatingAdmissionPolicyBinding" and .metadata.name == "ace-harbor-candidate-isolation")' <<<"$platform_manifest")"
jq -e '
  .spec.failurePolicy == "Fail" and
  .spec.matchConstraints.namespaceSelector.matchLabels["ace-harbor-sandbox"] == "candidate" and
  (.spec.matchConstraints.resourceRules | any((.resources | index("pods")) != null and (.resources | index("pods/ephemeralcontainers")) != null and (.operations | index("CREATE")) != null and (.operations | index("UPDATE")) != null)) and
  (.spec.matchConditions == null) and
  (.spec.validations | any(.expression | contains("hostNetwork") and contains("hostPID") and contains("hostIPC") and contains("automountServiceAccountToken") and contains("ace-harbor-task"))) and
  (.spec.validations | any(.expression | contains("sha256") and contains("initContainers") and contains("ephemeralContainers") and contains("volumes") and contains("privileged")))
' <<<"$candidate_policy_json" >/dev/null
jq -e '.spec.policyName == "ace-harbor-candidate-isolation" and .spec.validationActions == ["Deny"]' <<<"$candidate_binding_json" >/dev/null

printf '%s\n' 'Flux target and application Kustomizations render without live credentials or cluster access.'
