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
    printf '%s\n' 'Usage: bash scripts/local-environment-entrypoint.sh install|uninstall' >&2
    exit 2
    ;;
esac

nix_bin="${NIX_BIN:-}"
if [[ -z "$nix_bin" ]]; then
  nix_bin="$(command -v nix 2>/dev/null || true)"
fi
if [[ -z "$nix_bin" && -x /nix/var/nix/profiles/default/bin/nix ]]; then
  nix_bin='/nix/var/nix/profiles/default/bin/nix'
fi
[[ -n "$nix_bin" && -x "$nix_bin" ]] \
  || { printf '%s\n' 'Nix is unavailable; run scripts/bootstrap-local-nix.sh first.' >&2; exit 2; }

flake_source="$(mktemp -d /tmp/ace-local-flake.XXXXXX)"
readonly flake_source
chmod 700 "$flake_source"
trap 'rm -rf -- "$flake_source"' EXIT
install -d -m 700 -- "$flake_source/nix" "$flake_source/scripts"

for relative_path in flake.nix flake.lock nix/local-environment.nix scripts/local-environment-root.sh; do
  source_path="$repository_root/$relative_path"
  [[ -f "$source_path" && ! -L "$source_path" ]] \
    || { printf 'Expected a regular flake input at %s\n' "$relative_path" >&2; exit 2; }
  install -m 644 -- "$source_path" "$flake_source/$relative_path"
done

nix_features=(--extra-experimental-features 'nix-command flakes')
ACE_LOCAL_NIX_FLAKE_SOURCE="$flake_source" "$nix_bin" "${nix_features[@]}" \
  develop --no-write-lock-file "$flake_source#default" \
  --command bash "$repository_root/scripts/local-environment.sh" "$action"
