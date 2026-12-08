#!/usr/bin/env bash
set -euo pipefail
root=/workspace/trpc
expected_commit=05ad118fd697c28a596690cb6b071b6d5cb6dbd5
expected_tree=ad7627ec2208b0d37965e53c6fba996fe520ef2c
if [[ "$(git -C "$root" rev-parse HEAD 2>/dev/null)" == "$expected_commit" ]] &&
  [[ "$(git -C "$root" rev-parse 'HEAD^{tree}' 2>/dev/null)" == "$expected_tree" ]] &&
  git -C "$root" cat-file -e HEAD:packages/server/src/unstable-core-do-not-import/initTRPC.ts &&
  [[ -z "$(git -C "$root" status --porcelain=v1 --untracked-files=all)" ]]; then
  echo 1 > /logs/verifier/reward.txt
else
  echo 0 > /logs/verifier/reward.txt
fi
