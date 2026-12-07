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

for source in "${remove_sources[@]}"; do
  "$kubectl_bin" delete gitrepository.source.toolkit.fluxcd.io "$source" \
    --namespace "$namespace" \
    --preconditions="uid=${source_uids[$source]},resourceVersion=${source_resource_versions[$source]}" \
    --wait=true
  printf 'Removed confirmed obsolete GitRepository %s/%s.\n' \
    "$namespace" "$source"
done
