#!/usr/bin/env bash
set -euo pipefail

repository_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
readonly repository_root
readonly action="${1:-}"
if [[ "$action" == 'install' ]]; then
  native_trusted_workspace="${ACE_CONTEXT_NATIVE_TRUSTED_WORKSPACE:-false}"
  [[ "$native_trusted_workspace" == true || "$native_trusted_workspace" == false ]] \
    || { printf '%s\n' 'ACE_CONTEXT_NATIVE_TRUSTED_WORKSPACE must be true or false.' >&2; exit 2; }
  context_external_llm_opt_in="${ACE_CONTEXT_EXTERNAL_LLM_OPT_IN:-false}"
  [[ "$context_external_llm_opt_in" == true || "$context_external_llm_opt_in" == false ]] \
    || { printf '%s\n' 'ACE_CONTEXT_EXTERNAL_LLM_OPT_IN must be true or false.' >&2; exit 2; }
  context_allowed_llm_providers_json="${ACE_CONTEXT_ALLOWED_LLM_PROVIDERS_JSON:-[]}"
  context_allowed_llm_models_json="${ACE_CONTEXT_ALLOWED_LLM_MODELS_BY_PROVIDER_JSON:-}"
  [[ -n "$context_allowed_llm_models_json" ]] || context_allowed_llm_models_json='{}'
  context_allowed_llm_destinations_json="${ACE_CONTEXT_ALLOWED_LLM_DESTINATIONS_JSON:-[]}"
  context_allowed_llm_data_classes_json="${ACE_CONTEXT_ALLOWED_LLM_DATA_CLASSES_JSON:-[]}"
  context_allowed_llm_streaming_routes_json="${ACE_CONTEXT_ALLOWED_LLM_STREAMING_ROUTES_JSON:-[]}"
  validate_json_shape() {
    local name="$1" raw="$2" expression="$3"
    if ! jq -e -s "length == 1 and (.[0] | ($expression))" >/dev/null <<<"$raw"; then
      printf 'Invalid JSON policy input: %s\n' "$name" >&2
      exit 2
    fi
  }
  json_string_array='type == "array" and all(.[]; type == "string" and length > 0)'
  validate_json_shape ACE_CONTEXT_ALLOWED_LLM_PROVIDERS_JSON "$context_allowed_llm_providers_json" "$json_string_array"
  validate_json_shape ACE_CONTEXT_ALLOWED_LLM_DESTINATIONS_JSON "$context_allowed_llm_destinations_json" "$json_string_array"
  validate_json_shape ACE_CONTEXT_ALLOWED_LLM_DATA_CLASSES_JSON "$context_allowed_llm_data_classes_json" \
    'type == "array" and all(.[]; . == "private_source" or . == "private_conversation" or . == "project_document" or . == "public")'
  validate_json_shape ACE_CONTEXT_ALLOWED_LLM_MODELS_BY_PROVIDER_JSON "$context_allowed_llm_models_json" \
    'type == "object" and all(to_entries[]; (.key | type == "string" and length > 0) and (.value | type == "array" and all(.[]; type == "string" and length > 0)))'
  validate_json_shape ACE_CONTEXT_ALLOWED_LLM_STREAMING_ROUTES_JSON "$context_allowed_llm_streaming_routes_json" \
    'type == "array" and all(.[]; type == "object" and (.provider | type == "string" and length > 0) and (.model | type == "string" and length > 0) and (.destination | type == "string" and length > 0))'
  if ! jq -e --argjson providers "$context_allowed_llm_providers_json" \
    --argjson models "$context_allowed_llm_models_json" \
    --argjson destinations "$context_allowed_llm_destinations_json" \
    'all(.[]; . as $route | ($providers | index($route.provider)) != null and (($models[$route.provider] // []) | index($route.model)) != null and ($destinations | index($route.destination)) != null)' \
    <<<"$context_allowed_llm_streaming_routes_json" >/dev/null; then
    printf '%s\n' 'Streaming route allowlist must be a subset of provider/model/destination allowlists.' >&2
    exit 2
  fi
  if [[ "$context_external_llm_opt_in" == true ]]; then
    for policy_json in "$context_allowed_llm_providers_json" "$context_allowed_llm_models_json" \
      "$context_allowed_llm_destinations_json" "$context_allowed_llm_data_classes_json"; do
      jq -e 'length > 0' >/dev/null <<<"$policy_json" || {
        printf '%s\n' 'External LLM opt-in requires non-empty provider, model, destination and data-class allowlists.' >&2
        exit 2
      }
    done
  fi
  workspace_root_input="${ACE_LOCAL_WORKSPACE_ROOT:-$repository_root}"
  [[ "$workspace_root_input" == /* && -d "$workspace_root_input" && ! -L "$workspace_root_input" ]] \
    || { printf '%s\n' 'ACE_LOCAL_WORKSPACE_ROOT must be an absolute, existing non-symlink directory.' >&2; exit 2; }
  ACE_LOCAL_WORKSPACE_ROOT="$(realpath -e -- "$workspace_root_input")"
  [[ -d "$ACE_LOCAL_WORKSPACE_ROOT" && -O "$ACE_LOCAL_WORKSPACE_ROOT" ]] \
    || { printf '%s\n' 'ACE local workspace root must be a real directory owned by the operator.' >&2; exit 2; }
  workspace_git_root="$(git -C "$ACE_LOCAL_WORKSPACE_ROOT" rev-parse --show-toplevel 2>/dev/null || true)"
  [[ -n "$workspace_git_root" && "$(realpath -e -- "$workspace_git_root")" == "$ACE_LOCAL_WORKSPACE_ROOT" ]] \
    || { printf '%s\n' 'ACE_LOCAL_WORKSPACE_ROOT must name a Git checkout root.' >&2; exit 2; }
  workspace_id_override="${ACE_LOCAL_WORKSPACE_ID:-}"
  if [[ "$ACE_LOCAL_WORKSPACE_ROOT" != "$repository_root" \
    && ( -z "$workspace_id_override" || "$workspace_id_override" == 'ace-local-workspace-v2' ) ]]; then
    printf '%s\n' 'Set ACE_LOCAL_WORKSPACE_ID to a new stable ID when overriding the workspace root.' >&2
    exit 2
  fi
  ACE_LOCAL_WORKSPACE_ID="${workspace_id_override:-ace-local-workspace-v2}"
  [[ "$ACE_LOCAL_WORKSPACE_ID" =~ ^[A-Za-z0-9._-]{1,128}$ ]] \
    || { printf '%s\n' 'ACE_LOCAL_WORKSPACE_ID must be 1-128 ASCII letters, digits, dots, underscores or hyphens.' >&2; exit 2; }
  if [[ "$ACE_LOCAL_WORKSPACE_ID" == 'ace-local-workspace-v2' ]]; then
    ACE_LOCAL_WORKSPACE_CONTAINER_ROOT='/workspace/Hybrid-RAG'
  else
    workspace_root_digest="$(printf '%s' "$ACE_LOCAL_WORKSPACE_ROOT" | sha256sum | cut -d ' ' -f1)"
    ACE_LOCAL_WORKSPACE_CONTAINER_ROOT="/workspace/ace-$ACE_LOCAL_WORKSPACE_ID-$workspace_root_digest"
  fi
  readonly ACE_LOCAL_WORKSPACE_ROOT ACE_LOCAL_WORKSPACE_ID ACE_LOCAL_WORKSPACE_CONTAINER_ROOT
  ACE_LOCAL_GIT_COMMON_DIR="$(git -C "$ACE_LOCAL_WORKSPACE_ROOT" rev-parse --path-format=absolute --git-common-dir)"
  ACE_LOCAL_GIT_COMMON_DIR="$(realpath -e -- "$ACE_LOCAL_GIT_COMMON_DIR")"
  [[ -d "$ACE_LOCAL_GIT_COMMON_DIR" && ! -L "$ACE_LOCAL_GIT_COMMON_DIR" && -O "$ACE_LOCAL_GIT_COMMON_DIR" ]] \
    || { printf '%s\n' 'ACE Git common directory must be an owned, non-symlink directory.' >&2; exit 2; }
  readonly ACE_LOCAL_GIT_COMMON_DIR
fi
readonly namespace="${ACE_LOCAL_KUBERNETES_NAMESPACE:-ace-local}"
readonly kubeconfig_source="${KUBECONFIG:-$HOME/.config/ace/local-kubeconfig}"
readonly config_directory="$HOME/.config/ace"
readonly context_token="$config_directory/local-bifrost-context-token"
readonly workspace_key="$config_directory/local-bifrost-workspace-key"
readonly secret_name='ace-bifrost-context'
readonly ownership_label_key='ace.local/managed-by'
readonly ownership_label_value='ace-local-environment'
readonly ownership_label="$ownership_label_key=$ownership_label_value"
# Published app-template 4.5.0 (Apache-2.0), including common 4.5.0.
# Use the immutable OCI manifest rather than maintaining local chart templates.
app_template_chart="$(cat -- "$repository_root/infra/k8s/app-template.oci-ref")"
readonly app_template_chart
[[ "$app_template_chart" =~ ^oci://ghcr\.io/bjw-s-labs/helm/app-template@sha256:[a-f0-9]{64}$ ]] \
  || { printf '%s\n' 'Invalid upstream app-template OCI pin.' >&2; exit 2; }
readonly falkordb_values="$repository_root/infra/k8s/ace-local/falkordb-values.yaml"
readonly ace_state_values="$repository_root/infra/k8s/ace-local/ace-state-values.yaml"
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

for executable in helm kubectl jq envsubst; do
  command -v "$executable" >/dev/null 2>&1 \
    || { printf 'Required Nix-managed command is unavailable: %s\n' "$executable" >&2; exit 2; }
done
[[ -f "$kubeconfig_source" && ! -L "$kubeconfig_source" && -O "$kubeconfig_source" ]] \
  || { printf 'ACE kubeconfig is missing or not an owned regular file: %s\n' "$kubeconfig_source" >&2; exit 2; }

install -d -m 700 -- "$config_directory"
[[ -d "$config_directory" && ! -L "$config_directory" && -O "$config_directory" ]] \
  || { printf '%s\n' 'ACE local configuration directory must be owned by the operator and not a symlink.' >&2; exit 2; }
chmod 700 "$config_directory"
exec 9>"$config_directory/local-helm-environment.lock"
chmod 600 "$config_directory/local-helm-environment.lock"
flock -x 9

if [[ "$test_adapter" == '1' ]]; then
  # The unprivileged temporary-root harness has no real cluster identity.
  expected_kubeconfig_sha="$(sha256sum -- "$kubeconfig_source" | awk '{print $1}')"
else
  [[ "$kubeconfig_source" == "$config_directory/local-kubeconfig" ]] \
    || { printf '%s\n' 'Refusing to use a kubeconfig other than the ACE-managed local file.' >&2; exit 2; }
  manager="$(command -v ace-local-environment-manager 2>/dev/null || true)"
  [[ "$manager" == /nix/store/* && -x "$manager" ]] \
    || { printf '%s\n' 'Enter the locked Nix devShell before managing Helm releases.' >&2; exit 2; }
  expected_kubeconfig_sha="$(sudo -n -- "$manager" verify-helm-target "$(id -u)" "$(id -g)" "$HOME")"
fi
[[ "$expected_kubeconfig_sha" =~ ^[a-f0-9]{64}$ ]] \
  || { printf '%s\n' 'The owned kubeconfig digest is unavailable.' >&2; exit 2; }

# Use one private snapshot so a later replacement of the operator's original
# file cannot redirect Helm or kubectl to a different target.
umask 077
kubeconfig="$(mktemp "$config_directory/.helm-kubeconfig.XXXXXX")"
readonly kubeconfig
token_temporary=''
values_temporary=''
cleanup_temporary_files() {
  rm -f -- "$kubeconfig"
  if [[ -n "$token_temporary" ]]; then rm -f -- "$token_temporary"; fi
  if [[ -n "$values_temporary" ]]; then rm -f -- "$values_temporary"; fi
}
trap cleanup_temporary_files EXIT
cat -- "$kubeconfig_source" >"$kubeconfig"
[[ "$(sha256sum -- "$kubeconfig" | awk '{print $1}')" == "$expected_kubeconfig_sha" ]] \
  || { printf '%s\n' 'ACE kubeconfig changed before Helm execution; preserving cluster resources.' >&2; exit 2; }
# Helm's environment overrides must not supersede the verified kubeconfig.
unset HELM_KUBEAPISERVER HELM_KUBECAFILE HELM_KUBECONTEXT HELM_KUBEINSECURE_SKIP_TLS_VERIFY
unset HELM_KUBETLS_SERVER_NAME HELM_KUBETOKEN HELM_KUBEASUSER HELM_KUBEASGROUPS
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

assert_deployment_target() {
  local operation="$1" namespace_resource strategy_output
  if ! namespace_resource="$(kubectl --kubeconfig "$kubeconfig" get namespace "$namespace" --ignore-not-found -o name 2>&1)"; then
    printf 'Unable to inspect deployment target ownership; preserving cluster resources: %s\n' "$namespace_resource" >&2
    return 1
  fi
  [[ -n "$namespace_resource" ]] || return 0
  if ! strategy_output="$(kubectl --kubeconfig "$kubeconfig" --namespace "$namespace" get configmap ace-deployment-owner --ignore-not-found -o jsonpath='{.data.strategy}' 2>&1)"; then
    printf 'Unable to inspect deployment strategy; preserving cluster resources: %s\n' "$strategy_output" >&2
    return 1
  fi
  case "$strategy_output" in
    ''|local-helm) ;;
    flux-kustomize)
      printf 'Refusing to %s local Helm resources: Flux GitOps strategy owns this target.\n' "$operation" >&2
      return 1
      ;;
    *)
      printf 'Refusing to %s local Helm resources: unknown deployment strategy %s.\n' "$operation" "$strategy_output" >&2
      return 1
      ;;
  esac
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
  local path
  for path in "$context_token" "$workspace_key"; do
    if [[ -e "$path" || -L "$path" ]]; then
      [[ -f "$path" && ! -L "$path" && -O "$path" ]] || { printf '%s\n' 'Refusing to remove an unexpected local context-token path.' >&2; return 1; }
    fi
  done
}

remove_internal_token() {
  assert_local_context_token_path || return 1
  assert_secret_owner remove || return 1
  kubectl --kubeconfig "$kubeconfig" --namespace "$namespace" delete secret "$secret_name" --ignore-not-found
  if [[ -e "$context_token" ]]; then rm -- "$context_token"; fi
  if [[ -e "$workspace_key" ]]; then rm -- "$workspace_key"; fi
}

install_local_helm_environment() {
  # A clean checkout has no initialized upstream chart yet. Initialize the
  # reviewed gitlink before checking chart existence or mutating the cluster.
  if [[ "$test_adapter" != '1' ]]; then
    bash "$repository_root/scripts/ensure-local-bifrost-source.sh"
  fi
  chart_files=("$ace_state_values" "$falkordb_values")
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
    env -u BUILDKIT_HOST KUBECONFIG="$kubeconfig" bash "$repository_root/scripts/build-local-images.sh"
  fi

  if [[ -e "$context_token" || -L "$context_token" ]]; then
    [[ -f "$context_token" && ! -L "$context_token" && -O "$context_token" ]] \
      || { printf '%s\n' 'The internal context token must be an owned regular file.' >&2; exit 2; }
    [[ "$(stat -c '%a' -- "$context_token")" == '600' ]] \
      || { printf '%s\n' 'The internal context token must have mode 0600.' >&2; exit 2; }
  else
    token_temporary="$(mktemp "$config_directory/.local-bifrost-context-token.XXXXXX")"
    od -An -N32 -tx1 /dev/urandom | tr -d ' \n' >"$token_temporary"
    [[ "$(wc -c <"$token_temporary")" -eq 64 ]] \
      || { printf '%s\n' 'Unable to generate the local internal context token.' >&2; exit 1; }
    chmod 600 "$token_temporary"
    mv -T -- "$token_temporary" "$context_token"
    token_temporary=''
  fi

  # Separate operator-local routing capability from the internal RPC token.
  if [[ -e "$workspace_key" || -L "$workspace_key" ]]; then
    [[ -f "$workspace_key" && ! -L "$workspace_key" && -O "$workspace_key" && "$(stat -c '%a' -- "$workspace_key")" == '600' ]] \
      || { printf '%s\n' 'Invalid local workspace routing key file.' >&2; exit 2; }
  else
    token_temporary="$(mktemp "$config_directory/.local-bifrost-workspace-key.XXXXXX")"
    od -An -N32 -tx1 /dev/urandom | tr -d ' \n' >"$token_temporary"
    chmod 600 "$token_temporary"
    mv -T -- "$token_temporary" "$workspace_key"
    token_temporary=''
  fi
  [[ "$(wc -c <"$workspace_key")" -eq 64 ]] && grep -Eq '^[0-9a-f]{64}$' "$workspace_key" \
    || { printf '%s\n' 'Invalid local workspace routing key encoding.' >&2; exit 2; }

  assert_secret_owner modify
  kubectl --kubeconfig "$kubeconfig" --namespace "$namespace" create secret generic "$secret_name" \
    --from-file="token=$context_token" --from-file="workspace-routing-key=$workspace_key" --dry-run=client -o yaml \
    | kubectl --kubeconfig "$kubeconfig" --namespace "$namespace" label --local -f - "$ownership_label" -o yaml \
    | kubectl --kubeconfig "$kubeconfig" --namespace "$namespace" apply -f -

  # local-path may use WaitForFirstConsumer. Do not wait on this standalone
  # claim before the Bifrost pod that consumes it has been created.
  helm "${helm_args[@]}" upgrade --install ace-local-state "$app_template_chart" --values "$ace_state_values" --labels "$ownership_label" --timeout 5m
  helm "${helm_args[@]}" upgrade --install falkordb "$app_template_chart" --values "$falkordb_values" --labels "$ownership_label" --wait --timeout 5m
  kubectl --kubeconfig "$kubeconfig" --namespace "$namespace" \
    wait --for=jsonpath='{.status.phase}'=Bound pvc/falkordb-data --timeout=5m
  kubectl --kubeconfig "$kubeconfig" --namespace "$namespace" \
    rollout status statefulset/falkordb --timeout=5m
  response="$(kubectl --kubeconfig "$kubeconfig" --namespace "$namespace" \
    exec statefulset/falkordb -- redis-cli PING)"
  [[ "$response" == 'PONG' ]] \
    || { printf 'FalkorDB readiness probe returned an unexpected response: %s\n' "$response" >&2; exit 1; }

  values_temporary="$(mktemp "$config_directory/.bifrost-values.XXXXXX")"
  if [[ "$test_adapter" == '1' ]]; then
    image_tag='ace-local-test'
  else
    image_tag="$(git -C "$repository_root" rev-parse --short=12 HEAD)"
  fi
  # JSON string escapes are valid in YAML double-quoted scalars. Keep the
  # canonical filesystem identity unchanged and escape only at rendering.
  local yaml_workspace_root yaml_git_common_dir yaml_allowed_llm_providers yaml_allowed_llm_models
  local yaml_allowed_llm_destinations yaml_allowed_llm_data_classes yaml_allowed_llm_streaming_routes
  yaml_workspace_root="$(jq -rn --arg path "$ACE_LOCAL_WORKSPACE_ROOT" '$path | @json | .[1:-1]')"
  yaml_git_common_dir="$(jq -rn --arg path "$ACE_LOCAL_GIT_COMMON_DIR" '$path | @json | .[1:-1]')"
  yaml_allowed_llm_providers="$(jq -rn --arg value "$context_allowed_llm_providers_json" '$value | @json | .[1:-1]')"
  yaml_allowed_llm_models="$(jq -rn --arg value "$context_allowed_llm_models_json" '$value | @json | .[1:-1]')"
  yaml_allowed_llm_destinations="$(jq -rn --arg value "$context_allowed_llm_destinations_json" '$value | @json | .[1:-1]')"
  yaml_allowed_llm_data_classes="$(jq -rn --arg value "$context_allowed_llm_data_classes_json" '$value | @json | .[1:-1]')"
  yaml_allowed_llm_streaming_routes="$(jq -rn --arg value "$context_allowed_llm_streaming_routes_json" '$value | @json | .[1:-1]')"
  env \
    ACE_LOCAL_IMAGE_TAG="$image_tag" \
    ACE_BIFROST_IMAGE_REPOSITORY='ace-local/bifrost-subscriber' \
    ACE_ACE_IMAGE_REPOSITORY='ace-local/ace' \
    ACE_IMAGE_PULL_POLICY=Never \
    ACE_LOCAL_WORKSPACE_ROOT="$yaml_workspace_root" \
    ACE_LOCAL_WORKSPACE_ID="$ACE_LOCAL_WORKSPACE_ID" \
    ACE_LOCAL_WORKSPACE_CONTAINER_ROOT="$ACE_LOCAL_WORKSPACE_CONTAINER_ROOT" \
    ACE_LOCAL_GIT_COMMON_DIR="$yaml_git_common_dir" \
    ACE_CONTEXT_NATIVE_TRUSTED_WORKSPACE="$native_trusted_workspace" \
    ACE_CONTEXT_EXTERNAL_LLM_OPT_IN="$context_external_llm_opt_in" \
    ACE_CONTEXT_ALLOWED_LLM_PROVIDERS_JSON="$yaml_allowed_llm_providers" \
    ACE_CONTEXT_ALLOWED_LLM_MODELS_BY_PROVIDER_JSON="$yaml_allowed_llm_models" \
    ACE_CONTEXT_ALLOWED_LLM_DESTINATIONS_JSON="$yaml_allowed_llm_destinations" \
    ACE_CONTEXT_ALLOWED_LLM_DATA_CLASSES_JSON="$yaml_allowed_llm_data_classes" \
    ACE_CONTEXT_ALLOWED_LLM_STREAMING_ROUTES_JSON="$yaml_allowed_llm_streaming_routes" \
    envsubst "\$ACE_LOCAL_IMAGE_TAG \$ACE_BIFROST_IMAGE_REPOSITORY \$ACE_ACE_IMAGE_REPOSITORY \$ACE_IMAGE_PULL_POLICY \$ACE_LOCAL_WORKSPACE_ROOT \$ACE_LOCAL_WORKSPACE_ID \$ACE_LOCAL_WORKSPACE_CONTAINER_ROOT \$ACE_LOCAL_GIT_COMMON_DIR \$ACE_CONTEXT_NATIVE_TRUSTED_WORKSPACE \$ACE_CONTEXT_EXTERNAL_LLM_OPT_IN \$ACE_CONTEXT_ALLOWED_LLM_PROVIDERS_JSON \$ACE_CONTEXT_ALLOWED_LLM_MODELS_BY_PROVIDER_JSON \$ACE_CONTEXT_ALLOWED_LLM_DESTINATIONS_JSON \$ACE_CONTEXT_ALLOWED_LLM_DATA_CLASSES_JSON \$ACE_CONTEXT_ALLOWED_LLM_STREAMING_ROUTES_JSON" \
      <"$repository_root/infra/k8s/ace-local/bifrost-values.yaml.in" >"$values_temporary"
  helm "${helm_args[@]}" upgrade --install bifrost "$bifrost_chart" \
    --values "$values_temporary" --labels "$ownership_label" --wait --timeout 10m --force-conflicts
  rm -- "$values_temporary"
  values_temporary=''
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
assert_deployment_target "$action"
"${LOCAL_HELM_ACTIONS[$action]}"
