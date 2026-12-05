#!/usr/bin/env bash
set -euo pipefail

repository_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
readonly repository_root
test_uid="$(id -u)"
readonly test_uid
test_gid="$(id -g)"
readonly test_gid
declare -a test_roots=()
test_root=''
home_path=''
k3s_unit=''

fail() {
  printf 'FAIL: %s\n' "$*" >&2
  exit 1
}

assert_file() {
  [[ -f "$1" ]] || fail "expected file: $1"
}

assert_absent() {
  [[ ! -e "$1" && ! -L "$1" ]] || fail "expected path to be absent: $1"
}

assert_success() {
  local output
  if ! output="$("$@" 2>&1)"; then
    printf '%s\n' "$output" >&2
    fail "command failed: $*"
  fi
}

assert_failure_contains() {
  local expected="$1"
  shift
  local output
  if output="$("$@" 2>&1)"; then
    fail "command unexpectedly succeeded: $* output: $output"
  fi
  [[ "$output" == *"$expected"* ]] || fail "failure did not contain '$expected': $output"
}

make_service_bundle() {
  local digest
  digest="$(printf '%s\n' "$k3s_unit" | sha256sum | cut -c1-32)"
  ACE_LOCAL_TEST_SERVICE_BUNDLE="$test_root/nix/store/$digest-ace-local-services"
  export ACE_LOCAL_TEST_SERVICE_BUNDLE
  mkdir -p -- "$ACE_LOCAL_TEST_SERVICE_BUNDLE"
  ln -sfn -- "$k3s_unit" "$ACE_LOCAL_TEST_SERVICE_BUNDLE/ace-local-k3s.service"
}

new_case() {
  test_root="$(mktemp -d /tmp/ace-local-environment-test.XXXXXX)"
  test_roots+=("$test_root")
  home_path="$test_root/operator-home"
  mkdir -p "$home_path" "$test_root/bin" "$test_root/nix/store" \
    "$test_root/etc/systemd/system" "$test_root/var/lib" "$test_root/run"

  local k3s_store="$test_root/nix/store/01234567890123456789012345678901-k3s"
  mkdir -p "$k3s_store/bin"
  cat >"$k3s_store/bin/k3s" <<'K3S'
#!/usr/bin/env bash
printf '%s\n' 'k3s version v1.37.0+k3s1 (test) go version go1.27.4'
K3S
  chmod 755 "$k3s_store/bin/k3s"

  k3s_unit="$test_root/nix/store/21234567890123456789012345678901-ace-local-k3s.service"
  cat >"$k3s_unit" <<UNIT
[Service]
ExecStart=$k3s_store/bin/k3s server --data-dir=/var/lib/rancher/k3s --write-kubeconfig=/var/lib/rancher/k3s/ace-local.yaml --write-kubeconfig-mode=0600
Restart=always
UNIT
  # The fixture simulates immutable Nix object metadata, not systemd parsing.
  printf '%s\n' 'v1.37.0+k3s1' >"$k3s_unit.version"
  sha256sum -- "$k3s_unit" | awk '{print $1}' >"$k3s_unit.sha256"
  cat >"$test_root/bin/nix-store" <<'NIXSTORE'
#!/usr/bin/env bash
set -euo pipefail
[[ "$#" == 2 && "$1" == --verify-path ]]
if [[ -d "$2" ]]; then
  [[ -L "$2/ace-local-k3s.service" ]]
  "$0" --verify-path "$(realpath -e "$2/ace-local-k3s.service")"
else
  [[ "$(sha256sum -- "$2" | awk '{print $1}')" == "$(cat -- "$2.sha256")" ]]
fi
NIXSTORE
  cat >"$test_root/bin/nix-env" <<'NIXENV'
#!/usr/bin/env bash
set -euo pipefail
[[ "$#" == 4 && "$1" == --profile ]]
profile="$2"
directory="$(dirname -- "$profile")"
case "$3" in
  --set)
    number=0
    for generation in "$profile"-*-link; do
      [[ -L "$generation" ]] || continue
      suffix="${generation#"$profile"-}"
      suffix="${suffix%-link}"
      if (( suffix > number )); then number="$suffix"; fi
    done
    number=$((number+1))
    ln -s -- "$4" "$profile-$number-link"
    ln -sfn -- "services-$number-link" "$profile"
    ;;
  --switch-generation)
    [[ -L "$profile-$4-link" ]]
    ln -sfn -- "services-$4-link" "$profile"
    ;;
  --delete-generations)
    [[ "$4" == old ]]
    current="$(readlink -- "$profile")"
    for generation in "$profile"-*-link; do
      [[ -L "$generation" ]] || continue
      [[ "${generation##*/}" == "$current" ]] || rm -- "$generation"
    done
    ;;
  *) exit 2 ;;
esac
NIXENV
  make_service_bundle

  cat >"$test_root/bin/systemctl" <<'SYSTEMCTL'
#!/usr/bin/env bash
set -euo pipefail
root="$ACE_LOCAL_TEST_ROOT"
command="$1"
shift
state="$root/state"
mkdir -p "$state/active" "$state/enabled"
printf '%s %s\n' "$command" "$*" >>"$state/calls"
case "$command" in
  is-active)
    [[ "$1" == --quiet ]]
    [[ -f "$state/active/$2" ]]
    ;;
  is-enabled)
    [[ "$1" == --quiet ]]
    [[ -f "$state/enabled/$2" ]]
    ;;
  daemon-reload)
    if [[ "${ACE_TEST_FAIL_DAEMON_RELOAD_ONCE:-0}" == 1 && ! -e "$state/reload-failed" ]]; then
      touch "$state/reload-failed"
      exit 1
    fi
    touch "$state/daemon-reload"
    ;;
  enable) touch "$state/enabled/$1" ;;
  start|restart)
    service="$1"
    if [[ "$service" == ace-local-k3s.service ]]; then
      realpath -m -- "$root/etc/systemd/system/ace-local-k3s.service" >>"$state/k3s-restart-targets"
    fi
    if [[ "$service" == ace-local-k3s.service && "${ACE_TEST_FAIL_K3S_START:-0}" == 1 ]]; then exit 1; fi
    if [[ "$service" == ace-local-k3s.service && "${ACE_TEST_KILL_MANAGER_AT_K3S_START:-0}" == 1 ]]; then
      touch "$state/manager-killed"
      kill -KILL "$PPID"
      exit 137
    fi
    if [[ "$service" == ace-local-k3s.service && "${ACE_TEST_HOLD_K3S_START:-0}" == 1 ]]; then
      touch "$state/k3s-start-entered"
      for ((attempt=0; attempt<100; attempt+=1)); do
        [[ -e "$state/release-k3s-start" ]] && break
        sleep 0.05
      done
      [[ -e "$state/release-k3s-start" ]] || exit 124
    fi
    touch "$state/active/$service"
    if [[ "$service" == ace-local-k3s.service ]]; then
      mkdir -p "$root/var/lib/rancher/k3s"
      printf 'apiVersion: v1\nclusters: []\nmarker: %s\n' "${ACE_TEST_KUBECONFIG_MARKER:-initial}" >"$root/var/lib/rancher/k3s/ace-local.yaml"
      chmod 600 "$root/var/lib/rancher/k3s/ace-local.yaml"
    fi
    ;;
  disable)
    if [[ "$1" == --now ]]; then shift; fi
    service="$1"
    rm -f "$state/active/$service" "$state/enabled/$service"
    ;;
  stop)
    service="$1"
    rm -f "$state/active/$service"
    ;;
  *) printf 'unsupported fake systemctl call: %s %s\n' "$command" "$*" >&2; exit 2 ;;
