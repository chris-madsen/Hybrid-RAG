#!/usr/bin/env bash
set -euo pipefail
expected_commit=05ad118fd697c28a596690cb6b071b6d5cb6dbd5
expected_tree=ad7627ec2208b0d37965e53c6fba996fe520ef2c
root=/workspace/trpc
[[ "$(git -C "$root" rev-parse HEAD)" == "$expected_commit" ]]
[[ "$(git -C "$root" rev-parse 'HEAD^{tree}')" == "$expected_tree" ]]
git -C "$root" cat-file -e HEAD:packages/server/src/unstable-core-do-not-import/initTRPC.ts
[[ -z "$(git -C "$root" status --porcelain=v1 --untracked-files=all)" ]]
