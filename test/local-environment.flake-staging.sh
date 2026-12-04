#!/usr/bin/env bash
set -euo pipefail

repository_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
readonly repository_root
temporary_root="$(mktemp -d "${TMPDIR:-/tmp}/ace-local-flake-staging-test.XXXXXX")"
readonly temporary_root
readonly fake_nix="$temporary_root/nix"
trap 'rm -rf -- "$temporary_root"' EXIT

cat >"$fake_nix" <<'FAKE_NIX'
#!/usr/bin/env bash
set -euo pipefail

readonly source_root="${ACE_LOCAL_TEST_SOURCE_ROOT:?}"
readonly staged_source="${ACE_LOCAL_NIX_FLAKE_SOURCE:?}"
readonly expected_command="$source_root/scripts/local-environment.sh"

[[ "$#" -ge 9 ]] || { printf '%s\n' 'Nix received too few arguments.' >&2; exit 1; }
[[ "$1" == '--extra-experimental-features' && "$2" == 'nix-command flakes' ]] \
  || { printf '%s\n' 'Nix feature flags were not preserved.' >&2; exit 1; }
[[ "$3" == 'develop' && "$4" == '--no-write-lock-file' \
  && "$5" == "$staged_source#default" && "$6" == '--command' ]] \
  || { printf '%s\n' 'Nix develop did not receive the staged Linux flake.' >&2; exit 1; }
[[ "$7" == 'bash' && "$8" == "$expected_command" && "$9" == 'uninstall' ]] \
  || { printf '%s\n' 'Nix develop did not invoke the requested lifecycle action.' >&2; exit 1; }
[[ -d "$staged_source" && ! -e "$staged_source/.git" ]] \
  || { printf '%s\n' 'The staged flake must be a standalone Linux source directory.' >&2; exit 1; }

[[ -f "$staged_source/nix/pnpm.nix" && -f "$staged_source/patches/riftri/0001-agent-git-compat.patch" ]] || { printf '%s\n' 'The staged flake is missing a transitive Nix module input.' >&2; exit 1; }
while IFS= read -r -d '' relative_path; do
  cmp -- "$source_root/$relative_path" "$staged_source/$relative_path" || { printf 'Staged flake input differs: %s\n' "$relative_path" >&2; exit 1; }
done < <(git -C "$source_root" ls-files -z -- flake.nix flake.lock nix patches scripts/local-environment-root.sh)

printf '%s\n' "$staged_source" >"${ACE_LOCAL_TEST_OUTPUT:?}"
printf '%s\n' 'staged flake source verified'
FAKE_NIX
chmod 700 "$fake_nix"

readonly output_file="$temporary_root/staged-source.path"
output="$(ACE_LOCAL_TEST_SOURCE_ROOT="$repository_root" ACE_LOCAL_TEST_OUTPUT="$output_file" \
  NIX_BIN="$fake_nix" bash "$repository_root/scripts/local-environment-entrypoint.sh" uninstall)"

[[ "$output" == *'staged flake source verified'* ]] \
  || { printf 'Unexpected staging output: %s\n' "$output" >&2; exit 1; }
staged_source="$(cat -- "$output_file")"
[[ ! -e "$staged_source" ]] \
  || { printf 'Temporary flake source was not removed: %s\n' "$staged_source" >&2; exit 1; }

printf '%s\n' 'local environment flake staging passed'
