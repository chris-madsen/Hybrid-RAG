#!/usr/bin/env bash
set -euo pipefail

repository_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
readonly repository_root
readonly action="${1:-}"
readonly namespace="${ACE_LOCAL_KUBERNETES_NAMESPACE:-ace-local}"
readonly kubeconfig="${KUBECONFIG:-$HOME/.config/ace/local-kubeconfig}"
readonly config_directory="$HOME/.config/ace"
readonly context_token="$config_directory/local-bifrost-context-token"
readonly secret_name='ace-bifrost-context'
readonly ownership_label_key='ace.local/managed-by'
readonly ownership_label_value='ace-local-environment'
readonly ownership_label="$ownership_label_key=$ownership_label_value"
readonly falkordb_chart="$repository_root/infra/helm/falkordb"
readonly ace_state_chart="$repository_root/infra/helm/ace-local-state"
readonly bifrost_chart="$repository_root/infra/upstream/bifrost/helm-charts/bifrost"
readonly test_adapter="${ACE_LOCAL_TEST_HELM:-0}"

if [[ "$test_adapter" == '1' ]]; then
  [[ -n "${ACE_LOCAL_TEST_ROOT:-}" && -d "$ACE_LOCAL_TEST_ROOT" && ! -L "$ACE_LOCAL_TEST_ROOT" ]] \
    || { printf '%s\n' 'The Helm test adapter requires its owned temporary root.' >&2; exit 2; }
  test_root="$(realpath -e -- "$ACE_LOCAL_TEST_ROOT")"
  [[ "$test_root" == /tmp/ace-local-environment-test.* && -O "$test_root" && "$HOME" == "$test_root/"* ]] \
    || { printf '%s\n' 'The Helm test adapter is limited to the operator home under its temporary root.' >&2; exit 2; }
elif [[ "$test_adapter" != '0' ]]; then
  printf '%s\n' 'ACE_LOCAL_TEST_HELM must be 0 or 1.' >&2
  exit 2
fi

case "$action" in
  install|uninstall) ;;
  *)
    printf '%s\n' 'Usage: bash scripts/local-helm-environment.sh install|uninstall' >&2
    exit 2
    ;;
esac

for executable in helm kubectl jq; do
  command -v "$executable" >/dev/null 2>&1 \
    || { printf 'Required Nix-managed command is unavailable: %s\n' "$executable" >&2; exit 2; }
done
[[ -f "$kubeconfig" && ! -L "$kubeconfig" ]] \
  || { printf 'ACE kubeconfig is missing or not a regular file: %s\n' "$kubeconfig" >&2; exit 2; }

install -d -m 700 -- "$config_directory"
[[ -d "$config_directory" && ! -L "$config_directory" && -O "$config_directory" ]] \
  || { printf '%s\n' 'ACE local configuration directory must be owned by the operator and not a symlink.' >&2; exit 2; }
chmod 700 "$config_directory"
exec 9>"$config_directory/local-helm-environment.lock"
chmod 600 "$config_directory/local-helm-environment.lock"
flock -x 9

helm_args=(--kubeconfig "$kubeconfig" --namespace "$namespace")

assert_release_owner() {
  local release="$1" operation="$2" metadata_output owner
  if ! metadata_output="$(helm "${helm_args[@]}" get metadata "$release" --output json 2>&1)"; then
    if [[ "$metadata_output" == *'release: not found'* ]]; then return 0; fi
    printf 'Unable to inspect Helm release %s; preserving local services and PVCs: %s\n' "$release" "$metadata_output" >&2
    return 1
  fi
  if ! owner="$(jq -er --arg key "$ownership_label_key" '.labels[$key] // ""' <<<"$metadata_output" 2>/dev/null)"; then
    printf 'Unable to parse ownership metadata for Helm release %s; preserving local services and PVCs.\n' "$release" >&2
    return 1
  fi
  if [[ "$owner" != "$ownership_label_value" ]]; then
    printf 'Refusing to %s unowned Helm release %s; expected metadata label %s=%s.\n' "$operation" "$release" "$ownership_label_key" "$ownership_label_value" >&2
    return 1
  fi
}

