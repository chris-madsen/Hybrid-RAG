#!/usr/bin/env bash
set -euo pipefail

readonly NIX_INSTALLER_VERSION='2.36.0'
readonly NIX_INSTALLER_URL="https://releases.nixos.org/nix/nix-${NIX_INSTALLER_VERSION}/nix-installer-x86_64-linux"
readonly NIX_INSTALLER_SHA256='650457665d09a3d06574656a10b870505ebd157faff00c62829927043414f88d'
readonly NIX_DEFAULT_BIN='/nix/var/nix/profiles/default/bin/nix'

locate_nix_on_path() { command -v nix 2>/dev/null || true; }
locate_nix_default_profile() {
  [[ -x "$NIX_DEFAULT_BIN" ]] || return 1
  printf '%s\n' "$NIX_DEFAULT_BIN"
}
declare -Ar NIX_LOCATORS=(
  [path]=locate_nix_on_path
  [default]=locate_nix_default_profile
)
readonly -a NIX_LOCATOR_ORDER=(path default)
find_working_nix() {
  local locator candidate
  for locator in "${NIX_LOCATOR_ORDER[@]}"; do
    candidate="$("${NIX_LOCATORS[$locator]}")" || continue
    [[ -n "$candidate" ]] || continue
    if "$candidate" --version >/dev/null 2>&1; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  return 1
}

if nix_bin="$(find_working_nix)"; then
  printf 'Nix is already available: %s\n' "$("$nix_bin" --version)"
  exit 0
fi

if [[ "$(uname -s)" != 'Linux' || "$(uname -m)" != 'x86_64' ]]; then
  printf '%s\n' 'The pinned Nix bootstrap supports Ubuntu x86_64 Linux only.' >&2
  exit 2
fi

if [[ ! -r /etc/os-release ]]; then
  printf '%s\n' 'Cannot identify the host operating system.' >&2
  exit 2
fi
# shellcheck disable=SC1091
. /etc/os-release
if [[ "${ID:-}" != 'ubuntu' ]]; then
  printf 'Expected Ubuntu, found ID=%s.\n' "${ID:-unknown}" >&2
  exit 2
fi

if [[ ! -d /run/systemd/system ]] || ! command -v systemctl >/dev/null 2>&1 \
  || ! timeout 5s systemctl --system show --property=Version --value >/dev/null 2>&1; then
  printf '%s\n' 'A running systemd system manager is required; enable systemd in WSL and retry.' >&2
  exit 2
fi

for required_command in curl sha256sum mktemp timeout; do
  if ! command -v "$required_command" >/dev/null 2>&1; then
    printf 'Required host command is missing: %s\n' "$required_command" >&2
    exit 2
  fi
done

if [[ "$(id -u)" -ne 0 ]]; then
  if ! command -v sudo >/dev/null 2>&1 || ! sudo -n true >/dev/null 2>&1; then
    printf '%s\n' 'Non-interactive sudo access is required for the multi-user Nix installation.' >&2
    exit 2
  fi
fi

temporary_directory="$(mktemp -d "${TMPDIR:-/tmp}/ace-nix-installer.XXXXXX")"
chmod 700 "$temporary_directory"
trap 'rm -rf -- "$temporary_directory"' EXIT

installer_path="$temporary_directory/nix-installer"
curl --fail --location --proto '=https' --tlsv1.2 --silent --show-error \
  --output "$installer_path" "$NIX_INSTALLER_URL"
printf '%s  %s\n' "$NIX_INSTALLER_SHA256" "$installer_path" | sha256sum --check --status \
  || {
    printf 'Pinned Nix installer %s failed SHA-256 verification.\n' "$NIX_INSTALLER_VERSION" >&2
    exit 1
  }
chmod 700 "$installer_path"

"$installer_path" install linux --init systemd --enable-flakes --no-modify-profile --no-confirm

if nix_bin="$(find_working_nix)"; then
  printf 'Installed Nix with the pinned %s installer: %s\n' "$NIX_INSTALLER_VERSION" \
    "$("$nix_bin" --version)"
else
  printf '%s\n' 'The installer returned successfully, but the Nix command is not available at the standard multi-user path.' >&2
  exit 1
fi

