#!/usr/bin/env bash
set -euo pipefail

fail() { printf 'OpenBao host service: %s\n' "$*" >&2; exit 1; }
readonly test_mode="${ACE_OPENBAO_TEST_MODE:-0}"
[[ "$test_mode" == 0 || "$test_mode" == 1 ]] || fail 'ACE_OPENBAO_TEST_MODE must be 0 or 1'
if [[ "$test_mode" == 1 ]]; then
  [[ "$(id -u)" -ne 0 ]] || fail 'the temporary-root test adapter must not run as root'
  [[ -n "${ACE_OPENBAO_TEST_ROOT:-}" && -d "$ACE_OPENBAO_TEST_ROOT" && ! -L "$ACE_OPENBAO_TEST_ROOT" ]] \
    || fail 'ACE_OPENBAO_TEST_ROOT must be an existing temporary directory'
  test_root="$(realpath -e -- "$ACE_OPENBAO_TEST_ROOT")"
  [[ "$test_root" == /tmp/ace-openbao-host-test.* && -O "$test_root" ]] \
    || fail 'test root must be owned by this user under /tmp/ace-openbao-host-test.*'
else
  [[ "$(id -u)" -eq 0 ]] || fail 'the immutable OpenBao host manager must run as root'
  readonly test_root=''
fi

path_for() {
  if [[ "$test_mode" == 1 ]]; then printf '%s/%s\n' "$test_root" "${1#/}"; else printf '%s\n' "$1"; fi
}

systemctl_run() {
  if [[ "$test_mode" == 1 ]]; then "${ACE_OPENBAO_TEST_SYSTEMCTL:?}" "$@"; else /usr/bin/systemctl --system "$@"; fi
}

creds_run() {
  if [[ "$test_mode" == 1 ]]; then "${ACE_OPENBAO_TEST_CREDS:?}" "$@"; else /usr/bin/systemd-creds "$@"; fi
}

nix_env_run() {
  if [[ "$test_mode" == 1 ]]; then "${ACE_OPENBAO_TEST_NIX_ENV:?}" "$@"; else nix-env "$@"; fi
}

readonly service='ace-openbao.service'
readonly agent_template='ace-openbao-agent@.service'
profile_dir="$(path_for /nix/var/nix/profiles/ace-openbao)"
readonly profile_dir
readonly service_profile="$profile_dir/services"
unit_link="$(path_for "/etc/systemd/system/$service")"
readonly unit_link
agent_template_link="$(path_for "/etc/systemd/system/$agent_template")"
readonly agent_template_link
config_dir="$(path_for /etc/ace/openbao)"
readonly config_dir
readonly credential="$config_dir/seal-key.cred"
readonly manifest="$config_dir/ownership.manifest"
data_dir="$(path_for /var/lib/ace-openbao)"
readonly data_dir
lock_dir="$(path_for /run/lock)"
readonly lock_dir
readonly lock_file="$lock_dir/ace-openbao-host-manager.lock"
readonly expected_bundle="${ACE_OPENBAO_EXPECTED_BUNDLE:-${ACE_OPENBAO_TEST_BUNDLE:-}}"
readonly expected_unit="${ACE_OPENBAO_EXPECTED_UNIT:-${ACE_OPENBAO_TEST_BUNDLE:-}/ace-openbao.service}"
readonly expected_agent_unit="${ACE_OPENBAO_EXPECTED_AGENT_UNIT:-${ACE_OPENBAO_TEST_AGENT_UNIT:-${ACE_OPENBAO_TEST_BUNDLE:-}/ace-openbao-agent@.service}}"
readonly expected_workspace_template="${ACE_OPENBAO_EXPECTED_WORKSPACE_TEMPLATE:-${ACE_OPENBAO_TEST_WORKSPACE_TEMPLATE:-${ACE_OPENBAO_TEST_BUNDLE:-}/ace-openbao-workspace-key.ctmpl}}"
readonly expected_release_app_template="${ACE_OPENBAO_EXPECTED_RELEASE_APP_TEMPLATE:-${ACE_OPENBAO_TEST_RELEASE_APP_TEMPLATE:-${ACE_OPENBAO_TEST_BUNDLE:-}/ace-openbao-release-app-key.ctmpl}}"
workspace_template_link="$(path_for /etc/systemd/system/ace-openbao-workspace-key.ctmpl)"
readonly workspace_template_link
release_app_template_link="$(path_for /etc/systemd/system/ace-openbao-release-app-key.ctmpl)"
readonly release_app_template_link
umask 077

