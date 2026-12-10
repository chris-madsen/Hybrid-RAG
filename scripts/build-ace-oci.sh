#!/usr/bin/env bash
# Build the ACE OCI artifact from committed inputs using an explicitly trusted BuildKit.
set -euo pipefail
umask 077
repository_root="$(cd -- "$(dirname -- "$0")/.." && pwd -P)"
source_commit="$(git -C "$repository_root" rev-parse --verify HEAD)"
image="$1"
node_image="$2"
output="$3"
[[ "$image" =~ ^[a-zA-Z0-9][a-zA-Z0-9./:_-]*$ && "$node_image" =~ ^[^[:space:]]+@sha256:[a-f0-9]{64}$ ]]
[[ "$output" == /* && ! -e "$output" && ! -L "$output" ]]
[[ -z "$(git -C "$repository_root" status --porcelain --untracked-files=all)" ]]
mkdir -- "$output"
context="$(mktemp -d)"
trap 'rm -rf -- "$context"' EXIT
(cd "$repository_root" && npm run build)
[[ "$(git -C "$repository_root" rev-parse HEAD)" == "$source_commit" ]]
[[ -z "$(git -C "$repository_root" status --porcelain --untracked-files=all)" ]]
git -C "$repository_root" archive "$source_commit" Dockerfile.ace .dockerignore package.json package-lock.json tsconfig.json src scripts integrations |
  tar -xf - -C "$context"
cp -a -- "$repository_root/dist" "$context/dist"
native="$(bash "$repository_root/scripts/pinned-native-cbm-path.sh")"
install -Dm0555 "$native" "$context/.ace-native-build/codebase-memory-mcp"
buildctl --addr "$BUILDKIT_HOST" build --frontend dockerfile.v0 \
  --local context="$context" --local dockerfile="$context" \
  --opt filename=Dockerfile.ace --opt platform=linux/amd64 \
  --opt "build-arg:ACE_NODE_IMAGE=$node_image" \
  --output "type=oci,name=$image,dest=$output/image.oci.tar" \
  --metadata-file "$output/image.metadata.json"
jq -er '."containerimage.digest" | select(test("^sha256:[a-f0-9]{64}$"))' "$output/image.metadata.json" > "$output/digest.txt"
