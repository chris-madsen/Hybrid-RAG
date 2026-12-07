#!/usr/bin/env bash
set -euo pipefail

repository_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
cleanup_script="$repository_root/scripts/cleanup-legacy-flux-chart-gitrepositories.sh"
temporary="$(mktemp -d)"
trap 'rm -rf -- "$temporary"' EXIT
mkdir -p "$temporary/bin"
deletes_file="$temporary/deletes"

cat > "$temporary/bin/kubectl" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
if [[ "$1" == wait ]]; then
  if [[ "${SCENARIO:-}" == not-ready && "$*" == *bifrost-chart* ]]; then
    exit 1
  fi
  exit 0
fi
if [[ "$1" == get && "$2" == helmreleases.helm.toolkit.fluxcd.io ]]; then
  if [[ "${SCENARIO:-}" == referenced-chart-ref ]]; then
    printf '%s\n' '{"items":[{"spec":{"chartRef":{"kind":"GitRepository","name":"bifrost-chart"}}}]}'
  elif [[ "${SCENARIO:-}" == referenced-chart-spec ]]; then
    printf '%s\n' '{"items":[{"spec":{"chart":{"spec":{"sourceRef":{"kind":"GitRepository","name":"external-secrets-chart"}}}}}]}'
  else
    printf '%s\n' '{"items":[]}'
  fi
  exit 0
fi
if [[ "$1" == get && "$2" == gitrepository.source.toolkit.fluxcd.io ]]; then
  name="$3"
  if [[ "${SCENARIO:-}" == missing-both ]] || \
     [[ "${SCENARIO:-}" == missing-second && "$name" == external-secrets-chart ]]; then
    printf 'Error from server (NotFound): gitrepository %s\n' "$name" >&2
    exit 1
  fi
  if [[ "$name" == bifrost-chart ]]; then
    url='https://github.com/chris-madsen/bifrost'
  else
    url='https://github.com/external-secrets/external-secrets'
  fi
  if [[ "${SCENARIO:-}" == bad-identity && "$name" == bifrost-chart ]] || \
     [[ "${SCENARIO:-}" == bad-second-identity && "$name" == external-secrets-chart ]]; then
    url='https://example.invalid/unexpected'
  fi
  jq -n --arg name "$name" --arg url "$url" '{
    metadata: {
      name: $name,
      namespace: "flux-system",
      uid: $name,
      resourceVersion: "1",
      labels: {
        "kustomize.toolkit.fluxcd.io/name": "flux-system",
        "kustomize.toolkit.fluxcd.io/namespace": "flux-system"
      }
    },
    spec: {url: $url}
  }'
  exit 0
fi
if [[ "$1" == delete && "$2" == gitrepository.source.toolkit.fluxcd.io ]]; then
  printf '%s\n' "$3" >> "$DELETES_FILE"
  exit 0
fi
printf 'Unexpected kubectl invocation: %s\n' "$*" >&2
exit 2
STUB
chmod +x "$temporary/bin/kubectl"
export PATH="$temporary/bin:$PATH"
export DELETES_FILE="$deletes_file"

SCENARIO=ready "$cleanup_script"
[[ "$(cat "$deletes_file")" == $'bifrost-chart\nexternal-secrets-chart' ]]

for scenario in not-ready referenced-chart-ref referenced-chart-spec bad-identity bad-second-identity; do
  : > "$deletes_file"
  if SCENARIO="$scenario" "$cleanup_script" >/dev/null 2>&1; then
    printf 'Expected cleanup guard to reject scenario %s.\n' "$scenario" >&2
    exit 1
  fi
  [[ ! -s "$deletes_file" ]]
done

: > "$deletes_file"
SCENARIO=missing-second "$cleanup_script" >/dev/null
[[ "$(cat "$deletes_file")" == 'bifrost-chart' ]]
: > "$deletes_file"
SCENARIO=missing-both "$cleanup_script" >/dev/null
[[ ! -s "$deletes_file" ]]

printf '%s\n' 'Obsolete chart source cleanup deletes only the two verified legacy GitRepositories.'
