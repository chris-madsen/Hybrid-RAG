#!/usr/bin/env bash
set -euo pipefail

fail() {
  printf 'local environment: %s\n' "$*" >&2
  exit 1
}

readonly test_mode="${ACE_LOCAL_TEST_MODE:-0}"
[[ "$test_mode" == '0' || "$test_mode" == '1' ]] || fail 'ACE_LOCAL_TEST_MODE must be 0 or 1'
if [[ "$test_mode" == '1' ]]; then
  [[ "$(id -u)" -ne 0 ]] || fail 'the temporary-root test adapter must never run as root'
  [[ -n "${ACE_LOCAL_TEST_ROOT:-}" && -d "$ACE_LOCAL_TEST_ROOT" && ! -L "$ACE_LOCAL_TEST_ROOT" ]] \
    || fail 'ACE_LOCAL_TEST_ROOT must be an existing, non-symlink temporary directory'
  test_root="$(realpath -e -- "$ACE_LOCAL_TEST_ROOT")"
  [[ "$test_root" == /tmp/ace-local-environment-test.* && -O "$test_root" ]] \
    || fail 'test root must be owned by the current user under /tmp/ace-local-environment-test.*'
  readonly test_root
else
  [[ "$(id -u)" -eq 0 ]] || fail 'the immutable environment manager must run as root'
  readonly test_root=''
fi

path_for() {
  local absolute_path="$1"
  if [[ "$test_mode" == '1' ]]; then
    printf '%s/%s\n' "$test_root" "${absolute_path#/}"
  else
    printf '%s\n' "$absolute_path"
  fi
}


run_test_systemctl() { "$test_root/bin/systemctl" "$@"; }
run_host_systemctl() { /usr/bin/systemctl "$@"; }
run_test_kubectl() { "$test_root/bin/kubectl" "$@"; }
run_host_kubectl() { timeout --kill-after=2s 7s kubectl --request-timeout=5s "$@"; }
run_test_podman() { "$test_root/bin/podman" "$@"; }
run_host_podman() {
  local endpoint="$1"
  shift
  timeout --kill-after=2s 7s runuser -u "$podman_uid" -- env \
    HOME="$podman_home" \
    ACE_LOCAL_PODMAN_ENDPOINT="$endpoint" \
    CONTAINER_HOST="$endpoint" \
    DOCKER_HOST="$endpoint" \
    DOCKER_CONTEXT='' \
    "$ACE_LOCAL_EXPECTED_PODMAN_CLI" "$@"
}
run_test_usermod() { "$test_root/bin/usermod" "$@"; }
run_host_usermod() { "$ACE_LOCAL_USERMOD" "$@"; }

declare -Ar SYSTEMCTL_RUNNERS=([0]=run_host_systemctl [1]=run_test_systemctl)
declare -Ar KUBECTL_RUNNERS=([0]=run_host_kubectl [1]=run_test_kubectl)
declare -Ar PODMAN_RUNNERS=([0]=run_host_podman [1]=run_test_podman)
declare -Ar USERMOD_RUNNERS=([0]=run_host_usermod [1]=run_test_usermod)

systemctl_run() { "${SYSTEMCTL_RUNNERS[$test_mode]}" "$@"; }
kubectl_run() { "${KUBECTL_RUNNERS[$test_mode]}" "$@"; }
podman_run() { "${PODMAN_RUNNERS[$test_mode]}" "$@"; }
usermod_run() { "${USERMOD_RUNNERS[$test_mode]}" "$@"; }

readonly k3s_service='ace-local-k3s.service'
podman_service=''
k3s_unit_link="$(path_for /etc/systemd/system/ace-local-k3s.service)"
podman_unit_link="$(path_for /etc/systemd/system/ace-local-podman@.service)"
legacy_docker_unit_link="$(path_for /etc/systemd/system/ace-local-docker.service)"
legacy_docker_service='ace-local-docker.service'
k3s_data="$(path_for /var/lib/rancher/k3s)"
podman_data="$(path_for /var/lib/ace-local/podman)"
legacy_docker_data="$(path_for /var/lib/ace-local/docker)"
uidmap_dir="$(path_for /usr/local/libexec/ace-local)"
metadata_dir="$(path_for /var/lib/ace-local-environment)"
readonly ownership_record="$metadata_dir/ownership.manifest"
readonly uninstall_record="$metadata_dir/uninstall.transaction"
readonly install_record="$metadata_dir/install.transaction"
readonly install_transaction_dir="$metadata_dir/install.transaction.d"
readonly data_record="$metadata_dir/data-ownership.manifest"
readonly internal_kubeconfig="$k3s_data/ace-local.yaml"
profile_dir="$(path_for /nix/var/nix/profiles/ace-local)"
readonly service_profile="$profile_dir/services"
legacy_gcroot_dir="$(path_for /nix/var/nix/gcroots/ace-local)"
readonly legacy_gcroot_dir
lifecycle_lock_dir="$(path_for /run/lock)"
readonly lifecycle_lock_file="$lifecycle_lock_dir/ace-local-environment.lock"
readonly k3s_unit_link podman_unit_link legacy_docker_unit_link legacy_docker_service k3s_data podman_data legacy_docker_data uidmap_dir metadata_dir
readonly profile_dir lifecycle_lock_dir
umask 077

manifest_uid=''
manifest_gid=''
manifest_schema=''
podman_uid=''
podman_home=''
declare -A manifest=()
declare -A uninstall_journal=()
declare -A install_journal=()

rollback_install() {
  local status=$?
  trap - EXIT
  if [[ "$status" -ne 0 && ( -e "$install_record" || -L "$install_record" ) ]]; then
    recover_interrupted_install
    printf '%s\n' 'installation failed; managed service changes were rolled back and persistent data was retained' >&2
  fi
  if [[ ! -e "$install_record" && ! -L "$install_record" && -d "$install_transaction_dir" && ! -L "$install_transaction_dir" ]]; then
    require_owned_directory "$install_transaction_dir" "$(id -u)"
    rm -rf -- "$install_transaction_dir"
  fi
  exit "$status"
}

