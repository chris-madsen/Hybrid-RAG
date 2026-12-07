#!/usr/bin/env bash
set -euo pipefail

namespace='flux-system'
kubectl_bin="${KUBECTL_BIN:-kubectl}"
legacy_sources=(bifrost-chart external-secrets-chart)
remove_sources=()
declare -A source_uids=()
declare -A source_resource_versions=()

for source in app-template bifrost-chart external-secrets-chart; do
  "$kubectl_bin" wait --namespace "$namespace" \
    --for=condition=Ready "ocirepository.source.toolkit.fluxcd.io/$source" \
    --timeout=2m
done

"$kubectl_bin" get helmreleases.helm.toolkit.fluxcd.io --all-namespaces \
  -o json | jq -e --argjson names '["bifrost-chart", "external-secrets-chart"]' '
    [ .items[] as $release | select(
      ($release.spec.chart.spec.sourceRef.kind == "GitRepository" and
       ($names | index($release.spec.chart.spec.sourceRef.name) != null)) or
      ($release.spec.chartRef.kind == "GitRepository" and
       ($names | index($release.spec.chartRef.name) != null))
    ) ] | length == 0
  ' >/dev/null

for source in "${legacy_sources[@]}"; do
  resource="$namespace/$source"
  if ! resource_json="$("$kubectl_bin" get \
    gitrepository.source.toolkit.fluxcd.io "$source" \
    --namespace "$namespace" -o json 2>&1)"; then
    if [[ "$resource_json" == *NotFound* ]]; then
      continue
    fi
    printf 'Unable to inspect GitRepository %s: %s\n' \
      "$resource" "$resource_json" >&2
    exit 1
  fi
  jq -e --arg name "$source" '
    .metadata.name == $name and
    .metadata.namespace == "flux-system" and
    .metadata.labels["kustomize.toolkit.fluxcd.io/name"] == "flux-system" and
    .metadata.labels["kustomize.toolkit.fluxcd.io/namespace"] == "flux-system" and
    ((.spec.url == "https://github.com/chris-madsen/bifrost" and
      $name == "bifrost-chart") or
     (.spec.url == "https://github.com/external-secrets/external-secrets" and
      $name == "external-secrets-chart"))
  ' <<<"$resource_json" >/dev/null
  source_uids[$source]="$(jq -er '.metadata.uid' <<<"$resource_json")"
  source_resource_versions[$source]="$(jq -er '.metadata.resourceVersion' \
    <<<"$resource_json")"
  remove_sources+=("$source")
done

if ((${#remove_sources[@]} > 0)); then
  curl_bin="${CURL_BIN:-curl}"
  proxy_port="$((20000 + RANDOM % 20000))"
  proxy_log="$(mktemp)"
  "$kubectl_bin" proxy --address=127.0.0.1 --port="$proxy_port" \
    >"$proxy_log" 2>&1 &
  proxy_pid=$!
  cleanup_proxy() {
    kill "$proxy_pid" 2>/dev/null || true
    wait "$proxy_pid" 2>/dev/null || true
    rm -f -- "$proxy_log"
  }
  trap cleanup_proxy EXIT

  proxy_ready=false
  for _ in {1..50}; do
    if "$curl_bin" --fail --silent --show-error --max-time 1 \
      "http://127.0.0.1:$proxy_port/healthz" >/dev/null 2>&1; then
      proxy_ready=true
      break
    fi
    if ! kill -0 "$proxy_pid" 2>/dev/null; then
      cat "$proxy_log" >&2
      exit 1
    fi
    sleep 0.1
  done
  if [[ "$proxy_ready" != true ]]; then
    cat "$proxy_log" >&2
    exit 1
  fi

  for source in "${remove_sources[@]}"; do
    delete_options="$(jq -cn \
      --arg uid "${source_uids[$source]}" \
      --arg resourceVersion "${source_resource_versions[$source]}" \
      '{apiVersion:"v1",kind:"DeleteOptions",preconditions:{uid:$uid,resourceVersion:$resourceVersion},propagationPolicy:"Foreground"}')"
    "$curl_bin" --fail --silent --show-error --max-time 10 \
      --request DELETE --header 'Content-Type: application/json' \
      --data-binary "$delete_options" \
      "http://127.0.0.1:$proxy_port/apis/source.toolkit.fluxcd.io/v1/namespaces/$namespace/gitrepositories/$source" \
      | jq -e --arg uid "${source_uids[$source]}" '(.kind == "Status" and .status == "Success") or (.kind == "GitRepository" and .metadata.uid == $uid)' >/dev/null
    "$kubectl_bin" wait --namespace "$namespace" --for=delete \
      "gitrepository.source.toolkit.fluxcd.io/$source" --timeout=2m
    printf 'Removed confirmed obsolete GitRepository %s/%s.\n' \
      "$namespace" "$source"
  done
fi