esac
SYSTEMCTL
  cat >"$test_root/bin/kubectl" <<'KUBECTL'
#!/usr/bin/env bash
set -euo pipefail
if [[ "${ACE_TEST_ALL_GENERATIONS_NOT_READY:-0}" == 1 ]] || { [[ "${ACE_TEST_NOT_READY:-0}" == 1 ]] \
    && [[ "$(realpath -m -- "$ACE_LOCAL_TEST_ROOT/etc/systemd/system/ace-local-k3s.service")" == "${ACE_LOCAL_TEST_K3S_UNIT:-}" ]]; }; then
  printf '%s\n' '0:'
else
  printf '%s\n' '1:READY'
fi
KUBECTL
  # Any accidental container-runtime CLI invocation fails the harness.
  for runtime in docker podman; do
    printf '#!/usr/bin/env bash\nexit 99\n' >"$test_root/bin/$runtime"
  done
  mkdir -p "$test_root/state/active"
  chmod 755 "$test_root/bin/"*
}

run_manager() {
  ACE_LOCAL_TEST_MODE=1 ACE_LOCAL_TEST_ROOT="$test_root" ACE_LOCAL_TEST_K3S_UNIT="$k3s_unit" HOME="$home_path" bash "$repository_root/scripts/local-environment.sh" "$@"
}

install_once() {
  run_manager install "$repository_root" "$k3s_unit" \
    "$test_uid" "$test_gid" "$home_path" unknown
}

make_replacement_units() {
  local replacement_k3s="$test_root/nix/store/41234567890123456789012345678901-ace-local-k3s.service"
  cp -- "$k3s_unit" "$replacement_k3s"
  for extension in version sha256; do
    cp -- "$k3s_unit.$extension" "$replacement_k3s.$extension"
  done
  k3s_unit="$replacement_k3s"
  make_service_bundle
}

make_incompatible_k3s_unit() {
  local replacement_store="$test_root/nix/store/61234567890123456789012345678901-k3s"
  local replacement_unit="$test_root/nix/store/71234567890123456789012345678901-ace-local-k3s.service"
  mkdir -p "$replacement_store/bin"
  cat >"$replacement_store/bin/k3s" <<'K3S'
#!/usr/bin/env bash
printf '%s\n' 'k3s version v1.38.1+k3s1 (test) go version go1.27.4'
K3S
  chmod 755 "$replacement_store/bin/k3s"
  cat >"$replacement_unit" <<UNIT
[Service]
ExecStart=$replacement_store/bin/k3s server --data-dir=/var/lib/rancher/k3s --write-kubeconfig=/var/lib/rancher/k3s/ace-local.yaml --write-kubeconfig-mode=0600
Restart=always
UNIT
  printf '%s\n' 'v1.38.1+k3s1' >"$replacement_unit.version"
  sha256sum -- "$replacement_unit" | awk '{print $1}' >"$replacement_unit.sha256"
  k3s_unit="$replacement_unit"
  make_service_bundle
}

test_sudo_timestamp_keepalive_refreshes_during_long_operation() {
  new_case
  local refresh_log="$test_root/state/sudo-refreshes" keepalive_pid
  mkdir -p -- "$test_root/state"
  touch -- "$refresh_log"
  cat >"$test_root/bin/sudo" <<'SUDO'
#!/usr/bin/env bash
set -euo pipefail
[[ "$#" == 2 && "$1" == '-n' && "$2" == '-v' ]]
printf '%s\n' refreshed >>"$ACE_TEST_SUDO_REFRESH_LOG"
SUDO
  chmod 755 -- "$test_root/bin/sudo"

  PATH="$test_root/bin:$PATH" ACE_TEST_SUDO_REFRESH_LOG="$refresh_log" \
    bash "$repository_root/scripts/sudo-timestamp-keepalive.sh" 0.01 "$$" >/dev/null 2>&1 &
  keepalive_pid=$!
  local attempt
  for attempt in {1..100}; do
    [[ "$(wc -l <"$refresh_log")" -ge 2 ]] && break
    sleep 0.02
  done
  kill -TERM "$keepalive_pid" 2>/dev/null || true
  wait "$keepalive_pid" 2>/dev/null || true

  [[ "$(wc -l <"$refresh_log")" -ge 2 ]] \
    || fail 'long local installs did not refresh the non-interactive sudo timestamp'

  # A helper with no live owning parent must never refresh authorization.
  : >"$refresh_log"
  PATH="$test_root/bin:$PATH" ACE_TEST_SUDO_REFRESH_LOG="$refresh_log" \
    bash "$repository_root/scripts/sudo-timestamp-keepalive.sh" 0.01 1
  [[ ! -s "$refresh_log" ]] || fail 'unowned keepalive refreshed the sudo timestamp'
}

test_repeated_install_and_uninstall() {
  new_case
  install_once
  assert_file "$test_root/var/lib/ace-local-environment/ownership.manifest"
  assert_file "$home_path/.config/ace/local-kubeconfig"
  assert_success test -L "$test_root/etc/systemd/system/ace-local-k3s.service"
  assert_absent "$test_root/etc/systemd/system/ace-local-docker.service"

  local first_manifest
  first_manifest="$(cat "$test_root/var/lib/ace-local-environment/ownership.manifest")"
  install_once
  [[ "$(cat "$test_root/var/lib/ace-local-environment/ownership.manifest")" == "$first_manifest" ]] \
    || fail 'repeated install changed the ownership manifest'

  printf '%s\n' 'persistent k3s fixture' >"$test_root/var/lib/rancher/k3s/cluster-state"
  mkdir -p "$test_root/var/lib/ace-local/docker"
  printf '%s\n' 'persistent docker fixture' >"$test_root/var/lib/ace-local/docker/image-state"
  local -a uninstall_args=("$test_uid" "$test_gid" "$home_path")
  if ACE_TEST_FAIL_DAEMON_RELOAD_ONCE=1 run_manager uninstall "${uninstall_args[@]}" >/dev/null 2>&1; then
    fail 'uninstall unexpectedly succeeded when systemd reload failed'
  fi
  assert_absent "$test_root/etc/systemd/system/ace-local-k3s.service"
  assert_absent "$test_root/etc/systemd/system/ace-local-docker.service"
  assert_file "$test_root/var/lib/ace-local-environment/ownership.manifest"
  assert_success run_manager uninstall "${uninstall_args[@]}"
  assert_absent "$test_root/etc/systemd/system/ace-local-k3s.service"
  assert_absent "$test_root/etc/systemd/system/ace-local-docker.service"
  assert_absent "$home_path/.config/ace/local-kubeconfig"
  assert_absent "$test_root/nix/var/nix/profiles/ace-local"
  assert_file "$test_root/var/lib/rancher/k3s/cluster-state"
  assert_file "$test_root/var/lib/ace-local/docker/image-state"
  assert_success run_manager uninstall "${uninstall_args[@]}"
}

test_unrelated_unit_conflict_is_preserved() {
  new_case
  printf '%s\n' 'administrator-owned unit' >"$test_root/etc/systemd/system/ace-local-k3s.service"
  assert_failure_contains 'unrelated file or symlink' install_once
  [[ "$(cat "$test_root/etc/systemd/system/ace-local-k3s.service")" == 'administrator-owned unit' ]] \
    || fail 'unrelated systemd unit was modified'
}

