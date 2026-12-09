#!/usr/bin/env bash
set -euo pipefail
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
script="$root/scripts/platform-host-readiness.sh"
bash -n "$script"
temp="$(mktemp -d)"
trap 'rm -rf -- "$temp"' EXIT
mkdir -p "$temp/bin"
cat > "$temp/bin/systemctl" <<'STUB'
#!/usr/bin/env bash
[[ "$1" == is-active && "$2" == --quiet ]] || exit 2
exit 0
STUB
cat > "$temp/bin/bao" <<'STUB'
#!/usr/bin/env bash
[[ "$1" == status && "$2" == -format=json ]] || exit 2
if [[ "${SCENARIO:-}" == sealed ]]; then
  printf '%s\n' '{"initialized":true,"sealed":true}'
  exit 2
fi
printf '%s\n' '{"initialized":true,"sealed":false}'
STUB
cat > "$temp/bin/kubectl" <<'STUB'
#!/usr/bin/env bash
case "$*" in
  *'get nodes'*)
    printf '%s\n' '{"items":[{"status":{"observedGeneration":2,"conditions":[{"type":"Ready","status":"True"}]}}]}' ;;
  *'get kustomizations.kustomize.toolkit.fluxcd.io'*)
    if [[ "${SCENARIO:-}" == incomplete-flux ]]; then
      printf '%s\n' '{"items":[{"metadata":{"generation":2,"name":"ace-local-infrastructure"},"status":{"observedGeneration":2,"conditions":[{"type":"Ready","status":"True"}]}}]}'
    elif [[ "${SCENARIO:-}" == stale-flux ]]; then
      printf '%s\n' '{"items":[{"metadata":{"generation":2,"name":"ace-local-infrastructure"},"status":{"observedGeneration":1,"conditions":[{"type":"Ready","status":"True"}]}},{"metadata":{"generation":2,"name":"ace-local-secrets"},"status":{"observedGeneration":2,"conditions":[{"type":"Ready","status":"True"}]}},{"metadata":{"generation":2,"name":"ace-local-apps"},"status":{"observedGeneration":2,"conditions":[{"type":"Ready","status":"True"}]}},{"metadata":{"generation":2,"name":"ace-harbor-benchmark-runs"},"status":{"observedGeneration":2,"conditions":[{"type":"Ready","status":"True"}]}},{"metadata":{"generation":2,"name":"ace-platform-security"},"status":{"observedGeneration":2,"conditions":[{"type":"Ready","status":"True"}]}}]}'
    else
      printf '%s\n' '{"items":[{"metadata":{"generation":2,"name":"ace-local-infrastructure"},"status":{"observedGeneration":2,"conditions":[{"type":"Ready","status":"True"}]}},{"metadata":{"generation":2,"name":"ace-local-secrets"},"status":{"observedGeneration":2,"conditions":[{"type":"Ready","status":"True"}]}},{"metadata":{"generation":2,"name":"ace-local-apps"},"status":{"observedGeneration":2,"conditions":[{"type":"Ready","status":"True"}]}},{"metadata":{"generation":2,"name":"ace-harbor-benchmark-runs"},"status":{"observedGeneration":2,"conditions":[{"type":"Ready","status":"True"}]}},{"metadata":{"generation":2,"name":"ace-platform-security"},"status":{"observedGeneration":2,"conditions":[{"type":"Ready","status":"True"}]}}]}'
    fi ;;
  *'get externalsecrets.external-secrets.io'*)
    if [[ "${SCENARIO:-}" == missing-secret ]]; then exit 1; fi
    if [[ "${SCENARIO:-}" == incomplete-eso ]]; then
      printf '%s\n' '{"items":[{"metadata":{"namespace":"ace-local","name":"ace-bifrost-context"},"status":{"observedGeneration":2,"conditions":[{"type":"Ready","status":"True"}]}}]}'
    else
      printf '%s\n' '{"items":[{"metadata":{"namespace":"ace-local","name":"ace-bifrost-context"},"status":{"observedGeneration":2,"conditions":[{"type":"Ready","status":"True"}]}},{"metadata":{"namespace":"ace-local","name":"ace-ghcr-pull"},"status":{"observedGeneration":2,"conditions":[{"type":"Ready","status":"True"}]}},{"metadata":{"namespace":"ace-harbor-trusted","name":"ace-harbor-pull"},"status":{"observedGeneration":2,"conditions":[{"type":"Ready","status":"True"}]}}]}'
    fi ;;
  *'get pvc'*)
    printf '%s\n' '{"items":[{"metadata":{"generation":2,"name":"ace-local-state"},"status":{"phase":"Bound"}},{"metadata":{"generation":2,"name":"falkordb-data"},"status":{"phase":"Bound"}}]}' ;;
  *) exit 2 ;;