manifest_bundle=''
manifest_previous_bundle=''
manifest_active=''
manifest_operator=''

acquire_lock() {
  install -d -m 755 -- "$lock_dir"
  exec 9>"$lock_file"
  flock -x 9
}

verify_bundle() {
  [[ -n "$expected_bundle" && -d "$expected_bundle" && ! -L "$expected_bundle" ]] \
    || fail 'the Nix service bundle is unavailable'
  [[ -L "$expected_bundle/ace-openbao.service" \
    && "$(realpath -e -- "$expected_bundle/ace-openbao.service")" == "$(realpath -e -- "$expected_unit")" ]] \
    || fail 'the Nix service bundle does not contain its admitted unit'
  [[ -L "$expected_bundle/$agent_template" \
    && "$(realpath -e -- "$expected_bundle/$agent_template")" == "$(realpath -e -- "$expected_agent_unit")" ]] \
    || fail 'the Nix service bundle does not contain its admitted agent template'
  [[ -f "$expected_bundle/ace-openbao-workspace-key.ctmpl" \
    && "$(realpath -e -- "$expected_bundle/ace-openbao-workspace-key.ctmpl")" == "$(realpath -e -- "$expected_workspace_template")" ]] \
    || fail 'the Nix service bundle does not contain its admitted workspace template'
  [[ -f "$expected_bundle/ace-openbao-release-app-key.ctmpl" \
    && "$(realpath -e -- "$expected_bundle/ace-openbao-release-app-key.ctmpl")" == "$(realpath -e -- "$expected_release_app_template")" ]] \
    || fail 'the Nix service bundle does not contain its admitted release App-key template'
  [[ "$(find "$expected_bundle" -mindepth 1 -maxdepth 1 | wc -l)" == 4 ]] \
    || fail 'the Nix service bundle contains unexpected entries'
  if [[ "$test_mode" == 0 ]]; then nix-store --verify-path "$expected_bundle" >/dev/null || fail 'Nix service bundle integrity check failed'; fi
}

read_manifest() {
  [[ -f "$manifest" && ! -L "$manifest" ]] || return 1
  [[ "$(stat -c '%a' "$manifest")" == 600 ]] || fail 'OpenBao ownership manifest permissions changed'
  local key value
  while IFS='=' read -r key value; do
    case "$key" in
      schemaVersion) [[ "$value" == 1 ]] || fail 'unsupported OpenBao ownership manifest' ;;
      bundle) manifest_bundle="$value" ;;
      previousBundle) manifest_previous_bundle="$value" ;;
      operator) manifest_operator="$value" ;;
      active) [[ "$value" == true || "$value" == false ]] || fail 'invalid OpenBao active state'; manifest_active="$value" ;;
      *) fail 'unexpected OpenBao ownership manifest field' ;;
    esac
  done <"$manifest"
  [[ -n "$manifest_bundle" && -n "$manifest_active" && -n "$manifest_operator" ]] || fail 'OpenBao ownership manifest is incomplete'
  return 0
}

write_manifest() {
  local bundle="$1" active="$2" previous_bundle="$3" operator="$4" temporary
  temporary="${manifest}.tmp.$$"
  printf 'schemaVersion=1\nbundle=%s\npreviousBundle=%s\noperator=%s\nactive=%s\n' "$bundle" "$previous_bundle" "$operator" "$active" >"$temporary"
  chmod 600 "$temporary"
  mv -Tf -- "$temporary" "$manifest"
}