test_unrelated_kubeconfig_conflict_is_preserved() {
  new_case
  mkdir -p "$home_path/.config/ace"
  printf '%s\n' 'operator-owned kubeconfig' >"$home_path/.config/ace/local-kubeconfig"
  assert_failure_contains 'ACE user kubeconfig path already exists without an ownership manifest' install_once
  [[ "$(cat "$home_path/.config/ace/local-kubeconfig")" == 'operator-owned kubeconfig' ]] \
    || fail 'unrelated user kubeconfig was modified'
  assert_absent "$test_root/etc/systemd/system/ace-local-k3s.service"
  assert_absent "$test_root/etc/systemd/system/ace-local-docker.service"
}

test_unrelated_system_docker_is_untouched() {
  new_case
  mkdir -p "$test_root/var/lib/docker"
  mkdir -p "$test_root/state/active"
  printf '%s\n' 'existing system Docker data' >"$test_root/var/lib/docker/image-state"
  touch "$test_root/state/active/docker.service"
  : >"$test_root/run/docker.sock"
  assert_success install_once
  assert_file "$test_root/var/lib/docker/image-state"
  assert_success test -f "$test_root/state/active/docker.service"
  assert_success run_manager uninstall "$test_uid" "$test_gid" "$home_path"
  assert_file "$test_root/var/lib/docker/image-state"
  assert_success test -f "$test_root/state/active/docker.service"
}

test_legacy_docker_data_record_migrates_without_adopting_or_deleting_docker_data() {
  new_case
  mkdir -p "$test_root/var/lib/ace-local/docker" "$test_root/var/lib/ace-local-environment"
  chmod 700 "$test_root/var/lib/ace-local-environment"
  printf '%s\n' 'legacy container data' >"$test_root/var/lib/ace-local/docker/image-state"
  local body checksum data_record="$test_root/var/lib/ace-local-environment/data-ownership.manifest"
  body="$(printf 'schemaVersion=1\nk3sVersion=v1.37.0+k3s1\ndockerVersion=29.1.0\n')"
  checksum="$(printf '%s\n' "$body" | sha256sum | awk '{print $1}')"
  printf '%s\nchecksum=%s\n' "$body" "$checksum" >"$data_record"
  chmod 600 "$data_record"

  assert_success install_once
  assert_file "$test_root/var/lib/ace-local/docker/image-state"
  assert_success grep -Fqx 'schemaVersion=1' "$data_record"
  assert_success grep -Fqx 'k3sVersion=v1.37.0+k3s1' "$data_record"
  assert_success grep -Fqx 'dockerVersion=29.1.0' "$data_record"
  assert_success run_manager uninstall "$test_uid" "$test_gid" "$home_path"
  assert_file "$test_root/var/lib/ace-local/docker/image-state"
  assert_absent "$test_root/state/active/docker.service"
}

test_failed_readiness_rolls_back_links_and_preserves_data() {
  new_case
  if ACE_LOCAL_TEST_MODE=1 ACE_LOCAL_TEST_ROOT="$test_root" ACE_TEST_NOT_READY=1 ACE_LOCAL_TEST_K3S_UNIT="$k3s_unit" \
    HOME="$home_path" bash "$repository_root/scripts/local-environment.sh" install "$repository_root" "$k3s_unit" \
      "$test_uid" "$test_gid" "$home_path" unknown; then
    fail 'installation unexpectedly succeeded with an unready k3s node'
  fi
  assert_absent "$test_root/etc/systemd/system/ace-local-k3s.service"
  assert_absent "$test_root/etc/systemd/system/ace-local-docker.service"
  assert_absent "$test_root/var/lib/ace-local-environment/ownership.manifest"
  assert_absent "$home_path/.config/ace/local-kubeconfig"
  assert_file "$test_root/var/lib/ace-local-environment/data-ownership.manifest"
  assert_success test -d "$test_root/var/lib/rancher/k3s"
  assert_absent "$test_root/var/lib/ace-local/docker"
}

test_k3s_start_failure_rolls_back_new_install() {
  new_case
  if ACE_LOCAL_TEST_MODE=1 ACE_LOCAL_TEST_ROOT="$test_root" ACE_TEST_FAIL_K3S_START=1 ACE_LOCAL_TEST_K3S_UNIT="$k3s_unit" \
    HOME="$home_path" bash "$repository_root/scripts/local-environment.sh" install "$repository_root" "$k3s_unit" \
      "$test_uid" "$test_gid" "$home_path" unknown; then
    fail 'installation unexpectedly succeeded after k3s failed to start'
  fi
  assert_absent "$test_root/etc/systemd/system/ace-local-k3s.service"
  assert_absent "$test_root/etc/systemd/system/ace-local-docker.service"
  assert_absent "$test_root/var/lib/ace-local-environment/ownership.manifest"
  assert_absent "$test_root/state/active/ace-local-k3s.service"
  assert_absent "$test_root/state/active/ace-local-docker.service"
}

test_interrupted_install_recovers_before_reconcile() {
  new_case
  ACE_LOCAL_TEST_MODE=1 ACE_LOCAL_TEST_ROOT="$test_root" ACE_LOCAL_TEST_K3S_UNIT="$k3s_unit" \
    ACE_TEST_KILL_MANAGER_AT_K3S_START=1 HOME="$home_path" \
    bash "$repository_root/scripts/local-environment.sh" install "$repository_root" "$k3s_unit" \
      "$test_uid" "$test_gid" "$home_path" unknown >"$test_root/interrupted-install.log" 2>&1 &
  local installer_pid=$! installer_status=0
  wait "$installer_pid" || installer_status=$?
  [[ "$installer_status" -ne 0 && -e "$test_root/state/manager-killed" ]] \
    || fail 'the install interruption failpoint did not terminate the manager'
  assert_file "$test_root/var/lib/ace-local-environment/install.transaction"

  assert_success install_once
  assert_file "$test_root/var/lib/ace-local-environment/ownership.manifest"
  assert_success test -f "$test_root/state/active/ace-local-k3s.service"
  assert_absent "$test_root/etc/systemd/system/ace-local-docker.service"
  assert_absent "$test_root/var/lib/ace-local-environment/install.transaction"
}

test_interrupted_update_restores_previous_generation_before_retry() {
  new_case
  install_once
  local old_k3s_unit="$k3s_unit" installer_pid installer_status=0
  make_replacement_units
  ACE_LOCAL_TEST_MODE=1 ACE_LOCAL_TEST_ROOT="$test_root" ACE_LOCAL_TEST_K3S_UNIT="$k3s_unit" \
    ACE_TEST_KILL_MANAGER_AT_K3S_START=1 HOME="$home_path" \
    bash "$repository_root/scripts/local-environment.sh" install "$repository_root" "$k3s_unit" \
      "$test_uid" "$test_gid" "$home_path" unknown >"$test_root/interrupted-update.log" 2>&1 &
  installer_pid=$!
  wait "$installer_pid" || installer_status=$?
  [[ "$installer_status" -ne 0 ]] || fail 'the interrupted update unexpectedly succeeded'
  assert_file "$test_root/var/lib/ace-local-environment/install.transaction"

  assert_success install_once
  [[ "$(realpath -m -- "$test_root/etc/systemd/system/ace-local-k3s.service")" == "$k3s_unit" ]] \
    || fail 'retry did not install the requested k3s generation after restoring the old one'
  [[ "$(sed -n 's/^k3sUnit=//p' "$test_root/var/lib/ace-local-environment/ownership.manifest")" == "$k3s_unit" ]] \
    || fail 'ownership manifest does not describe the retried generation'
  [[ "$(tail -n 2 "$test_root/state/k3s-restart-targets")" == "$(printf '%s\n%s' "$old_k3s_unit" "$k3s_unit")" ]] \
    || fail 'recovery did not restart the previous k3s generation before retrying the replacement'
  [[ -f "$test_root/state/active/ace-local-k3s.service" ]] \
    || fail 'managed services are not active after the retried update'
  assert_absent "$test_root/var/lib/ace-local-environment/install.transaction"
}


