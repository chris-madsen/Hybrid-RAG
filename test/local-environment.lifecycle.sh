#!/usr/bin/env bash
set -euo pipefail

readonly repository_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
readonly test_uid="$(id -u)"
readonly test_gid="$(id -g)"
declare -a test_roots=()
test_root=''
home_path=''
k3s_unit=''
docker_unit=''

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

new_case() {
  test_root="$(mktemp -d /tmp/ace-local-environment-test.XXXXXX)"
  test_roots+=("$test_root")
  home_path="$test_root/operator-home"
  mkdir -p "$home_path" "$test_root/bin" "$test_root/nix/store" \
    "$test_root/etc/systemd/system" "$test_root/var/lib" "$test_root/run"

  local k3s_store="$test_root/nix/store/01234567890123456789012345678901-k3s"
  local docker_store="$test_root/nix/store/11234567890123456789012345678901-docker"
  mkdir -p "$k3s_store/bin" "$docker_store/bin"
  cat >"$k3s_store/bin/k3s" <<'K3S'
#!/usr/bin/env bash
printf '%s\n' 'k3s version v1.37.0+k3s1 (test) go version go1.27.4'
K3S
  cat >"$docker_store/bin/dockerd" <<'DOCKERD'
#!/usr/bin/env bash
printf '%s\n' 'Docker version 29.1.0, build test'
DOCKERD
  chmod 755 "$k3s_store/bin/k3s" "$docker_store/bin/dockerd"

  k3s_unit="$test_root/nix/store/21234567890123456789012345678901-ace-local-k3s.service"
  docker_unit="$test_root/nix/store/31234567890123456789012345678901-ace-local-docker.service"
  cat >"$k3s_unit" <<UNIT
[Service]
ExecStart=$k3s_store/bin/k3s server --data-dir=/var/lib/rancher/k3s --write-kubeconfig=/var/lib/rancher/k3s/ace-local.yaml --write-kubeconfig-mode=0600
Restart=always
UNIT
  cat >"$docker_unit" <<UNIT
[Service]
ExecStart=$docker_store/bin/dockerd --host=unix:///run/ace-docker/docker.sock --data-root=/var/lib/docker --exec-root=/run/ace-docker/exec
Restart=always
UNIT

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
    if [[ "$service" == ace-local-docker.service && "${ACE_TEST_FAIL_DOCKER_START:-0}" == 1 ]]; then exit 1; fi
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
    if [[ "$service" == ace-local-docker.service ]]; then
      mkdir -p "$root/run/ace-docker"
      : >"$root/run/ace-docker/docker.sock"
    fi
    ;;
  disable)
    if [[ "$1" == --now ]]; then shift; fi
    service="$1"
    rm -f "$state/active/$service" "$state/enabled/$service"
    if [[ "$service" == ace-local-docker.service ]]; then rm -f "$root/run/ace-docker/docker.sock"; fi
    ;;
  stop)
    service="$1"
    rm -f "$state/active/$service"
    if [[ "$service" == ace-local-docker.service ]]; then rm -f "$root/run/ace-docker/docker.sock"; fi
    ;;
  *) printf 'unsupported fake systemctl call: %s %s\n' "$command" "$*" >&2; exit 2 ;;
esac
SYSTEMCTL
  cat >"$test_root/bin/kubectl" <<'KUBECTL'
#!/usr/bin/env bash
set -euo pipefail
if [[ "${ACE_TEST_NOT_READY:-0}" == 1 ]]; then printf '%s\n' '0:'; else printf '%s\n' '1:READY'; fi
KUBECTL
  cat >"$test_root/bin/docker" <<'DOCKER'
#!/usr/bin/env bash
set -euo pipefail
if [[ "$*" == *'--host unix:///run/operator-docker.sock'* ]] && [[ "${ACE_TEST_SELECTED_DOCKER_FAIL:-0}" == 1 ]]; then
  : >"$ACE_LOCAL_TEST_ROOT/state/selected-docker-checked"
  exit 1
