#!/usr/bin/env bash
set -euo pipefail

repository_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
cleanup_script="$repository_root/scripts/cleanup-legacy-flux-chart-gitrepositories.sh"
temporary="$(mktemp -d)"
trap 'rm -rf -- "$temporary"' EXIT
mkdir -p "$temporary/bin"
deletes_file="$temporary/deletes"
delete_bodies="$temporary/delete-bodies"

cat > "$temporary/bin/kubectl" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
if [[ "$1" == proxy ]]; then
  sleep 120
  exit 0
fi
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
printf 'Unexpected kubectl invocation: %s\n' "$*" >&2
exit 2
STUB
cat > "$temporary/bin/curl" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
if [[ "$*" == *'/healthz' ]]; then
  printf 'ok\n'
  exit 0
fi
method=''
body=''
url=''
while (($# > 0)); do
  case "$1" in
    --request) method="$2"; shift 2 ;;
    --data-binary) body="$2"; shift 2 ;;
    http://*) url="$1"; shift ;;
    *) shift ;;
  esac
done
[[ "$method" == DELETE && -n "$body" && -n "$url" ]]
source="${url##*/}"
printf '%s\n' "$source" >> "$DELETES_FILE"
printf '%s\n' "$body" >> "$DELETE_BODIES"
jq -cn --arg uid "$(jq -r '.preconditions.uid' <<<"$body")" '{apiVersion:"source.toolkit.fluxcd.io/v1",kind:"GitRepository",metadata:{uid:$uid}}'
STUB
chmod +x "$temporary/bin/kubectl" "$temporary/bin/curl"
export PATH="$temporary/bin:$PATH"
export DELETES_FILE="$deletes_file"
export DELETE_BODIES="$delete_bodies"
export CURL_BIN="$temporary/bin/curl"

SCENARIO=ready "$cleanup_script"
[[ "$(cat "$deletes_file")" == $'bifrost-chart\nexternal-secrets-chart' ]]
jq -se '
  length == 2 and
  .[0].preconditions.uid == "bifrost-chart" and
  .[0].preconditions.resourceVersion == "1" and
  .[1].preconditions.uid == "external-secrets-chart" and
  .[1].preconditions.resourceVersion == "1"
' "$delete_bodies" >/dev/null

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