test_failed_reconcile_restores_kubeconfigs() {
  new_case
  install_once
  local internal="$test_root/var/lib/rancher/k3s/ace-local.yaml"
  local user="$home_path/.config/ace/local-kubeconfig"
  local old_internal old_user output
  old_internal="$(sha256sum "$internal" | awk '{print $1}')"
  old_user="$(sha256sum "$user" | awk '{print $1}')"
  chmod 500 "$test_root/var/lib/ace-local-environment"
  if output="$(ACE_TEST_KUBECONFIG_MARKER=failed run_manager install "$repository_root" "$k3s_unit" "$test_uid" "$test_gid" "$home_path" unknown 2>&1)"; then
    chmod 700 "$test_root/var/lib/ace-local-environment"
    fail 'installation unexpectedly succeeded when ownership publication was unwritable'
  fi
  chmod 700 "$test_root/var/lib/ace-local-environment"
  [[ "$(sha256sum "$internal" | awk '{print $1}')" == "$old_internal" ]] || fail 'failed reconcile changed the internal kubeconfig'
  [[ "$(sha256sum "$user" | awk '{print $1}')" == "$old_user" ]] || fail 'failed reconcile changed the operator kubeconfig'
  assert_file "$test_root/var/lib/ace-local-environment/ownership.manifest"
  assert_success install_once
  [[ "$(sha256sum "$internal" | awk '{print $1}')" == "$old_internal" ]] || fail 'recovered install changed the internal kubeconfig'
  [[ "$(sha256sum "$user" | awk '{print $1}')" == "$old_user" ]] || fail 'recovered install changed the operator kubeconfig'
}

test_foreign_symlink_conflict_is_preserved() {
  new_case
  printf '%s\n' 'foreign unit' >"$test_root/foreign.service"
  ln -s "$test_root/foreign.service" "$test_root/etc/systemd/system/ace-local-k3s.service"
  assert_failure_contains 'unrelated file or symlink' install_once
  [[ -L "$test_root/etc/systemd/system/ace-local-k3s.service" ]] || fail 'foreign unit symlink was removed'
  [[ "$(cat "$test_root/etc/systemd/system/ace-local-k3s.service")" == 'foreign unit' ]] || fail 'foreign unit target changed'
}

test_install_without_container_daemon() {
  new_case
  assert_absent "$test_root/run/docker.sock"
  assert_absent "$test_root/state/active/docker.service"
  assert_success install_once
  assert_success test -f "$test_root/state/active/ace-local-k3s.service"
  assert_absent "$test_root/etc/systemd/system/ace-local-docker.service"
  assert_success run_manager uninstall "$test_uid" "$test_gid" "$home_path"
  assert_absent "$test_root/run/docker.sock"
}

test_legacy_readiness_unit_refuses_adoption() {
  new_case
  printf '%s\n' legacy >"$test_root/etc/systemd/system/ace-local-docker.service"
  assert_failure_contains 'legacy ACE Docker readiness unit remains' install_once
  assert_file "$test_root/etc/systemd/system/ace-local-docker.service"
  assert_absent "$test_root/etc/systemd/system/ace-local-k3s.service"
}

test_tampered_manifest_fails_before_service_changes() {
  new_case
  install_once
  printf '%s\n' 'tampered' >>"$test_root/var/lib/ace-local-environment/ownership.manifest"
  assert_failure_contains 'checksum' run_manager uninstall "$test_uid" "$test_gid" "$home_path"
  assert_success test -f "$test_root/state/active/ace-local-k3s.service"
  assert_absent "$test_root/etc/systemd/system/ace-local-docker.service"
  assert_success test -L "$test_root/etc/systemd/system/ace-local-k3s.service"
}

test_unsafe_metadata_directory_mode_fails_before_service_changes() {
  new_case
  mkdir -p "$test_root/var/lib/ace-local-environment"
  chmod 777 "$test_root/var/lib/ace-local-environment"
  assert_failure_contains 'unsafe directory mode' install_once
  assert_absent "$test_root/etc/systemd/system/ace-local-k3s.service"
  assert_absent "$test_root/etc/systemd/system/ace-local-docker.service"
  assert_absent "$test_root/var/lib/ace-local-environment/ownership.manifest"
}

test_missing_native_generation_fails_before_service_changes() {
  new_case
  install_once
  local profile="$test_root/nix/var/nix/profiles/ace-local/services"
  [[ -L "$profile" ]] || fail 'fixture service profile missing before tamper test'
  rm -f -- "$(dirname -- "$profile")/$(readlink -- "$profile")"
  assert_failure_contains 'native service profile generation is missing or changed' run_manager uninstall "$test_uid" "$test_gid" "$home_path"
  assert_success test -f "$test_root/state/active/ace-local-k3s.service"
  assert_absent "$test_root/etc/systemd/system/ace-local-docker.service"
}
test_foreign_profile_entry_is_preserved() {
  new_case
  install_once
  local directory="$test_root/nix/var/nix/profiles/ace-local"
  printf '%s\n' 'administrator-owned data' >"$directory/unrelated"
  assert_failure_contains 'unrelated resource in ACE native profile directory' run_manager uninstall "$test_uid" "$test_gid" "$home_path"
  [[ "$(cat -- "$directory/unrelated")" == 'administrator-owned data' ]] || fail 'foreign profile entry was removed'
  assert_success test -f "$test_root/state/active/ace-local-k3s.service"
}

test_missing_manifest_fails_closed() {
  new_case
  install_once
  rm -f -- "$test_root/var/lib/ace-local-environment/ownership.manifest"
  assert_failure_contains 'service link exists without a valid ownership manifest' run_manager uninstall "$test_uid" "$test_gid" "$home_path"
  assert_success test -f "$test_root/state/active/ace-local-k3s.service"
  assert_success test -L "$test_root/etc/systemd/system/ace-local-k3s.service"
}

test_unowned_active_ace_name_fails_closed() {
  new_case
  mkdir -p "$test_root/state/active"
  : >"$test_root/state/active/ace-local-k3s.service"
  assert_failure_contains 'ACE k3s service is active without an ownership manifest' install_once
  assert_absent "$test_root/var/lib/ace-local-environment/install.transaction"
  assert_success test -f "$test_root/state/active/ace-local-k3s.service"
}

test_k3s_version_change_requires_migration() {
  new_case
  install_once
  local previous_unit="$k3s_unit" previous_manifest
  previous_manifest="$(cat "$test_root/var/lib/ace-local-environment/ownership.manifest")"
  make_incompatible_k3s_unit
  assert_failure_contains 'k3s version change against existing cluster data requires a separately reviewed migration' install_once
  [[ "$(realpath -m -- "$test_root/etc/systemd/system/ace-local-k3s.service")" == "$previous_unit" ]] \
    || fail 'a rejected k3s version change modified the active unit link'
  [[ "$(cat "$test_root/var/lib/ace-local-environment/ownership.manifest")" == "$previous_manifest" ]] \
    || fail 'a rejected k3s version change modified the ownership manifest'
  assert_success test -f "$test_root/state/active/ace-local-k3s.service"
  assert_absent "$test_root/etc/systemd/system/ace-local-docker.service"
}

