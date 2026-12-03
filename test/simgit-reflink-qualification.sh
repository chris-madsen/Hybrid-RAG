#!/usr/bin/env bash
set -euo pipefail
base="$(realpath "${1:?pass a disposable directory on a reflink-capable filesystem}")"
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
root="$(mktemp -d "$base/ace-simgit.XXXXXXXX")"
trap 'printf "Retained qualification directory for inspection: %s\n" "$root"' EXIT
export SIMGIT_POPULATE=reflink SIMGIT_NO_UPDATE_CHECK=1
git init -q -b main "$root/source"
cd "$root/source"
git config user.name "ACE qualification"
git config user.email "ace@example.invalid"
printf 'baseline\n' > source.txt
git add source.txt
git commit -qm baseline
simgit doctor --json | jq -e '.identity == "simgit" and .version == "0.5.0" and .populate_mode == "cow-clone"'
a="$(simgit add --json --require-cow --path "$root/a" ace-a)"
b="$(simgit add --json --require-cow --path "$root/b" ace-b)"
jq -e --arg path "$root/a" '.mode == "cow-clone" and .path == $path and .cleanup_token == $path' <<<"$a"
jq -e --arg path "$root/b" '.mode == "cow-clone" and .path == $path and .cleanup_token == $path' <<<"$b"
test "$(git -C "$root/a" branch --show-current)" = ace-a
test "$(git -C "$root/b" branch --show-current)" = ace-b
test -z "$(git -C "$root/a" status --porcelain)"
test -z "$(git -C "$root/b" status --porcelain)"
printf 'agent a\n' > "$root/a/source.txt"
test "$(cat "$root/b/source.txt")" = baseline
test "$(cat source.txt)" = baseline
if simgit remove --json "$(jq -r .cleanup_token <<<"$a")"; then
  echo 'dirty removal unexpectedly succeeded' >&2
  exit 1
fi
test "$(cat "$root/a/source.txt")" = 'agent a'
git -C "$root/a" restore source.txt
for allocation in "$a" "$b"; do
  simgit remove --json "$(jq -r .cleanup_token <<<"$allocation")" | jq -e '.already_absent == false and .branch_deleted == false'
done
test ! -e "$root/a"
test ! -e "$root/b"
test "$(git worktree list --porcelain | grep -c '^worktree ')" = 1
# Exercise the actual ACE task lifecycle using the same real provider.
git update-ref refs/remotes/origin/main HEAD
export ACE_WORKTREE_LIFECYCLE_PR_JSON='[]'
export ACE_TASK_WORKTREE_BACKEND=simgit-reflink
lifecycle="$repo/scripts/git-worktree-lifecycle.mjs"
task="$(node "$lifecycle" start --task-id cow-fixture --path "$root/task" --json)"
jq -e --arg path "$root/task" '.record.simgit.mode == "cow-clone" and .record.simgit.cleanupToken == $path and .record.worktreePath == $path' <<<"$task"
reused="$(node "$lifecycle" start --task-id cow-fixture --path "$root/unused" --json)"
jq -e '.action == "reuse" and .record.simgit.mode == "cow-clone"' <<<"$reused"
test ! -e "$root/unused"
head="$(git -C "$root/task" rev-parse HEAD)"
export ACE_WORKTREE_LIFECYCLE_PR_JSON="$(jq -cn --arg head "$head" '[{number:1,headRefName:"codex/cow-fixture",baseRefName:"main",state:"MERGED",headRefOid:$head}]')"
printf 'uncommitted\n' > "$root/task/uncommitted"
if node "$lifecycle" cleanup --task-id cow-fixture --json; then
  echo 'dirty lifecycle cleanup unexpectedly succeeded' >&2
  exit 1
fi
test "$(cat "$root/task/uncommitted")" = uncommitted
rm -- "$root/task/uncommitted"
node "$lifecycle" cleanup --task-id cow-fixture --json | jq -e '.deletedLocalBranch == true and .remoteBranchTouched == false'
test ! -e "$root/task"
if git show-ref --verify --quiet refs/heads/codex/cow-fixture; then
  echo 'task branch still present' >&2
  exit 1
fi
cd "$base"
rm -rf -- "$root"
trap - EXIT