assert_secret_owner() {
  local operation="$1" resource_output owner_output
  if ! resource_output="$(kubectl --kubeconfig "$kubeconfig" --namespace "$namespace" get secret "$secret_name" --ignore-not-found -o name 2>&1)"; then
    printf 'Unable to inspect Kubernetes secret %s; preserving local services and PVCs: %s\n' "$secret_name" "$resource_output" >&2
    return 1
  fi
  [[ -n "$resource_output" ]] || return 0
  if ! owner_output="$(kubectl --kubeconfig "$kubeconfig" --namespace "$namespace" get secret "$secret_name" -o jsonpath='{.metadata.labels.ace\.local/managed-by}' 2>&1)"; then
    printf 'Unable to inspect Kubernetes secret ownership for %s; preserving local services and PVCs: %s\n' "$secret_name" "$owner_output" >&2
    return 1
  fi
  if [[ "$owner_output" != "$ownership_label_value" ]]; then
    printf 'Refusing to %s unowned Kubernetes secret %s; expected metadata label %s=%s.\n' "$operation" "$secret_name" "$ownership_label_key" "$ownership_label_value" >&2
    return 1
  fi
}

remove_release() {
  local release="$1" status_output
  if status_output="$(helm "${helm_args[@]}" status "$release" 2>&1)"; then
    assert_release_owner "$release" remove || return 1
    helm "${helm_args[@]}" uninstall "$release"
  elif [[ "$status_output" == *'release: not found'* ]]; then
    :
  else
    printf 'Unable to inspect Helm release %s; preserving local services and PVCs: %s\n' "$release" "$status_output" >&2
    return 1
  fi
}

assert_local_context_token_path() {
  if [[ -e "$context_token" || -L "$context_token" ]]; then
    [[ -f "$context_token" && ! -L "$context_token" && -O "$context_token" ]] || { printf '%s\n' 'Refusing to remove an unexpected local context-token path.' >&2; return 1; }
  fi
}

remove_internal_token() {
  assert_local_context_token_path || return 1
  assert_secret_owner remove || return 1
  kubectl --kubeconfig "$kubeconfig" --namespace "$namespace" delete secret "$secret_name" --ignore-not-found
  if [[ -e "$context_token" ]]; then rm -- "$context_token"; fi
}