fi
if [[ "$*" == *'--host unix:///run/operator-docker.sock'* ]]; then
  : >"$ACE_LOCAL_TEST_ROOT/state/selected-docker-checked"
fi
if [[ "$*" == *' info '* || "$*" == info* ]]; then printf '%s\n' '29.1.0'; exit 0; fi
printf 'unexpected fake docker invocation: %s\n' "$*" >&2
exit 2
DOCKER
  cat >"$test_root/bin/socket-check" <<'SOCKET'
#!/usr/bin/env bash
set -euo pipefail
if [[ "$1" == "$ACE_LOCAL_TEST_ROOT/run/ace-docker/docker.sock" ]]; then
  [[ -f "$1" ]]
else
  [[ "$1" == /* && -f "$ACE_LOCAL_TEST_ROOT$1" ]]
fi
SOCKET
  chmod 755 "$test_root/bin/"*
}

run_manager() {
  ACE_LOCAL_TEST_MODE=1 ACE_LOCAL_TEST_ROOT="$test_root" ACE_LOCAL_TEST_K3S_UNIT="$k3s_unit" ACE_LOCAL_TEST_DOCKER_UNIT="$docker_unit" HOME="$home_path" bash "$repository_root/scripts/local-environment.sh" "$@"
}

install_once() {
  run_manager install "$repository_root" "$k3s_unit" "$docker_unit" \
    "$test_uid" "$test_gid" "$home_path" '' unknown
}

make_replacement_units() {
  local replacement_k3s="$test_root/nix/store/41234567890123456789012345678901-ace-local-k3s.service"
  local replacement_docker="$test_root/nix/store/51234567890123456789012345678901-ace-local-docker.service"
  cp -- "$k3s_unit" "$replacement_k3s"
  cp -- "$docker_unit" "$replacement_docker"
  k3s_unit="$replacement_k3s"
  docker_unit="$replacement_docker"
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
  k3s_unit="$replacement_unit"
}

test_repeated_install_and_uninstall() {
  new_case
  install_once
  assert_file "$test_root/var/lib/ace-local-environment/ownership.manifest"
  assert_file "$home_path/.config/ace/local-kubeconfig"
  assert_success test -L "$test_root/etc/systemd/system/ace-local-k3s.service"
  assert_success test -L "$test_root/etc/systemd/system/ace-local-docker.service"

  local first_manifest
  first_manifest="$(cat "$test_root/var/lib/ace-local-environment/ownership.manifest")"
  install_once
  [[ "$(cat "$test_root/var/lib/ace-local-environment/ownership.manifest")" == "$first_manifest" ]] \
    || fail 'repeated install changed the ownership manifest'

  printf '%s\n' 'persistent k3s fixture' >"$test_root/var/lib/rancher/k3s/cluster-state"
  printf '%s\n' 'persistent docker fixture' >"$test_root/var/lib/docker/image-state"
  local -a uninstall_args=("$test_uid" "$test_gid" "$home_path")
  local uninstall_output
  if uninstall_output="$(ACE_TEST_FAIL_DAEMON_RELOAD_ONCE=1 run_manager uninstall "${uninstall_args[@]}" 2>&1)"; then
    fail 'uninstall unexpectedly succeeded when systemd reload failed'
  fi
  assert_absent "$test_root/etc/systemd/system/ace-local-k3s.service"
  assert_absent "$test_root/etc/systemd/system/ace-local-docker.service"
  assert_file "$test_root/var/lib/ace-local-environment/ownership.manifest"
  assert_success run_manager uninstall "${uninstall_args[@]}"
  assert_absent "$test_root/etc/systemd/system/ace-local-k3s.service"
  assert_absent "$test_root/etc/systemd/system/ace-local-docker.service"
  assert_absent "$home_path/.config/ace/local-kubeconfig"
  assert_file "$test_root/var/lib/rancher/k3s/cluster-state"
  assert_file "$test_root/var/lib/docker/image-state"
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

test_default_docker_socket_requires_explicit_selection() {
  new_case
  : >"$test_root/run/docker.sock"
  assert_failure_contains 'must be explicitly selected' install_once
  assert_absent "$test_root/var/lib/ace-local-environment/ownership.manifest"
}

test_failed_readiness_rolls_back_links_and_preserves_data() {
  new_case
  if ACE_LOCAL_TEST_MODE=1 ACE_LOCAL_TEST_ROOT="$test_root" ACE_TEST_NOT_READY=1 ACE_LOCAL_TEST_K3S_UNIT="$k3s_unit" ACE_LOCAL_TEST_DOCKER_UNIT="$docker_unit" \
    HOME="$home_path" bash "$repository_root/scripts/local-environment.sh" install "$repository_root" "$k3s_unit" "$docker_unit" \
      "$test_uid" "$test_gid" "$home_path" '' unknown; then
    fail 'installation unexpectedly succeeded with an unready k3s node'
  fi
  assert_absent "$test_root/etc/systemd/system/ace-local-k3s.service"
  assert_absent "$test_root/etc/systemd/system/ace-local-docker.service"
  assert_absent "$test_root/var/lib/ace-local-environment/ownership.manifest"
  assert_absent "$home_path/.config/ace/local-kubeconfig"
  assert_file "$test_root/var/lib/ace-local-environment/data-ownership.manifest"
  assert_success test -d "$test_root/var/lib/rancher/k3s"
  assert_success test -d "$test_root/var/lib/docker"
}

test_docker_start_failure_rolls_back_new_install() {
  new_case
  if ACE_LOCAL_TEST_MODE=1 ACE_LOCAL_TEST_ROOT="$test_root" ACE_TEST_FAIL_DOCKER_START=1 ACE_LOCAL_TEST_K3S_UNIT="$k3s_unit" ACE_LOCAL_TEST_DOCKER_UNIT="$docker_unit" \
    HOME="$home_path" bash "$repository_root/scripts/local-environment.sh" install "$repository_root" "$k3s_unit" "$docker_unit" \
      "$test_uid" "$test_gid" "$home_path" '' unknown; then
    fail 'installation unexpectedly succeeded after Docker failed to start'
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
    ACE_LOCAL_TEST_DOCKER_UNIT="$docker_unit" ACE_TEST_KILL_MANAGER_AT_K3S_START=1 HOME="$home_path" \
    bash "$repository_root/scripts/local-environment.sh" install "$repository_root" "$k3s_unit" "$docker_unit" \
      "$test_uid" "$test_gid" "$home_path" '' unknown >"$test_root/interrupted-install.log" 2>&1 &
  local installer_pid=$! installer_status=0
  wait "$installer_pid" || installer_status=$?
  [[ "$installer_status" -ne 0 && -e "$test_root/state/manager-killed" ]] \
    || fail 'the install interruption failpoint did not terminate the manager'
  assert_file "$test_root/var/lib/ace-local-environment/install.transaction"

  assert_success install_once
  assert_file "$test_root/var/lib/ace-local-environment/ownership.manifest"
  assert_success test -f "$test_root/state/active/ace-local-k3s.service"
  assert_success test -f "$test_root/state/active/ace-local-docker.service"
  assert_absent "$test_root/var/lib/ace-local-environment/install.transaction"
}

test_interrupted_update_restores_previous_generation_before_retry() {
  new_case
  install_once
  local old_k3s_unit="$k3s_unit" installer_pid installer_status=0
  make_replacement_units
  ACE_LOCAL_TEST_MODE=1 ACE_LOCAL_TEST_ROOT="$test_root" ACE_LOCAL_TEST_K3S_UNIT="$k3s_unit" \
    ACE_LOCAL_TEST_DOCKER_UNIT="$docker_unit" ACE_TEST_KILL_MANAGER_AT_K3S_START=1 HOME="$home_path" \
    bash "$repository_root/scripts/local-environment.sh" install "$repository_root" "$k3s_unit" "$docker_unit" \
      "$test_uid" "$test_gid" "$home_path" '' unknown >"$test_root/interrupted-update.log" 2>&1 &
  installer_pid=$!
  wait "$installer_pid" || installer_status=$?
  [[ "$installer_status" -ne 0 ]] || fail 'the interrupted update unexpectedly succeeded'
  assert_file "$test_root/var/lib/ace-local-environment/install.transaction"

  assert_success install_once
  [[ "$(realpath -m -- "$test_root/etc/systemd/system/ace-local-k3s.service")" == "$k3s_unit" ]] \
    || fail 'retry did not install the requested k3s generation after restoring the old one'
  [[ "$(realpath -m -- "$test_root/etc/systemd/system/ace-local-docker.service")" == "$docker_unit" ]] \
    || fail 'retry did not install the requested Docker generation after restoring the old one'
  [[ "$(sed -n 's/^k3sUnit=//p' "$test_root/var/lib/ace-local-environment/ownership.manifest")" == "$k3s_unit" ]] \
    || fail 'ownership manifest does not describe the retried generation'
  [[ "$(tail -n 2 "$test_root/state/k3s-restart-targets")" == "$(printf '%s\n%s' "$old_k3s_unit" "$k3s_unit")" ]] \
    || fail 'recovery did not restart the previous k3s generation before retrying the replacement'
  [[ -f "$test_root/state/active/ace-local-k3s.service" && -f "$test_root/state/active/ace-local-docker.service" ]] \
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
  if output="$(ACE_TEST_KUBECONFIG_MARKER=failed run_manager install "$repository_root" "$k3s_unit" "$docker_unit" "$test_uid" "$test_gid" "$home_path" '' unknown 2>&1)"; then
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

test_explicit_local_docker_socket_is_accepted() {
  new_case
  : >"$test_root/run/operator-docker.sock"
  ACE_LOCAL_TEST_MODE=1 ACE_LOCAL_TEST_ROOT="$test_root" ACE_LOCAL_TEST_K3S_UNIT="$k3s_unit" \
    ACE_LOCAL_TEST_DOCKER_UNIT="$docker_unit" ACE_LOCAL_DOCKER_ENDPOINT=unix:///run/operator-docker.sock \
    HOME="$home_path" bash "$repository_root/scripts/local-environment.sh" install "$repository_root" "$k3s_unit" "$docker_unit" \
      "$test_uid" "$test_gid" "$home_path" unix:///run/operator-docker.sock unknown
  assert_file "$test_root/run/operator-docker.sock"
  assert_success run_manager uninstall "$test_uid" "$test_gid" "$home_path"
  assert_file "$test_root/run/operator-docker.sock"
}

test_selected_local_docker_endpoint_must_respond() {
  new_case
  : >"$test_root/run/operator-docker.sock"
  local output
  if output="$(ACE_TEST_SELECTED_DOCKER_FAIL=1 ACE_LOCAL_DOCKER_ENDPOINT=unix:///run/operator-docker.sock \
    run_manager install 2>&1)"; then
    fail 'installation unexpectedly succeeded when the explicitly selected Docker endpoint did not respond'
  fi
  [[ "$output" == *'Docker endpoint'* ]] || fail "failure did not identify the selected Docker endpoint: $output"
  assert_file "$test_root/state/selected-docker-checked"
  assert_absent "$test_root/etc/systemd/system/ace-local-k3s.service"
  assert_absent "$test_root/etc/systemd/system/ace-local-docker.service"
  assert_absent "$test_root/var/lib/ace-local-environment/ownership.manifest"
  assert_file "$test_root/run/operator-docker.sock"
}

test_tampered_manifest_fails_before_service_changes() {
  new_case
  install_once
  printf '%s\n' 'tampered' >>"$test_root/var/lib/ace-local-environment/ownership.manifest"
  assert_failure_contains 'checksum' run_manager uninstall "$test_uid" "$test_gid" "$home_path"
  assert_success test -f "$test_root/state/active/ace-local-k3s.service"
  assert_success test -f "$test_root/state/active/ace-local-docker.service"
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

test_missing_gcroot_fails_before_service_changes() {
  new_case
  install_once
  local k3s_root
  k3s_root="$(sed -n 's/^k3sRoot=//p' "$test_root/var/lib/ace-local-environment/ownership.manifest")"
  [[ -n "$k3s_root" && -L "$k3s_root" ]] || fail 'fixture k3s GC root is missing before tamper test'
  rm -f -- "$k3s_root"
  assert_failure_contains 'GC root is missing' run_manager uninstall "$test_uid" "$test_gid" "$home_path"
  assert_success test -f "$test_root/state/active/ace-local-k3s.service"
  assert_success test -L "$test_root/etc/systemd/system/ace-local-docker.service"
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
  assert_failure_contains 'service version change against existing data requires a separately reviewed migration' install_once
  [[ "$(realpath -m -- "$test_root/etc/systemd/system/ace-local-k3s.service")" == "$previous_unit" ]] \
    || fail 'a rejected k3s version change modified the active unit link'
  [[ "$(cat "$test_root/var/lib/ace-local-environment/ownership.manifest")" == "$previous_manifest" ]] \
    || fail 'a rejected k3s version change modified the ownership manifest'
  assert_success test -f "$test_root/state/active/ace-local-k3s.service"
  assert_success test -f "$test_root/state/active/ace-local-docker.service"
}

test_concurrent_installs_serialize_service_mutations() {
  new_case
  local first_pid second_pid attempts calls_before calls_after
  ACE_LOCAL_TEST_MODE=1 ACE_LOCAL_TEST_ROOT="$test_root" ACE_LOCAL_TEST_K3S_UNIT="$k3s_unit" \
    ACE_LOCAL_TEST_DOCKER_UNIT="$docker_unit" ACE_TEST_HOLD_K3S_START=1 HOME="$home_path" \
    bash "$repository_root/scripts/local-environment.sh" install "$repository_root" "$k3s_unit" "$docker_unit" \
      "$test_uid" "$test_gid" "$home_path" '' unknown >"$test_root/first.log" 2>&1 &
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
    ACE_LOCAL_TEST_DOCKER_UNIT="$docker_unit" ACE_LOCAL_TEST_LOCK_WAIT_FILE="$test_root/state/second-waiting" \
    HOME="$home_path" bash "$repository_root/scripts/local-environment.sh" install "$repository_root" "$k3s_unit" "$docker_unit" \
      "$test_uid" "$test_gid" "$home_path" '' unknown >"$test_root/second.log" 2>&1 &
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
  assert_success test -f "$test_root/state/active/ace-local-docker.service"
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
test_repeated_install_and_uninstall
test_unrelated_unit_conflict_is_preserved
test_unrelated_kubeconfig_conflict_is_preserved
test_default_docker_socket_requires_explicit_selection
test_failed_readiness_rolls_back_links_and_preserves_data
test_docker_start_failure_rolls_back_new_install
test_interrupted_install_recovers_before_reconcile
test_interrupted_update_restores_previous_generation_before_retry
test_failed_reconcile_restores_kubeconfigs
test_foreign_symlink_conflict_is_preserved
test_explicit_local_docker_socket_is_accepted
test_selected_local_docker_endpoint_must_respond
test_tampered_manifest_fails_before_service_changes
test_unsafe_metadata_directory_mode_fails_before_service_changes
test_missing_manifest_fails_closed
test_unowned_active_ace_name_fails_closed
test_k3s_version_change_requires_migration
test_missing_gcroot_fails_before_service_changes
test_concurrent_installs_serialize_service_mutations
printf '%s\n' 'PASS: local environment lifecycle contracts'