acquire_lifecycle_lock() {
  if [[ -e "$metadata_dir" || -L "$metadata_dir" ]]; then
    require_private_owned_directory "$metadata_dir" "$(id -u)"
  fi
  if [[ -e "$profile_dir" || -L "$profile_dir" ]]; then
    require_private_owned_directory "$profile_dir" "$(id -u)"
  fi
  if [[ -L "$legacy_gcroot_dir" ]] || directory_has_entries "$legacy_gcroot_dir"; then
    fail 'legacy direct Nix roots remain; uninstall the previous preview with its reviewed manager before adopting a native profile'
  fi
  mkdir -p -- "$lifecycle_lock_dir"
  require_owned_directory "$lifecycle_lock_dir" "$(id -u)"
  if [[ -e "$lifecycle_lock_file" || -L "$lifecycle_lock_file" ]]; then
    require_owned_file "$lifecycle_lock_file" "$(id -u)" 600
  fi
  umask 077
  exec {lifecycle_lock_fd}>"$lifecycle_lock_file"
  chmod 600 "$lifecycle_lock_file"
  require_owned_file "$lifecycle_lock_file" "$(id -u)" 600
  if [[ "$test_mode" == '1' && -n "${ACE_LOCAL_TEST_LOCK_WAIT_FILE:-}" ]]; then
    case "$ACE_LOCAL_TEST_LOCK_WAIT_FILE" in
      "$test_root"/state/*) mkdir -p -- "$(dirname -- "$ACE_LOCAL_TEST_LOCK_WAIT_FILE")"; : >"$ACE_LOCAL_TEST_LOCK_WAIT_FILE" ;;
      *) fail 'test lock marker must stay under the temporary state directory' ;;
    esac
  fi
  flock -x "$lifecycle_lock_fd"
}

mode_owner() {
  stat -c '%u:%a' -- "$1"
}

require_owned_file() {
  local path="$1" expected_uid="$2" expected_mode="$3" actual
  [[ -f "$path" && ! -L "$path" ]] || fail "expected a regular owned file at $path"
  actual="$(mode_owner "$path")"
  [[ "$actual" == "$expected_uid:$expected_mode" ]] || fail "unsafe owner or mode at $path"
}

require_owned_directory() {
  local path="$1" expected_uid="$2" actual
  [[ -d "$path" && ! -L "$path" ]] || fail "expected a non-symlink directory at $path"
  actual="$(stat -c '%u' -- "$path")"
  [[ "$actual" == "$expected_uid" ]] || fail "unsafe directory owner at $path"
}

require_private_owned_directory() {
  local path="$1" expected_uid="$2" actual_mode
  require_owned_directory "$path" "$expected_uid"
  actual_mode="$(stat -c '%a' -- "$path")"
  [[ "$actual_mode" == '700' ]] || fail "unsafe directory mode at $path"
}

verify_checksummed_file() {
  local path="$1" expected actual
  expected="$(tail -n 1 -- "$path" | sed -n 's/^checksum=\([a-f0-9]\{64\}\)$/\1/p')"
  [[ -n "$expected" ]] || fail "missing or malformed checksum in $path"
  actual="$(sed '$d' -- "$path" | sha256sum | awk '{print $1}')"
  [[ "$actual" == "$expected" ]] || fail "checksum mismatch in $path"
}

read_checksummed_file() {
  local path="$1" output_name="$2" key value
  local -n output="$output_name"
  output=()
  verify_checksummed_file "$path"
  while IFS='=' read -r key value; do
    [[ "$key" =~ ^[a-zA-Z][a-zA-Z0-9]*$ ]] || fail "malformed key in $path"
    [[ -z "${output[$key]+present}" ]] || fail "duplicate key $key in $path"
    output["$key"]="$value"
  done < <(sed '$d' -- "$path")
}

write_checksummed_file() {
  local path="$1" body="$2" mode="$3" uid="$4" gid="$5"
  local directory temporary checksum
  directory="$(dirname -- "$path")"
  mkdir -p -- "$directory"
  require_owned_directory "$directory" "$(id -u)"
  temporary="$(mktemp "$directory/.ace-local.XXXXXX")"
  printf '%s\n' "$body" >"$temporary"
  checksum="$(printf '%s\n' "$body" | sha256sum | awk '{print $1}')"
  printf 'checksum=%s\n' "$checksum" >>"$temporary"
  chmod "$mode" "$temporary"
  if [[ "$test_mode" != '1' ]]; then
    chown "$uid:$gid" "$temporary"
  fi
  mv -Tf -- "$temporary" "$path"
}

file_sha256() {
  sha256sum -- "$1" | awk '{print $1}'
}

directory_has_entries() {
  [[ -d "$1" ]] && [[ -n "$(find "$1" -mindepth 1 -maxdepth 1 -print -quit)" ]]
}

require_real_directory_or_absent() {
  local path="$1"
  if [[ -e "$path" || -L "$path" ]]; then
    [[ -d "$path" && ! -L "$path" ]] || fail "data root is not a real directory: $path"
  fi
}

store_path_for_unit() {
  local unit_path="$1" canonical prefix
  canonical="$(realpath -e -- "$unit_path")"
  [[ "$canonical" == "$unit_path" && -f "$canonical" && ! -L "$canonical" ]] \
    || fail "unit output must be a canonical regular file: $unit_path"
  if [[ "$test_mode" == '1' ]]; then
    prefix="$test_root/nix/store/"
  else
    prefix='/nix/store/'
  fi
  [[ "$canonical" == "$prefix"* ]] || fail "unit output is outside the Nix store: $canonical"
  printf '%s\n' "$canonical"
}

# Nix owns the generated unit, its closure integrity, and package version
# metadata. Do not parse systemd's unit language or execute previously recorded
# binaries as root merely to discover their versions.
nix_store_run() {
  if [[ "$test_mode" == '1' ]]; then
    "$test_root/bin/nix-store" "$@"
  else
    command nix-store "$@"
  fi
}

verify_store_unit() {
  local kind="$1" path="$2"
  [[ "$kind" == k3s || "$kind" == podman || "$kind" == docker ]] || fail "unknown unit kind: $kind"
  case "$kind" in
    k3s) [[ "$path" == *-ace-local-k3s.service ]] || fail 'unexpected k3s unit output name' ;;
    podman) [[ "$path" == *-ace-local-podman-template.service ]] || fail 'unexpected Podman template unit output name' ;;
    docker) [[ "$path" == *-ace-local-docker.service ]] || fail 'unexpected legacy Docker unit output name' ;;
  esac
  store_path_for_unit "$path" >/dev/null
  nix_store_run --verify-path "$path" >/dev/null || fail "Nix store integrity check failed for $kind unit"
}

# Fresh input must match the current immutable manager's declarations. A
# previously installed generation is authenticated separately by its root-owned
# manifest, registered Nix object and owned roots; it need not equal today's pin.
admit_new_unit() {
  local kind="$1" path="$2" expected_path expected_sha version
  case "$kind" in
    k3s)
      expected_path="${ACE_LOCAL_EXPECTED_K3S_UNIT:-}"
      expected_sha="${ACE_LOCAL_EXPECTED_K3S_UNIT_SHA256:-}"
      version="${ACE_LOCAL_EXPECTED_K3S_VERSION:-}"
      if [[ "$test_mode" == '1' ]]; then expected_path="${ACE_LOCAL_TEST_K3S_UNIT:-}"; fi
      ;;
    podman)
      expected_path="${ACE_LOCAL_EXPECTED_PODMAN_UNIT:-}"
      expected_sha="${ACE_LOCAL_EXPECTED_PODMAN_UNIT_SHA256:-}"
      version="${ACE_LOCAL_EXPECTED_PODMAN_VERSION:-}"
      if [[ "$test_mode" == '1' ]]; then expected_path="${ACE_LOCAL_TEST_PODMAN_UNIT:-}"; fi
      ;;
    *) fail "unknown unit kind: $kind" ;;
  esac
  [[ -n "$expected_path" && "$path" == "$expected_path" ]] \
    || fail "$kind unit is not the exact pinned Nix flake output"
  verify_store_unit "$kind" "$path"
  if [[ "$test_mode" == '1' ]]; then
    expected_sha="$(cat -- "$path.sha256")"
    version="$(cat -- "$path.version")"
  fi
  [[ "$(file_sha256 "$path")" == "$expected_sha" ]] || fail "$kind unit is not the exact pinned Nix flake output"
  if [[ "$kind" == k3s ]]; then
    [[ "$version" =~ ^v[0-9]+\.[0-9]+\.[0-9]+\+k3s[0-9]+$ ]] || fail 'unrecognized pinned k3s package version'
  else
    [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail 'unrecognized pinned Podman package version'
  fi
  printf '%s\n' "$version"
}
# Nix owns generation creation, rooting and switching. The dedicated profile
# directory is root-owned; no default/user/System Manager profiles are touched.
nix_env_run() {
  if [[ "$test_mode" == '1' ]]; then
    "$test_root/bin/nix-env" "$@"
  else
    command nix-env "$@"
  fi
}

verify_service_bundle() {
  local bundle="$1" k3s_unit="$2" podman_unit="$3" prefix='/nix/store/'
  if [[ "$test_mode" == '1' ]]; then prefix="$test_root/nix/store/"; fi
  [[ "$bundle" == "$prefix"*-ace-local-services && -d "$bundle" && ! -L "$bundle" \
    && "$(realpath -e -- "$bundle")" == "$bundle" ]] || fail 'invalid Nix service bundle'
  nix_store_run --verify-path "$bundle" >/dev/null || fail 'Nix service bundle failed integrity verification'
  [[ -L "$bundle/ace-local-k3s.service" && -L "$bundle/ace-local-podman@.service" \
    && "$(realpath -e -- "$bundle/ace-local-k3s.service")" == "$k3s_unit" \
    && "$(realpath -e -- "$bundle/ace-local-podman@.service")" == "$podman_unit" ]] \
    || fail 'Nix service bundle differs from its admitted units'
}

verify_legacy_docker_service_bundle() {
  local bundle="$1" k3s_unit="$2" docker_unit="$3" prefix='/nix/store/'
  if [[ "$test_mode" == '1' ]]; then prefix="$test_root/nix/store/"; fi
  [[ "$bundle" == "$prefix"*-ace-local-services && -d "$bundle" && ! -L "$bundle" \
    && "$(realpath -e -- "$bundle")" == "$bundle" ]] || fail 'invalid legacy Nix service bundle'
  nix_store_run --verify-path "$bundle" >/dev/null || fail 'legacy Nix service bundle failed integrity verification'
  [[ -L "$bundle/ace-local-k3s.service" && -L "$bundle/ace-local-docker.service" \
    && "$(realpath -e -- "$bundle/ace-local-k3s.service")" == "$k3s_unit" \
    && "$(realpath -e -- "$bundle/ace-local-docker.service")" == "$docker_unit" ]] \
    || fail 'legacy Nix service bundle differs from its recorded units'
}

current_profile_generation() {
  local link
  [[ -L "$service_profile" ]] || fail 'native service profile is missing'
  link="$(readlink -- "$service_profile")"
  [[ "$link" =~ ^services-([1-9][0-9]*)-link$ && -L "$profile_dir/$link" ]] \
    || fail 'invalid native service profile generation'
  printf '%s\n' "${BASH_REMATCH[1]}"
}

validate_profile_generation() {
  local generation="$1" bundle="$2"
  require_private_owned_directory "$profile_dir" "$(id -u)"
  [[ "$generation" =~ ^[1-9][0-9]*$ && -L "$profile_dir/services-$generation-link" \
    && "$(realpath -e -- "$profile_dir/services-$generation-link")" == "$bundle" ]] \
    || fail 'native service profile generation is missing or changed'
}

validate_active_profile() {
  local bundle="$1" generation="$2"
  validate_profile_namespace || fail 'invalid native profile namespace'
  validate_profile_generation "$generation" "$bundle"
  [[ "$(current_profile_generation)" == "$generation" && "$(realpath -e -- "$service_profile")" == "$bundle" ]] \
    || fail 'active native service profile differs from ownership manifest'
}

activate_profile_bundle() {
  local bundle="$1"
  if [[ ! -d "$profile_dir" ]]; then install -d -m 700 -- "$profile_dir"; fi
  validate_profile_namespace || fail 'invalid native profile namespace'
  # Avoid generating a new generation for an idempotent install, including
  # when the active generation is older than a failed retained generation.
  if [[ ! -L "$service_profile" || "$(realpath -e -- "$service_profile")" != "$bundle" ]]; then
    nix_env_run --profile "$service_profile" --set "$bundle" >&2
  fi
  local generation
  generation="$(current_profile_generation)"
  validate_active_profile "$bundle" "$generation"
  printf '%s\n' "$generation"
}

validate_profile_namespace() (
  require_private_owned_directory "$profile_dir" "$(id -u)"
  shopt -s dotglob nullglob
  local entry name
  for entry in "$profile_dir"/*; do
    name="${entry##*/}"
    case "$name" in
      services)
        [[ -L "$entry" && "$(readlink -- "$entry")" =~ ^services-[1-9][0-9]*-link$ ]] \
          || fail 'unexpected native profile link'
        ;;
      services-*-link)
        [[ "$name" =~ ^services-[1-9][0-9]*-link$ && -L "$entry" ]] \
          || fail 'unexpected native generation entry'
        ;;
      services.lock)
        # Native Nix PathLocks may leave this file after interruption.
        [[ -f "$entry" && ! -L "$entry" && -O "$entry" ]] || fail 'unexpected native profile lock'
        ;;
      *) fail 'unrelated resource in ACE native profile directory' ;;
    esac
  done
)

