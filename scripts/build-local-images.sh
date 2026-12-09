#!/usr/bin/env bash
set -euo pipefail

repository_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
readonly repository_root
readonly bifrost_root="$repository_root/infra/upstream/bifrost"
readonly bifrost_commit='039f8964b3b8312170fbeb01d6fcbf7a556cdccd'
readonly node_image="$(cat -- "$repository_root/infra/release/ace-node-image.ref")"
source_commit="$(git -C "$repository_root" rev-parse --verify HEAD)"
readonly source_commit
readonly image_tag="${source_commit:0:12}"
readonly ace_image="ace-local/ace:$image_tag"
readonly bifrost_image="ace-local/bifrost-subscriber:$image_tag"
readonly with_harbor="${ACE_LOCAL_WITH_HARBOR:-0}"
[[ "$with_harbor" == '0' || "$with_harbor" == '1' ]] || { printf '%s\n' 'ACE_LOCAL_WITH_HARBOR must be 0 or 1.' >&2; exit 2; }
k3s_binary="$(command -v k3s 2>/dev/null || true)"
readonly k3s_binary
umask 077

[[ "$source_commit" =~ ^[a-f0-9]{40}$ ]] || { printf '%s\n' 'An exact ACE source commit is required.' >&2; exit 2; }
[[ -z "$(git -C "$repository_root" status --porcelain --untracked-files=all)" ]] \
  || { printf '%s\n' 'Commit or remove local changes before building the local images.' >&2; exit 2; }
