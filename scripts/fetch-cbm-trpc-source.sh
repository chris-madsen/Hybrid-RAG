#!/usr/bin/env bash
# Fetch the immutable source tree used by the upstream CBM D1-D5 questions.
set -euo pipefail
umask 077
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
inputs="$root/benchmarks/cbm-savings/task-image-inputs.json"
revision="$(jq -er .sourceRevision "$inputs")"
expected_tree="$(jq -er .sourceTree "$inputs")"
repository="$(jq -er .sourceRepository "$inputs")"
if [[ "$#" != 1 || "$1" != /* || -e "$1" || -L "$1" ]]; then
  printf '%s\n' 'Usage: fetch-cbm-trpc-source.sh NEW_ABSOLUTE_DIRECTORY' >&2
  exit 2
fi
target="$1"
mkdir -- "$target"
git -C "$target" init --quiet
git -C "$target" remote add origin "$repository"
git -C "$target" fetch --no-tags --depth=1 origin "$revision"
git -C "$target" checkout --quiet --detach FETCH_HEAD
test "$(git -C "$target" rev-parse HEAD)" = "$revision"
test "$(git -C "$target" rev-parse 'HEAD^{tree}')" = "$expected_tree"
test -z "$(git -C "$target" status --porcelain=v1 --untracked-files=all)"
