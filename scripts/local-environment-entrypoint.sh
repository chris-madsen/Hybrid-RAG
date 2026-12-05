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
    printf '%s\n' 'Usage: bash scripts/local-environment-entrypoint.sh install|uninstall|install-openbao-host|uninstall-openbao-host|bootstrap-openbao-local|install-gitops-local' >&2
    exit 2
    ;;
esac

nix_bin="${NIX_BIN:-$(command -v nix 2>/dev/null || printf '%s' /nix/var/nix/profiles/default/bin/nix)}"
[[ -n "$nix_bin" && -x "$nix_bin" ]] \
  || { printf '%s\n' 'Nix is unavailable; run scripts/bootstrap-local-nix.sh first.' >&2; exit 2; }

flake_source="$(mktemp -d /tmp/ace-local-flake.XXXXXX)"
readonly flake_source
chmod 700 "$flake_source"
trap 'rm -rf -- "$flake_source"' EXIT
install -d -m 700 -- "$flake_source/nix" "$flake_source/scripts"

stage_flake_input() {
  local relative_path="$1"
  local source_path="$repository_root/$relative_path"
  local target_path="$flake_source/$relative_path"
  [[ -f "$source_path" && ! -L "$source_path" && "$(realpath -e -- "$source_path")" == "$source_path" ]] \
    || { printf 'Expected a regular flake input without symlinked ancestors at %s\n' "$relative_path" >&2; exit 2; }
  install -d -m 700 -- "$(dirname -- "$target_path")"
  install -m 644 -- "$source_path" "$target_path"
}

for relative_path in flake.nix flake.lock scripts/local-environment-root.sh scripts/openbao-host-manager.sh; do
  stage_flake_input "$relative_path"
done

nix_input_manifest="$flake_source/.nix-inputs"
git -C "$repository_root" ls-files -z -- nix patches >"$nix_input_manifest"
[[ -s "$nix_input_manifest" ]] \
  || { printf '%s\n' 'No tracked Nix source files were found.' >&2; exit 2; }
while IFS= read -r -d '' relative_path; do
  stage_flake_input "$relative_path"
done <"$nix_input_manifest"
rm -- "$nix_input_manifest"

nix_features=(--extra-experimental-features 'nix-command flakes')
ACE_LOCAL_NIX_FLAKE_SOURCE="$flake_source" "$nix_bin" "${nix_features[@]}" \
  develop --no-write-lock-file "$flake_source#default" \
  --command bash "$repository_root/scripts/local-environment.sh" "$action"
