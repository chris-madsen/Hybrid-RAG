#!/usr/bin/env bash
# Build the pinned Harbor CLI, not a task image. Requires an explicitly
# provisioned native BuildKit endpoint; never starts Docker or a daemon.
set -euo pipefail
umask 077
if [[ "$#" != 4 ]]; then
  printf '%s\n' 'Usage: build-harbor-runner-image.sh UPSTREAM_CHECKOUT PYTHON_IMAGE_DIGEST UV_IMAGE_DIGEST NEW_ABSOLUTE_OUTPUT_DIR' >&2
  exit 2
fi
readonly source="$1" python_image="$2" uv_image="$3" output="$4"
readonly revision=33e3a17b639bdb9b34a07f6418a9fe3d68fe7887
readonly tag=docker.io/library/ace-harbor-runner:33e3a17
[[ "$python_image" =~ ^docker\.io/library/python@sha256:[a-f0-9]{64}$ ]]
[[ "$uv_image" =~ ^ghcr\.io/astral-sh/uv@sha256:[a-f0-9]{64}$ ]]
[[ "${BUILDKIT_HOST:-}" == unix:///* ]]
[[ "$output" == /* && ! -e "$output" && ! -L "$output" ]]
[[ "$(git -C "$source" rev-parse HEAD)" == "$revision" ]]
git -C "$source" diff --quiet HEAD --
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
mkdir -- "$output"
context="$(mktemp -d)"
trap 'rm -rf -- "$context"' EXIT
# No .git, local venv, untracked data, host credentials or ACE repository.
git -C "$source" archive "$revision" pyproject.toml uv.lock README.md LICENSE src packages | tar -xf - -C "$context"
buildctl --addr "$BUILDKIT_HOST" build --frontend dockerfile.v0 \
  --local context="$context" --local dockerfile="$root/infra/k8s/harbor-sandbox" \
  --opt filename=Dockerfile.runner --opt platform=linux/amd64 \
  --opt "build-arg:PYTHON_IMAGE=$python_image" --opt "build-arg:UV_IMAGE=$uv_image" \
  --opt "build-arg:HARBOR_REVISION=$revision" \
  --output "type=oci,name=$tag,dest=$output/runner.oci.tar" --metadata-file "$output/build-metadata.json"
digest="$(jq -er '."containerimage.digest" | select(test("^sha256:[a-f0-9]{64}$"))' "$output/build-metadata.json")"
printf '%s@%s\n' "${tag%:*}" "$digest" > "$output/image.txt"
jq -n --arg revision "$revision" --arg python "$python_image" --arg uv "$uv_image" --arg digest "$digest" \
  '{harborRevision:$revision,pythonImage:$python,uvImage:$uv,manifestDigest:$digest}' > "$output/inputs.json"
