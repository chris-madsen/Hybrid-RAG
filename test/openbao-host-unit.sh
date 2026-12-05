#!/usr/bin/env bash
set -euo pipefail

repository_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
nix_bin="${NIX_BIN:-$(command -v nix 2>/dev/null || printf '%s' /nix/var/nix/profiles/default/bin/nix)}"
bundle="$($nix_bin --extra-experimental-features 'nix-command flakes' build --no-write-lock-file --no-link --print-out-paths "$repository_root#ace-openbao-service-bundle")"
test -d "$bundle"
test "$(find "$bundle" -mindepth 1 -maxdepth 1 | wc -l)" -eq 3
unit="$bundle/ace-openbao.service"
agent_unit="$bundle/ace-openbao-agent@.service"
workspace_template="$bundle/ace-openbao-workspace-key.ctmpl"
test -f "$unit"
test -f "$agent_unit"
test -f "$workspace_template"
openbao_config="$(sed -n 's/^ExecStart=[^ ]* server -config=//p' "$unit")"
test -n "$openbao_config"
test -f "$openbao_config"

grep -Fq 'seal "static"' "$openbao_config"
grep -Fq 'current_key = "file:///run/credentials/ace-openbao.service/seal-key"' "$openbao_config"
grep -Fq 'address = "127.0.0.1:8200"' "$openbao_config"
grep -Fq 'cluster_addr = "https://127.0.0.1:8201"' "$openbao_config"
grep -Fq 'cluster_address = "127.0.0.1:8201"' "$openbao_config"
grep -Fxq 'StateDirectory=ace-openbao' "$unit"
grep -Eq '^ExecStartPre=/nix/store/[^ ]+/bin/mkdir -p /var/lib/ace-openbao/data
grep -Fq 'tls_disable = true' "$openbao_config"
grep -Fq 'path = "/var/lib/ace-openbao/data"' "$openbao_config"
! grep -Fq 'address = "0.0.0.0:8200"' "$openbao_config"
! grep -Eq 'token_reviewer_jwt|root_token|seal_key\s*=' "$openbao_config"
grep -Fq 'LoadCredentialEncrypted=role-id:/etc/ace/openbao/agent-role-id.cred' "$agent_unit"
grep -Fq 'LoadCredentialEncrypted=secret-id:/etc/ace/openbao/agent-secret-id.cred' "$agent_unit"
grep -Fq 'IPAddressDeny=any' "$agent_unit"
grep -Fq 'IPAddressAllow=localhost' "$agent_unit"
grep -Fq 'kv/data/ace/local/hermes-routing' "$workspace_template"
grep -Fq 'index .Data.data "workspace-routing-key"' "$workspace_template"

printf '%s\n' 'OpenBao static-seal unit is loopback-only and reads its key from the systemd credential directory.'
 "$unit"
grep -Fq 'tls_disable = true' "$openbao_config"
grep -Fq 'path = "/var/lib/ace-openbao/data"' "$openbao_config"
! grep -Fq 'address = "0.0.0.0:8200"' "$openbao_config"
! grep -Eq 'token_reviewer_jwt|root_token|seal_key\s*=' "$openbao_config"
grep -Fq 'LoadCredentialEncrypted=role-id:/etc/ace/openbao/agent-role-id.cred' "$agent_unit"
grep -Fq 'LoadCredentialEncrypted=secret-id:/etc/ace/openbao/agent-secret-id.cred' "$agent_unit"
grep -Fq 'IPAddressDeny=any' "$agent_unit"
grep -Fq 'IPAddressAllow=localhost' "$agent_unit"
grep -Fq 'kv/data/ace/local/hermes-routing' "$workspace_template"

printf '%s\n' 'OpenBao static-seal unit is loopback-only and reads its key from the systemd credential directory.'
