#!/usr/bin/env bash
# Fetch the pinned Harbor contributor source for an in-cluster Runner image.
set -euo pipefail
umask 077
readonly revision='33e3a17b639bdb9b34a07f6418a9fe3d68fe7887'
readonly repository='https://github.com/tenstorrent/harbor.git'
if [[ "$#" != 1 ]] || [[ "$1" != /* || -e "$1" || -L "$1" ]]; then
  printf '%s\n' 'Usage: fetch-harbor-kubernetes-source.sh NEW_ABSOLUTE_DIRECTORY' >&2
  exit 2
fi
readonly target="$1"
mkdir -- "$target"
git -C "$target" init --quiet
git -C "$target" remote add origin "$repository"
git -C "$target" fetch --no-tags --depth=1 origin "$revision"
git -C "$target" checkout --quiet --detach FETCH_HEAD
test "$(git -C "$target" rev-parse HEAD)" = "$revision"