verify_profile_namespace() {
  if [[ ! -e "$profile_dir" && ! -L "$profile_dir" ]]; then return 0; fi
  [[ -d "$profile_dir" && ! -L "$profile_dir" ]] || fail 'OpenBao Nix profile path is not a real directory'
  shopt -s dotglob nullglob
  local item name
  for item in "$profile_dir"/*; do
    name="${item##*/}"
    case "$name" in
      services) [[ -L "$item" ]] || fail 'OpenBao profile entry is not a symlink' ;;
      services-*-link) [[ -L "$item" ]] || fail 'OpenBao profile generation is not a symlink' ;;
      services.lock) [[ -f "$item" && ! -L "$item" ]] || fail 'OpenBao profile lock is invalid' ;;
      *) fail 'unrelated resource exists in the OpenBao Nix profile directory' ;;
    esac
  done
}

verify_current_resources() {
  verify_profile_namespace
  if [[ -e "$unit_link" || -L "$unit_link" ]]; then
    local link_target
    link_target="$(realpath -e -- "$unit_link")"
    [[ -L "$unit_link" && -n "$manifest_bundle" ]] || fail 'an unowned or modified OpenBao systemd unit already exists'
    if [[ -n "$manifest_bundle" \
      && "$link_target" != "$(realpath -e -- "$manifest_bundle/ace-openbao.service")" \
      && ( -z "$manifest_previous_bundle" \
        || "$link_target" != "$(realpath -e -- "$manifest_previous_bundle/ace-openbao.service")") ]]; then
      fail 'an unowned or modified OpenBao systemd unit already exists'
    fi
  elif [[ "$manifest_active" == true ]]; then
    fail 'the installed OpenBao systemd unit link is missing'
  fi
  if [[ -e "$agent_template_link" || -L "$agent_template_link" ]]; then
    local agent_link_target
    agent_link_target="$(realpath -e -- "$agent_template_link")"
    [[ -L "$agent_template_link" && -n "$manifest_bundle" ]] || fail 'an unowned or modified OpenBao agent template already exists'
    if [[ -n "$manifest_bundle" \
      && "$agent_link_target" != "$(realpath -e -- "$manifest_bundle/$agent_template")" \
      && ( -z "$manifest_previous_bundle" \
        || "$agent_link_target" != "$(realpath -e -- "$manifest_previous_bundle/$agent_template")") ]]; then
      fail 'an unowned or modified OpenBao agent template already exists'
    fi
  elif [[ "$manifest_active" == true ]]; then
    fail 'the installed OpenBao agent template link is missing'
  fi
  local template_link template_name template_target
  for template_name in ace-openbao-workspace-key.ctmpl ace-openbao-release-app-key.ctmpl; do
    if [[ "$template_name" == ace-openbao-workspace-key.ctmpl ]]; then template_link="$workspace_template_link"; else template_link="$release_app_template_link"; fi
    if [[ -e "$template_link" || -L "$template_link" ]]; then
      template_target="$(realpath -e -- "$template_link")"
      [[ -L "$template_link" && -n "$manifest_bundle" ]] || fail "an unowned or modified OpenBao template already exists: $template_name"
      if [[ "$template_target" != "$(realpath -e -- "$manifest_bundle/$template_name")" \
        && ( -z "$manifest_previous_bundle" || "$template_target" != "$(realpath -e -- "$manifest_previous_bundle/$template_name")" ) ]]; then
        fail "an unowned or modified OpenBao template already exists: $template_name"
      fi
    elif [[ "$manifest_active" == true ]]; then
      fail "the installed OpenBao template is missing: $template_name"
    fi
  done
  if [[ -e "$service_profile" || -L "$service_profile" ]]; then
    local profile_target
    profile_target="$(realpath -e -- "$service_profile")"
    [[ -L "$service_profile" && -n "$manifest_bundle" ]] || fail 'the OpenBao Nix profile is unowned or has changed'
    if [[ -n "$manifest_bundle" \
      && "$profile_target" != "$(realpath -e -- "$manifest_bundle")" \
      && ( -z "$manifest_previous_bundle" \
        || "$profile_target" != "$(realpath -e -- "$manifest_previous_bundle")") ]]; then
      fail 'the OpenBao Nix profile is unowned or has changed'
    fi
  elif [[ "$manifest_active" == true ]]; then
    fail 'the installed OpenBao Nix profile is missing'
  fi
}

