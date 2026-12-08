#!/usr/bin/env bash
set -euo pipefail
umask 077
if [[ "$#" != 1 ]]; then
  printf '%s\n' 'Usage: fetch-hermes-runtime-source.sh NEW_ABSOLUTE_CHECKOUT' >&2
  exit 2
fi
readonly revision='5b147ab036d6d19131bff8d20701b5001eab844a'
readonly repository='https://github.com/NousResearch/hermes-agent.git'
readonly destination="$1"
[[ "$destination" == /* && ! -e "$destination" && ! -L "$destination" ]] \
  || { printf '%s\n' 'Hermes source destination must be a new absolute path.' >&2; exit 2; }
git clone --filter=blob:none --no-checkout "$repository" "$destination"
git -C "$destination" checkout --detach "$revision"
[[ "$(git -C "$destination" rev-parse HEAD)" == "$revision" ]]
git -C "$destination" diff --quiet HEAD --
