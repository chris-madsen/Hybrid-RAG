#!/usr/bin/env bash
set -euo pipefail

if [[ "$#" -ne 1 || ! -f "$1" || -L "$1" ]]; then
  printf 'Usage: %s <flux-export-yaml>\n' "${0##*/}" >&2
  exit 2
fi

flux_export="$1"
controller_count="$(yq ea '[select(.kind == "Deployment" and .metadata.name == "source-controller")] | length' "$flux_export")"
if [[ "$controller_count" != 1 ]]; then
  printf 'Expected one source-controller Deployment in Flux export; found %s.\n' \
    "$controller_count" >&2
  exit 1
fi

yq -i '
  (select(.kind == "Deployment" and .metadata.name == "source-controller")
    | .spec.template.spec.containers[] | select(.name == "manager")
    | .resources.requests.memory) = "256Mi" |
  (select(.kind == "Deployment" and .metadata.name == "source-controller")
    | .spec.template.spec.containers[] | select(.name == "manager")
    | .resources.limits.memory) = "2Gi" |
  (select(.kind == "Deployment" and .metadata.name == "source-controller")
    | .spec.template.spec.containers[] | select(.name == "manager")
    | .env[] | select(.name == "GOMEMLIMIT") | .value) = "1610612736" |
  del(select(.kind == "Deployment" and .metadata.name == "source-controller")
    | .spec.template.spec.containers[] | select(.name == "manager")
    | .env[] | select(.name == "GOMEMLIMIT") | .valueFrom)
' "$flux_export"
