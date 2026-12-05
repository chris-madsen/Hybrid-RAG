#!/usr/bin/env bash
set -euo pipefail

script_directory="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
readonly script_directory
repository_root="$(cd -- "$script_directory/.." && pwd -P)"
readonly repository_root
readonly action="${1:-}"

case "$action" in
  install|uninstall|install-openbao-host|uninstall-openbao-host|bootstrap-openbao-local|install-gitops-local) ;;
  *)
    printf '%s\n' 'Usage: bash scripts/local-environment.sh install|uninstall|install-openbao-host|uninstall-openbao-host|bootstrap-openbao-local|install-gitops-local' >&2
    exit 2
    ;;
esac

if [[ "$(id -u)" -eq 0 ]]; then
  printf '%s\n' 'Run the lifecycle entrypoint as the operator; only its immutable Nix manager is elevated.' >&2
  exit 2
fi

test_mode="${ACE_LOCAL_TEST_MODE:-0}"
[[ "$test_mode" == '0' || "$test_mode" == '1' ]] \
  || { printf '%s\n' 'ACE_LOCAL_TEST_MODE must be 0 or 1.' >&2; exit 2; }
if [[ "$test_mode" == '1' ]]; then
  [[ -n "${ACE_LOCAL_TEST_ROOT:-}" && -d "$ACE_LOCAL_TEST_ROOT" && ! -L "$ACE_LOCAL_TEST_ROOT" ]] \
    || { printf '%s\n' 'ACE_LOCAL_TEST_ROOT must be an existing temporary directory.' >&2; exit 2; }
  test_root="$(realpath -e -- "$ACE_LOCAL_TEST_ROOT")"
  [[ "$test_root" == /tmp/ace-local-environment-test.* && -O "$test_root" ]] \
    || { printf '%s\n' 'The lifecycle test adapter is limited to this unprivileged user under /tmp.' >&2; exit 2; }
  readonly test_root
  manager="$repository_root/scripts/local-environment-root.sh"
