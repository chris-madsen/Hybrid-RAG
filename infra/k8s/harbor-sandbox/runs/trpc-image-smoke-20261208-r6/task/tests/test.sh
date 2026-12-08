#!/usr/bin/env bash
set -u
expected_commit=05ad118fd697c28a596690cb6b071b6d5cb6dbd5
expected_tree=ad7627ec2208b0d37965e53c6fba996fe520ef2c
root=/workspace/trpc
status=0
[[ "$(git -C "$root" rev-parse HEAD)" == "$expected_commit" ]] || status=1
[[ "$(git -C "$root" rev-parse 'HEAD^{tree}')" == "$expected_tree" ]] || status=1
git -C "$root" cat-file -e HEAD:packages/server/src/unstable-core-do-not-import/initTRPC.ts || status=1
[[ -z "$(git -C "$root" status --porcelain=v1 --untracked-files=all)" ]] || status=1
mkdir -p /logs/verifier
if [[ "$status" == 0 ]]; then
  echo 1 > /logs/verifier/reward.txt
  exit 0
fi
echo 0 > /logs/verifier/reward.txt
exit 1
