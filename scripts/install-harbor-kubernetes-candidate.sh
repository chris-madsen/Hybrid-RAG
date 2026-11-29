#!/usr/bin/env bash
# Install the existing upstream contributor's provider, not an ACE fork or adapter.
set -euo pipefail
umask 077
readonly revision='33e3a17b639bdb9b34a07f6418a9fe3d68fe7887'
readonly repository='https://github.com/tenstorrent/harbor.git'
if [[ "$#" != 1 && "$#" != 2 ]] || [[ "$1" != /* || -e "$1" || -L "$1" ]] || [[ -n "${2:-}" && "$2" != --source-only ]]; then
  printf '%s\n' 'Usage: install-harbor-kubernetes-candidate.sh NEW_ABSOLUTE_DIRECTORY [--source-only]' >&2
  exit 2
fi
readonly target="$1"
mkdir -- "$target"
git -C "$target" init --quiet
git -C "$target" remote add origin "$repository"
git -C "$target" fetch --no-tags --depth=1 origin "$revision"
git -C "$target" checkout --quiet --detach FETCH_HEAD
test "$(git -C "$target" rev-parse HEAD)" = "$revision"
# The OCI build consumes only this exact source and its lock; the host does
# not need a Python Harbor installation for the Helm-managed Runner.
if [[ "${2:-}" == --source-only ]]; then exit 0; fi
# The upstream checkout includes its own complete uv lock; never re-resolve
# that lock against the supported ACE Harbor 0.24.0 installation.
UV_PROJECT_ENVIRONMENT="$target/.venv" uv sync --project "$target" --locked --no-dev \
  --extra kubernetes --python "$(command -v python3.13)"
"$target/.venv/bin/python" -c 'from importlib.metadata import version; from harbor.environments.kubernetes import KubernetesEnvironment; assert version("harbor") == "0.27.0"; assert KubernetesEnvironment.type().value == "kubernetes"'
"$target/.venv/bin/harbor" --version
