#!/usr/bin/env bash
# Build the pinned Harbor CLI, not a task image. Requires an explicitly
# provisioned native BuildKit endpoint; never starts Docker or a daemon.
set -euo pipefail
umask 077
if [[ "$#" != 2 ]]; then
  printf '%s\n' 'Usage: build-harbor-runner-image.sh UPSTREAM_CHECKOUT NEW_ABSOLUTE_OUTPUT_DIR' >&2
  exit 2
fi
readonly source="$1" output="$2"
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
readonly root
python_image="$(jq -er .pythonImage "$root/infra/k8s/harbor-sandbox/runner-image-inputs.json")"
uv_image="$(jq -er .uvImage "$root/infra/k8s/harbor-sandbox/runner-image-inputs.json")"
readonly python_image uv_image
revision="$(jq -er .harborRevision "$root/infra/k8s/harbor-sandbox/runner-image-inputs.json")"
readonly revision
[[ "$revision" =~ ^[a-f0-9]{40}$ ]]
readonly tag=docker.io/library/ace-harbor-runner:33e3a17
[[ "$python_image" =~ ^docker\.io/library/python@sha256:[a-f0-9]{64}$ ]]
[[ "$uv_image" =~ ^ghcr\.io/astral-sh/uv@sha256:[a-f0-9]{64}$ ]]
case "${BUILDKIT_HOST:-}" in
  unix:///*) ;;
  kube-pod://*)
    # Use BuildKit's native Kubernetes connection helper; it invokes kubectl
    # from the operator environment. Do not mount that kubeconfig in a pod.
    [[ -n "${KUBECONFIG:-}" && -f "$KUBECONFIG" ]]
    kubectl --kubeconfig "$KUBECONFIG" config view --minify -o json |
      jq -e '.clusters[0].cluster.server | test("^https://(127\\.0\\.0\\.1|localhost):[0-9]+$")' >/dev/null
    ;;
  *) printf '%s\n' 'Use an explicitly provisioned local Unix or kube-pod BuildKit endpoint.' >&2; exit 2 ;;
esac
[[ "$output" == /* && ! -e "$output" && ! -L "$output" ]]
[[ "$(git -C "$source" rev-parse HEAD)" == "$revision" ]]
git -C "$source" diff --quiet HEAD --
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
