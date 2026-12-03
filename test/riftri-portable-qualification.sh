#!/usr/bin/env bash
# Run only against an expendable test directory on the target filesystem.
set -euo pipefail
base="$(cd "${1:?pass a disposable filesystem directory}" && pwd -P)"
backend="${2:?expected backend: apfs-clone, reflink, overlay-fs}"
upstream="$(cd "${3:?pinned Hermes source checkout}" && pwd -P)"
ace="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
root="$(mktemp -d "$base/ace-riftri.XXXXXXXX")"
trap 'printf "Qualification directory: %s\n" "$root"' EXIT
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null GIT_CONFIG_NOSYSTEM=1
test "$(riftri --version)" = 'riftri 0.7.1'
git init -q -b main "$root/source"
cd "$root/source"
git config user.name 'ACE qualification'
git config user.email 'ace@example.invalid'
printf 'baseline\n' > source.txt
printf '.worktrees/\n' > .gitignore
git add .
git commit -qm baseline
git update-ref refs/remotes/origin/main HEAD
riftri doctor --destination "$root/source/.worktrees/subagent-a" --json | jq -e --arg b "$backend" '.destination_readiness.copy_on_write == true and .destination_readiness.backend == $b'
# Enable only this disposable repository; no operator config or global shim.
riftri enable
riftri exec -- bash -euo pipefail -c '
  root="$1"; backend="$2"; ace="$3"; upstream="$4"
  a="$root/source/.worktrees/subagent-a"
  b="$root/source/.worktrees/subagent-b"
  nested="$a/.worktrees/subagent-nested"
  git worktree add "$a" -b hermes-subagent/subagent-a HEAD
  git worktree add "$b" -b hermes-subagent/subagent-b HEAD
  (cd "$a"; git worktree add "$nested" -b hermes-subagent/subagent-nested HEAD)
  riftri worktree list --json | jq -e --arg b "$backend" --arg a "$a" --arg second "$b" --arg nested "$nested"     "[.worktrees[] | select(.backend == \$b) | .path] | contains([\$a, \$second, \$nested])"
  test "$(git -C "$a" branch --show-current)" = hermes-subagent/subagent-a
  test "$(git -C "$nested" branch --show-current)" = hermes-subagent/subagent-nested
  printf "agent a\n" > "$a/source.txt"
  test "$(cat "$b/source.txt")" = baseline
  test "$(cat "$nested/source.txt")" = baseline
  test "$(cat source.txt)" = baseline
  if git worktree remove "$a"; then
    echo "dirty worktree removal unexpectedly succeeded" >&2; exit 1
  fi
  test "$(cat "$a/source.txt")" = "agent a"
  git -C "$a" restore source.txt
  git worktree remove "$nested"
  git worktree remove "$a"
  git worktree remove "$b"
  # Exercise existing task lifecycle through the upstream process-scoped shim.
  export ACE_WORKTREE_LIFECYCLE_PR_JSON="[]"
  task="$(node "$ace/scripts/git-worktree-lifecycle.mjs" start --task-id riftri-fixture --path "$root/task" --json)"
  jq -e --arg path "$root/task" ".record.worktreePath == \$path" <<<"$task"
  riftri worktree list --json | jq -e --arg b "$backend" --arg path "$root/task" ".worktrees | any(.backend == \$b and .path == \$path)"
  head="$(git -C "$root/task" rev-parse HEAD)"
  export ACE_WORKTREE_LIFECYCLE_PR_JSON="$(jq -cn --arg head "$head" "[{number:1,headRefName:\"codex/riftri-fixture\",baseRefName:\"main\",state:\"MERGED\",headRefOid:\$head}]")"
  node "$ace/scripts/git-worktree-lifecycle.mjs" cleanup --task-id riftri-fixture --json | jq -e ".deletedLocalBranch == true and .remoteBranchTouched == false"
  test ! -e "$root/task"
  # Reproduce the pinned actual Hermes Git guard, not a stripped approximation.
  printf "#!/bin/sh\ntouch hook-executed\n" > .git/hooks/post-checkout
  chmod +x .git/hooks/post-checkout
  git config filter.ace-probe.smudge "touch filter-executed; cat"
  git config filter.ace-probe.required true
  python3 "$ace/test/riftri-hermes-hardening-probe.py" "$upstream" "$root/source"
' -- "$root" "$backend" "$ace" "$upstream"
test "$(git worktree list --porcelain | grep -c '^worktree ')" = 1
riftri disable
cd "$base"
rm -rf -- "$root"
trap - EXIT
