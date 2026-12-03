#!/usr/bin/env bash
# Exact-source readiness gate. Never operate on the original project checkout.
set -euo pipefail
base="$(cd "${1:?pass disposable filesystem directory}" && pwd -P)"
ace="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
root="$(mktemp -d "$base/ace-riftri-actual.XXXXXXXX")"
trap 'printf "Retained real-checkout readiness fixture: %s\n" "$root"' EXIT
sha="$(git -C "$ace" rev-parse HEAD)"
git clone -q --no-hardlinks --no-checkout "$ace" "$root/repo"
git -C "$root/repo" checkout -q --detach "$sha"
cd "$root/repo"
test "$(git rev-parse HEAD)" = "$sha"
printf 'Exact ACE source: %s\n' "$sha"
git ls-tree -r HEAD | awk '$1 == "160000" { print "Gitlink:", $4, $3 }'
before="$(git worktree list --porcelain)"
# Do not interpret doctor alone as proof of allocation.
riftri doctor --destination "$root/task" --json
if ! riftri worktree add "$root/task" --detach "$sha" --json; then
  test ! -e "$root/task"
  test "$(git worktree list --porcelain)" = "$before"
  echo 'BLOCKED: actual Hybrid-RAG checkout not supported by pinned Riftri; do not activate or merge as complete.' >&2
  exit 1
fi
test "$(git -C "$root/task" rev-parse HEAD)" = "$sha"
test -z "$(git -C "$root/task" status --porcelain)"
riftri worktree remove "$root/task" --json
test ! -e "$root/task"
test "$(git worktree list --porcelain)" = "$before"
riftri gc --apply --yes --json
cd "$base"
rm -rf -- "$root"
trap - EXIT
