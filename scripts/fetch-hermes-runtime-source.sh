#!/usr/bin/env bash
set -euo pipefail
umask 077
if [[ "$#" != 1 ]]; then
  printf '%s\n' 'Usage: fetch-hermes-runtime-source.sh NEW_ABSOLUTE_CHECKOUT' >&2
  exit 2
fi
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
read -r repository revision tree < <(python3 - "$root/infra/k8s/harbor-sandbox/runner-image-inputs.json" <<'PY'
import json, sys
with open(sys.argv[1]) as stream:
    inputs = json.load(stream)
print(inputs["hermesRepository"], inputs["hermesRevision"], inputs["hermesTree"])
PY
)
readonly repository revision tree
[[ "$repository" == "https://github.com/chris-madsen/hermes-agent.git" ]]
[[ "$revision" =~ ^[a-f0-9]{40}$ && "$tree" =~ ^[a-f0-9]{40}$ ]]
readonly destination="$1"
[[ "$destination" == /* && ! -e "$destination" && ! -L "$destination" ]] \
  || { printf '%s\n' 'Hermes source destination must be a new absolute path.' >&2; exit 2; }
git init -q "$destination"
git -C "$destination" remote add origin "$repository"
git -C "$destination" fetch --depth=1 origin "$revision"
git -C "$destination" checkout --detach "$revision"
[[ "$(git -C "$destination" rev-parse HEAD)" == "$revision" ]]
[[ "$(git -C "$destination" rev-parse HEAD^{tree})" == "$tree" ]]
git -C "$destination" diff --quiet HEAD --
