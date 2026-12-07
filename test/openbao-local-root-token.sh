#!/usr/bin/env bash
set -euo pipefail

repository_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
script="$repository_root/scripts/openbao-local-root-token.sh"
test_root="$(mktemp -d /tmp/ace-openbao-bootstrap.XXXXXX)"
trap 'rm -rf -- "$test_root"' EXIT
chmod 700 "$test_root"
mkdir -p "$test_root/bin"
printf '%s\n' 'fixture-recovery-share' >"$test_root/recovery-key"
chmod 600 "$test_root/recovery-key"

cat >"$test_root/bin/sudo" <<'SUDO'
#!/usr/bin/env bash
set -euo pipefail
[[ "$#" -eq 3 && "$1" == -n && "$2" == cat && "$3" == /etc/ace/openbao/recovery-key ]] || exit 90
cat "$ACE_OPENBAO_TEST_RECOVERY_KEY"
SUDO

cat >"$test_root/bin/curl" <<'CURL'
#!/usr/bin/env bash
set -euo pipefail
# The very first flag must disable the ambient curl configuration.
[[ "$#" -ge 7 && "$1" == -q && "$2" == --noproxy && "$3" == '*' \
  && "$4" == --proto && "$5" == '=http' && "$6" == --max-time && "$7" == 15 ]] || exit 92
shift 7
method=GET
output=/dev/null
payload=
url=
while (($#)); do
  case "$1" in
    --silent|--show-error) shift ;;
    --output) output="$2"; shift 2 ;;
    --write-out) shift 2 ;;
    --request) method="$2"; shift 2 ;;
    --header) shift 2 ;;
    --data-binary) payload="${2#@}"; shift 2 ;;
    *) url="$1"; shift ;;
  esac
done
case "$method $url" in
  'GET http://127.0.0.1:8200/v1/sys/generate-root/attempt')
    printf '%s\n' '{"started":false}' >"$output" ;;
  'POST http://127.0.0.1:8200/v1/sys/generate-root/attempt')
    jq -e 'type == "object" and length == 0' "$payload" >/dev/null
    printf '%s\n' '{"started":true,"nonce":"fixture-nonce","otp":"fixture-otp","complete":false}' >"$output" ;;
  'POST http://127.0.0.1:8200/v1/sys/generate-root/update')
    jq -e '.key == "fixture-recovery-share" and .nonce == "fixture-nonce"' "$payload" >/dev/null
    printf '%s\n' '{"started":true,"nonce":"fixture-nonce","progress":1,"required":1,"complete":true,"encoded_token":"fixture-encoded"}' >"$output" ;;
  'POST http://127.0.0.1:8200/v1/sys/decode-token')
    jq -e '.otp == "fixture-otp" and .encoded_token == "fixture-encoded"' "$payload" >/dev/null
    printf '%s\n' '{"data":{"token":"s.fixture-root-token"}}' >"$output" ;;
  *) exit 91 ;;
esac
printf '%s' 200
CURL
real_jq="$(command -v jq)"
cat >"$test_root/bin/jq" <<'JQ'
#!/usr/bin/env bash
set -euo pipefail
for arg in "$@"; do
  case "$arg" in
    fixture-otp|fixture-encoded|fixture-recovery-share|s.fixture-root-token) exit 93 ;;
  esac
done
exec "$ACE_OPENBAO_TEST_REAL_JQ" "$@"
JQ
export ACE_OPENBAO_TEST_REAL_JQ="$real_jq"
chmod 700 "$test_root/bin/sudo" "$test_root/bin/curl" "$test_root/bin/jq"

output_file="$test_root/root-token"
output_log="$test_root/output.log"
PATH="$test_root/bin:$PATH" \
  ACE_OPENBAO_TEST_RECOVERY_KEY="$test_root/recovery-key" \
  BAO_ADDR=http://127.0.0.1:8200 \
  http_proxy=http://untrusted.invalid:8080 NO_PROXY='' no_proxy='' \
  "$script" "$output_file" >"$output_log"
[[ ! -s "$output_log" ]]
[[ "$(cat "$output_file")" == s.fixture-root-token ]]
[[ "$(stat -c '%a' "$output_file")" == 600 ]]

if PATH="$test_root/bin:$PATH" \
  ACE_OPENBAO_TEST_RECOVERY_KEY="$test_root/recovery-key" \
  BAO_ADDR=http://0.0.0.0:8200 \
  "$script" "$test_root/untrusted-root-token" >"$output_log" 2>/dev/null; then
  printf '%s\n' 'OpenBao root generation accepted a non-loopback address.' >&2
  exit 1
fi
[[ ! -e "$test_root/untrusted-root-token" ]]
printf '%s\n' 'Loopback-only OpenBao root-token recovery passes its contract.'
