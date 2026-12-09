#!/usr/bin/env bash
set -euo pipefail
root=/workspace/trpc
expected_commit=05ad118fd697c28a596690cb6b071b6d5cb6dbd5
[[ "$(git -C "$root" rev-parse HEAD)" == "$expected_commit" ]]
printf 'Pinned tRPC source: %s\n' "$expected_commit"
