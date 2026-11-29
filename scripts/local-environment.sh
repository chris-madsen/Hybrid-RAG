#!/usr/bin/env bash
set -euo pipefail

script_directory="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
readonly script_directory
repository_root="$(cd -- "$script_directory/.." && pwd -P)"
readonly repository_root
readonly action="${1:-}"

case "$action" in
  install|uninstall) ;;
  *)
    printf '%s\n' 'Usage: bash scripts/local-environment.sh install|uninstall' >&2
    exit 2
    ;;
esac

if [[ "$(id -u)" -eq 0 ]]; then
  printf '%s\n' 'Run the lifecycle entrypoint as the operator; only its immutable Nix manager is elevated.' >&2
  exit 2
fi

test_mode="${ACE_LOCAL_TEST_MODE:-0}"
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
    printf '%s\n' 'Non-interactive sudo is required for ACE-owned systemd services and the host Docker API.' >&2
    exit 2
  fi
fi

selected_endpoint="${ACE_LOCAL_DOCKER_ENDPOINT:-unix:///run/docker.sock}"
if [[ -n "${DOCKER_CONTEXT:-}" ]]; then
  printf '%s\n' 'DOCKER_CONTEXT is not accepted; explicitly select a local Unix socket with ACE_LOCAL_DOCKER_ENDPOINT.' >&2
  exit 2
fi
if [[ -n "${DOCKER_HOST:-}" && "${DOCKER_HOST}" != "$selected_endpoint" ]]; then
  printf '%s\n' 'DOCKER_HOST selects a different endpoint; explicitly select a local Unix socket with ACE_LOCAL_DOCKER_ENDPOINT.' >&2
  exit 2
fi
if [[ "$selected_endpoint" != 'unix:///run/docker.sock' ]]; then
  printf '%s\n' 'This local environment uses the existing system Docker socket at unix:///run/docker.sock.' >&2
  exit 2
fi

if [[ "$action" == 'install' && "$test_mode" != '1' ]]; then
  ACE_LOCAL_DOCKER_ENDPOINT="$selected_endpoint" docker info --format '{{.ServerVersion}}' >/dev/null 2>&1 \
    || { printf '%s\n' 'The existing system Docker endpoint at unix:///run/docker.sock is not usable with non-interactive sudo.' >&2; exit 2; }
fi

operator_uid="$(id -u)"
operator_gid="$(id -g)"
operator_home="$HOME"
source_revision="$(git -C "$repository_root" rev-parse --verify HEAD 2>/dev/null || true)"
if [[ ! "$source_revision" =~ ^[a-f0-9]{40}$ ]] && command -v git.exe >/dev/null 2>&1 \
  && command -v wslpath >/dev/null 2>&1; then
  windows_repository_root="$(wslpath -w "$repository_root" 2>/dev/null || true)"
  if [[ -n "$windows_repository_root" ]]; then
    source_revision="$(git.exe -C "$windows_repository_root" rev-parse --verify HEAD 2>/dev/null || true)"
  fi
fi
[[ "$source_revision" =~ ^[a-f0-9]{40}$ ]] || source_revision='unknown'

run_manager() {
  if [[ "$test_mode" == '1' ]]; then
    ACE_LOCAL_TEST_MODE=1 ACE_LOCAL_TEST_ROOT="$test_root" ACE_LOCAL_SOURCE_REVISION="$source_revision" \
      bash "$manager" "$@"
  else
    sudo -n -- "$manager" "$@"
  fi
}

case "$action" in
  install)
    if [[ "$test_mode" == '1' ]]; then
      k3s_paths=("${ACE_LOCAL_TEST_K3S_UNIT:-}")
      docker_paths=("${ACE_LOCAL_TEST_DOCKER_UNIT:-}")
    else
      nix_bin="${NIX_BIN:-$(command -v nix 2>/dev/null || true)}"
      if [[ -z "$nix_bin" && -x /nix/var/nix/profiles/default/bin/nix ]]; then
        nix_bin='/nix/var/nix/profiles/default/bin/nix'
      fi
      [[ -n "$nix_bin" && -x "$nix_bin" ]] || { printf '%s\n' 'Nix is unavailable; run scripts/bootstrap-local-nix.sh first.' >&2; exit 2; }

      nix_features=(--extra-experimental-features 'nix-command flakes')
      flake_source="${ACE_LOCAL_NIX_FLAKE_SOURCE:-$repository_root}"
      [[ -f "$flake_source/flake.lock" && -f "$flake_source/flake.nix" ]] \
        || { printf '%s\n' 'The staged Nix flake source is incomplete.' >&2; exit 2; }
      k3s_output="$("$nix_bin" "${nix_features[@]}" build --no-link --print-out-paths --no-write-lock-file "$flake_source#ace-local-k3s-unit")"
      docker_output="$("$nix_bin" "${nix_features[@]}" build --no-link --print-out-paths --no-write-lock-file "$flake_source#ace-local-docker-unit")"
      mapfile -t k3s_paths <<<"$k3s_output"
      mapfile -t docker_paths <<<"$docker_output"
    fi

    [[ "${#k3s_paths[@]}" -eq 1 && -n "${k3s_paths[0]}" ]] || { printf '%s\n' 'Nix did not produce exactly one k3s unit output.' >&2; exit 1; }
    [[ "${#docker_paths[@]}" -eq 1 && -n "${docker_paths[0]}" ]] || { printf '%s\n' 'Nix did not produce exactly one Docker unit output.' >&2; exit 1; }

    run_manager install "$repository_root" "${k3s_paths[0]}" "${docker_paths[0]}" \
      "$operator_uid" "$operator_gid" "$operator_home" "$selected_endpoint" "$source_revision"
    ;;
  uninstall)
    run_manager uninstall "$operator_uid" "$operator_gid" "$operator_home"
    ;;
esac
