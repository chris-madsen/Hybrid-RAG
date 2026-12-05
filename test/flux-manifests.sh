#!/usr/bin/env bash
set -euo pipefail

repository_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
command -v kubectl >/dev/null

cluster_manifest="$(kubectl kustomize "$repository_root/infra/k8s/flux/clusters/local-k3s")"
grep -Fq 'kind: GitRepository' <<<"$cluster_manifest"
grep -Fq 'kind: Kustomization' <<<"$cluster_manifest"
grep -Fq 'path: ./infra/k8s/ace-local' <<<"$cluster_manifest"

application_manifest="$(kubectl kustomize "$repository_root/infra/k8s/ace-local")"
[[ "$(grep -c '^kind: HelmRelease$' <<<"$application_manifest")" -eq 3 ]]
grep -Fq 'name: ace-local-state' <<<"$application_manifest"
grep -Fq 'name: falkordb' <<<"$application_manifest"
grep -Fq 'name: bifrost' <<<"$application_manifest"

secret_manifest="$(kubectl kustomize "$repository_root/infra/k8s/flux/secrets/local-k3s")"
grep -Fq 'kind: ExternalSecret' <<<"$secret_manifest"
! grep -Eq 'token:[[:space:]]+[[:alnum:]]{20,}' <<<"$secret_manifest"

printf '%s\n' 'Flux target and application Kustomizations render without live credentials or cluster access.'
