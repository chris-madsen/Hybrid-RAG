#!/usr/bin/env bash
set -euo pipefail

repository_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
readonly repository_root
readonly bifrost_root="$repository_root/infra/upstream/bifrost"
readonly bifrost_commit='039f8964b3b8312170fbeb01d6fcbf7a556cdccd'
readonly node_image='node:22.23.5-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb'
source_commit="$(git -C "$repository_root" rev-parse --verify HEAD)"
readonly source_commit
readonly image_tag="${source_commit:0:12}"
readonly ace_image="ace-local/ace:$image_tag"
readonly bifrost_image="ace-local/bifrost-subscriber:$image_tag"
k3s_binary="$(command -v k3s 2>/dev/null || true)"
readonly k3s_binary
readonly image_builder="${ACE_LOCAL_IMAGE_BUILDER:-docker}"

[[ "$source_commit" =~ ^[a-f0-9]{40}$ ]] || { printf '%s\n' 'An exact ACE source commit is required.' >&2; exit 2; }
[[ -z "$(git -C "$repository_root" status --porcelain --untracked-files=all)" ]] \
  || { printf '%s\n' 'Commit or remove local changes before building the local images.' >&2; exit 2; }
[[ -n "$k3s_binary" && "$k3s_binary" == /nix/store/* ]] \
  || { printf '%s\n' 'Enter the locked Nix devShell before building local images.' >&2; exit 2; }
# Experimental selection until the host lifecycle and Harbor task builds pass
# #408. A failed native build never falls back to Docker.
case "$image_builder" in
  docker)
    [[ -S /run/docker.sock ]] \
      || { printf '%s\n' 'The existing Docker API socket /run/docker.sock is unavailable.' >&2; exit 2; }
    ;;
  buildkit)
    command -v buildctl >/dev/null
    case "${BUILDKIT_HOST:-}" in
      unix:///*)
        [[ -S "${BUILDKIT_HOST#unix://}" ]]
        ;;
      kube-pod://*)
        [[ -n "${KUBECONFIG:-}" && -f "$KUBECONFIG" ]]
        kubectl --kubeconfig "$KUBECONFIG" config view --minify -o json |
          jq -e '.clusters[0].cluster | (.server | test("^https://(127\\.0\\.0\\.1|localhost):[0-9]+$")) and (."insecure-skip-tls-verify" != true) and (."proxy-url" == null)' >/dev/null
        ;;
      *) printf '%s\n' 'Native builds require an explicit trusted local Unix or kube-pod BuildKit endpoint.' >&2; exit 2 ;;
    esac
    buildctl --addr "$BUILDKIT_HOST" debug workers >/dev/null
    ;;
  *) printf '%s\n' 'ACE_LOCAL_IMAGE_BUILDER must be docker or buildkit.' >&2; exit 2 ;;
esac
bash "$repository_root/scripts/ensure-local-bifrost-source.sh"
[[ "$(git -C "$bifrost_root" rev-parse HEAD)" == "$bifrost_commit" ]] \
  || { printf '%s\n' 'The Bifrost build source does not match the reviewed pin.' >&2; exit 2; }

build_root="${XDG_CACHE_HOME:-$HOME/.cache}/ace/local-image-builds"
mkdir -p -- "$build_root"
[[ -d "$build_root" && ! -L "$build_root" && -O "$build_root" ]] \
  || { printf '%s\n' 'The local image build cache must be an owned, non-symlink directory.' >&2; exit 2; }
chmod 700 "$build_root"
build_directory="$(mktemp -d "$build_root/build.XXXXXX")"
trap 'rm -rf -- "$build_directory"' EXIT

BIFROST_SOURCE_ROOT="$bifrost_root" \
BIFROST_COMMIT="$bifrost_commit" \
BIFROST_CGO_CC="${ACE_BIFROST_CGO_CC:?Enter the locked Nix shell with its musl compiler}" \
GO_BIN="$(command -v go)" \
OUTPUT="$build_directory/bifrost-subscriber-server" \
ACE_PLUGIN_OUTPUT="$build_directory/ace-bifrost-context.so" \
  bash "$repository_root/scripts/build-bifrost-subscriber-server.sh"

install -m 755 "$bifrost_root/transports/docker-entrypoint.sh" "$build_directory/docker-entrypoint.sh"
if [[ "$image_builder" == buildkit ]]; then
  # The same checked-in Dockerfiles and source-verified compiled artifacts are
  # used. Only tracked build inputs enter the explicitly trusted builder.
  ace_context="$build_directory/ace-context"
  mkdir -- "$ace_context"
  (cd "$repository_root" && npm run build)
  [[ -z "$(git -C "$repository_root" status --porcelain --untracked-files=all)" ]]
  git -C "$repository_root" archive "$source_commit" Dockerfile.ace .dockerignore package.json package-lock.json tsconfig.json src scripts integrations |
    tar -xf - -C "$ace_context"
  cp -a -- "$repository_root/dist" "$ace_context/dist"

  # Native OCI export/import: no Docker-compatible API or registry.
  # Verify the exact named manifest after each import; a stale tag fails.
  build_and_import() {
    local context="$1" dockerfile="$2" image="docker.io/$3" name="$4"
    shift 4
    local archive="$build_directory/$name.oci.tar" metadata="$build_directory/$name.metadata.json" digest
    buildctl --addr "$BUILDKIT_HOST" build --frontend dockerfile.v0 \
      --local context="$context" --local dockerfile="$context" \
      --opt "filename=$dockerfile" --opt platform=linux/amd64 "$@" \
      --output "type=oci,name=$image,dest=$archive" --metadata-file "$metadata"
    digest="$(jq -er '."containerimage.digest" | select(test("^sha256:[a-f0-9]{64}$"))' "$metadata")"
    sudo -n -- "$k3s_binary" ctr --namespace k8s.io images import --digests "$archive"
    sudo -n -- "$k3s_binary" ctr --namespace k8s.io images ls |
      awk -v ref="$image" -v digest="$digest" '$1 == ref && $3 == digest { found=1 } END { exit !found }'
    printf '%s manifest: %s\n' "$image" "$digest"
  }
  build_and_import "$ace_context" Dockerfile.ace "$ace_image" ace --opt "build-arg:ACE_NODE_IMAGE=$node_image"
  # Keep the Bifrost context separate from the ACE source and OCI archives.
  bifrost_context="$build_directory/bifrost-context"
  mkdir -- "$bifrost_context"
  install -m 644 "$repository_root/infra/k8s/ace-local/Dockerfile.bifrost" "$bifrost_context/Dockerfile.bifrost"
  for input in bifrost-subscriber-server docker-entrypoint.sh ace-bifrost-context.so; do
    mv -- "$build_directory/$input" "$bifrost_context/$input"
  done
  build_and_import "$bifrost_context" Dockerfile.bifrost "$bifrost_image" bifrost
else
  docker build --pull=false \
    -f "$repository_root/infra/k8s/ace-local/Dockerfile.bifrost" \
    -t "$bifrost_image" "$build_directory"
  
  ACE_NODE_IMAGE="$node_image" ACE_IMAGE_TAG="$ace_image" \
    make -C "$repository_root" ace-image
  
  docker image inspect "$ace_image" "$bifrost_image" >/dev/null
  docker save "$ace_image" "$bifrost_image" \
    | sudo -n -- "$k3s_binary" ctr --namespace k8s.io images import -
fi

sudo -n -- "$k3s_binary" ctr --namespace k8s.io images ls \
  | grep -F "$image_tag" >/dev/null \
  || { printf '%s\n' 'The local images were not visible to the k3s containerd namespace.' >&2; exit 1; }

printf 'ACE image: %s\nBifrost image: %s\nACE source: %s\nBifrost source: %s\n' \
  "$ace_image" "$bifrost_image" "$source_commit" "$bifrost_commit"