else
  manager="$(command -v ace-local-environment-manager 2>/dev/null || true)"
  [[ -n "$manager" && "$manager" == /nix/store/* && -x "$manager" ]] \
    || { printf '%s\n' 'Enter the locked Nix devShell before managing local services.' >&2; exit 2; }
  if ! command -v sudo >/dev/null 2>&1 || ! sudo -n true >/dev/null 2>&1; then
    printf '%s\n' 'Non-interactive sudo is required for the ACE-owned k3s service.' >&2
    exit 2
  fi
fi

operator_uid="$(id -u)"
operator_gid="$(id -g)"
operator_home="$HOME"
source_revision="$(git -C "$repository_root" rev-parse --verify HEAD 2>/dev/null || true)"
[[ "$source_revision" =~ ^[a-f0-9]{40}$ ]] \
  || { printf '%s\n' 'An exact Linux Git source revision is required for the local environment.' >&2; exit 2; }

run_manager() {
  if [[ "$test_mode" == '1' ]]; then
    ACE_LOCAL_TEST_MODE=1 ACE_LOCAL_TEST_ROOT="$test_root" ACE_LOCAL_SOURCE_REVISION="$source_revision" \
      bash "$manager" "$@"
  else
    sudo -n -- "$manager" "$@"
  fi
}
run_openbao_manager() {
  local operation="$1"
  if [[ "$test_mode" == '1' ]]; then
    ACE_OPENBAO_TEST_MODE=1 ACE_OPENBAO_TEST_ROOT="$test_root" bash "$repository_root/scripts/openbao-host-manager.sh" "$operation"
  else
    local manager
    manager="$(command -v ace-openbao-host-manager 2>/dev/null || true)"
    [[ -n "$manager" && "$manager" == /nix/store/* && -x "$manager" ]] \
      || { printf '%s\n' 'Enter the locked Nix devShell before managing host OpenBao.' >&2; exit 2; }
    command -v sudo >/dev/null 2>&1 && sudo -n true >/dev/null 2>&1 \
      || { printf '%s\n' 'Non-interactive sudo is required for the OpenBao host unit.' >&2; exit 2; }
    sudo -n -- "$manager" "$operation"
  fi
}
run_openbao_bootstrap() {
  bash "$repository_root/scripts/bootstrap-openbao-local.sh"
}
run_helm_environment() {
  KUBECONFIG="$operator_home/.config/ace/local-kubeconfig" \
    bash "$repository_root/scripts/local-helm-environment.sh" "$@"
}
run_local_python_checks() {
  local python_environment="$operator_home/.local/share/ace/local-python"
  export UV_PROJECT_ENVIRONMENT="$python_environment"
  uv sync --project "$repository_root" --locked --python python3.13 --no-dev --no-install-project --no-install-package harbor
  ACE_LOCAL_PYTHON="$python_environment/bin/python" \
    bash "$repository_root/scripts/check-local-python-tools.sh" --graphiti-only
}

sudo_keepalive_pid=''
stop_sudo_timestamp_keepalive() {
  [[ -n "$sudo_keepalive_pid" ]] || return 0
  if jobs -pr | grep -Fxq "$sudo_keepalive_pid"; then
    kill -TERM "$sudo_keepalive_pid" 2>/dev/null || true
  fi
  wait "$sudo_keepalive_pid" 2>/dev/null || true
}
start_sudo_timestamp_keepalive() {
  [[ "$test_mode" == '0' ]] || return 0
  if ! sudo -n -v; then
    printf '%s\n' 'Cannot refresh sudo timestamp; subsequent non-interactive privileged commands must still authorize.' >&2
    return 0
  fi
  bash "$script_directory/sudo-timestamp-keepalive.sh" 60 "$$" &
  sudo_keepalive_pid=$!
  trap stop_sudo_timestamp_keepalive EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
}

resolve_test_unit_paths() {
  k3s_paths=("${ACE_LOCAL_TEST_K3S_UNIT:-}")
}

resolve_locked_unit_paths() {
  local nix_bin
  local -a nix_features
  local flake_source
  local k3s_output

  nix_bin="${NIX_BIN:-$(command -v nix 2>/dev/null || printf '%s' /nix/var/nix/profiles/default/bin/nix)}"
  [[ -n "$nix_bin" && -x "$nix_bin" ]] \
    || { printf '%s\n' 'Nix is unavailable; run scripts/bootstrap-local-nix.sh first.' >&2; exit 2; }

  nix_features=(--extra-experimental-features 'nix-command flakes')
  flake_source="${ACE_LOCAL_NIX_FLAKE_SOURCE:-$repository_root}"
  [[ -f "$flake_source/flake.lock" && -f "$flake_source/flake.nix" ]] \
    || { printf '%s\n' 'The staged Nix flake source is incomplete.' >&2; exit 2; }
  k3s_output="$("$nix_bin" "${nix_features[@]}" build --no-link --print-out-paths --no-write-lock-file "$flake_source#ace-local-k3s-unit")"
  mapfile -t k3s_paths <<<"$k3s_output"
}

declare -Ar UNIT_PATH_RESOLVERS=(
  [0]=resolve_locked_unit_paths
  [1]=resolve_test_unit_paths
)

install_local_environment() {
  local -a k3s_paths=()

  if [[ "$test_mode" != '1' ]]; then
    run_local_python_checks
  fi
  "${UNIT_PATH_RESOLVERS[$test_mode]}"

  [[ "${#k3s_paths[@]}" -eq 1 && -n "${k3s_paths[0]}" ]] \
    || { printf '%s\n' 'Nix did not produce exactly one k3s unit output.' >&2; exit 1; }
  run_manager install "$repository_root" "${k3s_paths[0]}" \
    "$operator_uid" "$operator_gid" "$operator_home" "$source_revision"
  if [[ "$test_mode" != '1' || "${ACE_LOCAL_TEST_HELM:-0}" == '1' ]]; then
    run_helm_environment install
  fi
  if [[ "$test_mode" != '1' ]]; then
    if command -v hermes >/dev/null 2>&1; then
      python3 "$repository_root/scripts/install-hermes-worktree-routing.py"
    else
      printf '%s\n' 'Hermes is not installed; install the pinned Hermes release and run make enable-hermes-workspaces before sending requests.'
    fi
  fi
}

uninstall_local_environment() {
  if [[ "$test_mode" != '1' || "${ACE_LOCAL_TEST_HELM:-0}" == '1' ]]; then
    local kubeconfig="$operator_home/.config/ace/local-kubeconfig"
    local ownership_manifest='/var/lib/ace-local-environment/ownership.manifest'
    if [[ -f "$kubeconfig" ]]; then
      run_helm_environment uninstall
    elif [[ -e "$ownership_manifest" || -L "$ownership_manifest" ]]; then
      printf '%s\n' 'ACE owns a local k3s service but its kubeconfig is missing; refusing to stop k3s before Helm release cleanup.' >&2
      exit 2
    fi
  fi
  run_manager uninstall "$operator_uid" "$operator_gid" "$operator_home"
}

install_openbao_host() { run_openbao_manager install; }
uninstall_openbao_host() { run_openbao_manager uninstall; }
bootstrap_openbao_local() { run_openbao_bootstrap; }
install_gitops_local() { bash "$repository_root/scripts/bootstrap-flux-local.sh"; }

declare -Ar LOCAL_ENVIRONMENT_ACTIONS=(
  [install]=install_local_environment
  [uninstall]=uninstall_local_environment
  [install-openbao-host]=install_openbao_host
  [uninstall-openbao-host]=uninstall_openbao_host
  [bootstrap-openbao-local]=bootstrap_openbao_local
  [install-gitops-local]=install_gitops_local
)
start_sudo_timestamp_keepalive
"${LOCAL_ENVIRONMENT_ACTIONS[$action]}"
