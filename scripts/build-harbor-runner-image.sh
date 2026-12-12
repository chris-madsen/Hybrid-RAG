#!/usr/bin/env bash
# Build the pinned Harbor Runner and its explicitly bound Hermes/CBM adapter.
# Requires a Nix-managed CBM binary and an explicitly provisioned BuildKit.
set -euo pipefail
umask 077
if [[ "$#" != 3 ]]; then
  printf '%s\n' 'Usage: build-harbor-runner-image.sh HARBOR_CHECKOUT HERMES_CHECKOUT NEW_ABSOLUTE_OUTPUT_DIR' >&2
  exit 2
fi
readonly harbor_source="$1" hermes_source="$2" output="$3"
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
readonly root
python_image="$(jq -er .pythonImage "$root/infra/k8s/harbor-sandbox/runner-image-inputs.json")"
python_version="$(jq -er .pythonVersion "$root/infra/k8s/harbor-sandbox/runner-image-inputs.json")"
uv_image="$(jq -er .uvImage "$root/infra/k8s/harbor-sandbox/runner-image-inputs.json")"
revision="$(jq -er .harborRevision "$root/infra/k8s/harbor-sandbox/runner-image-inputs.json")"
hermes_revision="$(jq -er .hermesRevision "$root/infra/k8s/harbor-sandbox/runner-image-inputs.json")"
hermes_repository="$(jq -er .hermesRepository "$root/infra/k8s/harbor-sandbox/runner-image-inputs.json")"
hermes_tree="$(jq -er .hermesTree "$root/infra/k8s/harbor-sandbox/runner-image-inputs.json")"
readonly python_image python_version uv_image revision hermes_revision hermes_repository hermes_tree
[[ "$hermes_repository" == "https://github.com/chris-madsen/hermes-agent.git" && "$hermes_tree" =~ ^[a-f0-9]{40}$ ]]
readonly tag="ghcr.io/chris-madsen/hybrid-rag-harbor-runner:${revision:0:7}-hermes-${hermes_revision:0:7}"
[[ "$revision" =~ ^[a-f0-9]{40}$ && "$hermes_revision" =~ ^[a-f0-9]{40}$ ]]
[[ "$python_image" =~ ^docker\.io/library/python@sha256:[a-f0-9]{64}$ ]]
[[ "$uv_image" =~ ^ghcr\.io/astral-sh/uv@sha256:[a-f0-9]{64}$ ]]
[[ "$python_version" =~ ^[0-9]+\.[0-9]+$ ]]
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
[[ "$(git -C "$hermes_source" rev-parse HEAD)" == "$hermes_revision" ]]
[[ "$(git -C "$hermes_source" rev-parse HEAD^{tree})" == "$hermes_tree" ]]
[[ "$(git -C "$hermes_source" remote get-url origin)" == "$hermes_repository" ]]
[[ "$(tr -d '[:space:]' < "$hermes_source/.python-version")" == "$python_version" ]] \
  || { printf '%s\n' 'Pinned Python image does not satisfy the pinned Hermes source version.' >&2; exit 2; }
