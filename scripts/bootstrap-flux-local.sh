#!/usr/bin/env bash
set -euo pipefail

repository_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
readonly repository_root
# Adoption must use the same protected Git state Flux will reconcile.
git -C "$repository_root" fetch --no-tags origin main
[[ "$(git -C "$repository_root" rev-parse HEAD)" == "$(git -C "$repository_root" rev-parse origin/main)" && -z "$(git -C "$repository_root" status --porcelain --untracked-files=all)" ]] \
  || { printf '%s\\n' 'Flux adoption requires a clean checkout of current main.' >&2; exit 2; }
target_key="${ACE_DEPLOYMENT_TARGET:-local-k3s}"
readonly target_key
target_json="$(node "$repository_root/scripts/deployment-plan.mjs" resolve-target "$target_key")"
strategy="$(jq -er '.strategyKind' <<<"$target_json")"
[[ "$strategy" == 'flux-kustomize' ]] \
  || { printf 'Target %s uses unsupported Flux bootstrap strategy: %s\n' "$target_key" "$strategy" >&2; exit 2; }
node "$repository_root/scripts/deployment-plan.mjs" validate-images "$target_key" >/dev/null
cluster_path="$(jq -er '.clusterPath' <<<"$target_json")"
[[ "$cluster_path" =~ ^infra/k8s/flux/clusters/[A-Za-z0-9._/-]+$ ]] \
  || { printf '%s\n' 'Deployment target cluster path is invalid.' >&2; exit 2; }
cluster_dir="$repository_root/$cluster_path"
[[ -d "$cluster_dir" && ! -L "$cluster_dir" ]] \
  || { printf 'Deployment target cluster directory is unavailable: %s\n' "$cluster_path" >&2; exit 2; }

kubeconfig="${KUBECONFIG:-$HOME/.config/ace/local-kubeconfig}"
[[ "$kubeconfig" == "$HOME/.config/ace/local-kubeconfig" \
  && -f "$kubeconfig" && ! -L "$kubeconfig" && -O "$kubeconfig" \
  && "$(stat -c '%a' "$kubeconfig")" == 600 ]] \
  || { printf '%s\n' 'GitOps bootstrap requires the ACE-owned mode-0600 local kubeconfig.' >&2; exit 2; }