install_local_helm_environment() {
  # A clean checkout has no initialized upstream chart yet. Initialize the
  # reviewed gitlink before checking chart existence or mutating the cluster.
  if [[ "$test_adapter" != '1' ]]; then
    bash "$repository_root/scripts/ensure-local-bifrost-source.sh"
  fi
  chart_files=("$ace_state_chart/Chart.yaml" "$falkordb_chart/Chart.yaml")
  if [[ "$test_adapter" != '1' ]]; then chart_files+=("$bifrost_chart/Chart.yaml"); fi
  for chart_file in "${chart_files[@]}"; do
    [[ -f "$chart_file" && ! -L "$chart_file" ]] \
      || { printf 'Required local Helm chart is missing: %s\n' "$chart_file" >&2; exit 2; }
  done
  namespace_resource="$(kubectl --kubeconfig "$kubeconfig" get namespace "$namespace" --ignore-not-found -o name)"
  if [[ -z "$namespace_resource" ]]; then
    kubectl --kubeconfig "$kubeconfig" create namespace "$namespace"
  fi
  for release in ace-local-state falkordb bifrost; do
    assert_release_owner "$release" modify
  done
  assert_secret_owner modify

  if [[ "$test_adapter" != '1' ]]; then
    command -v envsubst >/dev/null 2>&1 \
      || { printf '%s\n' 'Nix-managed envsubst is required to render the local Bifrost values.' >&2; exit 2; }
    bash "$repository_root/scripts/build-local-images.sh"
  fi

  if [[ -e "$context_token" || -L "$context_token" ]]; then
    [[ -f "$context_token" && ! -L "$context_token" && -O "$context_token" ]] \
      || { printf '%s\n' 'The internal context token must be an owned regular file.' >&2; exit 2; }
    [[ "$(stat -c '%a' -- "$context_token")" == '600' ]] \
      || { printf '%s\n' 'The internal context token must have mode 0600.' >&2; exit 2; }
  else
    token_temporary="$(mktemp "$config_directory/.local-bifrost-context-token.XXXXXX")"
    trap 'rm -f -- "$token_temporary"' EXIT
    od -An -N32 -tx1 /dev/urandom | tr -d ' \n' >"$token_temporary"
    [[ "$(wc -c <"$token_temporary")" -eq 64 ]] \
      || { printf '%s\n' 'Unable to generate the local internal context token.' >&2; exit 1; }
    chmod 600 "$token_temporary"
    mv -T -- "$token_temporary" "$context_token"
    trap - EXIT
  fi

  assert_secret_owner modify
  kubectl --kubeconfig "$kubeconfig" --namespace "$namespace" create secret generic "$secret_name" \
    --from-file="token=$context_token" --dry-run=client -o yaml \
    | kubectl --kubeconfig "$kubeconfig" --namespace "$namespace" label --local -f - "$ownership_label" -o yaml \
    | kubectl --kubeconfig "$kubeconfig" --namespace "$namespace" apply -f -

  # local-path may use WaitForFirstConsumer. Do not wait on this standalone
  # claim before the Bifrost pod that consumes it has been created.
  helm "${helm_args[@]}" upgrade --install ace-local-state "$ace_state_chart" --labels "$ownership_label" --timeout 5m
  helm "${helm_args[@]}" upgrade --install falkordb "$falkordb_chart" --labels "$ownership_label" --wait --timeout 5m
  kubectl --kubeconfig "$kubeconfig" --namespace "$namespace" \
    wait --for=jsonpath='{.status.phase}'=Bound pvc/falkordb-data --timeout=5m
  kubectl --kubeconfig "$kubeconfig" --namespace "$namespace" \
    rollout status statefulset/falkordb --timeout=5m
  response="$(kubectl --kubeconfig "$kubeconfig" --namespace "$namespace" \
    exec statefulset/falkordb -- redis-cli PING)"
  [[ "$response" == 'PONG' ]] \
    || { printf 'FalkorDB readiness probe returned an unexpected response: %s\n' "$response" >&2; exit 1; }

  values_temporary="$(mktemp "$config_directory/.bifrost-values.XXXXXX")"
  trap 'rm -f -- "$values_temporary"' EXIT
  if [[ "$test_adapter" == '1' ]]; then
    cp -- "$repository_root/infra/k8s/ace-local/bifrost-values.yaml.in" "$values_temporary"
  else
    env \
      ACE_LOCAL_IMAGE_TAG="$(git -C "$repository_root" rev-parse --short=12 HEAD)" \
      ACE_LOCAL_WORKSPACE_ROOT="$repository_root" \
      envsubst "\$ACE_LOCAL_IMAGE_TAG \$ACE_LOCAL_WORKSPACE_ROOT" \
        <"$repository_root/infra/k8s/ace-local/bifrost-values.yaml.in" >"$values_temporary"
  fi
  helm "${helm_args[@]}" upgrade --install bifrost "$bifrost_chart" \
    --values "$values_temporary" --labels "$ownership_label" --wait --timeout 10m
  rm -- "$values_temporary"
  trap - EXIT
  kubectl --kubeconfig "$kubeconfig" --namespace "$namespace" \
    wait --for=jsonpath='{.status.phase}'=Bound pvc/ace-local-state --timeout=5m
  kubectl --kubeconfig "$kubeconfig" --namespace "$namespace" \
    wait --for=jsonpath='{.status.phase}'=Bound pvc/data-bifrost-0 --timeout=5m
  kubectl --kubeconfig "$kubeconfig" --namespace "$namespace" \
    rollout status statefulset/bifrost --timeout=10m
}

uninstall_local_helm_environment() {
  for release in bifrost falkordb ace-local-state; do
    assert_release_owner "$release" remove
  done
  assert_secret_owner remove
  assert_local_context_token_path
  remove_release bifrost
  remove_internal_token
  remove_release falkordb
  remove_release ace-local-state
}

declare -Ar LOCAL_HELM_ACTIONS=(
  [install]=install_local_helm_environment
  [uninstall]=uninstall_local_helm_environment
)
"${LOCAL_HELM_ACTIONS[$action]}"