create_seal_credential() {
  if [[ -e "$credential" || -L "$credential" ]]; then
    [[ -n "$manifest_bundle" && -f "$credential" && ! -L "$credential" \
      && "$(stat -c '%a' "$credential")" == 600 ]] \
      || fail 'an unowned or modified OpenBao seal credential already exists'
    creds_run decrypt --name=seal-key "$credential" /dev/null >/dev/null \
      || fail 'the existing OpenBao seal credential cannot be decrypted by this host'
    return
  fi

  if [[ -n "$manifest_bundle" ]]; then
    [[ "$manifest_active" == false ]] || fail 'the owned OpenBao seal credential is missing; refusing to replace it'
    if [[ -d "$data_dir" ]] && find "$data_dir" -mindepth 1 -print -quit | grep -q .; then
      fail 'OpenBao data exists but its seal credential is missing; preserving both for recovery'
    fi
  fi
  install -d -m 755 -- "$config_dir"
  local credential_temporary
  credential_temporary="$(mktemp "$config_dir/.seal-key.XXXXXX")"
  chmod 600 "$credential_temporary"
  if ! head -c 32 /dev/urandom | creds_run encrypt --with-key=host --name=seal-key - "$credential_temporary"; then
    rm -f -- "$credential_temporary"
    fail 'systemd could not encrypt the OpenBao static seal key with the host key'
  fi
  if ! creds_run decrypt --name=seal-key "$credential_temporary" /dev/null >/dev/null; then
    rm -f -- "$credential_temporary"
    fail 'systemd could not verify the newly encrypted OpenBao seal credential'
  fi
  mv -Tf -- "$credential_temporary" "$credential"
  chmod 600 "$credential"
}

# The system manager's %h is not the User= account's home. Keep the
# immutable service template and derive a narrow instance-specific exception
# from the same NSS account record as bootstrap-openbao-local.sh.
agent_home_binding() {
  local operator="$1" record home
  [[ "$operator" =~ ^[a-z_][a-z0-9_-]*$ ]] || fail 'invalid OpenBao agent operator'
  if [[ "$test_mode" == 1 ]]; then
    home="${ACE_OPENBAO_TEST_OPERATOR_HOME:?}"
  else
    record="$(/usr/bin/getent passwd "$operator")" || fail 'OpenBao operator account is unavailable'
    home="$(cut -d: -f6 <<<"$record")"
  fi
  # Only paths that are safe literal systemd assignments are accepted.
  [[ "$home" =~ ^/([A-Za-z0-9._-]+/)*[A-Za-z0-9._-]+$ && -d "$home" \
    && "$(realpath -e -- "$home")" == "$home" ]] || fail 'OpenBao operator home must be an existing canonical absolute path'
  agent_home_dir="$(path_for "/etc/systemd/system/ace-openbao-agent@$operator.service.d")"
  agent_home_file="$agent_home_dir/90-ace-home.conf"
  agent_home_contents="$(printf '[Service]\nEnvironment=HOME=%s\nReadWritePaths=-%s/.config/ace\n' "$home" "$home")"
  if [[ -e "$agent_home_dir" || -L "$agent_home_dir" ]]; then
    [[ -d "$agent_home_dir" && ! -L "$agent_home_dir" && -O "$agent_home_dir" ]] \
      || fail 'unsafe OpenBao agent drop-in directory'
  fi
  if [[ -e "$agent_home_file" || -L "$agent_home_file" ]]; then
    [[ -n "$manifest_bundle" && -f "$agent_home_file" && ! -L "$agent_home_file" && -O "$agent_home_file" \
      && "$(stat -c '%a' "$agent_home_file")" == 644 && "$(cat -- "$agent_home_file")" == "$agent_home_contents" ]] \
      || fail 'unowned or changed OpenBao agent home drop-in; preserving it for operator review'
  fi
}

