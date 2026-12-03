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
git update-ref refs/remotes/origin/main "$sha"
printf 'Exact ACE source: %s\n' "$sha"
git ls-tree -r HEAD | awk '$1 == "160000" { print "Gitlink:", $4, $3 }'
before="$(git worktree list --porcelain)"
branches="$(git for-each-ref --format='%(refname) %(objectname)' refs/heads)"
task="$root/not-yet-created/task"
riftri doctor --destination "$task" --json
export ACE_WORKTREE_LIFECYCLE_PR_JSON='[]'
# Exercise the actual task lifecycle rather than the provider in isolation.
if ! allocation="$(ACE_TASK_WORKTREE_BACKEND=riftri node "$ace/scripts/git-worktree-lifecycle.mjs" start --task-id actual-ace --path "$task" --json 2>"$root/allocation-error")"; then
  test ! -e "$task"
  test ! -e "$root/not-yet-created"
  test "$(git worktree list --porcelain)" = "$before"
  test "$(git for-each-ref --format='%(refname) %(objectname)' refs/heads)" = "$branches"
  cat "$root/allocation-error" >&2
  if [[ "${2:-candidate}" == upstream-control ]]; then
    grep -F 'tree contains submodule metadata or gitlink entries; submodules are not supported yet' "$root/allocation-error"
    echo 'UPSTREAM CONTROL: exact Hybrid-RAG gitlink refusal reproduced without mutation'
    cd "$base"
    rm -rf -- "$root"
    trap - EXIT
    exit 0
  fi
  echo 'BLOCKED: exact Hybrid-RAG task allocation was refused; no ordinary Git fallback or partial checkout.' >&2
  exit 1
fi
if [[ "${2:-candidate}" == upstream-control ]]; then
  echo 'Upstream gitlink behavior changed; requalify the candidate' >&2
  exit 1
fi
jq -e --arg task "$task" --arg sha "$sha" '.record.worktreePath == $task and .record.headSha == $sha and (.record.riftriStateDirectory | type == "string")' <<<"$allocation"
test "$(git -C "$task" rev-parse HEAD)" = "$sha"
test -z "$(git -C "$task" status --porcelain)"
ACE_WORKTREE_LIFECYCLE_PR_JSON="$(jq -cn --arg head "$sha" '[{number:1,headRefName:"codex/actual-ace",baseRefName:"main",state:"MERGED",headRefOid:$head}]')"
export ACE_WORKTREE_LIFECYCLE_PR_JSON
node "$ace/scripts/git-worktree-lifecycle.mjs" cleanup --task-id actual-ace --json | jq -e '.deletedLocalBranch == true and .remoteBranchTouched == false'
test ! -e "$task"
test "$(git worktree list --porcelain)" = "$before"
test "$(git for-each-ref --format='%(refname) %(objectname)' refs/heads)" = "$branches"
riftri gc --apply --yes --json
cd "$base"
rm -rf -- "$root"
trap - EXIT
