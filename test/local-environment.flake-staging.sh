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
done < <(git -C "$source_root" ls-files -z -- flake.nix flake.lock nix patches scripts/local-environment-root.sh scripts/openbao-host-manager.sh)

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

# A tracked regular file can be replaced via a symlinked parent even when
# the leaf is not itself a symlink. Never copy those external bytes into Nix.
fixture="$temporary_root/checkout"
outside="$temporary_root/outside"
mkdir -p "$fixture/scripts" "$fixture/nix" "$outside"
cp -- "$repository_root/scripts/local-environment-entrypoint.sh" "$fixture/scripts/"
touch "$fixture/flake.nix" "$fixture/flake.lock" "$fixture/scripts/local-environment-root.sh" "$fixture/scripts/openbao-host-manager.sh"
printf 'tracked\n' >"$fixture/nix/module.nix"
git -C "$fixture" init -q
git -C "$fixture" add flake.nix flake.lock scripts nix
mv -- "$fixture/nix/module.nix" "$outside/module.nix"
rmdir -- "$fixture/nix"
ln -s -- "$outside" "$fixture/nix"
if rejected="$(NIX_BIN="$fake_nix" bash "$fixture/scripts/local-environment-entrypoint.sh" uninstall 2>&1)"; then
  printf '%s\n' 'Symlinked Nix ancestor unexpectedly accepted' >&2
  exit 1
fi
[[ "$rejected" == *'Expected a regular flake input without symlinked ancestors at nix/module.nix'* ]] \
  || { printf 'Unexpected staging rejection: %s\n' "$rejected" >&2; exit 1; }

printf '%s\n' 'local environment flake staging passed'