install_agent_home_binding() {
  if [[ -f "$agent_home_file" ]]; then return; fi
  local temporary
  install -d -m 755 -- "$agent_home_dir"
  temporary="$(mktemp "$agent_home_dir/.ace-home.XXXXXX")"
  printf '%s\n' "$agent_home_contents" >"$temporary"
  chmod 644 "$temporary"
  mv -Tf -- "$temporary" "$agent_home_file"
}

activate_unit() {
  local temporary agent_temporary workspace_temporary release_app_temporary
  temporary="${unit_link}.ace-tmp.$$"
  agent_temporary="${agent_template_link}.ace-tmp.$$"
  workspace_temporary="${workspace_template_link}.ace-tmp.$$"
  release_app_temporary="${release_app_template_link}.ace-tmp.$$"
  install -d -m 755 -- "$(dirname -- "$unit_link")"
  ln -s -- "$expected_bundle/ace-openbao.service" "$temporary"
  mv -Tf -- "$temporary" "$unit_link"
  ln -s -- "$expected_bundle/$agent_template" "$agent_temporary"
  mv -Tf -- "$agent_temporary" "$agent_template_link"
  ln -s -- "$expected_bundle/ace-openbao-workspace-key.ctmpl" "$workspace_temporary"
  mv -Tf -- "$workspace_temporary" "$workspace_template_link"
  ln -s -- "$expected_bundle/ace-openbao-release-app-key.ctmpl" "$release_app_temporary"
  mv -Tf -- "$release_app_temporary" "$release_app_template_link"
  systemctl_run daemon-reload
  if systemctl_run is-active --quiet "$service"; then systemctl_run restart "$service"; else systemctl_run enable --now "$service"; fi
  systemctl_run is-active --quiet "$service" || fail 'OpenBao did not become active; its Nix generation and data were preserved for retry'
  systemctl_run is-enabled --quiet "$service" || fail 'OpenBao service was not enabled for host startup'
  if systemctl_run is-enabled --quiet "ace-openbao-agent@$manifest_operator.service" \
    || systemctl_run is-active --quiet "ace-openbao-agent@$manifest_operator.service"; then
    systemctl_run restart "ace-openbao-agent@$manifest_operator.service" || fail 'OpenBao agent could not restart with the current home binding'
  fi
}