git -C "$hermes_source" diff --quiet HEAD --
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
cbm_source_commit="$(awk -F '"' '/^PINNED_SOURCE_COMMIT =/ { print $2 }' "$root/integrations/hermes/ace-workspace-routing/native_bootstrap.py")"
[[ "$cbm_source_commit" =~ ^[a-f0-9]{40}$ ]]
grep -Fq "https://codeload.github.com/chris-madsen/codebase-memory-mcp/tar.gz/$cbm_source_commit" "$root/nix/codebase-memory.nix"
native_binary_sha256="$(sha256sum "$native_binary" | cut -d ' ' -f 1)"
[[ "$expected_native_sha256" =~ ^[a-f0-9]{64}$ && "$native_binary_sha256" == "$expected_native_sha256" ]]
[[ "$("$native_binary" --version)" == 'codebase-memory-mcp 0.13.0' ]]
adapter_sha256="$(sha256sum "$root/scripts/harbor_hermes_codex_oauth.py" | cut -d ' ' -f 1)"
native_usage_sha256="$(sha256sum "$root/scripts/harbor_native_usage.py" | cut -d ' ' -f 1)"
openbao_client_sha256="$(sha256sum "$root/scripts/harbor_openbao_oauth.py" | cut -d ' ' -f 1)"
oauth_lease_sha256="$(sha256sum "$root/scripts/harbor_oauth_lease.py" | cut -d ' ' -f 1)"
terminal_transport_sha256="$(sha256sum "$root/integrations/hermes/harbor_task_terminal/transport.py" | cut -d ' ' -f 1)"
terminal_plugin_sha256="$(sha256sum "$root/integrations/hermes/harbor_task_terminal/__init__.py" | cut -d ' ' -f 1)"
terminal_plugin_manifest_sha256="$(sha256sum "$root/integrations/hermes/harbor_task_terminal/plugin.yaml" | cut -d ' ' -f 1)"
kubernetes_exec_proxy_sha256="$(sha256sum "$root/scripts/harbor_kubernetes_exec_proxy.py" | cut -d ' ' -f 1)"
activation_sha256="$(sha256sum "$root/scripts/activate_harbor_native_cbm.py" | cut -d ' ' -f 1)"
bootstrap_sha256="$(sha256sum "$root/integrations/hermes/ace-workspace-routing/native_bootstrap.py" | cut -d ' ' -f 1)"
workspace_routing_plugin_sha256="$(sha256sum "$root/integrations/hermes/ace-workspace-routing/__init__.py" | cut -d ' ' -f 1)"
workspace_routing_plugin_manifest_sha256="$(sha256sum "$root/integrations/hermes/ace-workspace-routing/plugin.yaml" | cut -d ' ' -f 1)"
mkdir -- "$output"
context="$(mktemp -d)"
trap 'rm -rf -- "$context"' EXIT
git -C "$harbor_source" archive "$revision" pyproject.toml uv.lock README.md LICENSE src packages | tar -xf - -C "$context"
mkdir -- "$context/hermes"
git -C "$hermes_source" archive "$hermes_revision" | tar -xf - -C "$context/hermes"
# Fork already contains all reviewed native changes. Never patch the exported runtime.
# Historical patch receipts are retained for comparison with archived Runner manifests.
hermes_search_patch="$root/patches/hermes/0003-native-file-search-no-printf.patch"
hermes_search_patch_sha256="$(sha256sum "$hermes_search_patch" | cut -d ' ' -f 1)"
hermes_prune_patch="$root/patches/hermes/0004-native-prune-preserve-evidence.patch"
hermes_prune_patch_sha256="$(sha256sum "$hermes_prune_patch" | cut -d ' ' -f 1)"
hermes_aux_patch="$root/patches/hermes/0005-native-auxiliary-usage-lineage.patch"
hermes_aux_patch_sha256="$(sha256sum "$hermes_aux_patch" | cut -d ' ' -f 1)"
hermes_tool_search_patch="$root/patches/hermes/0006-native-tool-search-selective-eager.patch"
hermes_tool_search_patch_sha256="$(sha256sum "$hermes_tool_search_patch" | cut -d ' ' -f 1)"
hermes_bridge_recovery_patch="$root/patches/hermes/0008-native-eager-mcp-bridge-recovery.patch"
hermes_bridge_recovery_patch_sha256="$(sha256sum "$hermes_bridge_recovery_patch" | cut -d ' ' -f 1)"
hermes_request_profile_patch="$root/patches/hermes/0007-native-request-component-observation.patch"
hermes_request_profile_patch_sha256="$(sha256sum "$hermes_request_profile_patch" | cut -d ' ' -f 1)"
[[ "$(sha256sum "$context/hermes/hermes_cli/auth_codex.py" | cut -d ' ' -f 1)" == "09b939694a8eec8a986e09cc2747eb0342d5eb2ca66d3fe02bc740c7570f8cd9" ]]
[[ "$(sha256sum "$context/hermes/hermes_cli/harbor_oauth_refresh.py" | cut -d ' ' -f 1)" == "c38d6d66cd177f4056e3b68cd8789f1617cbcc7950322473c3795306d4638525" ]]
hermes_file_search_sha256="$(sha256sum "$context/hermes/tools/file_operations_search.py" | cut -d ' ' -f 1)"
[[ "$hermes_file_search_sha256" == "beb0d54a0fe98a63f14659ad15f3e36fa894c0f49905b4c852e4973c3e4e136d" ]]
hermes_compressor_sha256="$(sha256sum "$context/hermes/agent/context_compressor.py" | cut -d ' ' -f 1)"
[[ "$hermes_compressor_sha256" == "28cd8e8088a3717411cd324b59efa1eba2adc4c5b29576fd4d73f02320c79acc" ]]
hermes_prune_mixin_sha256="$(sha256sum "$context/hermes/agent/context_compressor_prune.py" | cut -d ' ' -f 1)"
[[ "$hermes_prune_mixin_sha256" == "97b2a4509a74f7749fb142500a09465e8a5c2f45ceea8cb9c60fe374134e2bd0" ]]
hermes_state_usage_sha256="$(sha256sum "$context/hermes/hermes_state_usage.py" | cut -d ' ' -f 1)"
[[ "$hermes_state_usage_sha256" == "a6dc5b11347a8796c375bb8c0eb96cd511e59d11498f4a22060950c5c8189a1f" ]]
hermes_tool_search_sha256="$(sha256sum "$context/hermes/tools/tool_search.py" | cut -d ' ' -f 1)"
[[ "$hermes_tool_search_sha256" == "de5f701c513190443c6ca176918acd6b233e89970d62324562b89f01a219a9ba" ]]
hermes_model_tools_sha256="$(sha256sum "$context/hermes/model_tools.py" | cut -d ' ' -f 1)"
[[ "$hermes_model_tools_sha256" == "79430be12a8ed8c651058a4e94a4031904de7671c14d7e5a66aee46d08db543f" ]]
hermes_toolsets_sha256="$(sha256sum "$context/hermes/toolsets.py" | cut -d ' ' -f 1)"
[[ "$hermes_toolsets_sha256" == "00b9f105d11aa66c05cc808e80f2a753d7a4b615cca6c2edab287d39de70a859" ]]
hermes_tool_executor_sha256="$(sha256sum "$context/hermes/agent/tool_executor.py" | cut -d ' ' -f 1)"
[[ "$hermes_tool_executor_sha256" == "b7536dfcab3f705839c1965e286308a9a8d09ab605f7334323a2a38fbb4ad8b0" ]]
hermes_request_profile_sha256="$(sha256sum "$context/hermes/agent/turn_api_request.py" | cut -d ' ' -f 1)"
[[ "$hermes_request_profile_sha256" == "e499872e56ce0cd148be96b9df321fe35023fa5485541f6fb375e4027f9d866f" ]]
mkdir -p "$context/ace/scripts" "$context/ace/integrations/hermes/ace-workspace-routing" "$context/ace/integrations/hermes/harbor_task_terminal" "$context/ace/runtime/native"
install -m 0444 "$root/scripts/harbor_hermes_codex_oauth.py" "$context/ace/scripts/harbor_hermes_codex_oauth.py"
install -m 0444 "$root/scripts/harbor_native_usage.py" "$context/ace/scripts/harbor_native_usage.py"
install -m 0444 "$root/test/harbor_native_usage_test.py" "$context/harbor_native_usage_test.py"
install -m 0444 "$root/test/harbor_native_gateway_profile_test.py" "$context/harbor_native_gateway_profile_test.py"
install -m 0444 "$root/test/harbor_native_prune_test.py" "$context/harbor_native_prune_test.py"
install -m 0444 "$root/test/harbor_native_auxiliary_lineage_test.py" "$context/harbor_native_auxiliary_lineage_test.py"
install -m 0444 "$root/scripts/harbor_openbao_oauth.py" "$context/ace/scripts/harbor_openbao_oauth.py"
install -m 0444 "$root/scripts/harbor_oauth_lease.py" "$context/ace/scripts/harbor_oauth_lease.py"
install -m 0555 "$root/scripts/harbor_kubernetes_exec_proxy.py" "$context/ace/scripts/harbor_kubernetes_exec_proxy.py"
install -m 0444 "$root/scripts/activate_harbor_native_cbm.py" "$context/ace/scripts/activate_harbor_native_cbm.py"
install -m 0444 "$root/integrations/hermes/ace-workspace-routing/native_bootstrap.py" \
  "$context/ace/integrations/hermes/ace-workspace-routing/native_bootstrap.py"
