#!/usr/bin/env bash
set -euo pipefail

repository_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
readonly repository_root
readonly submodule_path='infra/upstream/bifrost'
readonly bifrost_root="$repository_root/$submodule_path"
expected_commit="$(git -C "$repository_root" ls-tree HEAD -- "$submodule_path" | awk '$1 == "160000" { print $3 }')"
readonly expected_commit
readonly expected_url='https://github.com/chris-madsen/bifrost.git'

[[ "$expected_commit" =~ ^[a-f0-9]{40}$ ]] \
  || { printf '%s\n' 'The committed Bifrost submodule pin is missing.' >&2; exit 2; }
[[ "$(git -C "$repository_root" config -f .gitmodules "submodule.bifrost-upstream.url")" == "$expected_url" ]] \
  || { printf '%s\n' 'The Bifrost submodule URL differs from the reviewed upstream.' >&2; exit 2; }

git -C "$repository_root" submodule sync -- "$submodule_path"
git -C "$repository_root" submodule update --init --depth 1 --filter=blob:none -- "$submodule_path"

if current_commit="$(git -C "$bifrost_root" rev-parse --verify HEAD 2>/dev/null)"; then
  if [[ "$current_commit" != "$expected_commit" ]]; then
    [[ -z "$(git -C "$bifrost_root" status --porcelain --untracked-files=all)" ]] \
      || { printf '%s\n' 'The Bifrost checkout has local changes; refusing to replace it.' >&2; exit 2; }
  fi
else
  current_commit=''
fi

git -C "$bifrost_root" sparse-checkout init --cone
git -C "$bifrost_root" sparse-checkout set core framework plugins transports ui helm-charts/bifrost
if [[ "$current_commit" != "$expected_commit" ]]; then
  git -C "$bifrost_root" checkout --detach "$expected_commit"
fi

actual_commit="$(git -C "$bifrost_root" rev-parse HEAD)"
[[ "$actual_commit" == "$expected_commit" ]] \
  || { printf '%s\n' 'The initialized Bifrost checkout does not match its committed gitlink.' >&2; exit 2; }
[[ -z "$(git -C "$bifrost_root" status --porcelain --untracked-files=all)" ]] \
  || { printf '%s\n' 'The initialized Bifrost checkout is not clean.' >&2; exit 2; }
[[ -f "$bifrost_root/helm-charts/bifrost/Chart.yaml" ]] \
  || { printf '%s\n' 'The pinned Bifrost Helm chart is missing.' >&2; exit 2; }

printf 'Bifrost source: %s\n' "$actual_commit"