[[ -n "$k3s_binary" && "$k3s_binary" == /nix/store/* ]] \
  || { printf '%s\n' 'Enter the locked Nix devShell before building local images.' >&2; exit 2; }
bash "$repository_root/scripts/ensure-local-bifrost-source.sh"
[[ "$(git -C "$bifrost_root" rev-parse HEAD)" == "$bifrost_commit" ]] \
  || { printf '%s\n' 'The Bifrost build source does not match the reviewed pin.' >&2; exit 2; }

build_root="${XDG_CACHE_HOME:-$HOME/.cache}/ace/local-image-builds"
mkdir -p -- "$build_root"
[[ -d "$build_root" && ! -L "$build_root" && -O "$build_root" ]] \
  || { printf '%s\n' 'The local image build cache must be an owned, non-symlink directory.' >&2; exit 2; }
chmod 700 "$build_root"
build_directory="$(mktemp -d "$build_root/build.XXXXXX")"
builder_namespace=''
builder_uid=''
# Record only workload termination and scheduling evidence, never Pod env,
# credentials, source contents or raw BuildKit logs.
diagnose_builder() {
  kubectl --kubeconfig "$KUBECONFIG" --request-timeout=10s -n "$builder_namespace" get pods -l app.kubernetes.io/instance=ace-builder -o json |
    jq '{pods:[.items[] | {name:.metadata.name,phase:.status.phase,reason:.status.reason,message:.status.message,containerStatuses:[.status.containerStatuses[]? | {name,restartCount,state,lastState}]}]}' >&2 || true
  kubectl --kubeconfig "$KUBECONFIG" --request-timeout=10s -n "$builder_namespace" get events -o json |
    jq '{events:[.items[] | select(.type=="Warning" or .reason=="Killing") | {reason,message,count}]}' >&2 || true
  kubectl --kubeconfig "$KUBECONFIG" --request-timeout=10s get nodes -o json |
    jq '{nodes:[.items[] | {name:.metadata.name,conditions:[.status.conditions[] | select(.type=="DiskPressure" or .type=="MemoryPressure" or .type=="PIDPressure") | {type,status,reason}]}]}' >&2 || true
}
cleanup() {
  local status=$?
  trap - EXIT
  if [[ -n "$builder_uid" ]]; then
    if [[ "$status" -ne 0 ]]; then diagnose_builder; fi
    # Delete only the namespace created by this invocation, even after a failure.
    if ! jq -cn --arg uid "$builder_uid" '{apiVersion:"v1",kind:"DeleteOptions",preconditions:{uid:$uid}}' |
      kubectl --kubeconfig "$KUBECONFIG" delete --raw "/api/v1/namespaces/$builder_namespace" -f - >/dev/null ||
      ! kubectl --kubeconfig "$KUBECONFIG" wait --for=delete "namespace/$builder_namespace" --timeout=300s; then
      # Preserve the failure and report the namespace controller's reason.
      kubectl --kubeconfig "$KUBECONFIG" --request-timeout=10s get namespace "$builder_namespace" -o json |
        jq '{uid:.metadata.uid,phase:.status.phase,conditions:[.status.conditions[]? | {type,status,reason}]}' >&2 || true
      diagnose_builder
      printf 'Builder cleanup failed; namespace identity retained at %s\n' "$build_directory/namespace.json" >&2
      exit 1
    fi
  fi
  rm -rf -- "$build_directory"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
command -v buildctl >/dev/null
validate_local_cluster() {
  [[ -n "${KUBECONFIG:-}" && -f "$KUBECONFIG" ]]
  kubectl --kubeconfig "$KUBECONFIG" config view --minify -o json |
    jq -e '.clusters[0].cluster | (.server | test("^https://(127\\.0\\.0\\.1|localhost):[0-9]+$")) and (."insecure-skip-tls-verify" != true) and (."proxy-url" == null)' >/dev/null
}
if [[ -z "${BUILDKIT_HOST:-}" ]]; then
  validate_local_cluster
  unset HELM_KUBEAPISERVER HELM_KUBECAFILE HELM_KUBECONTEXT HELM_KUBEINSECURE_SKIP_TLS_VERIFY
  unset HELM_KUBETLS_SERVER_NAME HELM_KUBETOKEN HELM_KUBEASUSER HELM_KUBEASGROUPS
  builder_image="$(cat -- "$repository_root/infra/k8s/harbor-sandbox/buildkit-image.ref")"
  [[ "$builder_image" =~ ^docker\.io/moby/buildkit@sha256:[a-f0-9]{64}$ ]]
  chart="$(cat -- "$repository_root/infra/k8s/app-template.oci-ref")"
  [[ "$chart" =~ ^oci://ghcr\.io/bjw-s-labs/helm/app-template@sha256:[a-f0-9]{64}$ ]]
  sudo -n -- "$k3s_binary" ctr --namespace k8s.io images pull --platform linux/amd64 "$builder_image"
  # Rootless BuildKit needs upstream unconfined profiles only in this isolated,
  # trusted build namespace. Never grant them to task namespaces.
  jq -cn '{apiVersion:"v1",kind:"Namespace",metadata:{generateName:"ace-local-build-",labels:{"ace.local/managed-by":"ace-local-image-build","pod-security.kubernetes.io/enforce":"privileged"}}}' |
    kubectl --kubeconfig "$KUBECONFIG" create -f - -o json > "$build_directory/namespace.json"
  builder_namespace="$(jq -er '.metadata.name | select(test("^ace-local-build-[a-z0-9]+$"))' "$build_directory/namespace.json")"
  builder_uid="$(jq -er '.metadata.uid | select(length>0)' "$build_directory/namespace.json")"
  printf 'Trusted builder namespace: %s (%s)\n' "$builder_namespace" "$builder_uid"
  helm --kubeconfig "$KUBECONFIG" --namespace "$builder_namespace" install ace-builder "$chart" \
    --values "$repository_root/infra/k8s/harbor-sandbox/buildkit-values.yaml" \
    --set-string "controllers.builder.containers.main.image.digest=${builder_image##*@}" --timeout 120s
  kubectl --kubeconfig "$KUBECONFIG" -n "$builder_namespace" rollout status deployment/ace-buildkit --timeout=180s
  pod="$(kubectl --kubeconfig "$KUBECONFIG" -n "$builder_namespace" get pods -l app.kubernetes.io/instance=ace-builder -o json | jq -er '.items | select(length==1) | .[0].metadata.name')"
  export BUILDKIT_HOST="kube-pod://$pod?namespace=$builder_namespace&container=buildkitd"
fi
case "$BUILDKIT_HOST" in
  unix:///*) [[ -S "${BUILDKIT_HOST#unix://}" ]];;
  kube-pod://*) validate_local_cluster;;
  *) printf '%s\n' 'Only a trusted local Unix or kube-pod BuildKit endpoint is accepted.' >&2; exit 2;;
esac
buildctl --addr "$BUILDKIT_HOST" debug workers >/dev/null
# Images are imported before the next build. Reclaim only the cache of this
# invocation's disposable builder, never a caller-provided/shared endpoint.
reclaim_owned_builder_cache() {
  if [[ -n "$builder_uid" ]]; then
    [[ "$(kubectl --kubeconfig "$KUBECONFIG" --request-timeout=10s get namespace "$builder_namespace" -o jsonpath='{.metadata.uid}')" == "$builder_uid" ]]
    printf '%s\n' 'Reclaiming disposable BuildKit cache after verified OCI import.'
    timeout 120s buildctl --addr "$BUILDKIT_HOST" prune --all >/dev/null
  fi
}

BIFROST_SOURCE_ROOT="$bifrost_root" \
BIFROST_COMMIT="$bifrost_commit" \
BIFROST_CGO_CC="${ACE_BIFROST_CGO_CC:?Enter the locked Nix shell with its musl compiler}" \
GO_BIN="$(command -v go)" \
OUTPUT="$build_directory/bifrost-subscriber-server" \
ACE_PLUGIN_OUTPUT="$build_directory/ace-bifrost-context.so" \
  bash "$repository_root/scripts/build-bifrost-subscriber-server.sh"

install -m 755 "$bifrost_root/transports/docker-entrypoint.sh" "$build_directory/docker-entrypoint.sh"
# Native OCI export/import: no Docker-compatible API or registry.
import_verified() {
  local archive="$1" image="docker.io/$2" digest="$3"
  sudo -n -- "$k3s_binary" ctr --namespace k8s.io images import --digests "$archive"
  sudo -n -- "$k3s_binary" ctr --namespace k8s.io images ls |
    awk -v ref="$image" -v digest="$digest" '$1 == ref && $3 == digest { found=1 } END { exit !found }'
  printf '%s manifest: %s\n' "$image" "$digest"
}
bash "$repository_root/scripts/build-ace-oci.sh" "docker.io/$ace_image" "$node_image" "$build_directory/ace"
import_verified "$build_directory/ace/image.oci.tar" "$ace_image" "$(cat "$build_directory/ace/digest.txt")"
rm -- "$build_directory/ace/image.oci.tar"
reclaim_owned_builder_cache

# Keep the Bifrost context separate from the ACE source and OCI archives.
bifrost_context="$build_directory/bifrost-context"
mkdir -- "$bifrost_context"
install -m 644 "$repository_root/infra/k8s/ace-local/Dockerfile.bifrost" "$bifrost_context/Dockerfile.bifrost"
for input in bifrost-subscriber-server docker-entrypoint.sh ace-bifrost-context.so; do
  mv -- "$build_directory/$input" "$bifrost_context/$input"
done
buildctl --addr "$BUILDKIT_HOST" build --frontend dockerfile.v0 \
  --local context="$bifrost_context" --local dockerfile="$bifrost_context" \
  --opt filename=Dockerfile.bifrost --opt platform=linux/amd64 \
  --output "type=oci,name=docker.io/$bifrost_image,dest=$build_directory/bifrost.oci.tar" \
  --metadata-file "$build_directory/bifrost.metadata.json"
digest="$(jq -er '."containerimage.digest" | select(test("^sha256:[a-f0-9]{64}$"))' "$build_directory/bifrost.metadata.json")"
import_verified "$build_directory/bifrost.oci.tar" "$bifrost_image" "$digest"
rm -- "$build_directory/bifrost.oci.tar"
reclaim_owned_builder_cache

# Harbor acceptance is explicit and independent of the ACE local install.
if [[ "$with_harbor" == '1' ]]; then
  # Provision the same exact Harbor Runner image used by the independent Helm
  # acceptance; no Harbor installation is required on the local host.
  bash "$repository_root/scripts/fetch-harbor-kubernetes-source.sh" "$build_directory/harbor-source"
  bash "$repository_root/scripts/fetch-hermes-runtime-source.sh" "$build_directory/hermes-source"
  bash "$repository_root/scripts/build-harbor-runner-image.sh" "$build_directory/harbor-source" "$build_directory/hermes-source" "$build_directory/harbor-oci"
  harbor_image="$(cat "$build_directory/harbor-oci/image.txt")"
  [[ "$harbor_image" =~ ^ghcr\.io/chris-madsen/hybrid-rag-harbor-runner@sha256:[a-f0-9]{64}$ ]]
  sudo -n -- "$k3s_binary" ctr --namespace k8s.io images import --digests "$build_directory/harbor-oci/runner.oci.tar"
  if ! sudo -n -- "$k3s_binary" ctr --namespace k8s.io images ls -q | grep -Fxq "$harbor_image"; then
    sudo -n -- "$k3s_binary" ctr --namespace k8s.io images tag ghcr.io/chris-madsen/hybrid-rag-harbor-runner:33e3a17-hermes-5b147ab "$harbor_image"
  fi
  sudo -n -- "$k3s_binary" ctr --namespace k8s.io images ls |
    awk -v ref="$harbor_image" -v digest="${harbor_image##*@}" '$1 == ref && $3 == digest { found=1 } END { exit !found }'
  # The Runner is the final (and large) build. Drain the owned cache before
  # namespace termination instead of leaving all its snapshots to kubelet GC.
  rm -- "$build_directory/harbor-oci/runner.oci.tar"
  reclaim_owned_builder_cache
  printf 'Harbor Runner: %s\n' "$harbor_image"
fi

printf 'ACE image: %s\nBifrost image: %s\nACE source: %s\nBifrost source: %s\n' \
  "$ace_image" "$bifrost_image" "$source_commit" "$bifrost_commit"
