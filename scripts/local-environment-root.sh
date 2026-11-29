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
run_host_kubectl() { command kubectl "$@"; }
run_test_docker() { "$test_root/bin/docker" "$@"; }
run_host_docker() { command docker "$@"; }
run_test_socket_check() { "$test_root/bin/socket-check" "$1"; }
run_host_socket_check() { [[ -S "$1" ]]; }

declare -Ar SYSTEMCTL_RUNNERS=([0]=run_host_systemctl [1]=run_test_systemctl)
declare -Ar KUBECTL_RUNNERS=([0]=run_host_kubectl [1]=run_test_kubectl)
declare -Ar DOCKER_RUNNERS=([0]=run_host_docker [1]=run_test_docker)
declare -Ar SOCKET_CHECKERS=([0]=run_host_socket_check [1]=run_test_socket_check)

systemctl_run() { "${SYSTEMCTL_RUNNERS[$test_mode]}" "$@"; }
kubectl_run() { "${KUBECTL_RUNNERS[$test_mode]}" "$@"; }
docker_run() { "${DOCKER_RUNNERS[$test_mode]}" "$@"; }
socket_exists() { "${SOCKET_CHECKERS[$test_mode]}" "$1"; }

readonly k3s_service='ace-local-k3s.service'
readonly docker_service='ace-local-docker.service'
k3s_unit_link="$(path_for /etc/systemd/system/ace-local-k3s.service)"
docker_unit_link="$(path_for /etc/systemd/system/ace-local-docker.service)"
k3s_data="$(path_for /var/lib/rancher/k3s)"
docker_data="$(path_for /var/lib/ace-local/docker)"
metadata_dir="$(path_for /var/lib/ace-local-environment)"
readonly ownership_record="$metadata_dir/ownership.manifest"
readonly uninstall_record="$metadata_dir/uninstall.transaction"
readonly install_record="$metadata_dir/install.transaction"
readonly install_transaction_dir="$metadata_dir/install.transaction.d"
readonly data_record="$metadata_dir/data-ownership.manifest"
readonly internal_kubeconfig="$k3s_data/ace-local.yaml"
gcroot_dir="$(path_for /nix/var/nix/gcroots/ace-local)"
lifecycle_lock_dir="$(path_for /run/lock)"
readonly lifecycle_lock_file="$lifecycle_lock_dir/ace-local-environment.lock"
readonly k3s_unit_link docker_unit_link k3s_data docker_data metadata_dir
readonly gcroot_dir lifecycle_lock_dir
umask 077

manifest_uid=''
manifest_gid=''
declare -A manifest=()
declare -A uninstall_journal=()
declare -A install_journal=()

declare -a CREATED_ROOTS=()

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
  if [[ -e "$gcroot_dir" || -L "$gcroot_dir" ]]; then
    require_private_owned_directory "$gcroot_dir" "$(id -u)"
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

validate_k3s_unit_output() {
  local unit_path="$1" exec_line binary expected
  exec_line="$(sed -n '/^ExecStart=/p' "$unit_path")"
  [[ "$exec_line" != *$'\n'* ]] || fail 'k3s unit must have exactly one ExecStart'
  binary="${exec_line#ExecStart=}"
  binary="${binary%% *}"
  expected="ExecStart=$binary server --data-dir=/var/lib/rancher/k3s --write-kubeconfig=/var/lib/rancher/k3s/ace-local.yaml --write-kubeconfig-mode=0600"
  [[ "$exec_line" == "$expected" && "$binary" == */bin/k3s ]] || fail 'k3s unit does not match the reviewed data and kubeconfig paths'
  [[ "$(grep -Fc 'Restart=always' "$unit_path")" == '1' ]] || fail 'k3s unit must declare Restart=always'
  [[ "$unit_path" == *-ace-local-k3s.service ]] || fail 'unexpected k3s unit output name'
  [[ -x "$binary" ]] || fail "service binary is not executable: $binary"
  K3S_BINARY="$binary"
  K3S_UNIT_PATH="$unit_path"
}
validate_docker_unit_output() {
  local unit_path="$1" exec_line binary expected
  exec_line="$(sed -n '/^ExecStart=/p' "$unit_path")"
  [[ "$exec_line" != *$'\n'* ]] || fail 'Docker unit must have exactly one ExecStart'
  binary="${exec_line#ExecStart=}"
  binary="${binary%% *}"
  expected="ExecStart=$binary --host=unix:///run/docker.sock info --format={{.ServerVersion}}"
  [[ "$exec_line" == "$expected" && "$binary" == */bin/docker ]] || fail 'Docker unit must check the existing system Docker API through /run/docker.sock'
  [[ "$(grep -Fc 'Type=oneshot' "$unit_path")" == '1' && "$(grep -Fc 'RemainAfterExit=yes' "$unit_path")" == '1' ]] \
    || fail 'Docker API readiness unit must be a successful oneshot check'
  grep -Fqx 'Requires=docker.service' "$unit_path" || fail 'Docker API readiness unit must require the existing system Docker service'
  ! grep -qE 'dockerd|data-root|exec-root|pidfile|tcp://' "$unit_path" || fail 'Docker API readiness unit must not manage a Docker daemon or storage'
  [[ "$unit_path" == *-ace-local-docker.service ]] || fail 'unexpected Docker unit output name'
  [[ -x "$binary" ]] || fail "service binary is not executable: $binary"
  DOCKER_BINARY="$binary"
  DOCKER_UNIT_PATH="$unit_path"
}
declare -Ar UNIT_OUTPUT_VALIDATORS=(
  [k3s]=validate_k3s_unit_output
  [docker]=validate_docker_unit_output
)
declare -Ar PINNED_UNIT_PATHS=(
  [k3s]="${ACE_LOCAL_EXPECTED_K3S_UNIT:-}"
  [docker]="${ACE_LOCAL_EXPECTED_DOCKER_UNIT:-}"
)
declare -Ar PINNED_UNIT_SHA256=(
  [k3s]="${ACE_LOCAL_EXPECTED_K3S_UNIT_SHA256:-}"
  [docker]="${ACE_LOCAL_EXPECTED_DOCKER_UNIT_SHA256:-}"
)
validate_unit_output() {
  local kind="$1" unit_path="$2" validator
  [[ "$kind" =~ ^(k3s|docker)$ ]] || fail "unknown unit kind: $kind"
  unit_path="$(store_path_for_unit "$unit_path")"
  if [[ "$test_mode" != '1' ]]; then
    [[ "$unit_path" == "${PINNED_UNIT_PATHS[$kind]}" \
      && "$(file_sha256 "$unit_path")" == "${PINNED_UNIT_SHA256[$kind]}" ]] \
      || fail "$kind unit is not the exact pinned Nix flake output"
  fi
  validator="${UNIT_OUTPUT_VALIDATORS[$kind]}"
  "$validator" "$unit_path"
}