esac
STUB
chmod +x "$temp/bin/"*
PATH="$temp/bin:$PATH" bash "$script" >"$temp/normal"
grep -Fxq $'k3s\tPASS\tunit-active' "$temp/normal"
grep -Fxq $'openbao_unsealed\tPASS\tinitialized-unsealed' "$temp/normal"
grep -Fxq $'node_ready\tPASS\tkubernetes-status-only' "$temp/normal"
grep -Fxq $'flux_ready\tPASS\tkubernetes-status-only' "$temp/normal"
grep -Fxq $'eso_ready\tPASS\tkubernetes-status-only' "$temp/normal"
grep -Fxq $'ace_pvcs_bound\tPASS\tkubernetes-status-only' "$temp/normal"
grep -Fxq $'hostnetwork_provider_egress\tUNKNOWN\trequires-node-level-provider-deny-evidence' "$temp/normal"

# No jq: retain every fixed-field readiness status and explicit unknowns.
mkdir -p "$temp/no-jq"
ln -s "$(command -v bash)" "$temp/no-jq/bash"
ln -s "$(command -v date)" "$temp/no-jq/date"
ln -s "$temp/bin/systemctl" "$temp/no-jq/systemctl"
PATH="$temp/no-jq" /bin/bash "$script" >"$temp/no-jq-observation"
for field in openbao_unsealed node_ready flux_ready eso_ready ace_pvcs_bound; do
  grep -Fxq "$(printf '%s\tBLOCKED\tjq-not-installed' "$field")" "$temp/no-jq-observation"
done
grep -Fxq "$(printf 'cni_network_isolation\tUNKNOWN\trequires-disposable-positive-and-negative-pod-tests')" "$temp/no-jq-observation"
grep -Fxq "$(printf 'hostnetwork_provider_egress\tUNKNOWN\trequires-node-level-provider-deny-evidence')" "$temp/no-jq-observation"
grep -Fxq "$(printf 'offhost_restore\tUNKNOWN\trequires-isolated-restore-and-integrity-evidence')" "$temp/no-jq-observation"

SCENARIO=sealed PATH="$temp/bin:$PATH" bash "$script" >"$temp/sealed"
grep -Fxq $'openbao_unsealed\tFAIL\tinitialized-but-sealed' "$temp/sealed"
SCENARIO=missing-secret PATH="$temp/bin:$PATH" bash "$script" >"$temp/missing"
grep -Fxq $'eso_ready\tBLOCKED\tkube-api-not-readable' "$temp/missing"
SCENARIO=incomplete-flux PATH="$temp/bin:$PATH" bash "$script" >"$temp/incomplete-flux"
grep -Fxq $'flux_ready\tFAIL\tkubernetes-not-ready' "$temp/incomplete-flux"
SCENARIO=stale-flux PATH="$temp/bin:$PATH" bash "$script" >"$temp/stale-flux"
grep -Fxq $'flux_ready\tFAIL\tkubernetes-not-ready' "$temp/stale-flux"
SCENARIO=incomplete-eso PATH="$temp/bin:$PATH" bash "$script" >"$temp/incomplete-eso"
grep -Fxq $'eso_ready\tFAIL\tkubernetes-not-ready' "$temp/incomplete-eso"
! grep -Eiq 'token|password|credential|private-key|\.dockerconfigjson' "$temp/normal"
printf '%s\n' 'Read-only platform observer classifies normal, sealed and missing ESO status; no secret payloads printed.'
