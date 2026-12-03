#!/usr/bin/env bash
# Run only against an expendable test directory on the target filesystem.
set -euo pipefail

if [[ "${1:-}" == --scoped ]]; then
  root="$2"; backend="$3"
  a="$root/source/.worktrees/subagent-a"
  b="$root/source/.worktrees/subagent-b"
  nested="$a/.worktrees/subagent-nested"
  git worktree add "$a" -b hermes-subagent/subagent-a HEAD &
  first=$!
  git worktree add "$b" -b hermes-subagent/subagent-b HEAD &
  second=$!
  first_status=0; second_status=0
  wait "$first" || first_status=$?
  wait "$second" || second_status=$?
  test "$first_status" = 0
  test "$second_status" = 0
  before_nested="$(git worktree list --porcelain)"
  before_branches="$(git for-each-ref --format='%(refname) %(objectname)' refs/heads)"
  nested_ok=true
  if [[ "$backend" == overlay-fs ]]; then
    # This job is the unmodified upstream control, NOT the production gate.
    # Require the known refusal and prove it did not mutate Git registration.
    if (cd "$a"; git worktree add "$nested" -b hermes-subagent/subagent-nested HEAD) 2>"$root/nested-error"; then
      echo 'Upstream nested OverlayFS behavior changed; requalify the candidate' >&2
      exit 1
    fi
    grep -F 'caller-visible OverlayFS probe failed on overlayfs' "$root/nested-error"
    grep -F 'Invalid argument' "$root/nested-error"
    nested_ok=false
    test ! -e "$nested"
    test "$(git worktree list --porcelain)" = "$before_nested"
    test "$(git for-each-ref --format='%(refname) %(objectname)' refs/heads)" = "$before_branches"
    echo 'UPSTREAM CONTROL: nested OverlayFS refusal reproduced without mutation'
  else
    (cd "$a"; git worktree add "$nested" -b hermes-subagent/subagent-nested HEAD)
  fi
  riftri worktree list --json | jq -e --arg b "$backend" --arg a "$a" --arg second "$b" \
    '[.worktrees[] | select(.backend == $b) | .path] | contains([$a, $second])'
  if $nested_ok; then
    riftri worktree list --json | jq -e --arg b "$backend" --arg n "$nested" '.worktrees | any(.backend == $b and .path == $n)'
  fi
  test "$(git -C "$a" branch --show-current)" = hermes-subagent/subagent-a
  if $nested_ok; then test "$(git -C "$nested" branch --show-current)" = hermes-subagent/subagent-nested; fi
  printf 'agent a\n' > "$a/source.txt"
  test "$(cat "$b/source.txt")" = baseline
  if $nested_ok; then test "$(cat "$nested/source.txt")" = baseline; fi
  test "$(cat source.txt)" = baseline
  if git worktree remove "$a"; then
    echo 'dirty worktree removal unexpectedly succeeded' >&2
    exit 1
  fi
  test "$(cat "$a/source.txt")" = 'agent a'
  git -C "$a" restore source.txt
  if $nested_ok; then git worktree remove "$nested"; fi
  git worktree remove "$a"
  git worktree remove "$b"
  exit 0
fi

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
riftri enable
# Use a real script file, not nested bash -c strings (Apple Bash 3.2).
riftri exec -- bash "$ace/test/riftri-portable-qualification.sh" --scoped "$root" "$backend"

# Explicit allocation plus ownership-driven cleanup works across process scopes.
export ACE_WORKTREE_LIFECYCLE_PR_JSON='[]'
task="$(ACE_TASK_WORKTREE_BACKEND=riftri node "$ace/scripts/git-worktree-lifecycle.mjs" start --task-id riftri-fixture --path "$root/task" --json)"
jq -e --arg path "$root/task" '.record.worktreePath == $path and (.record.riftriStateDirectory | type == "string")' <<<"$task"
riftri worktree list --json | jq -e --arg b "$backend" --arg path "$root/task" '.worktrees | any(.backend == $b and .path == $path)'
head="$(git -C "$root/task" rev-parse HEAD)"
ACE_WORKTREE_LIFECYCLE_PR_JSON="$(jq -cn --arg head "$head" '[{number:1,headRefName:"codex/riftri-fixture",baseRefName:"main",state:"MERGED",headRefOid:$head}]')"
export ACE_WORKTREE_LIFECYCLE_PR_JSON
printf 'private\n' > "$root/task/source.txt"
if node "$ace/scripts/git-worktree-lifecycle.mjs" cleanup --task-id riftri-fixture --json; then
  echo 'dirty task cleanup unexpectedly succeeded' >&2
  exit 1
fi
test "$(cat "$root/task/source.txt")" = private
git -C "$root/task" restore source.txt
node "$ace/scripts/git-worktree-lifecycle.mjs" cleanup --task-id riftri-fixture --json | jq -e '.deletedLocalBranch == true and .remoteBranchTouched == false'
test ! -e "$root/task"
riftri worktree list --json | jq -e '(.worktrees | length) == 0 and (.diagnostic_issues | length) == 0'

# A real malicious hook and active filter in the disposable repository. Both
# write to the same absolute sentinel location regardless of child cwd.
# A custom attribute is deliberately incompatible with Riftri's supported
# deterministic checkout profile, so introduce it only in the negative fixture.
printf 'source.txt filter=ace-probe\n' > .gitattributes
git add .gitattributes
git commit -qm 'hardened Git negative fixture'
export ACE_RIFTRI_SENTINEL_ROOT="$root/source"
printf '#!/bin/sh\ntouch "$ACE_RIFTRI_SENTINEL_ROOT/hook-executed"\n' > .git/hooks/post-checkout
chmod +x .git/hooks/post-checkout
git config filter.ace-probe.smudge 'touch "$ACE_RIFTRI_SENTINEL_ROOT/filter-executed"; cat'
git config filter.ace-probe.required true
python3 "$ace/test/riftri-hermes-hardening-probe.py" "$upstream" "$root/source" native
riftri exec -- python3 "$ace/test/riftri-hermes-hardening-probe.py" "$upstream" "$root/source" shim
test "$(git worktree list --porcelain | grep -c '^worktree ')" = 1
riftri worktree list --json | jq -e '(.worktrees | length) == 0 and (.diagnostic_issues | length) == 0'
riftri gc --apply --yes --json
riftri disable
cd "$base"
rm -rf -- "$root"
trap - EXIT
