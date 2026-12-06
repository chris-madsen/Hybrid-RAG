#!/usr/bin/env bash
set +x +v +a
set -euo pipefail
umask 077
# Do not inherit an exported registry credential or write it to the checkout.
unset GHCR_READ_PACKAGES_TOKEN ghcr_read_packages_token ACE_GITHUB_APP_KEY_PATH ace_github_app_key_path

repository_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
bootstrap_mode="${1:-initial}"
[[ $# -le 1 && ( "$bootstrap_mode" == initial || "$bootstrap_mode" == --add-ghcr-pull-credential || "$bootstrap_mode" == --add-e2e-app-credential || "$bootstrap_mode" == --rotate-e2e-app-credential ) ]] \
  || { printf '%s\n' 'Usage: bootstrap-openbao-local.sh [--add-ghcr-pull-credential|--add-e2e-app-credential|--rotate-e2e-app-credential]' >&2; exit 2; }
operator="${SUDO_USER:-${USER:-}}"
[[ "$operator" =~ ^[a-z_][a-z0-9_-]*$ ]] || { printf '%s\n' 'A valid local operator account is required.' >&2; exit 2; }
operator_record="$(getent passwd "$operator")"
operator_uid="$(cut -d: -f3 <<<"$operator_record")"
operator_gid="$(cut -d: -f4 <<<"$operator_record")"
operator_home="$(cut -d: -f6 <<<"$operator_record")"
[[ "$operator_uid" =~ ^[0-9]+$ && "$operator_gid" =~ ^[0-9]+$ && -d "$operator_home" ]] \
  || { printf '%s\n' 'The local operator identity is incomplete.' >&2; exit 2; }

readonly bao_addr='http://127.0.0.1:8200'
# Never send a setup token to an ambient remote OpenBao endpoint.
export BAO_ADDR="$bao_addr"
unset VAULT_ADDR BAO_AGENT_ADDR VAULT_AGENT_ADDR
readonly config_dir='/etc/ace/openbao'
readonly completion_marker="$config_dir/local-bootstrap.complete"
readonly operator_config="$operator_home/.config/ace"
readonly context_token="$operator_config/local-bifrost-context-token"
readonly workspace_key="$operator_config/local-bifrost-workspace-key"
readonly release_app_key="/run/ace-openbao-agent-$operator/github-app-private-key.pem"
readonly ghcr_username='chris-madsen'
readonly agent_ready="$operator_config/.openbao-agent-render-ready"
temp_root="$(mktemp -d /tmp/ace-openbao-bootstrap.XXXXXX)"
readonly temp_root
root_token_generated=0
cleanup() {
  if [[ "$root_token_generated" == 1 && -n "${BAO_TOKEN:-}" ]]; then
    bao token revoke -self >/dev/null 2>&1 || true
  fi
  rm -rf -- "$temp_root"
  unset BAO_TOKEN GHCR_READ_PACKAGES_TOKEN ghcr_read_packages_token ACE_GITHUB_APP_KEY_PATH ace_github_app_key_path
}
trap cleanup EXIT
chmod 700 "$temp_root"

if [[ -f "$completion_marker" && ! -L "$completion_marker" ]]; then
  sudo -n grep -Fxq "operator=$operator" "$completion_marker" && systemctl --system is-active --quiet "ace-openbao-agent@$operator.service" \
    || { printf '%s\n' 'OpenBao bootstrap marker does not establish a healthy agent for this operator.' >&2; exit 2; }
  if [[ "$bootstrap_mode" == initial ]]; then
    if sudo -n grep -Fxq 'ghcrPullCredential=kv/ace/local/ghcr-pull' "$completion_marker" \
      && sudo -n grep -Fxq 'githubAppCredential=kv/ace/local/release-github-app' "$completion_marker"; then
      printf '%s\n' 'OpenBao local auth, registry credential and host agent are already configured.'
      exit 0
    fi
    printf '%s\n' 'Existing bootstrap lacks a required credential; rerun with --add-ghcr-pull-credential or --add-e2e-app-credential.' >&2
    exit 2
  fi
  printf '%s\n' 'Adding the GHCR pull credential through the idempotent OpenBao bootstrap.'
elif [[ "$bootstrap_mode" == --add-ghcr-pull-credential ]]; then
  printf '%s\n' 'GHCR credential add mode requires an existing healthy OpenBao bootstrap marker.' >&2
  exit 2
elif [[ "$bootstrap_mode" == --add-e2e-app-credential || "$bootstrap_mode" == --rotate-e2e-app-credential ]]; then
  printf '%s\n' 'Adding the GitHub App E2E credential through the idempotent OpenBao bootstrap.'
fi

command -v bao >/dev/null
command -v jq >/dev/null
[[ -x /usr/bin/systemd-creds ]] || { printf '%s\n' 'systemd-creds is required on the WSL host.' >&2; exit 2; }
sudo -n true >/dev/null 2>&1 || { printf '%s\n' 'Run sudo -v once before the OpenBao bootstrap.' >&2; exit 2; }
systemctl --system is-active --quiet ace-openbao.service \
  || { printf '%s\n' 'The Nix-managed ace-openbao.service must be active first.' >&2; exit 2; }

status_file="$temp_root/status.json"
if ! bao status -format=json >"$status_file"; then
  printf '%s\n' 'OpenBao is sealed or unavailable; static auto-unseal must be healthy before bootstrap.' >&2
  exit 2
fi
jq -e '.initialized == true and .sealed == false' "$status_file" >/dev/null \
  || { printf '%s\n' 'Initialize OpenBao once and securely retain the returned recovery keys before bootstrap.' >&2; exit 2; }

if [[ -z "${BAO_TOKEN:-}" ]]; then
  if [[ "$bootstrap_mode" != initial && -f "$config_dir/recovery-key" && ! -L "$config_dir/recovery-key" ]]; then
    "$repository_root/scripts/openbao-local-root-token.sh" "$temp_root/root-token"
    BAO_TOKEN="$(<"$temp_root/root-token")"
    root_token_generated=1
  else
    if [[ ! -t 0 ]]; then
      printf '%s\n' 'Provide BAO_TOKEN for the initial OpenBao bootstrap through a protected local environment.' >&2
      exit 2
    fi
    read -r -s -p 'OpenBao setup token (initialization only; hidden input): ' BAO_TOKEN
    printf '\n'
  fi
fi
[[ -n "$BAO_TOKEN" ]] || { printf '%s\n' 'OpenBao setup token is required.' >&2; exit 2; }
export BAO_ADDR="$bao_addr" BAO_TOKEN

if [[ "$bootstrap_mode" != --add-e2e-app-credential && "$bootstrap_mode" != --rotate-e2e-app-credential ]]; then
  if [[ ! -t 0 ]]; then
    printf '%s\n' 'Run from a private local console to enter the GitHub classic PAT with read:packages through hidden input.' >&2
    exit 2
  fi
  read -r -s -p 'GitHub classic PAT with read:packages (chris-madsen account; hidden input): ' ghcr_read_packages_token
  printf '\n'
  [[ "$ghcr_read_packages_token" =~ ^ghp_[A-Za-z0-9]{36}$ ]] \
    || { printf '%s\n' 'Expected a GitHub classic PAT; verify read:packages scope separately.' >&2; exit 2; }
fi

ensure_ghcr_kv_value() {
  local existing expected
  # The PAT is passed by a shell builtin over stdin, never argv, exported
  # environment, a temporary file or terminal output. Suppress CLI errors
  # on this secret-bearing operation and report only a fixed diagnostic.
  expected="$(printf '%s' "$ghcr_read_packages_token" | jq -Rsc --arg username "$ghcr_username" '{username:$username,token:.}')"
  if existing="$(bao kv get -mount=kv -format=json ace/local/ghcr-pull 2>/dev/null | jq -ce '.data.data | {username,token}' 2>/dev/null)"; then
    [[ "$existing" == "$expected" ]] \
      || { printf '%s\n' 'Existing OpenBao GHCR credential differs from the entered PAT; stop for operator recovery.' >&2; exit 2; }
  else
    printf '%s' "$ghcr_read_packages_token" | bao kv put -cas=0 -mount=kv ace/local/ghcr-pull \
      "username=$ghcr_username" token=- >/dev/null 2>&1 \
      || { printf '%s\n' 'Could not create GHCR credential using CAS zero; inspect OpenBao access and existing versions.' >&2; exit 2; }
  fi
  unset existing expected ghcr_read_packages_token
}

write_eso_policy() {
  cat >"$temp_root/eso-policy.hcl" <<'POLICY'
path "kv/data/ace/local/context-rpc" {
  capabilities = ["read"]
}
path "kv/data/ace/local/hermes-routing" {
  capabilities = ["read"]
}
path "kv/data/ace/local/ghcr-pull" {
  capabilities = ["read"]
}
POLICY
  bao policy write ace-local-context-read "$temp_root/eso-policy.hcl" >/dev/null
}

write_agent_policy() {
  cat >"$temp_root/agent-policy.hcl" <<'POLICY'
path "kv/data/ace/local/hermes-routing" {
  capabilities = ["read"]
}
path "kv/data/ace/local/release-github-app" {
  capabilities = ["read"]
}
POLICY
  bao policy write ace-hermes-routing-read "$temp_root/agent-policy.hcl" >/dev/null
}

write_completion_marker() {
  sudo -n install -o root -g root -m 600 /dev/null "$completion_marker.tmp"
  {
    printf 'schemaVersion=2\ntargetKey=local-k3s\noperator=%s\nghcrPullCredential=kv/ace/local/ghcr-pull\n' "$operator"
    if [[ -s "$release_app_key" && ! -L "$release_app_key" ]] && openssl rsa -in "$release_app_key" -check -noout >/dev/null 2>&1; then
      printf '%s\n' 'githubAppCredential=kv/ace/local/release-github-app'
    fi
  } | sudo -n tee "$completion_marker.tmp" >/dev/null
  sudo -n mv -Tf "$completion_marker.tmp" "$completion_marker"
}

finish_setup_token() {
  local is_root
  if ! is_root="$(bao token lookup -format=json 2>/dev/null | jq -r '.data.policies | index("root") != null' 2>/dev/null)"; then
    printf '%s\n' 'OpenBao was configured, but setup token verification failed; verify and revoke the setup token through the reviewed recovery procedure.' >&2
  elif [[ "$is_root" == true ]]; then
    if ! bao token revoke -self >/dev/null 2>&1; then
      printf '%s\n' 'OpenBao was configured, but the one-time root token could not be revoked; revoke it through the reviewed recovery procedure.' >&2
    fi
  fi
  unset BAO_TOKEN
}

if [[ "$bootstrap_mode" == --add-ghcr-pull-credential ]]; then
  # The healthy existing bootstrap already owns the KV mount and auth roles.
  # Do not recreate host credentials, alter Kubernetes auth or restart the agent.
  ensure_ghcr_kv_value
  write_eso_policy
  write_completion_marker
  finish_setup_token
  printf '%s\n' 'GHCR pull credential and ESO read policy configured; existing agent untouched.'
  exit 0
fi

if [[ "$bootstrap_mode" == --add-e2e-app-credential || "$bootstrap_mode" == --rotate-e2e-app-credential ]]; then
  [[ -f "$completion_marker" && ! -L "$completion_marker" ]] \
    || { printf '%s\n' 'E2E App-key mode requires a completed OpenBao bootstrap.' >&2; exit 2; }
  if [[ ! -t 0 ]]; then
    printf '%s\n' 'Run from a private local console and enter the path to the replacement GitHub App PEM key.' >&2
    exit 2
  fi
  read -r -p 'Path to the rotated GitHub App private-key PEM file (path only; key stays in file): ' ace_github_app_key_path
  [[ -f "$ace_github_app_key_path" && ! -L "$ace_github_app_key_path" ]] \
    || { printf '%s\n' 'The GitHub App key path must name a regular, non-symlink file.' >&2; exit 2; }
  install -m 600 -- "$ace_github_app_key_path" "$temp_root/github-app-private-key.pem"
  openssl rsa -in "$temp_root/github-app-private-key.pem" -check -noout >/dev/null 2>&1 \
    || { printf '%s\n' 'The supplied file is not a valid private key.' >&2; exit 2; }
  chmod 600 "$temp_root/github-app-private-key.pem"
  if bao kv get -mount=kv -format=json ace/local/release-github-app >"$temp_root/app-key-existing.json" 2>/dev/null; then
    if ! jq -e --rawfile expected "$temp_root/github-app-private-key.pem" '.data.data["private-key"] == $expected' "$temp_root/app-key-existing.json" >/dev/null; then
      [[ "$bootstrap_mode" == --rotate-e2e-app-credential ]] \
        || { printf '%s\n' 'A different GitHub App key is already stored; use --rotate-e2e-app-credential only after updating the GitHub Actions secret.' >&2; exit 2; }
      bao kv put -mount=kv ace/local/release-github-app "private-key=@$temp_root/github-app-private-key.pem" >/dev/null 2>&1 \
        || { printf '%s\n' 'Could not rotate the GitHub App key in OpenBao.' >&2; exit 2; }
    fi
  else
    bao kv put -cas=0 -mount=kv ace/local/release-github-app "private-key=@$temp_root/github-app-private-key.pem" >/dev/null 2>&1 \
      || { printf '%s\n' 'Could not create GitHub App credential using CAS zero.' >&2; exit 2; }
  fi
  write_agent_policy
  bao write auth/approle/role/ace-hermes-routing token_policies=ace-hermes-routing-read token_period=24h token_num_uses=0 secret_id_ttl=0 secret_id_num_uses=0 >/dev/null
  # Update the marker only after the agent has rendered and validated the key.
  release_template="$(realpath -e /etc/systemd/system/ace-openbao-release-app-key.ctmpl)"
  [[ -f "$release_template" && "$(realpath -e -- "$release_template")" == /nix/store/* ]] || { printf '%s\n' 'Pinned OpenBao release App-key template is missing or outside the Nix store.' >&2; exit 2; }
  release_template_json="$(jq -rn --arg path "$release_template" '$path | @json')"
  release_destination_json="$(jq -rn --arg path "$release_app_key" '$path | @json')"
  sudo -n cat "$config_dir/agent-$operator.hcl" >"$temp_root/agent-$operator.hcl"
  if ! grep -Fq 'ace-openbao-release-app-key.ctmpl' "$temp_root/agent-$operator.hcl"; then
    cat >>"$temp_root/agent-$operator.hcl" <<HCL

template {
  source = $release_template_json
  destination = $release_destination_json
  perms = "0600"
  error_on_missing_key = true
}
HCL
    sudo -n install -o root -g "$operator_gid" -m 640 "$temp_root/agent-$operator.hcl" "$config_dir/agent-$operator.hcl"
  fi
  sudo -n systemctl daemon-reload
  sudo -n systemctl restart "ace-openbao-agent@$operator.service"
  for attempt in {1..30}; do
    [[ -s "$release_app_key" && ! -L "$release_app_key" && -O "$release_app_key" && "$(stat -c '%a' "$release_app_key")" == 600 ]] && break
    sleep 1
  done
  [[ -s "$release_app_key" && ! -L "$release_app_key" && -O "$release_app_key" && "$(stat -c '%a' "$release_app_key")" == 600 ]] \
    && openssl rsa -in "$release_app_key" -check -noout >/dev/null 2>&1 \
    || { printf '%s\n' 'OpenBao Agent did not render a valid owner-private App key within 30 seconds.' >&2; exit 1; }
  sudo -n install -o root -g root -m 600 /dev/null "$completion_marker.tmp"
  sudo -n sh -c 'cat "$1" > "$2"' sh "$completion_marker" "$completion_marker.tmp"
  if ! sudo -n grep -Fxq 'githubAppCredential=kv/ace/local/release-github-app' "$completion_marker.tmp"; then
    printf '%s\n' 'githubAppCredential=kv/ace/local/release-github-app' | sudo -n tee -a "$completion_marker.tmp" >/dev/null
  fi
  sudo -n mv -Tf "$completion_marker.tmp" "$completion_marker"
  finish_setup_token
  printf '%s\n' 'Release automation GitHub App key is stored in OpenBao and rendered to the owner-only systemd runtime directory.'
  exit 0
fi

if [[ -e "$operator_config" || -L "$operator_config" ]]; then
  [[ -d "$operator_config" && ! -L "$operator_config" && -O "$operator_config" ]] \
    || { printf '%s\n' 'The operator ACE configuration directory is not safely owned.' >&2; exit 2; }
else
  install -d -m 700 -- "$operator_config"
  chown "$operator_uid:$operator_gid" "$operator_config"
fi

ensure_secret_file() {
  local path="$1" temporary
  if [[ -e "$path" || -L "$path" ]]; then
    [[ -f "$path" && ! -L "$path" && -O "$path" && "$(stat -c '%a' "$path")" == 600 ]] \
      || { printf 'Refusing to use an unsafe local credential file: %s\n' "$path" >&2; exit 2; }
    [[ "$(wc -c <"$path")" -eq 64 ]] && grep -Eq '^[0-9a-f]{64}$' "$path" \
      || { printf 'Invalid local credential encoding: %s\n' "$path" >&2; exit 2; }
    return
  fi
  temporary="$(mktemp "$operator_config/.openbao-secret.XXXXXX")"
  od -An -N32 -tx1 /dev/urandom | tr -d ' \n' >"$temporary"
  chmod 600 "$temporary"
  chown "$operator_uid:$operator_gid" "$temporary"
  [[ "$(wc -c <"$temporary")" -eq 64 ]] || { rm -f -- "$temporary"; exit 2; }
  mv -T -- "$temporary" "$path"
}

ensure_secret_file "$context_token"
ensure_secret_file "$workspace_key"

mounts="$temp_root/mounts.json"
bao secrets list -format=json >"$mounts"
if ! jq -e 'has("kv/")' "$mounts" >/dev/null; then
  bao secrets enable -path=kv -version=2 kv
elif ! jq -e '."kv/".type == "kv" and ."kv/".options.version == "2"' "$mounts" >/dev/null; then
  printf '%s\n' 'The existing kv/ mount is not a KV v2 secrets engine; preserving it.' >&2
  exit 2
fi

auth_methods="$temp_root/auth.json"
bao auth list -format=json >"$auth_methods"
if ! jq -e 'has("kubernetes/")' "$auth_methods" >/dev/null; then bao auth enable -path=kubernetes kubernetes; fi
if ! jq -e 'has("approle/")' "$auth_methods" >/dev/null; then bao auth enable approle; fi

write_eso_policy
cat >"$temp_root/hermes-policy.hcl" <<'POLICY'
path "kv/data/ace/local/hermes-routing" {
  capabilities = ["read"]
}
path "kv/data/ace/local/release-github-app" {
  capabilities = ["read"]
}
POLICY
bao policy write ace-hermes-routing-read "$temp_root/hermes-policy.hcl"

sudo -n cat /var/lib/rancher/k3s/server/tls/server-ca.crt >"$temp_root/kubernetes-ca.crt"
bao write auth/kubernetes/config \
  kubernetes_host=https://127.0.0.1:6443 \
  kubernetes_ca_cert=@$temp_root/kubernetes-ca.crt \
  disable_local_ca_jwt=true
bao write auth/kubernetes/role/external-secrets \
  bound_service_account_names=external-secrets \
  bound_service_account_namespaces=external-secrets \
  token_policies=ace-local-context-read \
  token_ttl=15m token_max_ttl=1h
bao write auth/approle/role/ace-hermes-routing \
  token_policies=ace-hermes-routing-read \
  token_period=24h token_num_uses=0 secret_id_ttl=0 secret_id_num_uses=0

# Compare-and-set prevents a retry or a second bootstrap from silently
# replacing the secret that is already consumed by a running deployment.
ensure_kv_value() {
  local path="$1" field="$2" file="$3" existing
  existing="$(mktemp "$temp_root/kv-value.XXXXXX")"
  if bao kv get -mount=kv -format=json "$path" >"$existing" 2>/dev/null; then
    if ! jq -e --arg field "$field" --rawfile expected "$file" \
      '.data.data[$field] == $expected' "$existing" >/dev/null; then
      printf 'Existing OpenBao KV value differs from the local credential at %s; stop for recovery.\n' "$path" >&2
      exit 2
    fi
  else
    # CAS zero only succeeds for a never-created key; deleted or inaccessible
    # existing keys cannot be overwritten by this fallback.
    bao kv put -cas=0 -mount=kv "$path" "$field=@$file" >/dev/null
  fi
  rm -f -- "$existing"
}

ensure_kv_value ace/local/context-rpc token "$context_token"
ensure_kv_value ace/local/hermes-routing workspace-routing-key "$workspace_key"


ensure_ghcr_kv_value

agent_role_id_credential="$config_dir/agent-role-id.cred"
agent_secret_id_credential="$config_dir/agent-secret-id.cred"
if [[ -e "$agent_role_id_credential" || -e "$agent_secret_id_credential" ]]; then
  [[ -f "$agent_role_id_credential" && ! -L "$agent_role_id_credential" \
    && -f "$agent_secret_id_credential" && ! -L "$agent_secret_id_credential" ]] \
    || { printf '%s\n' 'OpenBao agent credentials are incomplete; preserving them for recovery.' >&2; exit 2; }
  sudo -n /usr/bin/systemd-creds decrypt --name=role-id "$agent_role_id_credential" /dev/null >/dev/null
  sudo -n /usr/bin/systemd-creds decrypt --name=secret-id "$agent_secret_id_credential" /dev/null >/dev/null
else
  role_id="$(bao read -field=role_id auth/approle/role/ace-hermes-routing/role-id)"
  secret_id="$(bao write -f -field=secret_id auth/approle/role/ace-hermes-routing/secret-id)"
  printf '%s' "$role_id" >"$temp_root/role-id"
  printf '%s' "$secret_id" >"$temp_root/secret-id"
  unset role_id secret_id
  sudo -n /usr/bin/systemd-creds encrypt --with-key=host --name=role-id \
    "$temp_root/role-id" "$temp_root/role-id.cred"
  sudo -n /usr/bin/systemd-creds encrypt --with-key=host --name=secret-id \
    "$temp_root/secret-id" "$temp_root/secret-id.cred"
  sudo -n install -o root -g root -m 600 "$temp_root/role-id.cred" "$agent_role_id_credential"
  sudo -n install -o root -g root -m 600 "$temp_root/secret-id.cred" "$agent_secret_id_credential"
fi

workspace_template="$(realpath -e /etc/systemd/system/ace-openbao-workspace-key.ctmpl)"
[[ -f "$workspace_template" && "$(realpath -e -- "$workspace_template")" == /nix/store/* ]] || { printf '%s\n' 'Pinned OpenBao workspace template is missing or outside the Nix store.' >&2; exit 2; }
release_template="$(realpath -e /etc/systemd/system/ace-openbao-release-app-key.ctmpl)"
[[ -f "$release_template" && "$(realpath -e -- "$release_template")" == /nix/store/* ]] || { printf '%s\n' 'Pinned OpenBao release App-key template is missing or outside the Nix store.' >&2; exit 2; }
agent_config="$temp_root/agent-$operator.hcl"
role_id_path="/run/credentials/ace-openbao-agent@${operator}.service/role-id"
secret_id_path="/run/credentials/ace-openbao-agent@${operator}.service/secret-id"
role_id_json="$(jq -rn --arg path "$role_id_path" '$path | @json')"
secret_id_json="$(jq -rn --arg path "$secret_id_path" '$path | @json')"
template_json="$(jq -rn --arg path "$workspace_template" '$path | @json')"
destination_json="$(jq -rn --arg path "$workspace_key" '$path | @json')"
ready_json="$(jq -rn --arg path "$agent_ready" '$path | @json')"
cat >"$agent_config" <<HCL
vault {
  address = "$bao_addr"
}

auto_auth {
  method "approle" {
    mount_path = "auth/approle"
    config = {
      role_id_file_path = $role_id_json
      secret_id_file_path = $secret_id_json
      remove_secret_id_file_after_reading = false
    }
  }
}

template_config {
  static_secret_render_interval = "24h"
}

template {
  source = $template_json
  destination = $destination_json
  perms = "0600"
  error_on_missing_key = true
}

# A new non-secret render proves the agent actually authenticated and read KV,
# rather than merely observing the local key that existed before startup.
template {
  contents = "{{ with secret \"kv/data/ace/local/hermes-routing\" }}{{ if index .Data.data \"workspace-routing-key\" }}ready{{ end }}{{ end }}"
  destination = $ready_json
  perms = "0600"
  error_on_missing_key = true
}
HCL
sudo -n install -o root -g "$operator_gid" -m 640 "$agent_config" "$config_dir/agent-$operator.hcl"
sudo -n systemctl daemon-reload
rm -f -- "$agent_ready"
sudo -n systemctl enable "ace-openbao-agent@$operator.service"
sudo -n systemctl restart "ace-openbao-agent@$operator.service"

for attempt in {1..30}; do
  if [[ -f "$agent_ready" && ! -L "$agent_ready" && -O "$agent_ready" && "$(cat -- "$agent_ready")" == ready \
    && -f "$workspace_key" && ! -L "$workspace_key" && -O "$workspace_key" \
    && "$(stat -c '%a' "$workspace_key")" == 600 \
    && "$(wc -c <"$workspace_key")" -eq 64 ]] \
    && grep -Eq '^[0-9a-f]{64}$' "$workspace_key"; then
    break
  fi
  sleep 1
done
[[ -f "$agent_ready" && ! -L "$agent_ready" && -O "$agent_ready" && "$(cat -- "$agent_ready")" == ready \
  && -f "$workspace_key" && ! -L "$workspace_key" && -O "$workspace_key" \
  && "$(stat -c '%a' "$workspace_key")" == 600 && "$(wc -c <"$workspace_key")" -eq 64 ]] \
  && grep -Eq '^[0-9a-f]{64}$' "$workspace_key" \
  || { printf '%s\n' 'OpenBao Agent did not render the Hermes workspace key within 30 seconds.' >&2; exit 1; }

write_completion_marker
finish_setup_token
printf 'OpenBao local auth and host agent are ready for target local-k3s. No password is required at service startup.\n'
