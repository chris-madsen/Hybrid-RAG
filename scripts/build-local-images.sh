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

[[ "$source_commit" =~ ^[a-f0-9]{40}$ ]] || { printf '%s\n' 'An exact ACE source commit is required.' >&2; exit 2; }
[[ -z "$(git -C "$repository_root" status --porcelain --untracked-files=all)" ]] \
  || { printf '%s\n' 'Commit or remove local changes before building the local images.' >&2; exit 2; }
[[ -n "$k3s_binary" && "$k3s_binary" == /nix/store/* ]] \
  || { printf '%s\n' 'Enter the locked Nix devShell before building local images.' >&2; exit 2; }
podman_socket="/run/ace-local-podman/$(id -u)/podman.sock"
readonly podman_socket
[[ -S "$podman_socket" ]] \
  || { printf 'The ACE rootless Podman API socket is unavailable: %s\n' "$podman_socket" >&2; exit 2; }
podman info --format '{{.Host.Security.Rootless}}' | grep -Fqx true \
  || { printf '%s\n' 'The ACE container runtime must be a responsive rootless Podman service.' >&2; exit 2; }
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
podman build --pull=false \
  -f "$repository_root/infra/k8s/ace-local/Dockerfile.bifrost" \
  -t "$bifrost_image" "$build_directory"

ACE_NODE_IMAGE="$node_image" ACE_IMAGE_TAG="$ace_image" \
  make -C "$repository_root" ace-image

podman image inspect "$ace_image" "$bifrost_image" >/dev/null
podman save --format docker-archive "$ace_image" "$bifrost_image" \
  | sudo -n -- "$k3s_binary" ctr --namespace k8s.io images import -

sudo -n -- "$k3s_binary" ctr --namespace k8s.io images ls \
  | grep -F "$image_tag" >/dev/null \
  || { printf '%s\n' 'The local images were not visible to the k3s containerd namespace.' >&2; exit 1; }

printf 'ACE image: %s\nBifrost image: %s\nACE source: %s\nBifrost source: %s\n' \
  "$ace_image" "$bifrost_image" "$source_commit" "$bifrost_commit"
