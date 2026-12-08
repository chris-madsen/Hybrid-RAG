#!/usr/bin/env bash
# Build the pinned CBM task environment as an OCI archive with BuildKit.
set -euo pipefail
umask 077
if [[ "$#" != 2 ]]; then
  printf '%s\n' 'Usage: build-harbor-cbm-trpc-task-image.sh TRPC_CHECKOUT NEW_ABSOLUTE_OUTPUT_DIR' >&2
  exit 2
fi
readonly source="$1" output="$2"
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
readonly root
inputs="$root/benchmarks/cbm-savings/task-image-inputs.json"
revision="$(jq -er .sourceRevision "$inputs")"
tree="$(jq -er .sourceTree "$inputs")"
base="$(jq -er .pythonImage "$inputs")"
platform="$(jq -er .platform "$inputs")"
repository="$(jq -er .imageRepository "$inputs")"
[[ "$revision" =~ ^[a-f0-9]{40}$ && "$tree" =~ ^[a-f0-9]{40}$ ]]
[[ "$base" =~ ^docker\.io/library/python@sha256:[a-f0-9]{64}$ ]]
[[ "$platform" == linux/amd64 ]]
[[ "$repository" == ghcr.io/chris-madsen/hybrid-rag-cbm-trpc-task ]]
[[ "$output" == /* && ! -e "$output" && ! -L "$output" ]]
[[ "${BUILDKIT_HOST:-}" == unix:///* ]]
test "$(git -C "$source" rev-parse HEAD)" = "$revision"
test "$(git -C "$source" rev-parse 'HEAD^{tree}')" = "$tree"
test -z "$(git -C "$source" status --porcelain=v1 --untracked-files=all)"
command -v buildctl >/dev/null
ace_commit="$(git -C "$root" rev-parse HEAD)"
[[ "$ace_commit" =~ ^[a-f0-9]{40}$ ]]
mkdir -- "$output"
context="$output/context"
mkdir -- "$context"
cp -a "$source" "$context/trpc"
install -m 0444 "$root/infra/k8s/harbor-sandbox/Dockerfile.cbm-trpc-task" "$context/Dockerfile"
tag="$repository:ace-$ace_commit"
buildctl --addr "$BUILDKIT_HOST" build --frontend dockerfile.v0 \
  --local context="$context" --local dockerfile="$context" \
  --opt filename=Dockerfile --opt "build-arg:PYTHON_IMAGE=$base" \
  --opt "build-arg:TRPC_REVISION=$revision" --opt "build-arg:TRPC_TREE=$tree" \
  --opt "platform=$platform" \
  --output "type=oci,name=$tag,dest=$output/task.oci.tar" \
  --metadata-file "$output/build-metadata.json"
digest="$(jq -er '."containerimage.digest" | select(test("^sha256:[a-f0-9]{64}$"))' "$output/build-metadata.json")"
dockerfile_sha256="$(sha256sum "$root/infra/k8s/harbor-sandbox/Dockerfile.cbm-trpc-task" | cut -d ' ' -f 1)"
jq -n --arg aceSourceCommit "$ace_commit" --arg taskSourceRepository "$(jq -er .sourceRepository "$inputs")" \
  --arg taskSourceRevision "$revision" --arg taskSourceTree "$tree" \
  --arg pythonImage "$base" --arg platform "$platform" \
  --arg dockerfileSha256 "$dockerfile_sha256" --arg imageRepository "$repository" \
  --arg manifestDigest "$digest" \
  '{schemaVersion:1,aceSourceCommit:$aceSourceCommit,taskSourceRepository:$taskSourceRepository,
    taskSourceRevision:$taskSourceRevision,taskSourceTree:$taskSourceTree,
    pythonImage:$pythonImage,
    platform:$platform,dockerfileSha256:$dockerfileSha256,imageRepository:$imageRepository,
    manifestDigest:$manifestDigest}' > "$output/task-image-inputs.json"
cat "$output/task-image-inputs.json"