test_concurrent_installs_serialize_service_mutations() {
  new_case
  local first_pid second_pid attempts calls_before calls_after
  ACE_LOCAL_TEST_MODE=1 ACE_LOCAL_TEST_ROOT="$test_root" ACE_LOCAL_TEST_K3S_UNIT="$k3s_unit" \
    ACE_TEST_HOLD_K3S_START=1 HOME="$home_path" \
    bash "$repository_root/scripts/local-environment.sh" install "$repository_root" "$k3s_unit" \
      "$test_uid" "$test_gid" "$home_path" unknown >"$test_root/first.log" 2>&1 &
  first_pid=$!
  for ((attempts=0; attempts<200; attempts+=1)); do
    [[ -e "$test_root/state/k3s-start-entered" ]] && break
    sleep 0.05
  done
  if [[ ! -e "$test_root/state/k3s-start-entered" ]]; then
    : >"$test_root/state/release-k3s-start"
    wait "$first_pid" || true
    fail 'first install did not reach the deterministic service barrier'
  fi
  calls_before="$(wc -l <"$test_root/state/calls")"
  ACE_LOCAL_TEST_MODE=1 ACE_LOCAL_TEST_ROOT="$test_root" ACE_LOCAL_TEST_K3S_UNIT="$k3s_unit" \
    ACE_LOCAL_TEST_LOCK_WAIT_FILE="$test_root/state/second-waiting" \
    HOME="$home_path" bash "$repository_root/scripts/local-environment.sh" install "$repository_root" "$k3s_unit" \
      "$test_uid" "$test_gid" "$home_path" unknown >"$test_root/second.log" 2>&1 &
  second_pid=$!
  for ((attempts=0; attempts<200; attempts+=1)); do
    [[ -e "$test_root/state/second-waiting" ]] && break
    sleep 0.05
  done
  if [[ ! -e "$test_root/state/second-waiting" ]]; then
    : >"$test_root/state/release-k3s-start"
    wait "$first_pid" || true
    wait "$second_pid" || true
    fail 'second install did not announce its lock request'
  fi
  calls_after="$(wc -l <"$test_root/state/calls")"
  [[ "$calls_after" == "$calls_before" ]] || fail 'second install reached systemd before acquiring the lifecycle lock'
  : >"$test_root/state/release-k3s-start"
  wait "$first_pid" || { cat "$test_root/first.log" >&2; fail 'first concurrent install failed'; }
  wait "$second_pid" || { cat "$test_root/second.log" >&2; fail 'second concurrent install failed'; }
  assert_file "$test_root/var/lib/ace-local-environment/ownership.manifest"
  assert_success test -f "$test_root/state/active/ace-local-k3s.service"
  assert_absent "$test_root/etc/systemd/system/ace-local-docker.service"
}
test_native_unit_admission_rejects_modified_store_object() {
  new_case
  printf '%s\n' 'ExecStartPre=/unexpected' >>"$k3s_unit"
  assert_failure_contains 'Nix store integrity check failed for k3s unit' install_once
  assert_absent "$test_root/etc/systemd/system/ace-local-k3s.service"
}

test_native_unit_admission_reconciles_old_generation() {
  new_case
  install_once
  local original="$k3s_unit" old_bundle="$ACE_LOCAL_TEST_SERVICE_BUNDLE"
  local profile="$test_root/nix/var/nix/profiles/ace-local/services"
  local old_link
  old_link="$(readlink -- "$profile")"
  make_replacement_units
  [[ "$original" != "$k3s_unit" ]] || fail 'expected a changed Nix pin'
  install_once
  [[ "$(realpath -e -- "$test_root/etc/systemd/system/ace-local-k3s.service")" == "$k3s_unit" ]] \
    || fail 'fresh pin did not replace the independently verified prior generation'
  [[ "$(realpath -e -- "$(dirname -- "$profile")/$old_link")" == "$old_bundle" ]] \
    || fail 'native previous generation was not retained'
  [[ "$(realpath -e -- "$profile")" == "$ACE_LOCAL_TEST_SERVICE_BUNDLE" ]] \
    || fail 'native current generation is not the selected bundle'
}

test_failed_native_switch_restores_exact_generation() {
  new_case
  install_once
  local profile="$test_root/nix/var/nix/profiles/ace-local/services"
  local previous
  previous="$(readlink -- "$profile")"
  make_replacement_units
  assert_failure_contains 'did not become ready' env ACE_TEST_NOT_READY=1 ACE_LOCAL_TEST_MODE=1 \
    ACE_LOCAL_TEST_ROOT="$test_root" ACE_LOCAL_TEST_K3S_UNIT="$k3s_unit" \
    HOME="$home_path" \
    bash "$repository_root/scripts/local-environment.sh" install "$repository_root" "$k3s_unit" \
    "$test_uid" "$test_gid" "$home_path" unknown
  [[ "$(readlink -- "$profile")" == "$previous" ]] || fail 'failed activation did not switch to exact old generation'
  assert_absent "$test_root/var/lib/ace-local-environment/install.transaction"
  install_once
  [[ "$(realpath -e -- "$profile")" == "$ACE_LOCAL_TEST_SERVICE_BUNDLE" ]] || fail 'retry did not converge'
}

test_rollback_readiness_failure_keeps_recovery_journal() {
  new_case
  install_once
  local profile="$test_root/nix/var/nix/profiles/ace-local/services"
  local previous
  previous="$(readlink -- "$profile")"
  make_replacement_units
  assert_failure_contains 'prior Nix generation restored but local readiness failed; recovery journal retained' \
    env ACE_TEST_ALL_GENERATIONS_NOT_READY=1 ACE_LOCAL_TEST_MODE=1 \
    ACE_LOCAL_TEST_ROOT="$test_root" ACE_LOCAL_TEST_K3S_UNIT="$k3s_unit" \
    HOME="$home_path" \
    bash "$repository_root/scripts/local-environment.sh" install "$repository_root" "$k3s_unit" \
    "$test_uid" "$test_gid" "$home_path" unknown
  [[ "$(readlink -- "$profile")" == "$previous" ]] || fail 'rollback did not restore old profile'
  assert_file "$test_root/var/lib/ace-local-environment/install.transaction"
  install_once
  assert_absent "$test_root/var/lib/ace-local-environment/install.transaction"
  [[ "$(realpath -e -- "$profile")" == "$ACE_LOCAL_TEST_SERVICE_BUNDLE" ]] || fail 'recovery retry did not converge'
}

test_helm_target_requires_owned_kubeconfig() {
  new_case
  install_once
  local path="$home_path/.config/ace/local-kubeconfig"
  local expected
  expected="$(sha256sum -- "$path" | awk '{print $1}')"
  verify_target() {
    ACE_LOCAL_TEST_MODE=1 ACE_LOCAL_TEST_ROOT="$test_root" \
      bash "$repository_root/scripts/local-environment-root.sh" verify-helm-target "$test_uid" "$test_gid" "$home_path"
  }
  [[ "$(verify_target)" == "$expected" ]] || fail 'Helm target did not return the owned kubeconfig digest'
  printf '%s\n' 'unrelated replacement' >"$path"
  assert_failure_contains 'ACE user kubeconfig changed after installation' verify_target
}