install -m 0444 "$root/integrations/hermes/ace-workspace-routing/__init__.py" \
  "$context/ace/integrations/hermes/ace-workspace-routing/__init__.py"
install -m 0444 "$root/integrations/hermes/ace-workspace-routing/plugin.yaml" \
  "$context/ace/integrations/hermes/ace-workspace-routing/plugin.yaml"
install -m 0444 "$root/integrations/hermes/harbor_task_terminal/transport.py" \
  "$context/ace/integrations/hermes/harbor_task_terminal/transport.py"
install -m 0444 "$root/integrations/hermes/harbor_task_terminal/__init__.py" \
  "$context/ace/integrations/hermes/harbor_task_terminal/__init__.py"
install -m 0444 "$root/integrations/hermes/harbor_task_terminal/plugin.yaml" \
  "$context/ace/integrations/hermes/harbor_task_terminal/plugin.yaml"
cp -a "$root/integrations/hermes/harbor_task_terminal/upstream_dispatch" "$context/ace/integrations/hermes/harbor_task_terminal/"
install -m 0555 "$native_binary" "$context/ace/runtime/native/codebase-memory-mcp"
jq -n --arg aceSourceCommit "$ace_commit" --arg harborRevision "$revision" --arg hermesRevision "$hermes_revision" --arg hermesRepository "$hermes_repository" --arg hermesTree "$hermes_tree" \
  --arg codebaseMemoryVersion '0.13.0' --arg codebaseMemorySourceCommit "$cbm_source_commit" --arg nativeBinarySha256 "$native_binary_sha256" \
  --arg agentAdapterSha256 "$adapter_sha256" --arg nativeUsageHelperSha256 "$native_usage_sha256" --arg openBaoClientSha256 "$openbao_client_sha256" \
  --arg oauthLeaseSha256 "$oauth_lease_sha256" --arg terminalTransportSha256 "$terminal_transport_sha256" \
  --arg terminalPluginSha256 "$terminal_plugin_sha256" --arg terminalPluginManifestSha256 "$terminal_plugin_manifest_sha256" \
  --arg kubernetesExecProxySha256 "$kubernetes_exec_proxy_sha256" \
  --arg activationHelperSha256 "$activation_sha256" \
  --arg hermesSearchFixCommit "1541858a746a8f4f35f4514be93f531639437796" --arg hermesSearchPatchSha256 "$hermes_search_patch_sha256" --arg hermesFileSearchSha256 "$hermes_file_search_sha256" \
  --arg hermesPrunePatchSha256 "$hermes_prune_patch_sha256" --arg hermesCompressorSha256 "$hermes_compressor_sha256" --arg hermesPruneMixinSha256 "$hermes_prune_mixin_sha256" \
  --arg hermesAuxPatchSha256 "$hermes_aux_patch_sha256" --arg hermesStateUsageSha256 "$hermes_state_usage_sha256" \
  --arg hermesRequestProfilePatchSha256 "$hermes_request_profile_patch_sha256" --arg hermesRequestProfileSha256 "$hermes_request_profile_sha256" \
  --arg hermesToolSearchPatchSha256 "$hermes_tool_search_patch_sha256" --arg hermesToolSearchSha256 "$hermes_tool_search_sha256" \
  --arg hermesEagerBridgeRecoveryPatchSha256 "$hermes_bridge_recovery_patch_sha256" --arg hermesToolsetsSha256 "$hermes_toolsets_sha256" --arg hermesModelToolsSha256 "$hermes_model_tools_sha256" --arg hermesToolExecutorSha256 "$hermes_tool_executor_sha256" \
  --arg nativeBootstrapSha256 "$bootstrap_sha256" \
  --arg workspaceRoutingPluginSha256 "$workspace_routing_plugin_sha256" \
  --arg workspaceRoutingPluginManifestSha256 "$workspace_routing_plugin_manifest_sha256" \
  '{schemaVersion:2,aceSourceCommit:$aceSourceCommit,harborRevision:$harborRevision,hermesRevision:$hermesRevision,hermesRepository:$hermesRepository,hermesTree:$hermesTree,
    codebaseMemoryVersion:$codebaseMemoryVersion,codebaseMemorySourceCommit:$codebaseMemorySourceCommit,nativeBinarySha256:$nativeBinarySha256,
    agentAdapterSha256:$agentAdapterSha256,nativeUsageHelperSha256:$nativeUsageHelperSha256,openBaoClientSha256:$openBaoClientSha256,
    oauthLeaseSha256:$oauthLeaseSha256,terminalTransportSha256:$terminalTransportSha256,
    terminalPluginSha256:$terminalPluginSha256,terminalPluginManifestSha256:$terminalPluginManifestSha256,kubernetesExecProxySha256:$kubernetesExecProxySha256,
    activationHelperSha256:$activationHelperSha256,
    hermesSearchFixCommit:$hermesSearchFixCommit,hermesSearchPatchSha256:$hermesSearchPatchSha256,hermesFileSearchSha256:$hermesFileSearchSha256,
    hermesPrunePatchSha256:$hermesPrunePatchSha256,hermesCompressorSha256:$hermesCompressorSha256,hermesPruneMixinSha256:$hermesPruneMixinSha256,
    hermesAuxPatchSha256:$hermesAuxPatchSha256,hermesStateUsageSha256:$hermesStateUsageSha256,
    hermesToolSearchPatchSha256:$hermesToolSearchPatchSha256,hermesToolSearchSha256:$hermesToolSearchSha256,
    hermesEagerBridgeRecoveryPatchSha256:$hermesEagerBridgeRecoveryPatchSha256,hermesToolsetsSha256:$hermesToolsetsSha256,hermesModelToolsSha256:$hermesModelToolsSha256,hermesToolExecutorSha256:$hermesToolExecutorSha256,
    hermesRequestProfilePatchSha256:$hermesRequestProfilePatchSha256,hermesRequestProfileSha256:$hermesRequestProfileSha256,
    nativeBootstrapSha256:$nativeBootstrapSha256,workspaceRoutingPluginSha256:$workspaceRoutingPluginSha256,workspaceRoutingPluginManifestSha256:$workspaceRoutingPluginManifestSha256}' > "$context/ace/runtime-manifest.json"