read_k3s_unit_version() {
  local version_line="$1" version
  version="$(awk '{print $3}' <<<"$version_line")"
  [[ "$version" == v*+k3s* ]] || fail 'unrecognized k3s version output'
  printf '%s\n' "$version"
}
read_docker_unit_version() {
  local version_line="$1" version
  version="$(awk '{gsub(/,/, "", $3); print $3}' <<<"$version_line")"
  [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail 'unrecognized Docker version output'
  printf '%s\n' "$version"
}
declare -Ar UNIT_VERSION_READERS=(
  [k3s]=read_k3s_unit_version
  [docker]=read_docker_unit_version
)
unit_version() {
  local kind="$1" binary="$2" version_line reader
  [[ "$kind" =~ ^(k3s|docker)$ ]] || fail "unknown unit kind: $kind"
  version_line="$("$binary" --version 2>/dev/null | head -n 1)" || fail "cannot read $kind binary version"
  reader="${UNIT_VERSION_READERS[$kind]}"
  "$reader" "$version_line"
}
root_path_for() {
  local kind="$1" unit_path="$2" digest
  digest="$(printf '%s' "$unit_path" | sha256sum | awk '{print $1}')"
  printf '%s/%s-%s\n' "$gcroot_dir" "$kind" "$digest"
}

validate_gcroot() {
  local root_path="$1" unit_path="$2" kind="$3" expected
  expected="$(root_path_for "$kind" "$unit_path")"
  [[ "$root_path" == "$expected" && -L "$root_path" ]] || fail "missing or unexpected Nix GC root: $root_path"
  [[ "$(realpath -e -- "$root_path")" == "$unit_path" ]] || fail "Nix GC root points at a different closure: $root_path"
}

add_gcroot() {
  local kind="$1" unit_path="$2" root_path
  root_path="$(root_path_for "$kind" "$unit_path")"
  mkdir -p -- "$gcroot_dir"
  require_private_owned_directory "$gcroot_dir" "$(id -u)"
  if [[ -e "$root_path" || -L "$root_path" ]]; then
    validate_gcroot "$root_path" "$unit_path" "$kind"
  else
    ln -s -- "$unit_path" "$root_path"
    CREATED_ROOTS+=("$root_path")
  fi
  printf '%s\n' "$root_path"
}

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

validate_legacy_data_ownership() {
  local expected_k3s="$1" manifest_name="$2"
  local -n data_manifest_ref="$manifest_name"
  [[ "${data_manifest_ref[k3sVersion]:-}" == "$expected_k3s" \
    && "${data_manifest_ref[dockerVersion]:-}" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] \
    || fail 'legacy persistent data ownership record does not match the pinned k3s state'
}
validate_current_data_ownership() {
  local expected_k3s="$1" manifest_name="$2"
  local -n data_manifest_ref="$manifest_name"
  [[ "${data_manifest_ref[k3sVersion]:-}" == "$expected_k3s" \
    && "${data_manifest_ref[dockerEndpoint]:-}" == 'unix:///run/docker.sock' \
    && ( "${data_manifest_ref[legacyDockerVersion]:-}" == 'none' \
      || "${data_manifest_ref[legacyDockerVersion]:-}" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ) ]] \
    || fail 'persistent data was recorded for different k3s state or Docker endpoint; a reviewed migration is required'
}
declare -Ar DATA_OWNERSHIP_VALIDATORS=(
  [1]=validate_legacy_data_ownership
  [2]=validate_current_data_ownership
)
validate_data_ownership() {
  local expected_k3s="$1" owner_uid="$2" schema validator
  require_real_directory_or_absent "$k3s_data"
  require_real_directory_or_absent "$docker_data"
  if [[ -e "$data_record" || -L "$data_record" ]]; then
    require_owned_file "$data_record" "$owner_uid" 600
    local -A data_manifest=()
    read_checksummed_file "$data_record" data_manifest
    schema="${data_manifest[schemaVersion]:-}"
    [[ "$schema" =~ ^[12]$ ]] || fail 'unsupported persistent data ownership record schema'
    validator="${DATA_OWNERSHIP_VALIDATORS[$schema]}"
    "$validator" "$expected_k3s" data_manifest
  elif directory_has_entries "$k3s_data" || directory_has_entries "$docker_data"; then
    fail 'existing k3s or Docker data has no ACE ownership/version record; refusing to adopt it'
  fi
}

write_data_ownership() {
  local k3s_version="$1" uid="$2" gid="$3" body legacy_docker_version='none'
  if [[ -e "$data_record" || -L "$data_record" ]]; then
    local -A data_manifest=()
    require_owned_file "$data_record" "$uid" 600
    read_checksummed_file "$data_record" data_manifest
    if [[ "${data_manifest[schemaVersion]:-}" == '2' ]]; then
      return 0
    fi
    legacy_docker_version="${data_manifest[dockerVersion]}"
  fi
  body="$(printf 'schemaVersion=2\nk3sVersion=%s\ndockerEndpoint=unix:///run/docker.sock\nlegacyDockerVersion=%s\n' \
    "$k3s_version" "$legacy_docker_version")"
  write_checksummed_file "$data_record" "$body" 600 "$uid" "$gid"
}

read_ownership_record() {
  local owner_uid="$1"
  if [[ ! -e "$ownership_record" && ! -L "$ownership_record" ]]; then
    return 1
  fi
  require_owned_file "$ownership_record" "$owner_uid" 600
  read_checksummed_file "$ownership_record" manifest
  [[ "${manifest[schemaVersion]:-}" == '1' ]] || fail 'unsupported ownership manifest schema'
  for key in sourceRevision lockSha256 k3sUnit dockerUnit k3sRoot dockerRoot k3sVersion dockerVersion uid gid home userKubeconfig userKubeconfigSha256 internalKubeconfigSha256 retiredRoots; do
    [[ -n "${manifest[$key]+present}" ]] || fail "ownership manifest is missing $key"
  done
  [[ "${manifest[lockSha256]}" =~ ^[a-f0-9]{64}$ ]] || fail 'malformed flake.lock checksum in ownership manifest'
  [[ "${manifest[sourceRevision]}" == 'unknown' || "${manifest[sourceRevision]}" =~ ^[a-f0-9]{40}$ ]] || fail 'malformed source revision in ownership manifest'
  [[ "${manifest[retiredRoots]}" != *$'\n'* ]] || fail 'malformed retained GC root list'
  manifest_uid="${manifest[uid]}"
  manifest_gid="${manifest[gid]}"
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
  [[ "${install_journal[schemaVersion]:-}" == '1' \
    && "${install_journal[operation]:-}" == 'install' \
    && ( "${install_journal[phase]:-}" == 'preparing' \
      || "${install_journal[phase]:-}" == 'applying' \
      || "${install_journal[phase]:-}" == 'committing' ) ]] \
    || fail 'invalid ACE install transaction record'
  for key in transactionDir hadManifest oldManifestSha256 newK3sUnit newDockerUnit newK3sRoot newDockerRoot \
    k3sVersion dockerVersion uid gid home userConfig internalPreexisting userPreexisting oldK3sUnit oldDockerUnit \
    oldK3sRoot oldDockerRoot oldRetiredRoots oldK3sActive oldDockerActive oldK3sEnabled oldDockerEnabled \
    expectedSourceRevision expectedLockSha256 expectedUserSha256 expectedInternalSha256 expectedRetiredRoots; do
    [[ -n "${install_journal[$key]+present}" ]] || fail "install transaction record is missing $key"
  done
  [[ "${install_journal[transactionDir]}" == "$install_transaction_dir" \
    && "${install_journal[hadManifest]}" =~ ^[01]$ \
    && "${install_journal[internalPreexisting]}" =~ ^[01]$ \
    && "${install_journal[userPreexisting]}" =~ ^[01]$ \
    && "${install_journal[oldK3sActive]}" =~ ^[01]$ \
    && "${install_journal[oldDockerActive]}" =~ ^[01]$ \
    && "${install_journal[oldK3sEnabled]}" =~ ^[01]$ \
    && "${install_journal[oldDockerEnabled]}" =~ ^[01]$ ]] || fail 'malformed ACE install transaction flags or path'
  [[ "${install_journal[uid]}" =~ ^[0-9]+$ && "${install_journal[gid]}" =~ ^[0-9]+$ \
    && "${install_journal[home]}" == /* && "${install_journal[home]}" != *$'\n'* \
    && "${install_journal[userConfig]}" == "${install_journal[home]}/.config/ace/local-kubeconfig" ]] \
    || fail 'malformed ACE install transaction operator identity'
  local store_prefix
  if [[ "$test_mode" == '1' ]]; then store_prefix="$test_root/nix/store/"; else store_prefix='/nix/store/'; fi
  [[ "${install_journal[newK3sUnit]}" == "$store_prefix"*-ace-local-k3s.service \
    && "${install_journal[newDockerUnit]}" == "$store_prefix"*-ace-local-docker.service \
    && "${install_journal[newK3sRoot]}" == "$(root_path_for k3s "${install_journal[newK3sUnit]}")" \
    && "${install_journal[newDockerRoot]}" == "$(root_path_for docker "${install_journal[newDockerUnit]}")" ]] \
    || fail 'malformed ACE install transaction unit or GC root path'
  if [[ "${install_journal[hadManifest]}" == '1' ]]; then
    [[ "${install_journal[oldManifestSha256]}" =~ ^[a-f0-9]{64}$ \
      && "${install_journal[oldK3sUnit]}" == "$store_prefix"*-ace-local-k3s.service \
      && "${install_journal[oldDockerUnit]}" == "$store_prefix"*-ace-local-docker.service \
      && "${install_journal[oldK3sRoot]}" == "$(root_path_for k3s "${install_journal[oldK3sUnit]}")" \
      && "${install_journal[oldDockerRoot]}" == "$(root_path_for docker "${install_journal[oldDockerUnit]}")" ]] \
      || fail 'malformed prior generation in ACE install transaction record'
  else
    [[ -z "${install_journal[oldManifestSha256]}${install_journal[oldK3sUnit]}${install_journal[oldDockerUnit]}" \
      && -z "${install_journal[oldK3sRoot]}${install_journal[oldDockerRoot]}${install_journal[oldRetiredRoots]}" ]] \
      || fail 'unexpected prior generation in new ACE install transaction'
    [[ "${install_journal[oldK3sActive]}${install_journal[oldDockerActive]}${install_journal[oldK3sEnabled]}${install_journal[oldDockerEnabled]}" == '0000' ]] \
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
}

write_install_journal() {
  local phase="$1" body
  [[ "$phase" == 'preparing' || "$phase" == 'applying' || "$phase" == 'committing' ]] \
    || fail 'invalid install transaction phase'
  install_journal[phase]="$phase"
  body="$(printf 'schemaVersion=1\noperation=install\nphase=%s\ntransactionDir=%s\nhadManifest=%s\noldManifestSha256=%s\nnewK3sUnit=%s\nnewDockerUnit=%s\nnewK3sRoot=%s\nnewDockerRoot=%s\nk3sVersion=%s\ndockerVersion=%s\nuid=%s\ngid=%s\nhome=%s\nuserConfig=%s\ninternalPreexisting=%s\nuserPreexisting=%s\noldK3sUnit=%s\noldDockerUnit=%s\noldK3sRoot=%s\noldDockerRoot=%s\noldRetiredRoots=%s\noldK3sActive=%s\noldDockerActive=%s\noldK3sEnabled=%s\noldDockerEnabled=%s\nexpectedSourceRevision=%s\nexpectedLockSha256=%s\nexpectedUserSha256=%s\nexpectedInternalSha256=%s\nexpectedRetiredRoots=%s\n' \
    "${install_journal[phase]}" "${install_journal[transactionDir]}" "${install_journal[hadManifest]}" \
    "${install_journal[oldManifestSha256]}" "${install_journal[newK3sUnit]}" "${install_journal[newDockerUnit]}" \
    "${install_journal[newK3sRoot]}" "${install_journal[newDockerRoot]}" "${install_journal[k3sVersion]}" \
    "${install_journal[dockerVersion]}" "${install_journal[uid]}" "${install_journal[gid]}" "${install_journal[home]}" \
    "${install_journal[userConfig]}" "${install_journal[internalPreexisting]}" "${install_journal[userPreexisting]}" \
    "${install_journal[oldK3sUnit]}" "${install_journal[oldDockerUnit]}" "${install_journal[oldK3sRoot]}" \
    "${install_journal[oldDockerRoot]}" "${install_journal[oldRetiredRoots]}" "${install_journal[oldK3sActive]}" \
    "${install_journal[oldDockerActive]}" "${install_journal[oldK3sEnabled]}" "${install_journal[oldDockerEnabled]}" \
    "${install_journal[expectedSourceRevision]}" "${install_journal[expectedLockSha256]}" \
    "${install_journal[expectedUserSha256]}" "${install_journal[expectedInternalSha256]}" \
    "${install_journal[expectedRetiredRoots]}")"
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
    && "${manifest[dockerUnit]}" == "${install_journal[newDockerUnit]}" \
    && "${manifest[k3sRoot]}" == "${install_journal[newK3sRoot]}" \
    && "${manifest[dockerRoot]}" == "${install_journal[newDockerRoot]}" \
    && "${manifest[k3sVersion]}" == "${install_journal[k3sVersion]}" \
    && "${manifest[dockerVersion]}" == "${install_journal[dockerVersion]}" \
    && "${manifest[uid]}" == "${install_journal[uid]}" \
    && "${manifest[gid]}" == "${install_journal[gid]}" \
    && "${manifest[home]}" == "${install_journal[home]}" \
    && "${manifest[userKubeconfig]}" == "${install_journal[userConfig]}" \
    && "${manifest[sourceRevision]}" == "${install_journal[expectedSourceRevision]}" \
    && "${manifest[lockSha256]}" == "${install_journal[expectedLockSha256]}" \
    && "${manifest[userKubeconfigSha256]}" == "${install_journal[expectedUserSha256]}" \
    && "${manifest[internalKubeconfigSha256]}" == "${install_journal[expectedInternalSha256]}" \
    && "${manifest[retiredRoots]}" == "${install_journal[expectedRetiredRoots]}" ]]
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
  local root_path old_roots current_target kind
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
    validate_gcroot "${install_journal[oldK3sRoot]}" "${install_journal[oldK3sUnit]}" k3s
    validate_gcroot "${install_journal[oldDockerRoot]}" "${install_journal[oldDockerUnit]}" docker
    restore_install_link "$k3s_unit_link" "${install_journal[newK3sUnit]}" "${install_journal[oldK3sUnit]}"
    restore_install_link "$docker_unit_link" "${install_journal[newDockerUnit]}" "${install_journal[oldDockerUnit]}"
    systemctl_run daemon-reload
    reconcile_previous_service_state "$k3s_service" "${install_journal[oldK3sActive]}" "${install_journal[oldK3sEnabled]}"
    reconcile_previous_service_state "$docker_service" "${install_journal[oldDockerActive]}" "${install_journal[oldDockerEnabled]}"
  else
    if systemctl_run is-active --quiet "$k3s_service"; then systemctl_run stop "$k3s_service"; fi
    if systemctl_run is-active --quiet "$docker_service"; then systemctl_run stop "$docker_service"; fi
    if systemctl_run is-enabled --quiet "$k3s_service"; then systemctl_run disable "$k3s_service"; fi
    if systemctl_run is-enabled --quiet "$docker_service"; then systemctl_run disable "$docker_service"; fi
    restore_install_link "$k3s_unit_link" "${install_journal[newK3sUnit]}" ''
    restore_install_link "$docker_unit_link" "${install_journal[newDockerUnit]}" ''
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

  old_roots=",${install_journal[oldK3sRoot]},${install_journal[oldDockerRoot]},${install_journal[oldRetiredRoots]},"
  for root_path in "${install_journal[newK3sRoot]}" "${install_journal[newDockerRoot]}"; do
    [[ "$old_roots" == *",$root_path,"* ]] && continue
    if [[ -e "$root_path" || -L "$root_path" ]]; then
      [[ -L "$root_path" ]] || fail "new ACE GC root became an unrelated file during interrupted install: $root_path"
      current_target="$(readlink -- "$root_path")"
      [[ "$current_target" == "${install_journal[newK3sUnit]}" || "$current_target" == "${install_journal[newDockerUnit]}" ]] \
        || fail "new ACE GC root changed target during interrupted install: $root_path"
      rm -f -- "$root_path"
    fi
  done
  if [[ -d "$gcroot_dir" ]] && ! directory_has_entries "$gcroot_dir"; then rmdir -- "$gcroot_dir"; fi
  clean_install_transaction
}

validate_manifest_resources() {
  local user_config="$1" owner_uid="$2" allow_missing='0'
  local recorded_k3s_version recorded_docker_version root_path target kind
  if [[ "$#" -ge 3 ]]; then allow_missing="$3"; fi
  [[ "${manifest[userKubeconfig]}" == "$user_config" ]] || fail 'ownership manifest kubeconfig identity differs from this operator'
  validate_unit_output k3s "${manifest[k3sUnit]}"
  recorded_k3s_version="$(unit_version k3s "$K3S_BINARY")"
  validate_unit_output docker "${manifest[dockerUnit]}"
  recorded_docker_version="$(unit_version docker "$DOCKER_BINARY")"
  [[ "${manifest[k3sVersion]}" == "$recorded_k3s_version" ]] || fail 'recorded k3s binary version does not match its rooted unit'
  [[ "${manifest[dockerVersion]}" == "$recorded_docker_version" ]] || fail 'recorded Docker binary version does not match its rooted unit'

  if [[ -e "$k3s_unit_link" || -L "$k3s_unit_link" ]]; then
    check_unit_link "$k3s_unit_link" "${manifest[k3sUnit]}"
  elif [[ "$allow_missing" != '1' ]]; then
    fail "managed systemd link is missing: $k3s_unit_link"
  fi
  if [[ -e "$docker_unit_link" || -L "$docker_unit_link" ]]; then
    check_unit_link "$docker_unit_link" "${manifest[dockerUnit]}"
  elif [[ "$allow_missing" != '1' ]]; then
    fail "managed systemd link is missing: $docker_unit_link"
  fi
  if [[ -e "${manifest[k3sRoot]}" || -L "${manifest[k3sRoot]}" ]]; then
    validate_gcroot "${manifest[k3sRoot]}" "${manifest[k3sUnit]}" k3s
  elif [[ "$allow_missing" != '1' ]]; then
    fail "managed k3s Nix GC root is missing: ${manifest[k3sRoot]}"
  fi
  if [[ -e "${manifest[dockerRoot]}" || -L "${manifest[dockerRoot]}" ]]; then
    validate_gcroot "${manifest[dockerRoot]}" "${manifest[dockerUnit]}" docker
  elif [[ "$allow_missing" != '1' ]]; then
    fail "managed Docker Nix GC root is missing: ${manifest[dockerRoot]}"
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

  if [[ -n "${manifest[retiredRoots]}" ]]; then
    local -a retired_array=()
    IFS=',' read -r -a retired_array <<<"${manifest[retiredRoots]}"
    for root_path in "${retired_array[@]}"; do
      if [[ ! -e "$root_path" && ! -L "$root_path" ]]; then
        continue
      fi
      [[ -L "$root_path" ]] || fail "retained Nix GC root is not a symlink: $root_path"
      target="$(realpath -e -- "$root_path")"
      case "$(basename -- "$root_path")" in
        k3s-*) kind=k3s ;;
        docker-*) kind=docker ;;
        *) fail "unexpected retained GC root name: $root_path" ;;
      esac
      validate_gcroot "$root_path" "$target" "$kind"
    done
  fi
}

manifest_body() {
  local source_revision="$1" lock_sha="$2" k3s_unit="$3" docker_unit="$4" k3s_root="$5" docker_root="$6"
  local k3s_version="$7" docker_version="$8" uid="$9" gid="${10}" home="${11}" user_config="${12}"
  local user_sha="${13}" internal_sha="${14}" retired_roots="${15}"
  printf 'schemaVersion=1\nsourceRevision=%s\nlockSha256=%s\nk3sUnit=%s\ndockerUnit=%s\nk3sRoot=%s\ndockerRoot=%s\nk3sVersion=%s\ndockerVersion=%s\nuid=%s\ngid=%s\nhome=%s\nuserKubeconfig=%s\nuserKubeconfigSha256=%s\ninternalKubeconfigSha256=%s\nretiredRoots=%s\n' \
    "$source_revision" "$lock_sha" "$k3s_unit" "$docker_unit" "$k3s_root" "$docker_root" "$k3s_version" "$docker_version" \
    "$uid" "$gid" "$home" "$user_config" "$user_sha" "$internal_sha" "$retired_roots"
}

remove_owned_gcroot() {
  local root_path="$1" unit_path="$2" kind="$3"
  if [[ -e "$root_path" || -L "$root_path" ]]; then
    validate_gcroot "$root_path" "$unit_path" "$kind"
    rm -f -- "$root_path"
  fi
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
  [[ "$#" -eq 8 ]] || fail 'install requires source root, two unit outputs, operator uid/gid/home, selected Docker endpoint and source revision'
  local source_root="$1" requested_k3s_unit="$2" requested_docker_unit="$3" uid="$4" gid="$5" home="$6" selected_endpoint="$7" source_revision="$8"
  local k3s_version docker_version lock_sha source_revision user_config user_sha internal_sha k3s_root docker_root
  local old_k3s_unit='' old_docker_unit='' old_k3s_root='' old_docker_root=''
  local old_k3s_version='' previous_retired='' retired_roots='' endpoint_path old_manifest_sha=''
  local internal_config_preexisting=0
  local user_config_preexisting=0 old_k3s_active=0 old_docker_active=0 old_k3s_enabled=0 old_docker_enabled=0
  local -a old_retired=()

  [[ -d "$source_root" && ! -L "$source_root" ]] || fail 'source root must be an existing non-symlink directory'
  source_root="$(realpath -e -- "$source_root")"
  [[ -f "$source_root/flake.lock" && ! -L "$source_root/flake.lock" ]] || fail 'source root has no regular flake.lock'
  [[ "$uid" =~ ^[0-9]+$ && "$gid" =~ ^[0-9]+$ ]] || fail 'operator uid/gid must be numeric'
  validate_home "$uid" "$gid" "$home"
  lock_sha="$(file_sha256 "$source_root/flake.lock")"
  [[ "$source_revision" == 'unknown' || "$source_revision" =~ ^[a-f0-9]{40}$ ]] || fail 'invalid source revision'

  validate_unit_output k3s "$requested_k3s_unit"
  k3s_version="$(unit_version k3s "$K3S_BINARY")"
  local k3s_unit="$K3S_UNIT_PATH"
  validate_unit_output docker "$requested_docker_unit"
  docker_version="$(unit_version docker "$DOCKER_BINARY")"
  local docker_unit="$DOCKER_UNIT_PATH"

  if [[ "$test_mode" != '1' ]]; then
    [[ -d /run/systemd/system ]] || fail 'systemd is not running'
    timeout 5s /usr/bin/systemctl --system show --property=Version --value >/dev/null \
      || fail 'systemd system manager did not respond within five seconds'
  fi

  [[ -n "$selected_endpoint" ]] || selected_endpoint='unix:///run/docker.sock'
  [[ "$selected_endpoint" == 'unix:///run/docker.sock' ]] \
    || fail 'this local environment uses the existing system Docker socket at unix:///run/docker.sock'
  endpoint_path="${selected_endpoint#unix://}"
  socket_exists "$endpoint_path" || fail 'the system Docker endpoint is not a local Unix socket'
  if [[ "$test_mode" != '1' ]]; then
    if /usr/bin/systemctl is-active --quiet k3s.service; then
      fail 'an unrelated k3s.service is active and owns the shared k3s data root'
    fi
  else
    if systemctl_run is-active --quiet k3s.service; then fail 'unrelated k3s.service is active'; fi
  fi

  mkdir -p -- "$(dirname -- "$k3s_unit_link")" "$(dirname -- "$docker_unit_link")"
  require_owned_directory "$(dirname -- "$k3s_unit_link")" "$(id -u)"
  require_owned_directory "$(dirname -- "$docker_unit_link")" "$(id -u)"
  require_real_directory_or_absent "$metadata_dir"
  if [[ -d "$metadata_dir" ]]; then require_private_owned_directory "$metadata_dir" "$(id -u)"; fi
  if [[ -d "$gcroot_dir" ]]; then require_private_owned_directory "$gcroot_dir" "$(id -u)"; fi

  if read_ownership_record "$(id -u)"; then
    old_manifest_sha="$(file_sha256 "$ownership_record")"
    [[ "${manifest[uid]}" == "$uid" && "${manifest[gid]}" == "$gid" && "${manifest[home]}" == "$home" ]] \
      || fail 'active installation belongs to a different operator identity'
    old_k3s_unit="${manifest[k3sUnit]}"
    old_docker_unit="${manifest[dockerUnit]}"
    old_k3s_root="${manifest[k3sRoot]}"
    old_docker_root="${manifest[dockerRoot]}"
    old_k3s_version="${manifest[k3sVersion]}"
    previous_retired="${manifest[retiredRoots]}"
    validate_manifest_resources "$home/.config/ace/local-kubeconfig" "$(id -u)"
    [[ "$old_k3s_version" == "$k3s_version" ]] \
      || fail 'k3s version change against existing cluster data requires a separately reviewed migration'
  else
    ensure_unit_path_free_or_owned "$k3s_unit_link" ''
    ensure_unit_path_free_or_owned "$docker_unit_link" ''
    if systemctl_run is-active --quiet "$k3s_service"; then fail 'ACE k3s service is active without an ownership manifest'; fi
    if systemctl_run is-active --quiet "$docker_service"; then fail 'ACE Docker service is active without an ownership manifest'; fi
    if systemctl_run is-enabled --quiet "$k3s_service"; then fail 'ACE k3s service is enabled without an ownership manifest'; fi
    if systemctl_run is-enabled --quiet "$docker_service"; then fail 'ACE Docker service is enabled without an ownership manifest'; fi
    if directory_has_entries "$gcroot_dir"; then fail 'ACE GC root directory contains entries without a valid ownership manifest'; fi
    if [[ -e "$internal_kubeconfig" || -L "$internal_kubeconfig" ]]; then fail 'ACE k3s kubeconfig path already exists without an ownership manifest'; fi
    user_config="$home/.config/ace/local-kubeconfig"
    if [[ -e "$user_config" || -L "$user_config" ]]; then fail 'ACE user kubeconfig path already exists without an ownership manifest'; fi
  fi

  ensure_unit_path_free_or_owned "$k3s_unit_link" "$old_k3s_unit"
  ensure_unit_path_free_or_owned "$docker_unit_link" "$old_docker_unit"
  validate_data_ownership "$k3s_version" "$(id -u)"
  if [[ -e "$internal_kubeconfig" ]]; then internal_config_preexisting=1; fi
  user_config="$home/.config/ace/local-kubeconfig"
  if [[ -e "$user_config" ]]; then user_config_preexisting=1; fi
  if [[ "$previous_retired" != '' ]]; then IFS=',' read -r -a old_retired <<<"$previous_retired"; fi

  if [[ -d "$metadata_dir" ]]; then
    require_owned_directory "$metadata_dir" "$(id -u)"
  else
    if [[ "$test_mode" == '1' ]]; then mkdir -p -- "$metadata_dir"; else install -d -m 700 -o 0 -g 0 -- "$metadata_dir"; fi
  fi
  [[ ! -e "$install_record" && ! -L "$install_record" ]] || fail 'an interrupted ACE install transaction must be recovered before installing'
  [[ ! -e "$install_transaction_dir" && ! -L "$install_transaction_dir" ]] \
    || fail 'an orphan ACE install transaction directory must be recovered before installing'
  if systemctl_run is-active --quiet "$k3s_service"; then old_k3s_active=1; fi
  if systemctl_run is-active --quiet "$docker_service"; then old_docker_active=1; fi
  if systemctl_run is-enabled --quiet "$k3s_service"; then old_k3s_enabled=1; fi
  if systemctl_run is-enabled --quiet "$docker_service"; then old_docker_enabled=1; fi

  CREATED_ROOTS=()
  trap rollback_install EXIT

  install_journal=()
  install_journal[schemaVersion]='1'
  install_journal[operation]='install'
  install_journal[transactionDir]="$install_transaction_dir"
  install_journal[hadManifest]="$([[ -n "$old_manifest_sha" ]] && printf 1 || printf 0)"
  install_journal[oldManifestSha256]="$old_manifest_sha"
  install_journal[newK3sUnit]="$k3s_unit"
  install_journal[newDockerUnit]="$docker_unit"
  install_journal[newK3sRoot]="$(root_path_for k3s "$k3s_unit")"
  install_journal[newDockerRoot]="$(root_path_for docker "$docker_unit")"
  install_journal[k3sVersion]="$k3s_version"
  install_journal[dockerVersion]="$docker_version"
  install_journal[uid]="$uid"
  install_journal[gid]="$gid"
  install_journal[home]="$home"
  install_journal[userConfig]="$user_config"
  install_journal[internalPreexisting]="$internal_config_preexisting"
  install_journal[userPreexisting]="$user_config_preexisting"
  install_journal[oldK3sUnit]="$old_k3s_unit"
  install_journal[oldDockerUnit]="$old_docker_unit"
  install_journal[oldK3sRoot]="$old_k3s_root"
  install_journal[oldDockerRoot]="$old_docker_root"
  install_journal[oldRetiredRoots]="$previous_retired"
  install_journal[oldK3sActive]="$old_k3s_active"
  install_journal[oldDockerActive]="$old_docker_active"
  install_journal[oldK3sEnabled]="$old_k3s_enabled"
  install_journal[oldDockerEnabled]="$old_docker_enabled"
  install_journal[expectedSourceRevision]=''
  install_journal[expectedLockSha256]=''
  install_journal[expectedUserSha256]=''
  install_journal[expectedInternalSha256]=''
  install_journal[expectedRetiredRoots]=''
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
    install -d -m 700 -o 0 -g 0 -- "$metadata_dir" "$gcroot_dir"
    install -d -m 700 -o 0 -g 0 -- "$k3s_data"
  else
    mkdir -p -- "$metadata_dir" "$gcroot_dir" "$k3s_data"
  fi
  write_data_ownership "$k3s_version" "$(id -u)" "$(id -g)"

  k3s_root="$(add_gcroot k3s "$k3s_unit")"
  docker_root="$(add_gcroot docker "$docker_unit")"
  replace_unit_link "$k3s_unit_link" "$k3s_unit" "$old_k3s_unit"
  replace_unit_link "$docker_unit_link" "$docker_unit" "$old_docker_unit"
  systemctl_run daemon-reload
  systemctl_run enable "$k3s_service"
  systemctl_run enable "$docker_service"
  if [[ -n "$old_k3s_unit" && "$old_k3s_unit" != "$k3s_unit" ]]; then
    systemctl_run restart "$k3s_service"
  else
    systemctl_run start "$k3s_service"
  fi
  if [[ -n "$old_docker_unit" && "$old_docker_unit" != "$docker_unit" ]]; then
    systemctl_run restart "$docker_service"
  else
    systemctl_run start "$docker_service"
  fi

  local ready=0 attempt node_state selected_docker_ready
  for ((attempt = 0; attempt < 60; attempt += 1)); do
    if systemctl_run is-active --quiet "$k3s_service" \
      && systemctl_run is-active --quiet "$docker_service"; then
      node_state="$(kubectl_run --kubeconfig "$internal_kubeconfig" get nodes --output='go-template={{len .items}}:{{range .items}}{{range .status.conditions}}{{if and (eq .type "Ready") (eq .status "True")}}READY{{end}}{{end}}{{end}}' 2>/dev/null || true)"
      selected_docker_ready=0
      if docker_run --host "$selected_endpoint" info --format '{{.ServerVersion}}' >/dev/null 2>&1; then
        selected_docker_ready=1
      fi
      if [[ "$node_state" == '1:READY' ]] && [[ "$selected_docker_ready" -eq 1 ]]; then
        ready=1
        break
      fi
    fi
    if [[ "$test_mode" == '1' ]]; then break; fi
    sleep 2
  done
  [[ "$ready" -eq 1 ]] || fail 'k3s node or existing system Docker API did not become ready'

  require_owned_file "$internal_kubeconfig" "$(id -u)" 600
  internal_sha="$(file_sha256 "$internal_kubeconfig")"
  user_config="$(install_user_kubeconfig "$uid" "$gid" "$home")"
  user_sha="$(file_sha256 "$user_config")"

  if [[ -n "$old_k3s_root" && "$old_k3s_root" != "$k3s_root" ]]; then retired_roots="$old_k3s_root"; fi
  if [[ -n "$old_docker_root" && "$old_docker_root" != "$docker_root" ]]; then
    retired_roots="${retired_roots:+$retired_roots,}$old_docker_root"
  fi
  for root_path in "${old_retired[@]}"; do
    [[ -n "$root_path" && "$root_path" != "$k3s_root" && "$root_path" != "$docker_root" ]] \
      || continue
    retired_roots="${retired_roots:+$retired_roots,}$root_path"
  done

  local manifest_content
  manifest_content="$(manifest_body "$source_revision" "$lock_sha" "$k3s_unit" "$docker_unit" "$k3s_root" "$docker_root" \
    "$k3s_version" "$docker_version" "$uid" "$gid" "$home" "$user_config" "$user_sha" "$internal_sha" "$retired_roots")"
  install_journal[expectedSourceRevision]="$source_revision"
  install_journal[expectedLockSha256]="$lock_sha"
  install_journal[expectedUserSha256]="$user_sha"
  install_journal[expectedInternalSha256]="$internal_sha"
  install_journal[expectedRetiredRoots]="$retired_roots"
  write_install_journal committing
  write_checksummed_file "$ownership_record" "$manifest_content" 600 "$(id -u)" "$(id -g)"
  clean_install_transaction

  if [[ -n "$retired_roots" ]]; then
    local -a retained_after_cleanup=()
    IFS=',' read -r -a old_retired <<<"$retired_roots"
    for root_path in "${old_retired[@]}"; do
      if [[ -L "$root_path" ]]; then
        target="$(realpath -e -- "$root_path")"
        if rm -f -- "$root_path"; then :; else retained_after_cleanup+=("$root_path"); fi
      fi
    done
    retired_roots="$(IFS=,; printf '%s' "${retained_after_cleanup[*]}")"
    manifest_content="$(manifest_body "$source_revision" "$lock_sha" "$k3s_unit" "$docker_unit" "$k3s_root" "$docker_root" \
      "$k3s_version" "$docker_version" "$uid" "$gid" "$home" "$user_config" "$user_sha" "$internal_sha" "$retired_roots")"
    write_checksummed_file "$ownership_record" "$manifest_content" 600 "$(id -u)" "$(id -g)"
    [[ -z "$retired_roots" ]] || printf '%s\n' 'warning: retained an old Nix GC root after a cleanup error' >&2
  fi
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

uninstall_environment() {
  [[ "$#" -eq 3 ]] || fail 'uninstall requires the operator uid/gid and home path'
  local operator_uid="$1" operator_gid="$2" operator_home="$3" owner_uid
  owner_uid="$(id -u)"
  local user_config root_path target kind k3s_link_present=0 docker_link_present=0 k3s_was_active=0 allow_missing=0
  validate_home "$operator_uid" "$operator_gid" "$operator_home"
  user_config="$operator_home/.config/ace/local-kubeconfig"
  if ! read_ownership_record "$owner_uid"; then
    if read_uninstall_journal; then
      [[ "${uninstall_journal[phase]}" == 'cleaning' ]] || fail 'uninstall journal is incomplete without its ownership manifest'
      if [[ -e "$k3s_unit_link" || -L "$k3s_unit_link" || -e "$docker_unit_link" || -L "$docker_unit_link" ]]; then
        fail 'service links remain after ownership metadata removal; refusing uncertain cleanup'
      fi
      if directory_has_entries "$gcroot_dir"; then fail 'Nix GC roots remain after ownership metadata removal; refusing uncertain cleanup'; fi
      if [[ -e "$internal_kubeconfig" || -L "$internal_kubeconfig" || -e "$user_config" || -L "$user_config" ]]; then
        fail 'generated kubeconfig remains after ownership metadata removal; refusing uncertain cleanup'
      fi
      if systemctl_run is-active --quiet "$k3s_service" || systemctl_run is-active --quiet "$docker_service"; then
        fail 'an ACE service is active after ownership metadata removal; refusing uncertain cleanup'
      fi
      rm -f -- "$uninstall_record"
      printf '%s\n' 'ACE local services are already absent; persistent data and the shared Nix installation were left untouched.'
      return 0
    fi
    if [[ -e "$k3s_unit_link" || -L "$k3s_unit_link" || -e "$docker_unit_link" || -L "$docker_unit_link" ]]; then
      fail 'ACE service link exists without a valid ownership manifest'
    fi
    if directory_has_entries "$gcroot_dir"; then fail 'ACE GC roots exist without a valid ownership manifest'; fi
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
  validate_data_ownership "${manifest[k3sVersion]}" "$owner_uid"
  if [[ "$allow_missing" -eq 0 ]]; then write_uninstall_journal stopping; fi

  if [[ -L "$k3s_unit_link" ]]; then k3s_link_present=1; fi
  if [[ -L "$docker_unit_link" ]]; then docker_link_present=1; fi
  if [[ "$k3s_link_present" -eq 1 && "$docker_link_present" -eq 1 ]]; then
    if systemctl_run is-active --quiet "$k3s_service"; then k3s_was_active=1; fi
    systemctl_run disable --now "$k3s_service" || fail 'could not stop the ACE k3s service; no links, roots or data were removed'
    if ! systemctl_run disable --now "$docker_service"; then
      if [[ "$k3s_was_active" -eq 1 ]]; then systemctl_run start "$k3s_service" || true; fi
      fail 'could not stop the ACE Docker service; no links, roots or data were removed'
    fi
  else
    if systemctl_run is-active --quiet "$k3s_service" || systemctl_run is-active --quiet "$docker_service"; then
      fail 'an ACE service is active while a managed unit link is missing; refusing uncertain cleanup'
    fi
  fi
  write_uninstall_journal cleaning

  if [[ "$k3s_link_present" -eq 1 ]]; then rm -f -- "$k3s_unit_link"; fi
  if [[ "$docker_link_present" -eq 1 ]]; then rm -f -- "$docker_unit_link"; fi
  systemctl_run daemon-reload
  remove_owned_gcroot "${manifest[k3sRoot]}" "${manifest[k3sUnit]}" k3s
  remove_owned_gcroot "${manifest[dockerRoot]}" "${manifest[dockerUnit]}" docker
  if [[ -n "${manifest[retiredRoots]}" ]]; then
    local -a retired_array=()
    IFS=',' read -r -a retired_array <<<"${manifest[retiredRoots]}"
    for root_path in "${retired_array[@]}"; do
      if [[ ! -e "$root_path" && ! -L "$root_path" ]]; then continue; fi
      target="$(realpath -e -- "$root_path")"
      case "$(basename -- "$root_path")" in
        k3s-*) kind=k3s ;;
        docker-*) kind=docker ;;
        *) fail 'unexpected retained root path' ;;
      esac
      remove_owned_gcroot "$root_path" "$target" "$kind"
    done
  fi
  if [[ -e "$internal_kubeconfig" || -L "$internal_kubeconfig" ]]; then rm -f -- "$internal_kubeconfig"; fi
  if [[ -e "$user_config" || -L "$user_config" ]]; then rm -f -- "$user_config"; fi
  rm -f -- "$ownership_record"
  rm -f -- "$uninstall_record"
  printf '%s\n' 'ACE services, unit links, GC roots and generated kubeconfig were removed; k3s/Docker data and shared Nix were preserved.'
}


action="${1:-}"
shift || true
if [[ "$action" =~ ^(install|uninstall)$ ]]; then
  acquire_lifecycle_lock
  recover_interrupted_install
elif [[ "$action" == verify-helm-target ]]; then
  acquire_lifecycle_lock
else
  fail 'usage: ace-local-environment-manager install <source> <k3s-unit> <docker-unit> <uid> <gid> <home> <docker-endpoint> | uninstall | verify-helm-target <uid> <gid> <home>'
fi
declare -Ar MANAGER_ACTIONS=(
  [install]=install_environment
  [uninstall]=uninstall_environment
  [verify-helm-target]=verify_helm_target
)
"${MANAGER_ACTIONS[$action]}" "$@"
