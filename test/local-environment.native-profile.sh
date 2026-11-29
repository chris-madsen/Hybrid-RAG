#!/usr/bin/env bash
# Real Nix generation contract; no root service mutation or garbage collection.
set -euo pipefail

command -v nix-store >/dev/null
command -v nix-env >/dev/null
nix-store --version
nix-env --version

temporary="$(mktemp -d)"
trap 'rm -rf -- "$temporary"' EXIT
chmod 700 "$temporary"
mkdir "$temporary/first" "$temporary/second" "$temporary/profile-dir" "$temporary/unrelated-dir"
printf '%s\n' first >"$temporary/first/marker"
printf '%s\n' second >"$temporary/second/marker"
first="$(nix-store --add "$temporary/first")"
second="$(nix-store --add "$temporary/second")"
profile="$temporary/profile-dir/services"
unrelated="$temporary/unrelated-dir/services"

# This proves actual native generation creation, rooting and switching rather
# than reproducing those semantics in a mock. No global Nix profile is changed.
nix-env --profile "$unrelated" --set "$first"
unrelated_before="$(readlink -- "$unrelated")"
nix-env --profile "$profile" --set "$first"
previous="$(readlink -- "$profile")"
[[ "$previous" =~ ^services-([1-9][0-9]*)-link$ ]]
previous_number="${BASH_REMATCH[1]}"
[[ "$(realpath -e -- "$profile")" == "$first" ]]
nix-env --profile "$profile" --set "$second"
[[ "$(realpath -e -- "$profile")" == "$second" ]]
[[ "$(realpath -e -- "$(dirname -- "$profile")/$previous")" == "$first" ]]
nix-store --query --roots "$first" | grep -F -- "$(dirname -- "$profile")/$previous"
# Explicit generation selection, not relative --rollback.
nix-env --profile "$profile" --switch-generation "$previous_number"
[[ "$(readlink -- "$profile")" == "$previous" ]]
[[ "$(realpath -e -- "$profile")" == "$first" ]]
nix-env --profile "$profile" --delete-generations old
[[ "$(cat -- "$profile/marker")" == first ]]
[[ "$(find "$(dirname -- "$profile")" -maxdepth 1 -name 'services-*-link' | wc -l)" -eq 1 ]]
[[ "$(readlink -- "$unrelated")" == "$unrelated_before" ]]
[[ "$(cat -- "$unrelated/marker")" == first ]]
printf '%s\n' 'PASS: real isolated Nix profile generation, GC-root registration, exact rollback and cleanup'