manager="$(command -v ace-local-environment-manager 2>/dev/null || true)"
[[ -n "$manager" && "$manager" == /nix/store/* && -x "$manager" ]] \
  || { printf '%s\n' 'Enter the pinned Nix devShell before bootstrapping Flux.' >&2; exit 2; }
expected_kubeconfig_sha="$(sudo -n -- "$manager" verify-helm-target "$(id -u)" "$(id -g)" "$HOME")"
actual_kubeconfig_sha="$(sha256sum -- "$kubeconfig" | awk '{print $1}')"
[[ "$expected_kubeconfig_sha" == "$actual_kubeconfig_sha" ]] \
  || { printf '%s\n' 'Kubeconfig does not match the ACE-owned local target.' >&2; exit 2; }
api_server="$(kubectl --kubeconfig "$kubeconfig" config view --minify -o json | jq -er '.clusters[0].cluster.server')"
[[ "$api_server" =~ ^https://(127\.0\.0\.1|localhost):[0-9]+$ ]] \
  || { printf '%s\n' 'Flux bootstrap is restricted to the ACE-owned loopback k3s API.' >&2; exit 2; }

[[ -f /etc/ace/openbao/local-bootstrap.complete && ! -L /etc/ace/openbao/local-bootstrap.complete ]] \
  || { printf '%s\n' 'Run make bootstrap-openbao-local and complete its one-time auth setup first.' >&2; exit 2; }
sudo -n grep -Fxq 'ghcrPullCredential=kv/ace/local/ghcr-pull' /etc/ace/openbao/local-bootstrap.complete \
  || { printf '%s\n' 'Provision the private GHCR pull credential before Flux adoption.' >&2; exit 2; }
sudo -n grep -Fxq 'githubAppCredential=kv/ace/local/release-github-app' /etc/ace/openbao/local-bootstrap.complete \
  || { printf '%s\n' 'Provision the release automation GitHub App key in OpenBao before Flux adoption.' >&2; exit 2; }
node "$repository_root/infra/deployment/deployment-release.mjs" validate-active "$target_key" >/dev/null \
  || { printf '%s\n' 'A validated immutable deployment bundle must be promoted before Flux adoption.' >&2; exit 2; }
bao_status_file="$(mktemp "${TMPDIR:-/tmp}/ace-openbao-status.XXXXXX")"
trap 'rm -f -- "$bao_status_file"' EXIT
BAO_ADDR=http://127.0.0.1:8200 bao status -format=json >"$bao_status_file"
jq -e '.initialized == true and .sealed == false' "$bao_status_file" >/dev/null \
  || { printf '%s\n' 'OpenBao must be initialized and unsealed before Flux bootstrap.' >&2; exit 2; }

verify_safe_adoption() {
  local namespace_resource='' marker_strategy='' output owner release secret_owner
  namespace_resource="$(kubectl --kubeconfig "$kubeconfig" get namespace ace-local --ignore-not-found -o name)" \
    || { printf '%s\\n' 'Cannot inspect target namespace; refusing adoption.' >&2; exit 2; }
  if [[ -n "$namespace_resource" ]]; then
    marker_strategy="$(kubectl --kubeconfig "$kubeconfig" --namespace ace-local get configmap ace-deployment-owner \
      --ignore-not-found -o jsonpath='{.data.strategy}')"
  fi
  if [[ -n "$marker_strategy" ]]; then
    [[ "$marker_strategy" == flux-kustomize ]] \
      || { printf 'Target is already owned by an unknown deployment strategy: %s\n' "$marker_strategy" >&2; exit 2; }
    return 0
  fi
  [[ -n "$namespace_resource" ]] || return 0
  for release in ace-local-state falkordb bifrost; do
    if output="$(helm --kubeconfig "$kubeconfig" --namespace ace-local get metadata "$release" --output json 2>&1)"; then
      owner="$(jq -er '.labels["ace.local/managed-by"] // ""' <<<"$output")"
      [[ "$owner" == ace-local-environment ]] \
        || { printf 'Refusing to adopt unowned Helm release %s.\n' "$release" >&2; exit 2; }
    elif [[ "$output" != *'release: not found'* ]]; then
      printf 'Unable to inspect Helm release %s; preserving cluster resources.\n' "$release" >&2
      exit 2
    fi
  done
  if secret_owner="$(kubectl --kubeconfig "$kubeconfig" --namespace ace-local get secret ace-bifrost-context \
    --ignore-not-found -o jsonpath='{.metadata.name}{"/"}{.metadata.labels.ace\.local/managed-by}')"; then
    [[ -z "$secret_owner" || "$secret_owner" == ace-bifrost-context/ace-local-environment ]] \
      || { printf '%s\n' 'Refusing to adopt an unowned ACE-to-Bifrost Secret.' >&2; exit 2; }
  else
    printf '%s\n' 'Unable to inspect the ACE-to-Bifrost Secret; preserving cluster resources.' >&2
    exit 2
  fi
}
verify_safe_adoption
# Do not let ESO overwrite an unrelated same-name registry credential.
pull_namespace="$(kubectl --kubeconfig "$kubeconfig" get namespace ace-local --ignore-not-found -o name)"
if [[ -n "$pull_namespace" ]]; then
  pull_owner="$(kubectl --kubeconfig "$kubeconfig" --namespace ace-local get secret ace-ghcr-pull \
    --ignore-not-found -o jsonpath='{.metadata.name}{"/"}{.metadata.labels.ace\.local/managed-by}')"
  [[ -z "$pull_owner" || "$pull_owner" == ace-ghcr-pull/flux-gitops ]] \
    || { printf '%s\n' 'Refusing to overwrite an unowned GHCR pull Secret.' >&2; exit 2; }
fi

workspace_root_input="${ACE_LOCAL_WORKSPACE_ROOT:-$repository_root}"
[[ "$workspace_root_input" == /* && -d "$workspace_root_input" && ! -L "$workspace_root_input" ]] \
  || { printf '%s\n' 'ACE_LOCAL_WORKSPACE_ROOT must be an absolute, existing non-symlink directory.' >&2; exit 2; }
workspace_root="$(realpath -e -- "$workspace_root_input")"
[[ -O "$workspace_root" && "$(git -C "$workspace_root" rev-parse --show-toplevel 2>/dev/null)" == "$workspace_root" ]] \
  || { printf '%s\n' 'The selected workspace must be an operator-owned Git checkout root.' >&2; exit 2; }
if [[ "$workspace_root" != "$repository_root" && ( -z "${ACE_LOCAL_WORKSPACE_ID:-}" || "${ACE_LOCAL_WORKSPACE_ID:-}" == ace-local-workspace-v2 ) ]]; then
  printf '%s\n' 'Set a new stable ACE_LOCAL_WORKSPACE_ID when overriding the workspace root.' >&2
  exit 2
fi
workspace_id="${ACE_LOCAL_WORKSPACE_ID:-ace-local-workspace-v2}"
[[ "$workspace_id" =~ ^[A-Za-z0-9._-]{1,128}$ ]] \
  || { printf '%s\n' 'ACE_LOCAL_WORKSPACE_ID is invalid.' >&2; exit 2; }
if [[ "$workspace_id" == ace-local-workspace-v2 ]]; then
  workspace_container_root='/workspace/Hybrid-RAG'
else
  workspace_root_digest="$(printf '%s' "$workspace_root" | sha256sum | cut -d ' ' -f1)"
  workspace_container_root="/workspace/ace-$workspace_id-$workspace_root_digest"
fi
git_common_dir="$(git -C "$workspace_root" rev-parse --path-format=absolute --git-common-dir)"
git_common_dir="$(realpath -e -- "$git_common_dir")"
[[ -d "$git_common_dir" && ! -L "$git_common_dir" && -O "$git_common_dir" ]] \
  || { printf '%s\n' 'The selected Git common directory is not safely owned.' >&2; exit 2; }
native_trusted="${ACE_CONTEXT_NATIVE_TRUSTED_WORKSPACE:-false}"
[[ "$native_trusted" == true || "$native_trusted" == false ]] \
  || { printf '%s\n' 'ACE_CONTEXT_NATIVE_TRUSTED_WORKSPACE must be true or false.' >&2; exit 2; }

# Use the same validated policy and YAML escaping as imperative Helm.
# No opt-in is inferred from the previous release or ambient cluster state.
# shellcheck source=scripts/local-context-policy.sh
source "$repository_root/scripts/local-context-policy.sh"
load_local_context_policy
yaml_scalar_content() {
  jq -rn --arg value "$1" '$value | @json | .[1:-1]'
}
yaml_workspace_root="$(yaml_scalar_content "$workspace_root")"
yaml_git_common_dir="$(yaml_scalar_content "$git_common_dir")"
yaml_allowed_llm_providers="$(yaml_scalar_content "$context_allowed_llm_providers_json")"
yaml_allowed_llm_models="$(yaml_scalar_content "$context_allowed_llm_models_json")"
yaml_allowed_llm_destinations="$(yaml_scalar_content "$context_allowed_llm_destinations_json")"
yaml_allowed_llm_data_classes="$(yaml_scalar_content "$context_allowed_llm_data_classes_json")"
yaml_allowed_llm_streaming_routes="$(yaml_scalar_content "$context_allowed_llm_streaming_routes_json")"

temporary="$(mktemp -d "${TMPDIR:-/tmp}/ace-flux-bootstrap.XXXXXX")"
trap 'rm -rf -- "$temporary"; rm -f -- "$bao_status_file"' EXIT
chmod 700 "$temporary"
flux install --export --namespace=flux-system >"$temporary/flux-components.yaml"
"$repository_root/scripts/apply-source-controller-memory-policy.sh" \
  "$temporary/flux-components.yaml"
# Reject tag-only or changed Flux controller refs before any live apply.
node "$repository_root/scripts/pin-flux-controller-images.mjs" \
  "$temporary/flux-components.yaml"
kubectl --kubeconfig "$kubeconfig" apply -f "$temporary/flux-components.yaml"
kubectl --kubeconfig "$kubeconfig" apply --server-side \
  --field-manager=kustomize-controller --force-conflicts \
  -f "$cluster_dir/source-controller-memory.yaml"
kubectl --kubeconfig "$kubeconfig" wait --namespace flux-system --for=condition=Available \
  deployment/source-controller deployment/kustomize-controller deployment/helm-controller deployment/notification-controller \
  --timeout=5m

kubectl --kubeconfig "$kubeconfig" apply -f "$cluster_dir/namespace.yaml"
kubectl --kubeconfig "$kubeconfig" apply -f "$cluster_dir/deployment-owner.yaml"
kubectl --kubeconfig "$kubeconfig" --namespace flux-system create configmap ace-local-target \
  --from-literal="ACE_LOCAL_WORKSPACE_ROOT=$yaml_workspace_root" \
  --from-literal="ACE_LOCAL_WORKSPACE_ID=$workspace_id" \
  --from-literal="ACE_LOCAL_WORKSPACE_CONTAINER_ROOT=$workspace_container_root" \
  --from-literal="ACE_LOCAL_GIT_COMMON_DIR=$yaml_git_common_dir" \
  --from-literal="ACE_CONTEXT_NATIVE_TRUSTED_WORKSPACE=$native_trusted" \
  --from-literal="ACE_CONTEXT_EXTERNAL_LLM_OPT_IN=$context_external_llm_opt_in" \
  --from-literal="ACE_CONTEXT_ALLOWED_LLM_PROVIDERS_JSON=$yaml_allowed_llm_providers" \
  --from-literal="ACE_CONTEXT_ALLOWED_LLM_MODELS_BY_PROVIDER_JSON=$yaml_allowed_llm_models" \
  --from-literal="ACE_CONTEXT_ALLOWED_LLM_DESTINATIONS_JSON=$yaml_allowed_llm_destinations" \
  --from-literal="ACE_CONTEXT_ALLOWED_LLM_DATA_CLASSES_JSON=$yaml_allowed_llm_data_classes" \
  --from-literal="ACE_CONTEXT_ALLOWED_LLM_STREAMING_ROUTES_JSON=$yaml_allowed_llm_streaming_routes" \
  --dry-run=client -o yaml \
  | kubectl --kubeconfig "$kubeconfig" apply -f -
kubectl --kubeconfig "$kubeconfig" apply -k "$cluster_dir/flux-system"
kubectl --kubeconfig "$kubeconfig" --namespace flux-system wait \
  --for=condition=Ready gitrepositories.source.toolkit.fluxcd.io/hybrid-rag --timeout=5m
kubectl --kubeconfig "$kubeconfig" --namespace flux-system wait \
  --for=condition=Ready kustomizations.kustomize.toolkit.fluxcd.io/flux-system --timeout=5m
kubectl --kubeconfig "$kubeconfig" --namespace flux-system wait \
  --for=condition=Ready kustomizations.kustomize.toolkit.fluxcd.io/ace-local-infrastructure --timeout=10m
kubectl --kubeconfig "$kubeconfig" --namespace flux-system wait \
  --for=condition=Ready kustomizations.kustomize.toolkit.fluxcd.io/ace-local-secrets --timeout=10m
kubectl --kubeconfig "$kubeconfig" --namespace flux-system wait \
  --for=condition=Ready kustomizations.kustomize.toolkit.fluxcd.io/ace-local-apps --timeout=15m
KUBECONFIG="$kubeconfig" \
  "$repository_root/scripts/cleanup-legacy-flux-chart-gitrepositories.sh"

flux --version
flux get kustomizations --namespace flux-system
printf 'Flux is installed for target %s; workload reconciliation follows the pinned Git digests.\n' "$target_key"