test_falkordb_helm_lifecycle_is_idempotent() {
  new_case
  local helm_log="$test_root/helm.log"
  local release_state_dir="$test_root/helm-releases"
  mkdir -p "$release_state_dir"
  touch "$test_root/kubeconfig"
  cat >"$test_root/bin/helm" <<'HELM'
#!/usr/bin/env bash
set -euo pipefail
printf 'helm %s\n' "$*" >>"$ACE_LOCAL_HELM_TEST_LOG"
while [[ "$1" == --kubeconfig || "$1" == --namespace ]]; do shift 2; done
case "$1" in
  status)
    if [[ -v ACE_LOCAL_HELM_STATUS_ERROR && "$ACE_LOCAL_HELM_STATUS_ERROR" == 1 ]]; then
      printf '%s\\n' 'Error: Kubernetes cluster unreachable' >&2
      exit 1
    fi
    [[ -f "$ACE_LOCAL_HELM_TEST_RELEASE_DIR/$2" ]] && exit 0
    printf '%s\\n' 'Error: release: not found' >&2
    exit 1
    ;;
  get)
    [[ "$2" == metadata && "$4" == --output && "$5" == json ]]
    if [[ ! -f "$ACE_LOCAL_TEST_ROOT/kubernetes-namespaces/ace-local" ]]; then
      printf '%s\\n' 'Error: namespaces "ace-local" not found' >&2
      exit 1
    fi
    if [[ "${ACE_LOCAL_HELM_STATUS_ERROR:-0}" == 1 ]]; then
      printf '%s\n' 'Error: Kubernetes cluster unreachable' >&2
      exit 1
    fi
    if [[ -f "$ACE_LOCAL_HELM_TEST_RELEASE_DIR/$3" ]]; then
      printf '{"labels":{"ace.local/managed-by":"%s"}}\n' "$(cat "$ACE_LOCAL_HELM_TEST_RELEASE_DIR/$3")"
      exit 0
    fi
    printf '%s\n' 'Error: release: not found' >&2
    exit 1
    ;;
  upgrade)
    [[ "$2" == --install ]]
    release="$3"
    shift 3
    if [[ "$release" == bifrost && -e "$ACE_LOCAL_TEST_ROOT/kubectl-set-image-field-owner" \
      && " $* " != *' --force-conflicts '* ]]; then
      printf '%s\n' 'Error: UPGRADE FAILED: conflict occurred while applying object ace-local/bifrost apps/v1, Kind=StatefulSet: conflict with "kubectl-set" using apps/v1: .spec.template.spec.containers[name="ace-context"].image' >&2
      exit 1
    fi
    # The standalone claim cannot bind until its consumer is deployed.
    if [[ "$release" == ace-local-state && " $* " == *' --wait '* ]]; then
      printf '%s\n' 'standalone PVC wait would deadlock before Bifrost' >&2
      exit 3
    fi
    owner=''
    values_file=''
    while [[ "$#" -gt 0 ]]; do
      case "$1" in
        --labels) owner="$2"; shift 2 ;;
        --values) values_file="$2"; shift 2 ;;
        *) shift ;;
      esac
    done
    if [[ "$release" == bifrost ]]; then
      [[ -f "$values_file" ]] || { printf '%s\n' 'Bifrost values file was not rendered' >&2; exit 3; }
      cp -- "$values_file" "$ACE_LOCAL_TEST_ROOT/rendered-bifrost-values.yaml"
    fi
    printf '%s\n' "${owner#*=}" >"$ACE_LOCAL_HELM_TEST_RELEASE_DIR/$release"
    ;;
  uninstall)
    rm -f -- "$ACE_LOCAL_HELM_TEST_RELEASE_DIR/$2"
    ;;
  *)
    printf 'unexpected helm command: %s\n' "$*" >&2
    exit 2
    ;;
esac
HELM
  cat >"$test_root/bin/kubectl" <<'KUBECTL'
#!/usr/bin/env bash
set -euo pipefail
printf 'kubectl %s\n' "$*" >>"$ACE_LOCAL_HELM_TEST_LOG"
case "$*" in
  *'get configmap ace-deployment-owner'*)
    if [[ -f "$ACE_LOCAL_TEST_ROOT/deployment-owner-strategy" ]]; then
      cat -- "$ACE_LOCAL_TEST_ROOT/deployment-owner-strategy"
    fi
    ;;
  *'get namespace ace-local --ignore-not-found -o name'*)
    if [[ -f "$ACE_LOCAL_TEST_ROOT/kubernetes-namespaces/ace-local" ]]; then
      printf '%s\\n' 'namespace/ace-local'
    fi
    ;;
  *'create namespace ace-local'*)
    mkdir -p "$ACE_LOCAL_TEST_ROOT/kubernetes-namespaces"
    touch "$ACE_LOCAL_TEST_ROOT/kubernetes-namespaces/ace-local"
    ;;
  *'get secret ace-bifrost-context'*)
    if [[ "$*" == *'-o name'* ]]; then
      if [[ -f "$ACE_LOCAL_TEST_ROOT/kubernetes-secrets/ace-bifrost-context" ]]; then
        printf '%s\n' 'secret/ace-bifrost-context'
      fi
    elif [[ "$*" == *'jsonpath'* ]]; then
      cat -- "$ACE_LOCAL_TEST_ROOT/kubernetes-secrets/ace-bifrost-context"
    else
      printf 'unexpected secret inspection: %s\n' "$*" >&2
      exit 2
    fi
    ;;
  *'set image statefulset/bifrost'*)
    [[ -f "$ACE_LOCAL_HELM_TEST_RELEASE_DIR/bifrost" ]] || {
      printf '%s\n' 'Bifrost must be installed before simulating kubectl-set field ownership' >&2
      exit 3
    }
    touch "$ACE_LOCAL_TEST_ROOT/kubectl-set-image-field-owner"
    ;;
  *'create secret generic ace-bifrost-context'*) printf '%s\n' 'kind: Secret' ;;
  *'label --local -f - ace.local/managed-by=ace-local-environment -o yaml'*)
    cat >/dev/null
    printf '%s\n' 'kind: Secret' 'metadata:' '  labels:' '    ace.local/managed-by: ace-local-environment'
    ;;
  *'apply -f -'*)
    object="$(cat)"
    if [[ "$object" == *'ace.local/managed-by: ace-local-environment'* ]]; then
      mkdir -p "$ACE_LOCAL_TEST_ROOT/kubernetes-secrets"
      printf '%s\n' ace-local-environment >"$ACE_LOCAL_TEST_ROOT/kubernetes-secrets/ace-bifrost-context"
    fi
    ;;
  *'wait --for=jsonpath={.status.phase}=Bound pvc/ace-local-state'*)
    [[ -f "$ACE_LOCAL_HELM_TEST_RELEASE_DIR/bifrost" ]] || {
      printf '%s\n' 'ACE claim cannot bind before its consumer exists' >&2
      exit 3
    }
    ;;
  *'wait --for=jsonpath={.status.phase}=Bound pvc/falkordb-data'*) ;;
  *'wait --for=jsonpath={.status.phase}=Bound pvc/data-bifrost-0'*) ;;
  *'rollout status statefulset/falkordb'*) ;;
  *'rollout status statefulset/bifrost'*) ;;
  *'exec statefulset/falkordb -- redis-cli PING'*) printf '%s\n' PONG ;;
  *'delete secret ace-bifrost-context --ignore-not-found'*)
    rm -f -- "$ACE_LOCAL_TEST_ROOT/kubernetes-secrets/ace-bifrost-context"
    ;;
  *'delete pvc'*) printf '%s\n' 'PVC deletion is forbidden' >&2; exit 3 ;;
  *)
    printf 'unexpected kubectl command: %s\n' "$*" >&2
    exit 2
    ;;
