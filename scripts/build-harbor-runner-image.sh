#!/usr/bin/env bash
# Build the pinned Harbor Runner and its explicitly bound Hermes/CBM adapter.
# Requires a Nix-managed CBM binary and an explicitly provisioned BuildKit.
set -euo pipefail
umask 077
if [[ "$#" != 2 ]]; then
  printf '%s\n' 'Usage: build-harbor-runner-image.sh UPSTREAM_CHECKOUT NEW_ABSOLUTE_OUTPUT_DIR' >&2
  exit 2
fi
readonly harbor_source="$1" output="$2"
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
readonly root
python_image="$(jq -er .pythonImage "$root/infra/k8s/harbor-sandbox/runner-image-inputs.json")"
uv_image="$(jq -er .uvImage "$root/infra/k8s/harbor-sandbox/runner-image-inputs.json")"
revision="$(jq -er .harborRevision "$root/infra/k8s/harbor-sandbox/runner-image-inputs.json")"
readonly python_image uv_image revision
readonly tag=docker.io/library/ace-harbor-runner:33e3a17
[[ "$revision" =~ ^[a-f0-9]{40}$ ]]
[[ "$python_image" =~ ^docker\.io/library/python@sha256:[a-f0-9]{64}$ ]]
[[ "$uv_image" =~ ^ghcr\.io/astral-sh/uv@sha256:[a-f0-9]{64}$ ]]
case "${BUILDKIT_HOST:-}" in
  unix:///*) ;;
  kube-pod://*)
    [[ -n "${KUBECONFIG:-}" && -f "$KUBECONFIG" ]]
    kubectl --kubeconfig "$KUBECONFIG" config view --minify -o json |
      jq -e '.clusters[0].cluster.server | test("^https://(127\\.0\\.0\\.1|localhost):[0-9]+$")' >/dev/null
    ;;
  *) printf '%s\n' 'Use an explicitly provisioned local Unix or kube-pod BuildKit endpoint.' >&2; exit 2 ;;
esac
[[ "$output" == /* && ! -e "$output" && ! -L "$output" ]]
[[ "$(git -C "$harbor_source" rev-parse HEAD)" == "$revision" ]]
git -C "$harbor_source" diff --quiet HEAD --
[[ -z "$(git -C "$root" status --porcelain=v1 --untracked-files=all)" ]] \
  || { printf '%s\n' 'ACE checkout must be clean before building the pinned Harbor Runner.' >&2; exit 2; }
command -v nix >/dev/null
command -v buildctl >/dev/null
ace_commit="$(git -C "$root" rev-parse HEAD)"
[[ "$ace_commit" =~ ^[a-f0-9]{40}$ ]]
native_store="$(nix build --no-link --print-out-paths "$root#ace-codebase-memory-cli")"
native_binary="$native_store/bin/codebase-memory-mcp"
expected_native_sha256="$(awk -F '"' '/^PINNED_LINUX_AMD64_SHA256 =/ { print $2 }' \
  "$root/integrations/hermes/ace-workspace-routing/native_bootstrap.py")"
native_binary_sha256="$(sha256sum "$native_binary" | cut -d ' ' -f 1)"
[[ "$expected_native_sha256" =~ ^[a-f0-9]{64}$ && "$native_binary_sha256" == "$expected_native_sha256" ]]
[[ "$("$native_binary" --version)" == 'codebase-memory-mcp 0.12.1' ]]
adapter_sha256="$(sha256sum "$root/scripts/harbor_hermes_codex_oauth.py" | cut -d ' ' -f 1)"
activation_sha256="$(sha256sum "$root/scripts/activate_harbor_native_cbm.py" | cut -d ' ' -f 1)"
bootstrap_sha256="$(sha256sum "$root/integrations/hermes/ace-workspace-routing/native_bootstrap.py" | cut -d ' ' -f 1)"
mkdir -- "$output"
context="$(mktemp -d)"
trap 'rm -rf -- "$context"' EXIT
git -C "$harbor_source" archive "$revision" pyproject.toml uv.lock README.md LICENSE src packages | tar -xf - -C "$context"
mkdir -p "$context/ace/scripts" "$context/ace/integrations/hermes/ace-workspace-routing" "$context/ace/runtime/native"
install -m 0444 "$root/scripts/harbor_hermes_codex_oauth.py" "$context/ace/scripts/harbor_hermes_codex_oauth.py"
install -m 0444 "$root/scripts/activate_harbor_native_cbm.py" "$context/ace/scripts/activate_harbor_native_cbm.py"
install -m 0444 "$root/integrations/hermes/ace-workspace-routing/native_bootstrap.py" \
  "$context/ace/integrations/hermes/ace-workspace-routing/native_bootstrap.py"
install -m 0555 "$native_binary" "$context/ace/runtime/native/codebase-memory-mcp"
jq -n --arg aceSourceCommit "$ace_commit" --arg harborRevision "$revision" \
  --arg codebaseMemoryVersion '0.12.1' --arg nativeBinarySha256 "$native_binary_sha256" \
  --arg agentAdapterSha256 "$adapter_sha256" --arg activationHelperSha256 "$activation_sha256" \
  --arg nativeBootstrapSha256 "$bootstrap_sha256" \
  '{schemaVersion:1,aceSourceCommit:$aceSourceCommit,harborRevision:$harborRevision,
    codebaseMemoryVersion:$codebaseMemoryVersion,nativeBinarySha256:$nativeBinarySha256,
    agentAdapterSha256:$agentAdapterSha256,activationHelperSha256:$activationHelperSha256,
    nativeBootstrapSha256:$nativeBootstrapSha256}' > "$context/ace/runtime-manifest.json"
# git archive and the private umask create root-only directories; the Runner executes as UID 10001.
chmod -R a+rX "$context/ace"
buildctl --addr "$BUILDKIT_HOST" build --frontend dockerfile.v0 \
  --local context="$context" --local dockerfile="$root/infra/k8s/harbor-sandbox" \
  --opt filename=Dockerfile.runner --opt platform=linux/amd64 \
  --opt "build-arg:PYTHON_IMAGE=$python_image" --opt "build-arg:UV_IMAGE=$uv_image" \
  --opt "build-arg:HARBOR_REVISION=$revision" \
  --output "type=oci,name=$tag,dest=$output/runner.oci.tar" --metadata-file "$output/build-metadata.json"
digest="$(jq -er '."containerimage.digest" | select(test("^sha256:[a-f0-9]{64}$"))' "$output/build-metadata.json")"
printf '%s@%s\n' "${tag%:*}" "$digest" > "$output/image.txt"
jq -n --arg revision "$revision" --arg python "$python_image" --arg uv "$uv_image" --arg digest "$digest" \
  --arg aceSourceCommit "$ace_commit" --arg nativeBinarySha256 "$native_binary_sha256" \
  --arg agentAdapterSha256 "$adapter_sha256" --arg activationHelperSha256 "$activation_sha256" \
  --arg nativeBootstrapSha256 "$bootstrap_sha256" \
  '{schemaVersion:1,harborRevision:$revision,pythonImage:$python,uvImage:$uv,manifestDigest:$digest,
    aceSourceCommit:$aceSourceCommit,codebaseMemoryVersion:"0.12.1",
    nativeBinarySha256:$nativeBinarySha256,agentAdapterSha256:$agentAdapterSha256,
    activationHelperSha256:$activationHelperSha256,nativeBootstrapSha256:$nativeBootstrapSha256}' > "$output/inputs.json"