remove_owned_profile() (
  # Only called under the ACE lifecycle lock after journal/manifest admission
  # and after stopping services/removing their links.
  if [[ ! -e "$profile_dir" && ! -L "$profile_dir" ]]; then return 0; fi
  validate_profile_namespace || exit 1
  # Nix cannot delete its active generation through --delete-generations.
  # Remove old generations natively, then unlink the remaining owned links.
  if [[ -L "$service_profile" && -e "$service_profile" ]]; then
    current_profile_generation >/dev/null
    nix_env_run --profile "$service_profile" --delete-generations old
  fi
  validate_profile_namespace || exit 1
  shopt -s dotglob nullglob
  local entry
  for entry in "$profile_dir"/*; do rm -f -- "$entry"; done
  rmdir -- "$profile_dir"
)

check_unit_link() {
  local link_path="$1" expected_unit="$2"
  [[ -L "$link_path" ]] || fail "managed systemd link is missing or is not a symlink: $link_path"
  [[ "$(realpath -e -- "$link_path")" == "$expected_unit" ]] || fail "managed systemd link target changed: $link_path"
}

ensure_unit_path_free_or_owned() {
  local link_path="$1" previous_unit="$2"
  if [[ -e "$link_path" || -L "$link_path" ]]; then
    [[ -n "$previous_unit" ]] || fail "unrelated file or symlink already occupies $link_path"
    check_unit_link "$link_path" "$previous_unit"
  fi
}

replace_unit_link() {
  local link_path="$1" new_unit="$2" previous_unit="$3" temporary
  if [[ -e "$link_path" || -L "$link_path" ]]; then
    check_unit_link "$link_path" "$previous_unit"
    temporary="$(mktemp "$(dirname -- "$link_path")/.ace-local-link.XXXXXX")"
    rm -f -- "$temporary"
    ln -s -- "$new_unit" "$temporary"
    mv -Tf -- "$temporary" "$link_path"
  else
    ln -s -- "$new_unit" "$link_path"
  fi
}

validate_home() {
  local uid="$1" gid="$2" home="$3" expected_home actual_owner
  [[ "$uid" =~ ^[0-9]+$ && "$gid" =~ ^[0-9]+$ && "$home" == /* && "$home" != *$'\n'* ]] \
    || fail 'invalid operator identity or home path'
  [[ -d "$home" && ! -L "$home" ]] || fail "operator home is missing or is a symlink: $home"
  actual_owner="$(stat -c '%u:%g' -- "$home")"
  [[ "$actual_owner" == "$uid:$gid" ]] || fail 'operator home owner does not match the requested uid/gid'
  if [[ "$test_mode" != '1' ]]; then
    expected_home="$(getent passwd "$uid" | awk -F: 'NR == 1 { print $6 }')"
    [[ "$expected_home" == "$home" ]] || fail 'operator home does not match the system account database'
  fi
}

validate_user_config_path() {
  local uid="$1" gid="$2" home="$3" config_dir ace_dir
  config_dir="$home/.config"
  ace_dir="$config_dir/ace"
  validate_home "$uid" "$gid" "$home"
  if [[ -e "$config_dir" || -L "$config_dir" ]]; then
    [[ -d "$config_dir" && ! -L "$config_dir" ]] || fail 'operator .config path must be a real directory'
    [[ "$(stat -c '%u:%g' -- "$config_dir")" == "$uid:$gid" ]] || fail 'operator .config directory has an unrelated owner'
  fi
  if [[ -e "$ace_dir" || -L "$ace_dir" ]]; then
    [[ -d "$ace_dir" && ! -L "$ace_dir" ]] || fail 'operator ACE config path must be a real directory'
    [[ "$(stat -c '%u:%g' -- "$ace_dir")" == "$uid:$gid" ]] || fail 'operator ACE config directory has an unrelated owner'
  fi
  if [[ ! -d "$ace_dir" ]]; then
    install -d -m 700 -o "$uid" -g "$gid" -- "$ace_dir"
  fi
}

subid_range_is_sufficient() {
  local file="$1" username="$2"
  [[ -f "$file" ]] || return 1
  awk -F: -v username="$username" '
    $1 == username && $2 ~ /^[0-9]+$/ && $3 ~ /^[0-9]+$/ { total += $3 }
    END { exit !(total >= 65536) }
  ' "$file"
}

subid_range_is_available() {
  local file="$1" username="$2"
  [[ -f "$file" ]] || return 0
  awk -F: -v username="$username" '
    $1 != username && $2 ~ /^[0-9]+$/ && $3 ~ /^[0-9]+$/ {
      first = $2
      last = first + $3 - 1
      if (first <= 165535 && last >= 100000) exit 1
    }
    END { if (NR == 0) exit 0 }
  ' "$file"
}

ensure_rootless_user_namespace() {
  local uid="$1" username subuid_file subgid_file
  username="$(getent passwd "$uid" | awk -F: 'NR == 1 { print $1 }')"
  [[ "$username" =~ ^[a-z_][a-z0-9_.-]*[$]?$ ]] || fail 'operator account name is not safe for subordinate-ID configuration'
  if [[ "$test_mode" == '1' ]]; then
    subuid_file="$(path_for /etc/subuid)"
    subgid_file="$(path_for /etc/subgid)"
  else
    subuid_file='/etc/subuid'
    subgid_file='/etc/subgid'
  fi

  if subid_range_is_sufficient "$subuid_file" "$username" \
    && subid_range_is_sufficient "$subgid_file" "$username"; then
    return 0
  fi
  if [[ -n "$(awk -F: -v username="$username" '$1 == username { print; exit }' "$subuid_file" 2>/dev/null || true)" \
    || -n "$(awk -F: -v username="$username" '$1 == username { print; exit }' "$subgid_file" 2>/dev/null || true)" ]]; then
    fail 'existing subordinate-ID ranges are too small; refusing to change ranges for existing rootless container data'
  fi
  subid_range_is_available "$subuid_file" "$username" \
    || fail 'the default subordinate UID range 100000-165535 is already allocated; provision a free range before installing ACE'
  subid_range_is_available "$subgid_file" "$username" \
    || fail 'the default subordinate GID range 100000-165535 is already allocated; provision a free range before installing ACE'

  usermod_run --add-subuids 100000-165535 --add-subgids 100000-165535 "$username"
  subid_range_is_sufficient "$subuid_file" "$username" \
    || fail 'Nix-managed usermod did not install the required subordinate UID range'
  subid_range_is_sufficient "$subgid_file" "$username" \
    || fail 'Nix-managed usermod did not install the required subordinate GID range'
}

ensure_rootless_uidmap_helpers() {
  local source_uidmap source_gidmap source_uidmap_sha source_gidmap_sha store_prefix
  local target_uidmap="$uidmap_dir/newuidmap" target_gidmap="$uidmap_dir/newgidmap"
  local helper_manifest="$uidmap_dir/uidmap.manifest" expected_body temporary
  source_uidmap="$(realpath -e -- "${ACE_LOCAL_NEWUIDMAP:-}")"
  source_gidmap="$(realpath -e -- "${ACE_LOCAL_NEWGIDMAP:-}")"
  if [[ "$test_mode" == '1' ]]; then store_prefix="$test_root/nix/store/"; else store_prefix='/nix/store/'; fi
  [[ "$source_uidmap" == "$store_prefix"* && -x "$source_uidmap" \
    && "$source_gidmap" == "$store_prefix"* && -x "$source_gidmap" ]] \
    || fail 'rootless uidmap helpers must come from the locked Nix shadow package'
  if [[ ! -e "$uidmap_dir" && ! -L "$uidmap_dir" ]]; then
    if [[ "$test_mode" == '1' ]]; then install -d -m 755 -- "$uidmap_dir"; else install -d -m 755 -o 0 -g 0 -- "$uidmap_dir"; fi
  fi
  require_owned_directory "$uidmap_dir" "$(id -u)"
  [[ "$(stat -c '%a' -- "$uidmap_dir")" == '755' ]] || fail 'ACE uidmap helper directory must have mode 755'
  source_uidmap_sha="$(file_sha256 "$source_uidmap")"
  source_gidmap_sha="$(file_sha256 "$source_gidmap")"
  expected_body="$(printf 'schemaVersion=1\nnewuidmapSha256=%s\nnewgidmapSha256=%s\n' "$source_uidmap_sha" "$source_gidmap_sha")"

  if [[ -e "$helper_manifest" || -L "$helper_manifest" ]]; then
    require_owned_file "$helper_manifest" "$(id -u)" 600
    local -A helper_state=()
    read_checksummed_file "$helper_manifest" helper_state
    [[ "${helper_state[schemaVersion]:-}" == '1' \
      && "$(file_sha256 "$target_uidmap")" == "${helper_state[newuidmapSha256]:-}" \
      && "$(file_sha256 "$target_gidmap")" == "${helper_state[newgidmapSha256]:-}" ]] \
      || fail 'installed uidmap helpers differ from their ACE ownership manifest'
    if [[ "${helper_state[newuidmapSha256]}" == "$source_uidmap_sha" \
      && "${helper_state[newgidmapSha256]}" == "$source_gidmap_sha" ]]; then
      if [[ "$test_mode" == '1' ]]; then
        [[ "$(stat -c '%a' -- "$target_uidmap")" == '755' && "$(stat -c '%a' -- "$target_gidmap")" == '755' ]] \
          || fail 'test uidmap helper modes changed after installation'
      else
        [[ "$(stat -c '%u:%a' -- "$target_uidmap")" == '0:4755' \
          && "$(stat -c '%u:%a' -- "$target_gidmap")" == '0:4755' ]] \
          || fail 'rootless uidmap helpers do not have root-owned setuid mode'
      fi
      return 0
    fi
  elif [[ -e "$target_uidmap" || -L "$target_uidmap" || -e "$target_gidmap" || -L "$target_gidmap" ]]; then
    fail 'an unmanaged uidmap helper already exists in the ACE helper directory'
  fi

  if [[ "$test_mode" == '1' ]]; then
    install -m 755 -- "$source_uidmap" "$target_uidmap"
    install -m 755 -- "$source_gidmap" "$target_gidmap"
  else
    temporary="$(mktemp "$uidmap_dir/.newuidmap.XXXXXX")"
    install -m 4755 -o 0 -g 0 -- "$source_uidmap" "$temporary"
    mv -Tf -- "$temporary" "$target_uidmap"
    temporary="$(mktemp "$uidmap_dir/.newgidmap.XXXXXX")"
    install -m 4755 -o 0 -g 0 -- "$source_gidmap" "$temporary"
    mv -Tf -- "$temporary" "$target_gidmap"
    [[ "$(stat -c '%u:%a' -- "$target_uidmap")" == '0:4755' \
      && "$(stat -c '%u:%a' -- "$target_gidmap")" == '0:4755' ]] \
      || fail 'Nix-managed rootless uidmap helpers do not have root-owned setuid mode'
  fi
  write_checksummed_file "$helper_manifest" "$expected_body" 600 "$(id -u)" "$(id -g)"
}

validate_legacy_data_ownership() {
  local expected_k3s="$1" manifest_name="$2"
  local -n data_manifest_ref="$manifest_name"
  [[ "${data_manifest_ref[k3sVersion]:-}" == "$expected_k3s" \
    && ( "${data_manifest_ref[dockerVersion]:-}" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ \
      || "${data_manifest_ref[podmanVersion]:-}" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ) ]] \
    || fail 'legacy persistent data ownership record does not match the pinned k3s state'
}
validate_docker_data_ownership() {
  local expected_k3s="$1" manifest_name="$2"
  local -n data_manifest_ref="$manifest_name"
  [[ "${data_manifest_ref[k3sVersion]:-}" == "$expected_k3s" \
    && "${data_manifest_ref[dockerEndpoint]:-}" == 'unix:///run/docker.sock' \
    && ( "${data_manifest_ref[legacyDockerVersion]:-}" == 'none' \
      || "${data_manifest_ref[legacyDockerVersion]:-}" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ) ]] \
    || fail 'legacy data record does not match the prior Docker-backed local environment'
}
validate_podman_data_ownership() {
  local expected_k3s="$1" expected_endpoint="$2" manifest_name="$3"
  local -n data_manifest_ref="$manifest_name"
  [[ "${data_manifest_ref[k3sVersion]:-}" == "$expected_k3s" \
    && "${data_manifest_ref[podmanEndpoint]:-}" == "$expected_endpoint" \
    && ( "${data_manifest_ref[legacyDockerVersion]:-}" == 'none' \
      || "${data_manifest_ref[legacyDockerVersion]:-}" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ) ]] \
    || fail 'persistent data was recorded for different k3s state or Podman endpoint; a reviewed migration is required'
}
declare -Ar DATA_OWNERSHIP_VALIDATORS=(
  [1]=validate_legacy_data_ownership
  [2]=validate_docker_data_ownership
  [3]=validate_podman_data_ownership
)
validate_data_ownership() {
  local expected_k3s="$1" owner_uid="$2" expected_endpoint="$3" schema validator
  require_real_directory_or_absent "$k3s_data"
  require_real_directory_or_absent "$podman_data"
  require_real_directory_or_absent "$legacy_docker_data"
  if [[ -d "$podman_data" ]]; then
    require_private_owned_directory "$podman_data" "$podman_uid"
  fi
  if [[ -e "$data_record" || -L "$data_record" ]]; then
    require_owned_file "$data_record" "$owner_uid" 600
    local -A data_manifest=()
    read_checksummed_file "$data_record" data_manifest
    schema="${data_manifest[schemaVersion]:-}"
    [[ "$schema" =~ ^[123]$ ]] || fail 'unsupported persistent data ownership record schema'
    validator="${DATA_OWNERSHIP_VALIDATORS[$schema]}"
    if [[ "$schema" == '3' ]]; then
      "$validator" "$expected_k3s" "$expected_endpoint" data_manifest
    else
      "$validator" "$expected_k3s" data_manifest
    fi
  elif directory_has_entries "$k3s_data" || directory_has_entries "$podman_data"; then
    fail 'existing k3s or Podman data has no ACE ownership/version record; refusing to adopt it'
  fi
}

write_data_ownership() {
  local k3s_version="$1" endpoint="$2" uid="$3" gid="$4" body legacy_docker_version='none'
  if [[ -e "$data_record" || -L "$data_record" ]]; then
    local -A data_manifest=()
    require_owned_file "$data_record" "$uid" 600
    read_checksummed_file "$data_record" data_manifest
    if [[ "${data_manifest[schemaVersion]:-}" == '3' ]]; then
      return 0
    fi
    legacy_docker_version="${data_manifest[legacyDockerVersion]:-${data_manifest[dockerVersion]:-${data_manifest[podmanVersion]:-none}}}"
  fi
  body="$(printf 'schemaVersion=3\nk3sVersion=%s\npodmanEndpoint=%s\nlegacyDockerVersion=%s\n' \
    "$k3s_version" "$endpoint" "$legacy_docker_version")"
  write_checksummed_file "$data_record" "$body" 600 "$uid" "$gid"
}

read_ownership_record() {
  local owner_uid="$1" schema
  if [[ ! -e "$ownership_record" && ! -L "$ownership_record" ]]; then
    return 1
  fi
  require_owned_file "$ownership_record" "$owner_uid" 600
  manifest=()
  read_checksummed_file "$ownership_record" manifest
  schema="${manifest[schemaVersion]:-}"
  [[ "$schema" == '2' || "$schema" == '3' ]] \
    || fail 'unsupported ACE local-environment ownership manifest schema'
  manifest_schema="$schema"
  if [[ "$schema" == '2' ]]; then
    for key in sourceRevision lockSha256 k3sUnit dockerUnit serviceBundle generation k3sVersion dockerVersion uid gid home userKubeconfig userKubeconfigSha256 internalKubeconfigSha256; do
      [[ -n "${manifest[$key]+present}" ]] || fail "legacy ownership manifest is missing $key"
    done
    verify_store_unit k3s "${manifest[k3sUnit]}"
    verify_store_unit docker "${manifest[dockerUnit]}"
    verify_legacy_docker_service_bundle "${manifest[serviceBundle]}" "${manifest[k3sUnit]}" "${manifest[dockerUnit]}"
  else
    for key in sourceRevision lockSha256 k3sUnit podmanUnit serviceBundle generation k3sVersion podmanVersion uid gid home userKubeconfig userKubeconfigSha256 internalKubeconfigSha256; do
      [[ -n "${manifest[$key]+present}" ]] || fail "ownership manifest is missing $key"
    done
  fi
  [[ "${manifest[lockSha256]}" =~ ^[a-f0-9]{64}$ ]] || fail 'malformed flake.lock checksum in ownership manifest'
  [[ "${manifest[sourceRevision]}" == 'unknown' || "${manifest[sourceRevision]}" =~ ^[a-f0-9]{40}$ ]] || fail 'malformed source revision in ownership manifest'
  [[ "${manifest[generation]}" =~ ^[1-9][0-9]*$ ]] || fail 'malformed native profile generation in ownership manifest'
  manifest_uid="${manifest[uid]}"
  manifest_gid="${manifest[gid]}"
  if [[ "$schema" == '3' ]]; then
    podman_uid="${manifest[uid]}"
    podman_home="${manifest[home]}"
    podman_service="ace-local-podman@${manifest[uid]}.service"
  else
    podman_service="$legacy_docker_service"
  fi
  return 0
}

read_uninstall_journal() {
  if [[ ! -e "$uninstall_record" && ! -L "$uninstall_record" ]]; then return 1; fi
  require_owned_file "$uninstall_record" "$(id -u)" 600
  read_checksummed_file "$uninstall_record" uninstall_journal
  [[ "${uninstall_journal[schemaVersion]:-}" == '1'     && "${uninstall_journal[operation]:-}" == 'uninstall'     && ( "${uninstall_journal[phase]:-}" == 'stopping' || "${uninstall_journal[phase]:-}" == 'cleaning' ) ]]     || fail 'invalid ACE uninstall transaction record'
}

write_uninstall_journal() {
  local phase="$1" body
  [[ "$phase" == 'stopping' || "$phase" == 'cleaning' ]] || fail 'invalid uninstall transaction phase'
  body="$(printf 'schemaVersion=1\noperation=uninstall\nphase=%s\n' "$phase")"
  write_checksummed_file "$uninstall_record" "$body" 600 "$(id -u)" "$(id -g)"
}

read_install_journal() {
  local key
  if [[ ! -e "$install_record" && ! -L "$install_record" ]]; then return 1; fi
  require_owned_file "$install_record" "$(id -u)" 600
  read_checksummed_file "$install_record" install_journal
  [[ "${install_journal[schemaVersion]:-}" == '3' \
    && "${install_journal[operation]:-}" == 'install' \
    && ( "${install_journal[phase]:-}" == 'preparing' \
      || "${install_journal[phase]:-}" == 'applying' \
      || "${install_journal[phase]:-}" == 'committing' ) ]] \
    || fail 'invalid ACE install transaction record'
  for key in transactionDir hadManifest oldManifestSha256 newK3sUnit newPodmanUnit newBundle \
    k3sVersion podmanVersion uid gid home userConfig internalPreexisting userPreexisting oldK3sUnit oldPodmanUnit \
    oldBundle oldGeneration oldK3sActive oldPodmanActive oldK3sEnabled oldPodmanEnabled \
    expectedSourceRevision expectedLockSha256 expectedUserSha256 expectedInternalSha256 expectedGeneration; do
    [[ -n "${install_journal[$key]+present}" ]] || fail "install transaction record is missing $key"
  done
  [[ "${install_journal[transactionDir]}" == "$install_transaction_dir" \
    && "${install_journal[hadManifest]}" =~ ^[01]$ \
    && "${install_journal[internalPreexisting]}" =~ ^[01]$ \
    && "${install_journal[userPreexisting]}" =~ ^[01]$ \
    && "${install_journal[oldK3sActive]}" =~ ^[01]$ \
    && "${install_journal[oldPodmanActive]}" =~ ^[01]$ \
    && "${install_journal[oldK3sEnabled]}" =~ ^[01]$ \
    && "${install_journal[oldPodmanEnabled]}" =~ ^[01]$ ]] || fail 'malformed ACE install transaction flags or path'
  [[ "${install_journal[uid]}" =~ ^[0-9]+$ && "${install_journal[gid]}" =~ ^[0-9]+$ \
    && "${install_journal[home]}" == /* && "${install_journal[home]}" != *$'\n'* \
    && "${install_journal[userConfig]}" == "${install_journal[home]}/.config/ace/local-kubeconfig" ]] \
    || fail 'malformed ACE install transaction operator identity'
  local store_prefix
  if [[ "$test_mode" == '1' ]]; then store_prefix="$test_root/nix/store/"; else store_prefix='/nix/store/'; fi
  [[ "${install_journal[newK3sUnit]}" == "$store_prefix"*-ace-local-k3s.service \
    && "${install_journal[newPodmanUnit]}" == "$store_prefix"*-ace-local-podman-template.service \
    && "${install_journal[newBundle]}" == "$store_prefix"*-ace-local-services ]] \
    || fail 'malformed ACE install transaction unit or native profile bundle path'
  if [[ "${install_journal[hadManifest]}" == '1' ]]; then
    [[ "${install_journal[oldManifestSha256]}" =~ ^[a-f0-9]{64}$ \
      && "${install_journal[oldK3sUnit]}" == "$store_prefix"*-ace-local-k3s.service \
      && "${install_journal[oldPodmanUnit]}" == "$store_prefix"*-ace-local-podman-template.service \
      && "${install_journal[oldBundle]}" == "$store_prefix"*-ace-local-services \
      && "${install_journal[oldGeneration]}" =~ ^[1-9][0-9]*$ ]] \
      || fail 'malformed prior generation in ACE install transaction record'
  else
    [[ -z "${install_journal[oldManifestSha256]}${install_journal[oldK3sUnit]}${install_journal[oldPodmanUnit]}" \
      && -z "${install_journal[oldBundle]}${install_journal[oldGeneration]}" ]] \
      || fail 'unexpected prior generation in new ACE install transaction'
    [[ "${install_journal[oldK3sActive]}${install_journal[oldPodmanActive]}${install_journal[oldK3sEnabled]}${install_journal[oldPodmanEnabled]}" == '0000' ]] \
      || fail 'unowned ACE service state was recorded in a first-install transaction'
  fi
  [[ -z "${install_journal[expectedSourceRevision]}" || "${install_journal[expectedSourceRevision]}" == 'unknown' \
    || "${install_journal[expectedSourceRevision]}" =~ ^[a-f0-9]{40}$ ]] \
    || fail 'malformed source revision in ACE install transaction'
  [[ -z "${install_journal[expectedLockSha256]}${install_journal[expectedUserSha256]}${install_journal[expectedInternalSha256]}" \
    || ( "${install_journal[expectedLockSha256]}" =~ ^[a-f0-9]{64}$ \
      && "${install_journal[expectedUserSha256]}" =~ ^[a-f0-9]{64}$ \
      && "${install_journal[expectedInternalSha256]}" =~ ^[a-f0-9]{64}$ ) ]] \
    || fail 'malformed expected manifest hashes in ACE install transaction'
  if [[ "${install_journal[phase]}" == committing ]]; then
    [[ "${install_journal[expectedGeneration]}" =~ ^[1-9][0-9]*$ ]] || fail 'missing committed native generation'
  else
    [[ -z "${install_journal[expectedGeneration]}" ]] || fail 'unexpected committed native generation'
  fi
  podman_uid="${install_journal[uid]}"
  podman_home="${install_journal[home]}"
  podman_service="ace-local-podman@${install_journal[uid]}.service"
}

write_install_journal() {
  local phase="$1" body
  [[ "$phase" == 'preparing' || "$phase" == 'applying' || "$phase" == 'committing' ]] \
    || fail 'invalid install transaction phase'
  install_journal[phase]="$phase"
  body="$(printf 'schemaVersion=3\noperation=install\nphase=%s\ntransactionDir=%s\nhadManifest=%s\noldManifestSha256=%s\nnewK3sUnit=%s\nnewPodmanUnit=%s\nnewBundle=%s\nk3sVersion=%s\npodmanVersion=%s\nuid=%s\ngid=%s\nhome=%s\nuserConfig=%s\ninternalPreexisting=%s\nuserPreexisting=%s\noldK3sUnit=%s\noldPodmanUnit=%s\noldBundle=%s\noldGeneration=%s\noldK3sActive=%s\noldPodmanActive=%s\noldK3sEnabled=%s\noldPodmanEnabled=%s\nexpectedSourceRevision=%s\nexpectedLockSha256=%s\nexpectedUserSha256=%s\nexpectedInternalSha256=%s\nexpectedGeneration=%s\n' \
    "${install_journal[phase]}" "${install_journal[transactionDir]}" "${install_journal[hadManifest]}" \
    "${install_journal[oldManifestSha256]}" "${install_journal[newK3sUnit]}" "${install_journal[newPodmanUnit]}" \
    "${install_journal[newBundle]}" "${install_journal[k3sVersion]}" \
    "${install_journal[podmanVersion]}" "${install_journal[uid]}" "${install_journal[gid]}" "${install_journal[home]}" \
    "${install_journal[userConfig]}" "${install_journal[internalPreexisting]}" "${install_journal[userPreexisting]}" \
    "${install_journal[oldK3sUnit]}" "${install_journal[oldPodmanUnit]}" "${install_journal[oldBundle]}" \
    "${install_journal[oldGeneration]}" "${install_journal[oldK3sActive]}" \
    "${install_journal[oldPodmanActive]}" "${install_journal[oldK3sEnabled]}" "${install_journal[oldPodmanEnabled]}" \
    "${install_journal[expectedSourceRevision]}" "${install_journal[expectedLockSha256]}" \
    "${install_journal[expectedUserSha256]}" "${install_journal[expectedInternalSha256]}" \
    "${install_journal[expectedGeneration]}")"
  write_checksummed_file "$install_record" "$body" 600 "$(id -u)" "$(id -g)"
}

clean_install_transaction() {
  if [[ -e "$install_transaction_dir" || -L "$install_transaction_dir" ]]; then
    require_owned_directory "$install_transaction_dir" "$(id -u)"
    [[ "$(stat -c '%a' -- "$install_transaction_dir")" == '700' ]] \
      || fail 'unsafe mode on ACE install transaction directory'
  fi
  if [[ -e "$install_record" || -L "$install_record" ]]; then
    require_owned_file "$install_record" "$(id -u)" 600
    rm -f -- "$install_record"
  fi
  if [[ -d "$install_transaction_dir" && ! -L "$install_transaction_dir" ]]; then
    rm -rf -- "$install_transaction_dir"
  fi
}

install_manifest_matches_journal() {
  read_ownership_record "$(id -u)" || return 1
  [[ "${manifest[k3sUnit]}" == "${install_journal[newK3sUnit]}" \
    && "${manifest[podmanUnit]}" == "${install_journal[newPodmanUnit]}" \
    && "${manifest[serviceBundle]}" == "${install_journal[newBundle]}" \
    && "${manifest[generation]}" == "${install_journal[expectedGeneration]}" \
    && "${manifest[k3sVersion]}" == "${install_journal[k3sVersion]}" \
    && "${manifest[podmanVersion]}" == "${install_journal[podmanVersion]}" \
    && "${manifest[uid]}" == "${install_journal[uid]}" \
    && "${manifest[gid]}" == "${install_journal[gid]}" \
    && "${manifest[home]}" == "${install_journal[home]}" \
    && "${manifest[userKubeconfig]}" == "${install_journal[userConfig]}" \
    && "${manifest[sourceRevision]}" == "${install_journal[expectedSourceRevision]}" \
    && "${manifest[lockSha256]}" == "${install_journal[expectedLockSha256]}" \
    && "${manifest[userKubeconfigSha256]}" == "${install_journal[expectedUserSha256]}" \
    && "${manifest[internalKubeconfigSha256]}" == "${install_journal[expectedInternalSha256]}" ]]
}

assert_previous_install_manifest() {
  if [[ "${install_journal[hadManifest]}" == '1' ]]; then
    read_ownership_record "$(id -u)" || fail 'prior ownership manifest disappeared during an interrupted install'
    [[ "$(file_sha256 "$ownership_record")" == "${install_journal[oldManifestSha256]}" ]] \
      || fail 'ownership manifest changed during an interrupted install; refusing automatic recovery'
  elif [[ -e "$ownership_record" || -L "$ownership_record" ]]; then
    fail 'unexpected ownership manifest exists during an interrupted first install'
  fi
}

restore_install_link() {
  local link_path="$1" new_unit="$2" previous_unit="$3" current temporary
  if [[ -e "$link_path" || -L "$link_path" ]]; then
    [[ -L "$link_path" ]] || fail "unrelated file replaced an ACE service link during interrupted install: $link_path"
    current="$(realpath -m -- "$link_path")"
    [[ "$current" == "$new_unit" || ( -n "$previous_unit" && "$current" == "$previous_unit" ) ]] \
      || fail "unexpected symlink target during interrupted install: $link_path"
  else
    current=''
  fi
  if [[ -z "$previous_unit" ]]; then
    [[ -z "$current" || "$current" == "$new_unit" ]] || fail "unexpected service link during interrupted install: $link_path"
    [[ -z "$current" ]] || rm -f -- "$link_path"
  elif [[ "$current" != "$previous_unit" ]]; then
    temporary="$(mktemp "$(dirname -- "$link_path")/.ace-local-recovery.XXXXXX")"
    rm -f -- "$temporary"
    ln -s -- "$previous_unit" "$temporary"
    mv -Tf -- "$temporary" "$link_path"
  fi
}

reconcile_previous_service_state() {
  local service="$1" was_active="$2" was_enabled="$3"
  if [[ "$was_enabled" == '1' ]]; then
    if ! systemctl_run is-enabled --quiet "$service"; then systemctl_run enable "$service"; fi
  elif systemctl_run is-enabled --quiet "$service"; then
    systemctl_run disable "$service"
  fi
  if [[ "$was_active" == '1' ]]; then
    if systemctl_run is-active --quiet "$service"; then systemctl_run restart "$service"; else systemctl_run start "$service"; fi
  elif systemctl_run is-active --quiet "$service"; then
    systemctl_run stop "$service"
  fi
}

# A profile switch and a successful systemctl call are not readiness evidence.
# Reuse the same bounded native checks for activation and restoration.
wait_for_local_readiness() {
  local need_k3s="$1" need_podman="$2" endpoint="$3"
  local deadline=$((SECONDS + 120)) node_state podman_result podman_status
  local k3s_active podman_active k3s_ready podman_ready
  while :; do
    node_state='not-checked'
    podman_result='not-checked'
    podman_status=0
    k3s_active=0
    podman_active=0
    k3s_ready=1
    podman_ready=1
    if [[ "$need_k3s" == '1' ]]; then
      k3s_ready=0
      if systemctl_run is-active --quiet "$k3s_service"; then
        k3s_active=1
        node_state="$(kubectl_run --kubeconfig "$internal_kubeconfig" get nodes --output='go-template={{len .items}}:{{range .items}}{{range .status.conditions}}{{if and (eq .type "Ready") (eq .status "True")}}READY{{end}}{{end}}{{end}}' 2>/dev/null || true)"
        if [[ "$node_state" == '1:READY' ]]; then k3s_ready=1; fi
      fi
    fi
    if [[ "$need_podman" == '1' ]]; then
      podman_ready=0
      if systemctl_run is-active --quiet "$podman_service"; then
        podman_active=1
        if podman_result="$(podman_run "$endpoint" info --format '{{.Host.Security.Rootless}}' 2>&1)"; then
          if [[ "$podman_result" == 'true' ]]; then podman_ready=1; fi
        else
          podman_status=$?
        fi
      fi
    fi
    if [[ "$k3s_ready" == '1' && "$podman_ready" == '1' ]]; then return 0; fi
    if [[ "$test_mode" == '1' ]] || (( SECONDS >= deadline )); then
      printf 'local environment readiness timed out (k3s active=%s node=%q; Podman active=%s endpoint=%s command-status=%s result=%q)\n' \
        "$k3s_active" "$node_state" "$podman_active" "$endpoint" "$podman_status" "$podman_result" >&2
      return 1
    fi
    sleep 2
  done
}

restore_install_config() {
  local path="$1" backup="$2" existed="$3" uid="$4" gid="$5" expected_sha="$6" temporary
  if [[ "$existed" == '1' ]]; then
    require_owned_file "$backup" "$uid" 600
    [[ "$(file_sha256 "$backup")" == "$expected_sha" ]] || fail "install recovery backup checksum mismatch: $backup"
    if [[ -e "$path" || -L "$path" ]]; then
      [[ -f "$path" && ! -L "$path" ]] || fail "generated kubeconfig path became a symlink during interrupted install: $path"
    fi
    temporary="$(mktemp "$(dirname -- "$path")/.ace-kubeconfig-recovery.XXXXXX")"
    if [[ "$test_mode" == '1' ]]; then install -m 600 -- "$backup" "$temporary"; else install -m 600 -o "$uid" -g "$gid" -- "$backup" "$temporary"; fi
    mv -Tf -- "$temporary" "$path"
  elif [[ -e "$path" || -L "$path" ]]; then
    [[ -f "$path" && ! -L "$path" ]] || fail "unowned kubeconfig path changed during interrupted install: $path"
    require_owned_file "$path" "$uid" 600
    if [[ "$path" == "$internal_kubeconfig" ]]; then
      rm -f -- "$path"
    else
      [[ -f "$internal_kubeconfig" && "$(file_sha256 "$path")" == "$(file_sha256 "$internal_kubeconfig")" ]] \
        || fail "operator kubeconfig is not the interrupted ACE-generated file: $path"
      rm -f -- "$path"
    fi
  fi
}

recover_interrupted_install() {
  if ! read_install_journal; then
    if [[ -e "$install_transaction_dir" || -L "$install_transaction_dir" ]]; then
      [[ -d "$install_transaction_dir" && ! -L "$install_transaction_dir" ]] \
        || fail 'orphan ACE install transaction path is not a real directory'
      require_owned_directory "$install_transaction_dir" "$(id -u)"
      [[ "$(stat -c '%a' -- "$install_transaction_dir")" == '700' ]] \
        || fail 'unsafe mode on orphan ACE install transaction directory'
      rm -rf -- "$install_transaction_dir"
    fi
    return 0
  fi

  if [[ "${install_journal[phase]}" == 'preparing' ]]; then
    clean_install_transaction
    return 0
  fi

  if [[ "${install_journal[phase]}" == 'committing' ]] && install_manifest_matches_journal; then
    validate_active_profile "${manifest[serviceBundle]}" "${manifest[generation]}"
    clean_install_transaction
    return 0
  fi
  assert_previous_install_manifest
  validate_home "${install_journal[uid]}" "${install_journal[gid]}" "${install_journal[home]}"
  if [[ -e "$install_transaction_dir" || -L "$install_transaction_dir" ]]; then
    require_owned_directory "$install_transaction_dir" "$(id -u)"
    [[ "$(stat -c '%a' -- "$install_transaction_dir")" == '700' ]] \
      || fail 'unsafe mode on ACE install transaction directory'
  elif [[ "${install_journal[internalPreexisting]}" == '1' || "${install_journal[userPreexisting]}" == '1' ]]; then
    fail 'install transaction backup directory is missing; refusing incomplete rollback'
  fi

  if [[ "${install_journal[hadManifest]}" == '1' ]]; then
    verify_store_unit k3s "${install_journal[oldK3sUnit]}"
    verify_store_unit podman "${install_journal[oldPodmanUnit]}"
    verify_service_bundle "${install_journal[oldBundle]}" "${install_journal[oldK3sUnit]}" "${install_journal[oldPodmanUnit]}"
    validate_profile_generation "${install_journal[oldGeneration]}" "${install_journal[oldBundle]}"
    # A failed switch may leave the previous or attempted generation active.
    # Never choose "previous" by relative ordering: a failed generation may
    # itself be older than the current one.
    local current_bundle
    current_bundle="$(realpath -e -- "$service_profile")"
    [[ "$current_bundle" == "${install_journal[oldBundle]}" || "$current_bundle" == "${install_journal[newBundle]}" ]] \
      || fail 'unexpected native profile during rollback'
    if [[ "$(current_profile_generation)" != "${install_journal[oldGeneration]}" ]]; then
      nix_env_run --profile "$service_profile" --switch-generation "${install_journal[oldGeneration]}"
    fi
    validate_active_profile "${install_journal[oldBundle]}" "${install_journal[oldGeneration]}"
    restore_install_link "$k3s_unit_link" "${install_journal[newK3sUnit]}" "${install_journal[oldK3sUnit]}"
    restore_install_link "$podman_unit_link" "${install_journal[newPodmanUnit]}" "${install_journal[oldPodmanUnit]}"
    systemctl_run daemon-reload
    reconcile_previous_service_state "$k3s_service" "${install_journal[oldK3sActive]}" "${install_journal[oldK3sEnabled]}"
    reconcile_previous_service_state "$podman_service" "${install_journal[oldPodmanActive]}" "${install_journal[oldPodmanEnabled]}"
  else
    if systemctl_run is-active --quiet "$k3s_service"; then systemctl_run stop "$k3s_service"; fi
    if systemctl_run is-active --quiet "$podman_service"; then systemctl_run stop "$podman_service"; fi
    if systemctl_run is-enabled --quiet "$k3s_service"; then systemctl_run disable "$k3s_service"; fi
    if systemctl_run is-enabled --quiet "$podman_service"; then systemctl_run disable "$podman_service"; fi
    restore_install_link "$k3s_unit_link" "${install_journal[newK3sUnit]}" ''
    restore_install_link "$podman_unit_link" "${install_journal[newPodmanUnit]}" ''
    systemctl_run daemon-reload
  fi

  if [[ "${install_journal[userPreexisting]}" == '1' ]]; then
    restore_install_config "${install_journal[userConfig]}" "$install_transaction_dir/user-kubeconfig" 1 \
      "${install_journal[uid]}" "${install_journal[gid]}" "${manifest[userKubeconfigSha256]}"
  else
    restore_install_config "${install_journal[userConfig]}" '' 0 "${install_journal[uid]}" "${install_journal[gid]}" ''
  fi
  if [[ "${install_journal[internalPreexisting]}" == '1' ]]; then
    restore_install_config "$internal_kubeconfig" "$install_transaction_dir/internal-kubeconfig" 1 \
      "$(id -u)" "$(id -g)" "${manifest[internalKubeconfigSha256]}"
  else
    restore_install_config "$internal_kubeconfig" '' 0 "$(id -u)" "$(id -g)" ''
  fi

  if [[ "${install_journal[hadManifest]}" == '0' ]]; then
    # With no admitted prior installation, only this interrupted installation
    # could have created the private profile directory.
    if [[ -L "$service_profile" ]]; then
      [[ "$(realpath -e -- "$service_profile")" == "${install_journal[newBundle]}" ]] \
        || fail 'unexpected native profile during first-install rollback'
    fi
    remove_owned_profile
  else
    # Do not publish a successful rollback or discard the recovery journal
    # if the restored services cannot actually serve their local requests.
    wait_for_local_readiness "${install_journal[oldK3sActive]}" "${install_journal[oldPodmanActive]}" \
      "unix:///run/ace-local-podman/${install_journal[uid]}/podman.sock" \
      || fail 'prior Nix generation restored but local readiness failed; recovery journal retained'
  fi
  clean_install_transaction
}

validate_manifest_resources() {
  local user_config="$1" owner_uid="$2" allow_missing='0'
  if [[ "$#" -ge 3 ]]; then allow_missing="$3"; fi
  [[ "${manifest[userKubeconfig]}" == "$user_config" ]] || fail 'ownership manifest kubeconfig identity differs from this operator'
  if [[ "$manifest_schema" == '2' ]]; then
    [[ "${manifest[k3sVersion]}" =~ ^v[0-9]+\.[0-9]+\.[0-9]+\+k3s[0-9]+$ \
      && "${manifest[dockerVersion]}" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail 'invalid recorded legacy package version'
    if [[ "$allow_missing" != '1' || -e "${manifest[k3sUnit]}" || -L "$k3s_unit_link" ]]; then
      verify_store_unit k3s "${manifest[k3sUnit]}"
    fi
    if [[ "$allow_missing" != '1' || -e "${manifest[dockerUnit]}" || -L "$legacy_docker_unit_link" ]]; then
      verify_store_unit docker "${manifest[dockerUnit]}"
    fi
    if [[ -e "$k3s_unit_link" || -L "$k3s_unit_link" ]]; then
      check_unit_link "$k3s_unit_link" "${manifest[k3sUnit]}"
    elif [[ "$allow_missing" != '1' ]]; then
      fail "managed systemd link is missing: $k3s_unit_link"
    fi
    if [[ -e "$legacy_docker_unit_link" || -L "$legacy_docker_unit_link" ]]; then
      check_unit_link "$legacy_docker_unit_link" "${manifest[dockerUnit]}"
    elif [[ "$allow_missing" != '1' ]]; then
      fail "managed legacy systemd link is missing: $legacy_docker_unit_link"
    fi
    if [[ -e "$profile_dir" || -L "$profile_dir" ]]; then
      validate_profile_namespace || fail 'invalid native profile namespace'
    fi
    if [[ "$allow_missing" != '1' || -e "$service_profile" || -L "$service_profile" ]]; then
      verify_legacy_docker_service_bundle "${manifest[serviceBundle]}" "${manifest[k3sUnit]}" "${manifest[dockerUnit]}"
      validate_active_profile "${manifest[serviceBundle]}" "${manifest[generation]}"
    fi
    if [[ -e "$internal_kubeconfig" || -L "$internal_kubeconfig" ]]; then
      require_owned_file "$internal_kubeconfig" "$owner_uid" 600
      [[ "$(file_sha256 "$internal_kubeconfig")" == "${manifest[internalKubeconfigSha256]}" ]] \
        || fail 'ACE k3s kubeconfig changed after installation'
    elif [[ "$allow_missing" != '1' ]]; then
      fail 'ACE k3s kubeconfig recorded in the ownership manifest is missing'
    fi
    if [[ -e "$user_config" || -L "$user_config" ]]; then
      require_owned_file "$user_config" "${manifest_uid}" 600
      [[ "$(file_sha256 "$user_config")" == "${manifest[userKubeconfigSha256]}" ]] \
        || fail 'ACE user kubeconfig changed after installation'
    elif [[ "$allow_missing" != '1' ]]; then
      fail 'ACE user kubeconfig recorded in the ownership manifest is missing'
    fi
    return 0
  fi
  [[ "${manifest[k3sVersion]}" =~ ^v[0-9]+\.[0-9]+\.[0-9]+\+k3s[0-9]+$ \
    && "${manifest[podmanVersion]}" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail 'invalid recorded package version'
  # During interrupted cleanup, a detached old closure may already be GC'd.
  # All remaining links/roots are independently checked below.
  if [[ "$allow_missing" != '1' || -e "${manifest[k3sUnit]}" || -L "$k3s_unit_link" ]]; then
    verify_store_unit k3s "${manifest[k3sUnit]}"
  fi
  if [[ "$allow_missing" != '1' || -e "${manifest[podmanUnit]}" || -L "$podman_unit_link" ]]; then
    verify_store_unit podman "${manifest[podmanUnit]}"
  fi

  if [[ -e "$k3s_unit_link" || -L "$k3s_unit_link" ]]; then
    check_unit_link "$k3s_unit_link" "${manifest[k3sUnit]}"
  elif [[ "$allow_missing" != '1' ]]; then
    fail "managed systemd link is missing: $k3s_unit_link"
  fi
  if [[ -e "$podman_unit_link" || -L "$podman_unit_link" ]]; then
    check_unit_link "$podman_unit_link" "${manifest[podmanUnit]}"
  elif [[ "$allow_missing" != '1' ]]; then
    fail "managed systemd link is missing: $podman_unit_link"
  fi
  if [[ -e "$profile_dir" || -L "$profile_dir" ]]; then
    validate_profile_namespace || fail 'invalid native profile namespace'
  fi
  if [[ "$allow_missing" != '1' || -e "$service_profile" || -L "$service_profile" ]]; then
    verify_service_bundle "${manifest[serviceBundle]}" "${manifest[k3sUnit]}" "${manifest[podmanUnit]}"
    validate_active_profile "${manifest[serviceBundle]}" "${manifest[generation]}"
  fi

  if [[ -e "$internal_kubeconfig" || -L "$internal_kubeconfig" ]]; then
    require_owned_file "$internal_kubeconfig" "$owner_uid" 600
    [[ "$(file_sha256 "$internal_kubeconfig")" == "${manifest[internalKubeconfigSha256]}" ]] \
      || fail 'ACE k3s kubeconfig changed after installation'
  elif [[ "$allow_missing" != '1' ]]; then
    fail 'ACE k3s kubeconfig recorded in the ownership manifest is missing'
  fi
  if [[ -e "$user_config" || -L "$user_config" ]]; then
    require_owned_file "$user_config" "${manifest_uid}" 600
    [[ "$(file_sha256 "$user_config")" == "${manifest[userKubeconfigSha256]}" ]] \
      || fail 'ACE user kubeconfig changed after installation'
  elif [[ "$allow_missing" != '1' ]]; then
    fail 'ACE user kubeconfig recorded in the ownership manifest is missing'
  fi

}

manifest_body() {
  local source_revision="$1" lock_sha="$2" k3s_unit="$3" podman_unit="$4" bundle="$5" generation="$6"
  local k3s_version="$7" podman_version="$8" uid="$9" gid="${10}" home="${11}" user_config="${12}"
  local user_sha="${13}" internal_sha="${14}"
  printf 'schemaVersion=3\nsourceRevision=%s\nlockSha256=%s\nk3sUnit=%s\npodmanUnit=%s\nserviceBundle=%s\ngeneration=%s\nk3sVersion=%s\npodmanVersion=%s\nuid=%s\ngid=%s\nhome=%s\nuserKubeconfig=%s\nuserKubeconfigSha256=%s\ninternalKubeconfigSha256=%s\n' \
    "$source_revision" "$lock_sha" "$k3s_unit" "$podman_unit" "$bundle" "$generation" "$k3s_version" "$podman_version" \
    "$uid" "$gid" "$home" "$user_config" "$user_sha" "$internal_sha"
}

install_user_kubeconfig() {
  local uid="$1" gid="$2" home="$3" output_path temporary
  output_path="$home/.config/ace/local-kubeconfig"
  validate_user_config_path "$uid" "$gid" "$home"
  if [[ -e "$output_path" || -L "$output_path" ]]; then
    [[ -n "${manifest[userKubeconfig]:-}" && "${manifest[userKubeconfig]}" == "$output_path" \
      && -f "$output_path" && ! -L "$output_path" \
      && "$(file_sha256 "$output_path")" == "${manifest[userKubeconfigSha256]}" ]] \
      || fail "unrelated or modified kubeconfig already exists: $output_path"
  fi
  temporary="$(mktemp "$(dirname -- "$output_path")/.local-kubeconfig.XXXXXX")"
  if [[ "$test_mode" == '1' ]]; then
    install -m 600 -- "$internal_kubeconfig" "$temporary"
  else
    install -m 600 -o "$uid" -g "$gid" -- "$internal_kubeconfig" "$temporary"
  fi
  mv -Tf -- "$temporary" "$output_path"
  printf '%s\n' "$output_path"
}

install_environment() {
  [[ "$#" -eq 8 ]] || fail 'install requires source root, two unit outputs, operator uid/gid/home, selected Podman endpoint and source revision'
  local source_root="$1" requested_k3s_unit="$2" requested_podman_unit="$3" uid="$4" gid="$5" home="$6" selected_endpoint="$7" source_revision="$8"
  local k3s_version podman_version lock_sha user_config user_sha internal_sha bundle generation
  local old_k3s_unit='' old_podman_unit='' old_bundle='' old_generation=''
  local old_k3s_version='' old_manifest_sha=''
  local internal_config_preexisting=0
  local user_config_preexisting=0 old_k3s_active=0 old_podman_active=0 old_k3s_enabled=0 old_podman_enabled=0

  [[ -d "$source_root" && ! -L "$source_root" ]] || fail 'source root must be an existing non-symlink directory'
  source_root="$(realpath -e -- "$source_root")"
  [[ -f "$source_root/flake.lock" && ! -L "$source_root/flake.lock" ]] || fail 'source root has no regular flake.lock'
  [[ "$uid" =~ ^[0-9]+$ && "$gid" =~ ^[0-9]+$ ]] || fail 'operator uid/gid must be numeric'
  validate_home "$uid" "$gid" "$home"
  podman_uid="$uid"
  podman_home="$home"
  podman_service="ace-local-podman@${uid}.service"
  lock_sha="$(file_sha256 "$source_root/flake.lock")"
  [[ "$source_revision" == 'unknown' || "$source_revision" =~ ^[a-f0-9]{40}$ ]] || fail 'invalid source revision'

  k3s_version="$(admit_new_unit k3s "$requested_k3s_unit")"
  podman_version="$(admit_new_unit podman "$requested_podman_unit")"
  local k3s_unit="$requested_k3s_unit" podman_unit="$requested_podman_unit"
  bundle="${ACE_LOCAL_EXPECTED_SERVICE_BUNDLE:-}"
  if [[ "$test_mode" == '1' ]]; then bundle="${ACE_LOCAL_TEST_SERVICE_BUNDLE:-}"; fi
  verify_service_bundle "$bundle" "$k3s_unit" "$podman_unit"

  if [[ "$test_mode" != '1' ]]; then
    [[ -d /run/systemd/system ]] || fail 'systemd is not running'
    timeout 5s /usr/bin/systemctl --system show --property=Version --value >/dev/null \
      || fail 'systemd system manager did not respond within five seconds'
  fi

  [[ -n "$selected_endpoint" ]] || selected_endpoint="unix:///run/ace-local-podman/$uid/podman.sock"
  [[ "$selected_endpoint" == "unix:///run/ace-local-podman/$uid/podman.sock" ]] \
    || fail 'this local environment uses the rootless ACE Podman socket for the requested operator UID'
  if [[ "$test_mode" != '1' ]]; then
    if /usr/bin/systemctl is-active --quiet k3s.service; then
      fail 'an unrelated k3s.service is active and owns the shared k3s data root'
    fi
  else
    if systemctl_run is-active --quiet k3s.service; then fail 'unrelated k3s.service is active'; fi
  fi

  mkdir -p -- "$(dirname -- "$k3s_unit_link")" "$(dirname -- "$podman_unit_link")"
  require_owned_directory "$(dirname -- "$k3s_unit_link")" "$(id -u)"
  require_owned_directory "$(dirname -- "$podman_unit_link")" "$(id -u)"
  require_real_directory_or_absent "$metadata_dir"
  if [[ -d "$metadata_dir" ]]; then require_private_owned_directory "$metadata_dir" "$(id -u)"; fi
  if [[ -d "$profile_dir" ]]; then require_private_owned_directory "$profile_dir" "$(id -u)"; fi

  if read_ownership_record "$(id -u)"; then
    [[ "$manifest_schema" == '3' ]] \
      || fail 'run make uninstall-local once to remove the previous Docker service while preserving cluster data, then run make install-local'
    old_manifest_sha="$(file_sha256 "$ownership_record")"
    [[ "${manifest[uid]}" == "$uid" && "${manifest[gid]}" == "$gid" && "${manifest[home]}" == "$home" ]] \
      || fail 'active installation belongs to a different operator identity'
    old_k3s_unit="${manifest[k3sUnit]}"
    old_podman_unit="${manifest[podmanUnit]}"
    old_bundle="${manifest[serviceBundle]}"
    old_generation="${manifest[generation]}"
    old_k3s_version="${manifest[k3sVersion]}"
    validate_manifest_resources "$home/.config/ace/local-kubeconfig" "$(id -u)"
    [[ "$old_k3s_version" == "$k3s_version" ]] \
      || fail 'k3s version change against existing cluster data requires a separately reviewed migration'
  else
    ensure_unit_path_free_or_owned "$k3s_unit_link" ''
    ensure_unit_path_free_or_owned "$podman_unit_link" ''
    if systemctl_run is-active --quiet "$k3s_service"; then fail 'ACE k3s service is active without an ownership manifest'; fi
    if systemctl_run is-active --quiet "$podman_service"; then fail 'ACE Podman service is active without an ownership manifest'; fi
    if systemctl_run is-enabled --quiet "$k3s_service"; then fail 'ACE k3s service is enabled without an ownership manifest'; fi
    if systemctl_run is-enabled --quiet "$podman_service"; then fail 'ACE Podman service is enabled without an ownership manifest'; fi
    if [[ -e "$profile_dir" || -L "$profile_dir" ]]; then fail 'ACE native profile exists without a valid ownership manifest'; fi
    if [[ -e "$internal_kubeconfig" || -L "$internal_kubeconfig" ]]; then fail 'ACE k3s kubeconfig path already exists without an ownership manifest'; fi
    user_config="$home/.config/ace/local-kubeconfig"
    if [[ -e "$user_config" || -L "$user_config" ]]; then fail 'ACE user kubeconfig path already exists without an ownership manifest'; fi
  fi

  ensure_unit_path_free_or_owned "$k3s_unit_link" "$old_k3s_unit"
  ensure_unit_path_free_or_owned "$podman_unit_link" "$old_podman_unit"
  validate_data_ownership "$k3s_version" "$(id -u)" "$selected_endpoint"
  if [[ -e "$internal_kubeconfig" ]]; then internal_config_preexisting=1; fi
  user_config="$home/.config/ace/local-kubeconfig"
  if [[ -e "$user_config" ]]; then user_config_preexisting=1; fi

  if [[ -d "$metadata_dir" ]]; then
    require_owned_directory "$metadata_dir" "$(id -u)"
  else
    if [[ "$test_mode" == '1' ]]; then mkdir -p -- "$metadata_dir"; else install -d -m 700 -o 0 -g 0 -- "$metadata_dir"; fi
  fi
  [[ ! -e "$install_record" && ! -L "$install_record" ]] || fail 'an interrupted ACE install transaction must be recovered before installing'
  [[ ! -e "$install_transaction_dir" && ! -L "$install_transaction_dir" ]] \
    || fail 'an orphan ACE install transaction directory must be recovered before installing'
  if systemctl_run is-active --quiet "$k3s_service"; then old_k3s_active=1; fi
  if systemctl_run is-active --quiet "$podman_service"; then old_podman_active=1; fi
  if systemctl_run is-enabled --quiet "$k3s_service"; then old_k3s_enabled=1; fi
  if systemctl_run is-enabled --quiet "$podman_service"; then old_podman_enabled=1; fi

  trap rollback_install EXIT

  install_journal=()
  install_journal[schemaVersion]='3'
  install_journal[operation]='install'
  install_journal[transactionDir]="$install_transaction_dir"
  install_journal[hadManifest]="$([[ -n "$old_manifest_sha" ]] && printf 1 || printf 0)"
  install_journal[oldManifestSha256]="$old_manifest_sha"
  install_journal[newK3sUnit]="$k3s_unit"
  install_journal[newPodmanUnit]="$podman_unit"
  install_journal[newBundle]="$bundle"
  install_journal[k3sVersion]="$k3s_version"
  install_journal[podmanVersion]="$podman_version"
  install_journal[uid]="$uid"
  install_journal[gid]="$gid"
  install_journal[home]="$home"
  install_journal[userConfig]="$user_config"
  install_journal[internalPreexisting]="$internal_config_preexisting"
  install_journal[userPreexisting]="$user_config_preexisting"
  install_journal[oldK3sUnit]="$old_k3s_unit"
  install_journal[oldPodmanUnit]="$old_podman_unit"
  install_journal[oldBundle]="$old_bundle"
  install_journal[oldGeneration]="$old_generation"
  install_journal[oldK3sActive]="$old_k3s_active"
  install_journal[oldPodmanActive]="$old_podman_active"
  install_journal[oldK3sEnabled]="$old_k3s_enabled"
  install_journal[oldPodmanEnabled]="$old_podman_enabled"
  install_journal[expectedSourceRevision]=''
  install_journal[expectedLockSha256]=''
  install_journal[expectedUserSha256]=''
  install_journal[expectedInternalSha256]=''
  install_journal[expectedGeneration]=''
  write_install_journal preparing
  if [[ "$test_mode" == '1' ]]; then
    install -d -m 700 -- "$install_transaction_dir"
  else
    install -d -m 700 -o 0 -g 0 -- "$install_transaction_dir"
  fi
  if [[ "$internal_config_preexisting" -eq 1 ]]; then
    cp --preserve=mode,ownership -- "$internal_kubeconfig" "$install_transaction_dir/internal-kubeconfig"
    chmod 600 -- "$install_transaction_dir/internal-kubeconfig"
  fi
  if [[ "$user_config_preexisting" -eq 1 ]]; then
    cp --preserve=mode,ownership -- "$user_config" "$install_transaction_dir/user-kubeconfig"
    chmod 600 -- "$install_transaction_dir/user-kubeconfig"
  fi
  write_install_journal applying

  if [[ "$test_mode" != '1' ]]; then
    install -d -m 700 -o 0 -g 0 -- "$metadata_dir"
    install -d -m 700 -o 0 -g 0 -- "$k3s_data"
    install -d -m 700 -o "$uid" -g "$gid" -- "$podman_data"
  else
    mkdir -p -- "$metadata_dir" "$k3s_data" "$podman_data"
  fi
  ensure_rootless_user_namespace "$uid"
  ensure_rootless_uidmap_helpers
  write_data_ownership "$k3s_version" "$selected_endpoint" "$(id -u)" "$(id -g)"

  generation="$(activate_profile_bundle "$bundle")"
  replace_unit_link "$k3s_unit_link" "$k3s_unit" "$old_k3s_unit"
  replace_unit_link "$podman_unit_link" "$podman_unit" "$old_podman_unit"
  systemctl_run daemon-reload
  systemctl_run enable "$k3s_service"
  systemctl_run enable "$podman_service"
  if [[ -n "$old_k3s_unit" && "$old_k3s_unit" != "$k3s_unit" ]]; then
    systemctl_run restart "$k3s_service"
  else
    systemctl_run start "$k3s_service"
  fi
  if [[ -n "$old_podman_unit" && "$old_podman_unit" != "$podman_unit" ]]; then
    systemctl_run restart "$podman_service"
  else
    systemctl_run start "$podman_service"
  fi

  wait_for_local_readiness 1 1 "$selected_endpoint" \
    || fail 'k3s node or ACE rootless Podman API did not become ready'

  require_owned_file "$internal_kubeconfig" "$(id -u)" 600
  internal_sha="$(file_sha256 "$internal_kubeconfig")"
  user_config="$(install_user_kubeconfig "$uid" "$gid" "$home")"
  user_sha="$(file_sha256 "$user_config")"

  local manifest_content
  manifest_content="$(manifest_body "$source_revision" "$lock_sha" "$k3s_unit" "$podman_unit" "$bundle" "$generation" \
    "$k3s_version" "$podman_version" "$uid" "$gid" "$home" "$user_config" "$user_sha" "$internal_sha")"
  install_journal[expectedSourceRevision]="$source_revision"
  install_journal[expectedLockSha256]="$lock_sha"
  install_journal[expectedUserSha256]="$user_sha"
  install_journal[expectedInternalSha256]="$internal_sha"
  install_journal[expectedGeneration]="$generation"
  write_install_journal committing
  write_checksummed_file "$ownership_record" "$manifest_content" 600 "$(id -u)" "$(id -g)"
  clean_install_transaction
  # Retain Nix generations. Do not remove the prior closure after only
  # host-service readiness; Helm and workload acceptance happen separately.
  trap - EXIT
  printf 'ACE local services are ready; kubeconfig: %s\n' "$user_config"
}

# Verify the existing root-owned manifest before any Helm mutation. Return
# only the expected digest; the unprivileged caller snapshots and checks the
# exact kubeconfig bytes used by Helm and kubectl.
verify_helm_target() {
  [[ "$#" -eq 3 ]] || fail 'verify-helm-target requires the operator uid/gid and home path'
  local uid="$1" gid="$2" home="$3"
  validate_home "$uid" "$gid" "$home"
  [[ ! -e "$install_record" && ! -L "$install_record" && ! -e "$uninstall_record" && ! -L "$uninstall_record" ]] \
    || fail 'an interrupted lifecycle transaction must be reconciled before Helm changes'
  read_ownership_record "$(id -u)" || fail 'Helm target has no valid ACE ownership manifest'
  [[ "${manifest_uid}" == "$uid" && "${manifest_gid}" == "$gid" && "${manifest[home]}" == "$home" ]] \
    || fail 'only the recorded operator may manage ACE Helm releases'
  validate_manifest_resources "$home/.config/ace/local-kubeconfig" "$(id -u)" >/dev/null
  printf '%s\n' "${manifest[userKubeconfigSha256]}"
}

uninstall_legacy_docker_environment() {
  local operator_uid="$1" owner_uid="$2" allow_missing="$3"
  local k3s_link_present=0 docker_link_present=0 k3s_was_active=0
  podman_service="$legacy_docker_service"
  validate_data_ownership "${manifest[k3sVersion]}" "$owner_uid" \
    "unix:///run/ace-local-podman/${operator_uid}/podman.sock"
  if [[ "$allow_missing" -eq 0 ]]; then write_uninstall_journal stopping; fi

  if [[ -L "$k3s_unit_link" ]]; then k3s_link_present=1; fi
  if [[ -L "$legacy_docker_unit_link" ]]; then docker_link_present=1; fi
  if [[ "$k3s_link_present" -eq 1 && "$docker_link_present" -eq 1 ]]; then
    if systemctl_run is-active --quiet "$k3s_service"; then k3s_was_active=1; fi
    systemctl_run disable --now "$k3s_service" \
      || fail 'could not stop the ACE k3s service; no links, roots or data were removed'
    if ! systemctl_run disable --now "$legacy_docker_service"; then
      if [[ "$k3s_was_active" -eq 1 ]]; then systemctl_run start "$k3s_service" || true; fi
      fail 'could not stop the legacy ACE Docker readiness service; no links, roots or data were removed'
    fi
  elif systemctl_run is-active --quiet "$k3s_service" || systemctl_run is-active --quiet "$legacy_docker_service"; then
    fail 'a legacy ACE service is active while a managed unit link is missing; refusing uncertain cleanup'
  fi
  write_uninstall_journal cleaning
  if [[ "$k3s_link_present" -eq 1 ]]; then rm -f -- "$k3s_unit_link"; fi
  if [[ "$docker_link_present" -eq 1 ]]; then rm -f -- "$legacy_docker_unit_link"; fi
  systemctl_run daemon-reload
  remove_owned_profile
  if [[ -e "$internal_kubeconfig" || -L "$internal_kubeconfig" ]]; then rm -f -- "$internal_kubeconfig"; fi
  if [[ -e "$user_config" || -L "$user_config" ]]; then rm -f -- "$user_config"; fi
  rm -f -- "$ownership_record" "$uninstall_record"
  printf '%s\n' 'Legacy Docker readiness service removed; k3s state, legacy container data and shared Nix were preserved.'
}

uninstall_environment() {
  [[ "$#" -eq 3 ]] || fail 'uninstall requires the operator uid/gid and home path'
  local operator_uid="$1" operator_gid="$2" operator_home="$3" owner_uid
  owner_uid="$(id -u)"
  local user_config k3s_link_present=0 podman_link_present=0 k3s_was_active=0 allow_missing=0
  validate_home "$operator_uid" "$operator_gid" "$operator_home"
  podman_uid="$operator_uid"
  podman_home="$operator_home"
  podman_service="ace-local-podman@${operator_uid}.service"
  user_config="$operator_home/.config/ace/local-kubeconfig"
  if ! read_ownership_record "$owner_uid"; then
    if read_uninstall_journal; then
      [[ "${uninstall_journal[phase]}" == 'cleaning' ]] || fail 'uninstall journal is incomplete without its ownership manifest'
      if [[ -e "$k3s_unit_link" || -L "$k3s_unit_link" || -e "$podman_unit_link" || -L "$podman_unit_link" ]]; then
        fail 'service links remain after ownership metadata removal; refusing uncertain cleanup'
      fi
      if [[ -e "$profile_dir" || -L "$profile_dir" ]]; then fail 'native profile remains after ownership metadata removal; refusing uncertain cleanup'; fi
      if [[ -e "$internal_kubeconfig" || -L "$internal_kubeconfig" || -e "$user_config" || -L "$user_config" ]]; then
        fail 'generated kubeconfig remains after ownership metadata removal; refusing uncertain cleanup'
      fi
      if systemctl_run is-active --quiet "$k3s_service" || systemctl_run is-active --quiet "$podman_service"; then
        fail 'an ACE service is active after ownership metadata removal; refusing uncertain cleanup'
      fi
      rm -f -- "$uninstall_record"
      printf '%s\n' 'ACE local services are already absent; persistent data and the shared Nix installation were left untouched.'
      return 0
    fi
    if [[ -e "$k3s_unit_link" || -L "$k3s_unit_link" || -e "$podman_unit_link" || -L "$podman_unit_link" ]]; then
      fail 'ACE service link exists without a valid ownership manifest'
    fi
    if [[ -e "$profile_dir" || -L "$profile_dir" ]]; then fail 'ACE native profile exists without a valid ownership manifest'; fi
    if [[ -e "$internal_kubeconfig" || -L "$internal_kubeconfig" ]]; then fail 'ACE kubeconfig exists without a valid ownership manifest'; fi
    if [[ -e "$user_config" || -L "$user_config" ]]; then fail 'operator kubeconfig exists without a valid ownership manifest'; fi
    printf '%s\n' 'ACE local services are already absent; persistent data and the shared Nix installation were left untouched.'
    return 0
  fi

  [[ "${manifest_uid}" == "$operator_uid" && "${manifest_gid}" == "$operator_gid" \
    && "${manifest[home]}" == "$operator_home" ]] || fail 'only the recorded operator may remove this ACE kubeconfig'
  user_config="${manifest[userKubeconfig]}"
  if read_uninstall_journal; then
    [[ "${uninstall_journal[phase]}" == 'cleaning' ]] && allow_missing=1
  else
    allow_missing=0
  fi
  validate_manifest_resources "$user_config" "$owner_uid" "$allow_missing"
  if [[ "$manifest_schema" == '2' ]]; then
    uninstall_legacy_docker_environment "$operator_uid" "$owner_uid" "$allow_missing"
    return 0
  fi
  validate_data_ownership "${manifest[k3sVersion]}" "$owner_uid" \
    "unix:///run/ace-local-podman/${operator_uid}/podman.sock"
  if [[ "$allow_missing" -eq 0 ]]; then write_uninstall_journal stopping; fi

  if [[ -L "$k3s_unit_link" ]]; then k3s_link_present=1; fi
  if [[ -L "$podman_unit_link" ]]; then podman_link_present=1; fi
  if [[ "$k3s_link_present" -eq 1 && "$podman_link_present" -eq 1 ]]; then
    if systemctl_run is-active --quiet "$k3s_service"; then k3s_was_active=1; fi
    systemctl_run disable --now "$k3s_service" || fail 'could not stop the ACE k3s service; no links, roots or data were removed'
    if ! systemctl_run disable --now "$podman_service"; then
      if [[ "$k3s_was_active" -eq 1 ]]; then systemctl_run start "$k3s_service" || true; fi
      fail 'could not stop the ACE Podman service; no links, roots or data were removed'
    fi
  else
    if systemctl_run is-active --quiet "$k3s_service" || systemctl_run is-active --quiet "$podman_service"; then
      fail 'an ACE service is active while a managed unit link is missing; refusing uncertain cleanup'
    fi
  fi
  write_uninstall_journal cleaning

  if [[ "$k3s_link_present" -eq 1 ]]; then rm -f -- "$k3s_unit_link"; fi
  if [[ "$podman_link_present" -eq 1 ]]; then rm -f -- "$podman_unit_link"; fi
  systemctl_run daemon-reload
  remove_owned_profile
  if [[ -e "$internal_kubeconfig" || -L "$internal_kubeconfig" ]]; then rm -f -- "$internal_kubeconfig"; fi
  if [[ -e "$user_config" || -L "$user_config" ]]; then rm -f -- "$user_config"; fi
  rm -f -- "$ownership_record"
  rm -f -- "$uninstall_record"
  printf '%s\n' 'ACE services, unit links, native profile and generated kubeconfig were removed; k3s/Podman data and shared Nix were preserved.'
}


action="${1:-}"
shift || true
if [[ "$action" =~ ^(install|uninstall)$ ]]; then
  acquire_lifecycle_lock
  recover_interrupted_install
elif [[ "$action" == verify-helm-target ]]; then
  acquire_lifecycle_lock
else
  fail 'usage: ace-local-environment-manager install <source> <k3s-unit> <podman-unit> <uid> <gid> <home> <podman-endpoint> | uninstall | verify-helm-target <uid> <gid> <home>'
fi
declare -Ar MANAGER_ACTIONS=(
  [install]=install_environment
  [uninstall]=uninstall_environment
  [verify-helm-target]=verify_helm_target
)
"${MANAGER_ACTIONS[$action]}" "$@"
