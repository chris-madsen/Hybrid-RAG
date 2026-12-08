#!/usr/bin/env bash
set +x +v +a
set -euo pipefail
umask 077
unset VAULT_ADDR BAO_AGENT_ADDR VAULT_AGENT_ADDR
repo_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
readonly repo_root
readonly bao_addr='http://127.0.0.1:8200'
readonly kv_path='ace/local/harbor-hermes-oauth'
readonly runner_namespace='ace-harbor-trusted'
readonly runner_service_account='ace-harbor-controller'
readonly role_name='ace-harbor-hermes-oauth'
export BAO_ADDR="$bao_addr"
command -v bao >/dev/null
command -v jq >/dev/null
command -v python3 >/dev/null
temporary="$(mktemp -d /tmp/ace-openbao-bootstrap.XXXXXX)"
readonly temporary
root_token_generated=0
cleanup() {
  if [[ "$root_token_generated" == 1 && -n "${BAO_TOKEN:-}" ]]; then bao token revoke -self >/dev/null 2>&1 || true; fi
  rm -rf -- "$temporary"
  unset BAO_TOKEN
}
trap cleanup EXIT
if [[ -z "${BAO_TOKEN:-}" ]]; then
  sudo -n true >/dev/null 2>&1 || { printf '%s\n' 'Run sudo -v once for the one-time local OpenBao recovery step.' >&2; exit 2; }
  [[ -f /etc/ace/openbao/recovery-key && ! -L /etc/ace/openbao/recovery-key ]] \
    || { printf '%s\n' 'Provide BAO_TOKEN or restore the host-protected OpenBao recovery key.' >&2; exit 2; }
  "$repo_root/scripts/openbao-local-root-token.sh" "$temporary/root-token"
  BAO_TOKEN="$(<"$temporary/root-token")"
  root_token_generated=1
fi
export BAO_TOKEN
source_auth="${HERMES_AUTH_JSON_PATH:-$HOME/.hermes/auth.json}"
[[ -f "$source_auth" && ! -L "$source_auth" && -O "$source_auth" && "$(stat -c '%a' "$source_auth")" == 600 ]] \
  || { printf '%s\n' 'The dedicated Hermes OAuth file must be a regular owner-only mode-0600 file.' >&2; exit 2; }
PYTHONPATH="$repo_root" python3 - "$source_auth" <<'PY'
import sys
from pathlib import Path
from scripts.harbor_openbao_oauth import validate_auth_store
try:
    validate_auth_store(Path(sys.argv[1]).read_bytes())
except (OSError, ValueError):
    raise SystemExit("Hermes OAuth file is malformed")
PY
status="$temporary/status.json"
bao status -format=json >"$status"
jq -e '.initialized == true and .sealed == false' "$status" >/dev/null \
  || { printf '%s\n' 'Local OpenBao must be initialized and unsealed.' >&2; exit 2; }
routing_record="$temporary/routing-key.json"
bao kv get -mount=kv -format=json ace/local/hermes-routing >"$routing_record" 2>/dev/null \
  || { printf '%s\n' 'The Bifrost workspace routing key is unavailable in OpenBao.' >&2; exit 2; }
jq -e '.data.data["workspace-routing-key"] | strings | test("^[a-f0-9]{64}$")' "$routing_record" >/dev/null \
  || { printf '%s\n' 'The Bifrost workspace routing key is malformed in OpenBao.' >&2; exit 2; }
policy="$temporary/policy.hcl"
cat >"$policy" <<'POLICY'
path "kv/data/ace/local/harbor-hermes-oauth" {
  capabilities = ["create", "read", "update"]
}
path "kv/data/ace/local/hermes-routing" {
  capabilities = ["read"]
}
path "auth/token/renew-self" {
  capabilities = ["update"]
}
path "auth/token/revoke-self" {
  capabilities = ["update"]
}
POLICY
bao policy write ace-harbor-hermes-oauth "$policy" >/dev/null
bao write "auth/kubernetes/role/$role_name" \
  bound_service_account_names="$runner_service_account" \
  bound_service_account_namespaces="$runner_namespace" \
  token_policies=ace-harbor-hermes-oauth token_ttl=10m token_max_ttl=1h \
  token_num_uses=0 >/dev/null
metadata="$temporary/metadata.json"
if bao kv metadata get -mount=kv -format=json "$kv_path" >"$metadata" 2>/dev/null; then
  stored="$temporary/stored.json"
  bao kv get -mount=kv -format=json "$kv_path" >"$stored" 2>/dev/null \
    || { printf '%s\n' 'Existing Harbor OAuth metadata is present but its value cannot be read; refusing to replace it.' >&2; exit 2; }
  expected="$(sha256sum "$source_auth" | cut -d' ' -f1)"
  actual="$(jq -jr '.data.data.auth_json' "$stored" | sha256sum | cut -d' ' -f1)"
  [[ "$expected" == "$actual" ]] \
    || { printf '%s\n' 'OpenBao already contains a different Harbor OAuth chain; use the explicit CAS rotation procedure.' >&2; exit 2; }
else
  bao kv put -cas=0 -mount=kv "$kv_path" "auth_json=@$source_auth" >/dev/null 2>&1 \
    || { printf '%s\n' 'Could not seed Harbor OAuth with CAS zero; inspect OpenBao access and existing versions.' >&2; exit 2; }
fi
printf '%s\n' 'Harbor OAuth policy and exact Kubernetes auth role configured; OpenBao KV seed verified without printing credential bytes.'