esac
KUBECTL
  chmod 755 "$test_root/bin/helm" "$test_root/bin/kubectl"

  run_local_helm() {
    PATH="$test_root/bin:$PATH" KUBECONFIG="$test_root/kubeconfig" HOME="$home_path" \
      ACE_LOCAL_TEST_ROOT="$test_root" ACE_LOCAL_TEST_HELM=1 \
      ACE_LOCAL_HELM_TEST_LOG="$helm_log" ACE_LOCAL_HELM_TEST_RELEASE_DIR="$release_state_dir" \
      bash "$repository_root/scripts/local-helm-environment.sh" "$@"
  }
  run_local_helm_with_workspace() {
    local workspace_root="$1" workspace_id="$2"
    shift 2
    ACE_LOCAL_WORKSPACE_ROOT="$workspace_root" ACE_LOCAL_WORKSPACE_ID="$workspace_id" \
      PATH="$test_root/bin:$PATH" KUBECONFIG="$test_root/kubeconfig" HOME="$home_path" \
      ACE_LOCAL_TEST_ROOT="$test_root" ACE_LOCAL_TEST_HELM=1 \
      ACE_LOCAL_HELM_TEST_LOG="$helm_log" ACE_LOCAL_HELM_TEST_RELEASE_DIR="$release_state_dir" \
      bash "$repository_root/scripts/local-helm-environment.sh" "$@"
  }

  mkdir -p "$test_root/kubernetes-namespaces"
  touch "$test_root/kubernetes-namespaces/ace-local"
  printf '%s\n' flux-kustomize >"$test_root/deployment-owner-strategy"
  local strategy_output
  if strategy_output="$(run_local_helm install 2>&1)"; then
    fail 'manual Helm install unexpectedly ran against a Flux-managed target'
  fi
  [[ "$strategy_output" == *'Flux GitOps strategy owns this target'* ]] \
    || fail "install did not report the active Flux strategy: $strategy_output"
  ! grep -q '^helm .*upgrade --install ' "$helm_log" \
    || fail 'manual installer changed Helm releases before detecting Flux ownership'
  if strategy_output="$(run_local_helm uninstall 2>&1)"; then
    fail 'manual Helm uninstall unexpectedly ran against a Flux-managed target'
  fi
  [[ "$strategy_output" == *'Flux GitOps strategy owns this target'* ]] \
    || fail "uninstall did not report the active Flux strategy: $strategy_output"
  ! grep -q '^helm .*uninstall ' "$helm_log" \
    || fail 'manual uninstaller removed Helm releases before detecting Flux ownership'
  rm -- "$test_root/deployment-owner-strategy"

  mkdir -p "$test_root/kubernetes-secrets"
  printf '%s\n' foreign-owner >"$test_root/kubernetes-secrets/ace-bifrost-context"
  local ownership_output
  if ownership_output="$(run_local_helm install 2>&1)"; then
    fail 'install unexpectedly adopted a foreign Kubernetes Secret'
  fi
  [[ "$ownership_output" == *'Refusing to modify unowned Kubernetes secret'* ]] \
    || fail "install did not explain the foreign Secret conflict: $ownership_output"
  [[ "$(cat "$test_root/kubernetes-secrets/ace-bifrost-context")" == foreign-owner ]] \
    || fail 'install modified a foreign Kubernetes Secret'
  if ownership_output="$(run_local_helm uninstall 2>&1)"; then
    fail 'uninstall unexpectedly deleted a foreign Kubernetes Secret'
  fi
  [[ "$ownership_output" == *'Refusing to remove unowned Kubernetes secret'* ]] \
    || fail "uninstall did not explain the foreign Secret conflict: $ownership_output"
  [[ "$(cat "$test_root/kubernetes-secrets/ace-bifrost-context")" == foreign-owner ]] \
    || fail 'uninstall modified a foreign Kubernetes Secret'
  ! grep -q '^helm .*upgrade --install ' "$helm_log" \
    || fail 'a foreign Secret conflict occurred after Helm releases had already changed'
  ! grep -q '^helm .*uninstall ' "$helm_log" \
    || fail 'uninstall removed Helm releases before detecting a foreign Secret'

  rm -- "$test_root/kubernetes-secrets/ace-bifrost-context"
  printf '%s\n' foreign-owner >"$release_state_dir/bifrost"
  if ownership_output="$(run_local_helm install 2>&1)"; then
    fail 'install unexpectedly upgraded a foreign Helm release'
  fi
  [[ "$ownership_output" == *'Refusing to modify unowned Helm release bifrost'* ]] \
    || fail "install did not explain the foreign Helm release conflict: $ownership_output"
  [[ "$(cat "$release_state_dir/bifrost")" == foreign-owner ]] \
    || fail 'install modified a foreign Helm release'
  if ownership_output="$(run_local_helm uninstall 2>&1)"; then
    fail 'uninstall unexpectedly removed a foreign Helm release'
  fi
  [[ "$ownership_output" == *'Refusing to remove unowned Helm release bifrost'* ]] \
    || fail "uninstall did not explain the foreign Helm release conflict: $ownership_output"
  [[ "$(cat "$release_state_dir/bifrost")" == foreign-owner ]] \
    || fail 'uninstall modified a foreign Helm release'
  ! grep -q '^helm .*upgrade --install ' "$helm_log" \
    || fail 'a foreign Helm release conflict occurred after other releases had already changed'
  ! grep -q '^helm .*uninstall ' "$helm_log" \
    || fail 'uninstall removed releases before detecting a foreign Helm release'
  rm -- "$release_state_dir/bifrost"

  local rendered_values="$test_root/rendered-bifrost-values.yaml"
  run_local_helm install
  [[ "$(grep -Fc "value: \"ace-local-workspace-v2\"" "$rendered_values")" -eq 2 ]] \
    || fail 'the default workspace ID changed during local configuration rendering'
  [[ "$(grep -Fc "/workspace/Hybrid-RAG" "$rendered_values")" -eq 3 ]] \
    || fail 'the default workspace container path changed during local configuration rendering'
  local test_workspace_root="$test_root/trpc-workspace\"quoted"
  local test_workspace_id='ace-cbm-trpc-test-v1'
  mkdir -p -- "$test_workspace_root"
  git -C "$test_workspace_root" init -q
  run_local_helm_with_workspace "$test_workspace_root" "$test_workspace_id" install
  [[ -f "$rendered_values" ]] || fail 'Bifrost values were not captured after rendering'
  rendered_workspace_ids="$(grep -n -A1 'WORKSPACE_ID' "$rendered_values" || true)"
  [[ "$(grep -Fc "value: \"$test_workspace_id\"" "$rendered_values")" -eq 2 ]] \
    || fail "ACE and Bifrost did not receive the same overridden workspace ID: $rendered_workspace_ids"
  local workspace_root_digest
  workspace_root_digest="$(printf '%s' "$test_workspace_root" | sha256sum | cut -d ' ' -f1)"
  local expected_container_root="/workspace/ace-$test_workspace_id-$workspace_root_digest"
  [[ "$(grep -Fc "$expected_container_root" "$rendered_values")" -eq 3 ]] \
    || fail 'ACE workspace root, allowed roots, and volume mount do not use the identity-specific container path'
  local escaped_workspace_root
  escaped_workspace_root="$(printf '%s' "$test_workspace_root" | sed 's/"/\\"/g')"
  grep -Fq "path: \"$escaped_workspace_root\"" "$rendered_values" \
    || fail 'ACE workspace hostPath did not use the escaped pinned task source'
  grep -Fq "mountPath: \"$escaped_workspace_root\"" "$rendered_values" \
    || fail 'Hermes Git root was not mounted read-only at its pinned host path'
  grep -Fq "path: \"$escaped_workspace_root/.git\"" "$rendered_values" \
    || fail 'ACE Git common directory did not follow the selected workspace'
  local token_hash
  token_hash="$(sha256sum "$home_path/.config/ace/local-bifrost-context-token" | awk '{print $1}')"
  [[ "$(stat -c '%a' "$home_path/.config/ace/local-bifrost-context-token")" == 600 ]] \
    || fail 'the internal RPC token is not mode 0600'
  PATH="$test_root/bin:$PATH" ACE_LOCAL_TEST_ROOT="$test_root" \
    ACE_LOCAL_HELM_TEST_LOG="$helm_log" ACE_LOCAL_HELM_TEST_RELEASE_DIR="$release_state_dir" \
    kubectl --kubeconfig "$test_root/kubeconfig" --namespace ace-local \
      set image statefulset/bifrost bifrost=ace-local/test:external-field-manager
  run_local_helm_with_workspace "$test_workspace_root" "$test_workspace_id" install
  [[ "$(sha256sum "$home_path/.config/ace/local-bifrost-context-token" | awk '{print $1}')" == "$token_hash" ]] \
    || fail 'repeated install rotated the internal RPC token'
  [[ "$(grep -c '^helm .*upgrade --install bifrost .*--force-conflicts$' "$helm_log" || true)" -eq 3 ]] \
    || fail 'Bifrost reconciliation did not explicitly recover kubectl-set field ownership'
  ! grep -Eq '^helm .*upgrade --install (ace-local-state|falkordb) .*--force-conflicts$' "$helm_log" \
    || fail 'force-conflicts escaped the ACE-owned Bifrost release'

  local token_path="$home_path/.config/ace/local-bifrost-context-token"
  local saved_token="$test_root/saved-context-token"
  local uninstall_count secret_delete_count
  uninstall_count="$(grep -c '^helm .*uninstall ' "$helm_log" || true)"
  secret_delete_count="$(grep -c 'delete secret ace-bifrost-context' "$helm_log" || true)"
  mv -- "$token_path" "$saved_token"
  ln -s -- "$saved_token" "$token_path"
  if ownership_output="$(run_local_helm uninstall 2>&1)"; then
    fail 'uninstall unexpectedly proceeded with a symlinked local token path'
  fi
  [[ "$ownership_output" == *'Refusing to remove an unexpected local context-token path'* ]] \
    || fail "uninstall did not explain the local token path conflict: $ownership_output"
  [[ "$(grep -c '^helm .*uninstall ' "$helm_log" || true)" == "$uninstall_count" ]] \
    || fail 'uninstall removed Helm releases before validating the local token path'
  [[ "$(grep -c 'delete secret ace-bifrost-context' "$helm_log" || true)" == "$secret_delete_count" ]] \
    || fail 'uninstall deleted the Kubernetes Secret before validating the local token path'
  rm -- "$token_path"
  mv -- "$saved_token" "$token_path"

  local status_output
  if status_output="$(PATH="$test_root/bin:$PATH" KUBECONFIG="$test_root/kubeconfig" HOME="$home_path" \
    ACE_LOCAL_TEST_ROOT="$test_root" ACE_LOCAL_TEST_HELM=1 \
    ACE_LOCAL_HELM_TEST_LOG="$helm_log" ACE_LOCAL_HELM_TEST_RELEASE_DIR="$release_state_dir" \
    ACE_LOCAL_HELM_STATUS_ERROR=1 bash "$repository_root/scripts/local-helm-environment.sh" uninstall 2>&1)"; then
    fail 'uninstall unexpectedly succeeded when the Kubernetes API was unreachable'
  fi
  [[ "$status_output" == *'Kubernetes cluster unreachable'* ]] \
    || fail "uninstall did not preserve the Helm API error: $status_output"
  assert_file "$release_state_dir/bifrost"
  assert_file "$home_path/.config/ace/local-bifrost-context-token"

  # Teardown owns the namespace/releases, not the previously selected checkout.
  rm -rf -- "$test_workspace_root"
  run_local_helm_with_workspace "$test_workspace_root" "$test_workspace_id" uninstall
  run_local_helm uninstall
  for release in ace-local-state falkordb bifrost; do
    [[ "$(grep -c "^helm .*upgrade --install $release " "$helm_log")" -eq 3 ]] \
      || { cat "$helm_log" >&2; fail "install did not reconcile $release twice"; }
    [[ "$(grep -c "^helm .*uninstall $release$" "$helm_log")" -eq 1 ]] \
      || { cat "$helm_log" >&2; fail "uninstall did not remove $release exactly once"; }
    [[ ! -e "$release_state_dir/$release" ]] || fail "Helm release remains after uninstall: $release"
  done
  ! grep -q 'delete pvc' "$helm_log" || fail 'local uninstall attempted to delete persistent storage'
  [[ ! -e "$home_path/.config/ace/local-bifrost-context-token" ]] \
    || fail 'the generated internal context token remains after uninstall'
}
cleanup() {
  local root
  for root in "${test_roots[@]}"; do
    [[ "$root" == /tmp/ace-local-environment-test.* && -d "$root" && ! -L "$root" && -O "$root" ]] \
      || fail "refusing to clean an unexpected temporary test root: $root"
    rm -rf -- "$root"
  done
}
trap cleanup EXIT

[[ "$(id -u)" -ne 0 ]] || fail 'run this harness as an unprivileged user'
test_sudo_timestamp_keepalive_refreshes_during_long_operation
test_repeated_install_and_uninstall
test_unrelated_unit_conflict_is_preserved
test_unrelated_kubeconfig_conflict_is_preserved
test_unrelated_system_docker_is_untouched
test_legacy_docker_data_record_migrates_without_adopting_or_deleting_docker_data
test_failed_readiness_rolls_back_links_and_preserves_data
test_k3s_start_failure_rolls_back_new_install
test_interrupted_install_recovers_before_reconcile
test_interrupted_update_restores_previous_generation_before_retry
test_failed_reconcile_restores_kubeconfigs
test_foreign_symlink_conflict_is_preserved
test_install_without_container_daemon
test_legacy_readiness_unit_refuses_adoption
test_tampered_manifest_fails_before_service_changes
test_unsafe_metadata_directory_mode_fails_before_service_changes
test_missing_manifest_fails_closed
test_unowned_active_ace_name_fails_closed
test_k3s_version_change_requires_migration
test_missing_native_generation_fails_before_service_changes
test_foreign_profile_entry_is_preserved
test_concurrent_installs_serialize_service_mutations
test_native_unit_admission_rejects_modified_store_object
test_native_unit_admission_reconciles_old_generation
test_failed_native_switch_restores_exact_generation
test_rollback_readiness_failure_keeps_recovery_journal
test_helm_target_requires_owned_kubeconfig
test_falkordb_helm_lifecycle_is_idempotent
printf '%s\n' 'PASS: local environment lifecycle contracts'
