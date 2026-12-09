#!/usr/bin/env bash
# Read-only operator evidence. No Secret data, tokens, Pod env or raw bao output.
set -euo pipefail
export LC_ALL=C

printf 'observed_at_utc\t%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
printf 'check\tstatus\tevidence_class\n'
report() {
  local metric="$1" status="$2" detail="$3"
  printf '%s\t%s\t%s\n' "$metric" "$status" "$detail"
}
systemd_unit() {
  local metric="$1" unit="$2"
  if ! command -v systemctl >/dev/null 2>&1; then
    report "$metric" BLOCKED systemctl-not-installed
  elif systemctl is-active --quiet "$unit" 2>/dev/null; then
    report "$metric" PASS unit-active
  else
    report "$metric" FAIL unit-not-active
  fi
}
kubernetes() {
  local metric="$1" predicate="$2"
  shift 2
  local result
  if ! command -v kubectl >/dev/null 2>&1; then
    report "$metric" BLOCKED kubectl-not-installed
  elif ! result="$(kubectl --request-timeout=8s "$@" -o json 2>/dev/null)"; then
    report "$metric" BLOCKED kube-api-not-readable
  elif jq -e "$predicate" <<<"$result" >/dev/null 2>&1; then
    report "$metric" PASS kubernetes-status-only
  else
    report "$metric" FAIL kubernetes-not-ready
  fi
}

systemd_unit k3s ace-local-k3s.service
systemd_unit openbao ace-openbao.service
if ! command -v jq >/dev/null 2>&1; then
  report openbao_unsealed BLOCKED jq-not-installed
  report node_ready BLOCKED jq-not-installed
  report flux_ready BLOCKED jq-not-installed
  report eso_ready BLOCKED jq-not-installed
  report ace_pvcs_bound BLOCKED jq-not-installed
  # Return a complete fixed-field report even if the JSON parser is absent.
  report cni_network_isolation UNKNOWN requires-disposable-positive-and-negative-pod-tests
  report hostnetwork_provider_egress UNKNOWN requires-node-level-provider-deny-evidence
  report offhost_restore UNKNOWN requires-isolated-restore-and-integrity-evidence
  exit 0
fi
if ! command -v bao >/dev/null 2>&1; then
  report openbao_unsealed BLOCKED bao-not-installed
else
  # The sealed status can return exit code 2; never emit the raw JSON.
  raw_bao="$(BAO_ADDR=http://127.0.0.1:8200 bao status -format=json 2>/dev/null || true)"
  if jq -e '.initialized == true and .sealed == false' <<<"$raw_bao" >/dev/null 2>&1; then
    report openbao_unsealed PASS initialized-unsealed
  elif jq -e 'has("sealed") and .sealed == true' <<<"$raw_bao" >/dev/null 2>&1; then
    report openbao_unsealed FAIL initialized-but-sealed
  else
    report openbao_unsealed BLOCKED status-unreadable
  fi
fi
kubernetes node_ready '(.items | length) > 0 and all(.items[]; any(.status.conditions[]?; .type == "Ready" and .status == "True"))' get nodes
kubernetes flux_ready '(.items | length) > 0 and all(.items[]; (.metadata.generation | type) == "number" and (.status.observedGeneration | type) == "number" and .status.observedGeneration >= .metadata.generation and any(.status.conditions[]?; .type == "Ready" and .status == "True")) and ((["ace-local-infrastructure","ace-local-secrets","ace-local-apps","ace-harbor-benchmark-runs","ace-platform-security","flux-system","ace-harbor-run-queue"] - [.items[].metadata.name]) | length) == 0' -n flux-system get kustomizations.kustomize.toolkit.fluxcd.io
kubernetes eso_ready '(.items | length) > 0 and all(.items[]; any(.status.conditions[]?; .type == "Ready" and .status == "True")) and ((["ace-local/ace-bifrost-context","ace-local/ace-ghcr-pull","ace-harbor-trusted/ace-harbor-pull"] - [.items[] | (.metadata.namespace + "/" + .metadata.name)]) | length) == 0' get externalsecrets.external-secrets.io -A
kubernetes ace_pvcs_bound '(["ace-local-state", "falkordb-data"] - [.items[] | select(.status.phase == "Bound") | .metadata.name] | length) == 0' -n ace-local get pvc
# Presence of a Kubernetes NetworkPolicy is NOT proof that the CNI enforces it.
report cni_network_isolation UNKNOWN requires-disposable-positive-and-negative-pod-tests
# A hostNetwork task can bypass pod NetworkPolicy; never report sole-gateway PASS from this script.
report hostnetwork_provider_egress UNKNOWN requires-node-level-provider-deny-evidence
# A retained local-path PV is NOT an encrypted off-host backup or a restore test.
report offhost_restore UNKNOWN requires-isolated-restore-and-integrity-evidence
