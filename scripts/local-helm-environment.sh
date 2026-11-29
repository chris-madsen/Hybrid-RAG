#!/usr/bin/env bash
set -euo pipefail

repository_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
readonly repository_root
readonly action="${1:-}"
readonly release='falkordb'
readonly namespace="${ACE_LOCAL_KUBERNETES_NAMESPACE:-ace-local}"
readonly chart="${ACE_LOCAL_FALKORDB_CHART:-$repository_root/infra/helm/falkordb}"
readonly kubeconfig="${KUBECONFIG:-$HOME/.config/ace/local-kubeconfig}"

case "$action" in
  install|uninstall) ;;
  *)
    printf '%s\n' 'Usage: bash scripts/local-helm-environment.sh install|uninstall' >&2
    exit 2
    ;;
esac

for executable in helm kubectl; do
  command -v "$executable" >/dev/null 2>&1 \
    || { printf 'Required Nix-managed command is unavailable: %s\n' "$executable" >&2; exit 2; }
done
[[ -f "$kubeconfig" && ! -L "$kubeconfig" ]] \
  || { printf 'ACE kubeconfig is missing or not a regular file: %s\n' "$kubeconfig" >&2; exit 2; }
[[ -f "$chart/Chart.yaml" && -f "$chart/values.yaml" ]] \
  || { printf 'FalkorDB Helm chart is incomplete: %s\n' "$chart" >&2; exit 2; }

helm_args=(--kubeconfig "$kubeconfig" --namespace "$namespace")
case "$action" in
  install)
    helm "${helm_args[@]}" upgrade --install "$release" "$chart" \
      --create-namespace --wait --timeout 5m
    kubectl --kubeconfig "$kubeconfig" --namespace "$namespace" \
      wait --for=jsonpath='{.status.phase}'=Bound pvc/falkordb-data --timeout=5m
    kubectl --kubeconfig "$kubeconfig" --namespace "$namespace" \
      rollout status statefulset/falkordb --timeout=5m
    response="$(kubectl --kubeconfig "$kubeconfig" --namespace "$namespace" \
      exec statefulset/falkordb -- redis-cli PING)"
    [[ "$response" == 'PONG' ]] \
      || { printf 'FalkorDB readiness probe returned an unexpected response: %s\n' "$response" >&2; exit 1; }
    ;;
  uninstall)
    if status_output="$(helm "${helm_args[@]}" status "$release" 2>&1)"; then
      helm "${helm_args[@]}" uninstall "$release"
    elif [[ "$status_output" == *'release: not found'* ]]; then
      :
    else
      printf 'Unable to inspect the FalkorDB Helm release; preserving the k3s service and data: %s\n' "$status_output" >&2
      exit 1
    fi
    ;;
esac