# git archive and the private umask create root-only directories; the Runner executes as UID 10001.
# Retain the pinned Hermes source for its supported editable installation.
chmod -R a+rX "$context/ace" "$context/hermes"
buildctl --addr "$BUILDKIT_HOST" build --frontend dockerfile.v0 \
  --local context="$context" --local dockerfile="$root/infra/k8s/harbor-sandbox" \
  --opt filename=Dockerfile.runner --opt platform=linux/amd64 \
  --opt "build-arg:PYTHON_IMAGE=$python_image" --opt "build-arg:PYTHON_VERSION=$python_version" \
  --opt "build-arg:UV_IMAGE=$uv_image" \
  --opt "build-arg:HARBOR_REVISION=$revision" --opt "build-arg:HERMES_REVISION=$hermes_revision" \
  --output "type=oci,name=$tag,dest=$output/runner.oci.tar" --metadata-file "$output/build-metadata.json"
digest="$(jq -er '."containerimage.digest" | select(test("^sha256:[a-f0-9]{64}$"))' "$output/build-metadata.json")"
printf '%s@%s\n' "${tag%:*}" "$digest" > "$output/image.txt"
jq -n --arg revision "$revision" --arg hermesRevision "$hermes_revision" --arg hermesRepository "$hermes_repository" --arg hermesTree "$hermes_tree" --arg python "$python_image" --arg pythonVersion "$python_version" --arg uv "$uv_image" --arg digest "$digest" \
  --arg aceSourceCommit "$ace_commit" --arg codebaseMemorySourceCommit "$cbm_source_commit" --arg nativeBinarySha256 "$native_binary_sha256" \
  --arg agentAdapterSha256 "$adapter_sha256" --arg nativeUsageHelperSha256 "$native_usage_sha256" --arg openBaoClientSha256 "$openbao_client_sha256" \
  --arg oauthLeaseSha256 "$oauth_lease_sha256" --arg terminalTransportSha256 "$terminal_transport_sha256" \
  --arg terminalPluginSha256 "$terminal_plugin_sha256" --arg terminalPluginManifestSha256 "$terminal_plugin_manifest_sha256" \
  --arg kubernetesExecProxySha256 "$kubernetes_exec_proxy_sha256" \
  --arg activationHelperSha256 "$activation_sha256" \
  --arg hermesSearchFixCommit "1541858a746a8f4f35f4514be93f531639437796" --arg hermesSearchPatchSha256 "$hermes_search_patch_sha256" --arg hermesFileSearchSha256 "$hermes_file_search_sha256" \
  --arg hermesPrunePatchSha256 "$hermes_prune_patch_sha256" --arg hermesCompressorSha256 "$hermes_compressor_sha256" --arg hermesPruneMixinSha256 "$hermes_prune_mixin_sha256" \
  --arg hermesAuxPatchSha256 "$hermes_aux_patch_sha256" --arg hermesStateUsageSha256 "$hermes_state_usage_sha256" \
  --arg hermesRequestProfilePatchSha256 "$hermes_request_profile_patch_sha256" --arg hermesRequestProfileSha256 "$hermes_request_profile_sha256" \
  --arg hermesToolSearchPatchSha256 "$hermes_tool_search_patch_sha256" --arg hermesToolSearchSha256 "$hermes_tool_search_sha256" \
  --arg hermesEagerBridgeRecoveryPatchSha256 "$hermes_bridge_recovery_patch_sha256" --arg hermesToolsetsSha256 "$hermes_toolsets_sha256" --arg hermesModelToolsSha256 "$hermes_model_tools_sha256" --arg hermesToolExecutorSha256 "$hermes_tool_executor_sha256" \
  --arg nativeBootstrapSha256 "$bootstrap_sha256" \
  --arg workspaceRoutingPluginSha256 "$workspace_routing_plugin_sha256" \
  --arg workspaceRoutingPluginManifestSha256 "$workspace_routing_plugin_manifest_sha256" \
  '{schemaVersion:2,harborRevision:$revision,hermesRevision:$hermesRevision,hermesRepository:$hermesRepository,hermesTree:$hermesTree,pythonVersion:$pythonVersion,pythonImage:$python,uvImage:$uv,manifestDigest:$digest,
    aceSourceCommit:$aceSourceCommit,codebaseMemoryVersion:"0.13.0",
    codebaseMemorySourceCommit:$codebaseMemorySourceCommit,nativeBinarySha256:$nativeBinarySha256,agentAdapterSha256:$agentAdapterSha256,nativeUsageHelperSha256:$nativeUsageHelperSha256,
    openBaoClientSha256:$openBaoClientSha256,oauthLeaseSha256:$oauthLeaseSha256,
    terminalTransportSha256:$terminalTransportSha256,terminalPluginSha256:$terminalPluginSha256,terminalPluginManifestSha256:$terminalPluginManifestSha256,
    kubernetesExecProxySha256:$kubernetesExecProxySha256,
    activationHelperSha256:$activationHelperSha256,hermesSearchFixCommit:$hermesSearchFixCommit,hermesSearchPatchSha256:$hermesSearchPatchSha256,hermesFileSearchSha256:$hermesFileSearchSha256,
    hermesPrunePatchSha256:$hermesPrunePatchSha256,hermesCompressorSha256:$hermesCompressorSha256,hermesPruneMixinSha256:$hermesPruneMixinSha256,
    hermesAuxPatchSha256:$hermesAuxPatchSha256,hermesStateUsageSha256:$hermesStateUsageSha256,
    hermesToolSearchPatchSha256:$hermesToolSearchPatchSha256,hermesToolSearchSha256:$hermesToolSearchSha256,
    hermesEagerBridgeRecoveryPatchSha256:$hermesEagerBridgeRecoveryPatchSha256,hermesToolsetsSha256:$hermesToolsetsSha256,hermesModelToolsSha256:$hermesModelToolsSha256,hermesToolExecutorSha256:$hermesToolExecutorSha256,
    hermesRequestProfilePatchSha256:$hermesRequestProfilePatchSha256,hermesRequestProfileSha256:$hermesRequestProfileSha256,
    nativeBootstrapSha256:$nativeBootstrapSha256,workspaceRoutingPluginSha256:$workspaceRoutingPluginSha256,workspaceRoutingPluginManifestSha256:$workspaceRoutingPluginManifestSha256}' > "$output/inputs.json"