install_openbao() {
  verify_bundle
  if [[ "$test_mode" != 1 ]]; then
    [[ -d /run/systemd/system ]] || fail 'systemd is not running'
  fi
  local systemd_version systemd_major
  systemd_version="$(systemctl_run show --property=Version --value)"
  if [[ "$systemd_version" =~ ^([1-9][0-9]{0,8})([.+~_-][A-Za-z0-9.+~_-]+)?$ ]]; then
    systemd_major="${BASH_REMATCH[1]}"
  else
    fail 'could not parse the systemd version required for encrypted service credentials'
  fi
  [[ "$systemd_major" -ge 250 ]] || fail 'systemd 250 or newer is required for encrypted service credentials'
  acquire_lock
  install -d -m 755 -- "$config_dir"
  verify_profile_namespace
  local old_bundle='' operator="${ACE_OPENBAO_TEST_OPERATOR:-${SUDO_USER:-}}"
  [[ "$operator" =~ ^[a-z_][a-z0-9_-]*$ ]] || fail 'the invoking operator account is unavailable or invalid'
  if read_manifest; then
    verify_current_resources
    [[ "$manifest_operator" == "$operator" ]] || fail 'OpenBao host service belongs to a different operator account'
    agent_home_binding "$operator"
    if [[ "$manifest_active" == true ]]; then old_bundle="$manifest_bundle"; else old_bundle="$manifest_previous_bundle"; fi
  else
    manifest_bundle=''
    manifest_previous_bundle=''
    manifest_active=''
    manifest_operator="$operator"
    agent_home_binding "$operator"
    if [[ -e "$unit_link" || -L "$unit_link" || -e "$agent_template_link" || -L "$agent_template_link" \
      || -e "$workspace_template_link" || -L "$workspace_template_link" || -e "$release_app_template_link" || -L "$release_app_template_link" \
      || -e "$service_profile" || -L "$service_profile" ]]; then
      fail 'an OpenBao unit or profile exists without an ownership manifest; preserving it'
    fi
    if [[ -e "$credential" || -L "$credential" ]]; then fail 'an OpenBao seal credential exists without an ownership manifest'; fi
    if [[ -d "$data_dir" ]] && find "$data_dir" -mindepth 1 -print -quit | grep -q .; then
      fail 'OpenBao data exists without an ownership manifest; preserving it for operator review'
    fi
    write_manifest "$expected_bundle" false '' "$operator"
    manifest_bundle="$expected_bundle"
    manifest_active=false
  fi
  create_seal_credential
  write_manifest "$expected_bundle" false "$old_bundle" "$operator"
  manifest_bundle="$expected_bundle"
  manifest_previous_bundle="$old_bundle"
  manifest_active=false
  install -d -m 700 -- "$profile_dir"
  verify_profile_namespace
  nix_env_run --profile "$service_profile" --set "$expected_bundle"
  verify_profile_namespace
  [[ "$(realpath -e -- "$service_profile")" == "$(realpath -e -- "$expected_bundle")" ]] \
    || fail 'Nix did not activate the expected OpenBao service profile'
  install_agent_home_binding
  activate_unit
  write_manifest "$expected_bundle" true '' "$operator"
  manifest_bundle="$expected_bundle"
  manifest_previous_bundle=''
  manifest_active=true
  printf 'OpenBao host service is active from %s. The static seal credential and data remain outside the Nix store.\n' "$expected_bundle"
}

remove_owned_profile() {
  [[ -e "$profile_dir" && ! -L "$profile_dir" ]] || return 0
  verify_profile_namespace
  if [[ -L "$service_profile" ]]; then nix_env_run --profile "$service_profile" --delete-generations old; fi
  shopt -s dotglob nullglob
  local item
  for item in "$profile_dir"/*; do rm -f -- "$item"; done
  rmdir -- "$profile_dir"
}

uninstall_openbao() {
  acquire_lock
  manifest_bundle=''
  manifest_active=''
  manifest_operator=''
  read_manifest || fail 'OpenBao ownership manifest is missing; preserving host files'
  verify_current_resources
  agent_home_binding "$manifest_operator"
  if [[ -e "$unit_link" || -L "$unit_link" ]]; then
    if systemctl_run is-enabled --quiet "ace-openbao-agent@${manifest_operator}.service"; then
      systemctl_run disable --now "ace-openbao-agent@${manifest_operator}.service" \
        || fail 'OpenBao host agent could not be stopped; preserving managed units and secrets'
    elif systemctl_run is-active --quiet "ace-openbao-agent@${manifest_operator}.service"; then
      systemctl_run stop "ace-openbao-agent@${manifest_operator}.service" \
        || fail 'OpenBao host agent could not be stopped; preserving managed units and secrets'
    fi
    systemctl_run disable --now "$service" || fail 'OpenBao could not be stopped; preserving unit, profile, credentials, and data'
    rm -- "$unit_link"
    rm -- "$agent_template_link"
    rm -- "$workspace_template_link" "$release_app_template_link"
    if [[ -f "$agent_home_file" ]]; then
      rm -- "$agent_home_file"
      rmdir -- "$agent_home_dir" 2>/dev/null || true
    fi
    systemctl_run daemon-reload
  fi
  if [[ -e "$profile_dir" || -L "$profile_dir" ]]; then
    remove_owned_profile
  fi
  write_manifest "$manifest_bundle" false '' "$manifest_operator"
  printf '%s\n' 'OpenBao service removed; encrypted seal credential and persistent data were preserved.'
}

action="${1:-}"
case "$action" in
  install) install_openbao ;;
  uninstall) uninstall_openbao ;;
  *) fail 'usage: ace-openbao-host-manager install|uninstall' ;;
esac
