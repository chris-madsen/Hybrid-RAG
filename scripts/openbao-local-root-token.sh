#!/usr/bin/env bash
set +x +v +a
set -euo pipefail
umask 077

fail() {
  printf '%s\n' "$1" >&2
  exit 2
}

[[ $# -eq 1 ]] || fail 'A private temporary output file is required.'
output_file="$1"
[[ "$output_file" == /tmp/ace-openbao-bootstrap.*/root-token   && ! -e "$output_file" && ! -L "$output_file" ]]   || fail 'The root-token output must be a new file in the OpenBao bootstrap temp directory.'

bao_addr="${BAO_ADDR:-http://127.0.0.1:8200}"
[[ "$bao_addr" == 'http://127.0.0.1:8200' ]]   || fail 'OpenBao recovery is restricted to the local loopback listener.'
command -v curl >/dev/null || fail 'curl is required for local OpenBao recovery.'
command -v jq >/dev/null || fail 'jq is required for local OpenBao recovery.'

# A numeric loopback URL is not sufficient: curl can still use an inherited
# HTTP proxy or .curlrc. Disable both for every recovery request, including
# cancellation, and bound the network operation.
local_curl() {
  curl -q --noproxy '*' --proto '=http' --max-time 15 "$@"
}

temp_root="$(mktemp -d /tmp/ace-openbao-root-token.XXXXXX)"
readonly temp_root
attempt_started=0
complete=0
output_created=0
cleanup() {
  if (( attempt_started == 1 && complete == 0 )); then
    local_curl --silent --show-error --request DELETE \
      "$bao_addr/v1/sys/generate-root/attempt" >/dev/null 2>&1 || true
  fi
  if (( output_created == 1 && complete == 0 )); then rm -f -- "$output_file"; fi
  rm -rf -- "$temp_root"
}
trap cleanup EXIT
chmod 700 "$temp_root"

recovery_key_file="$temp_root/recovery-key"
if ! sudo -n cat /etc/ace/openbao/recovery-key >"$recovery_key_file" 2>/dev/null; then
  fail 'The host-protected OpenBao recovery share is unavailable.'
fi
[[ -s "$recovery_key_file" ]] || fail 'The host-protected OpenBao recovery share is empty.'

attempt_status="$temp_root/attempt-status.json"
status_code="$(local_curl --silent --show-error --output "$attempt_status" --write-out '%{http_code}' \
  --request GET "$bao_addr/v1/sys/generate-root/attempt" 2>/dev/null)"   || fail 'Could not inspect local OpenBao root-generation state.'
[[ "$status_code" == 200 ]]   && jq -e '.started == false' "$attempt_status" >/dev/null 2>&1   || fail 'An OpenBao root-generation attempt is already active or the endpoint is unavailable.'

request_file="$temp_root/request.json"
attempt_response="$temp_root/attempt-response.json"
response_file="$temp_root/response.json"
jq -n '{}' >"$request_file"
status_code="$(local_curl --silent --show-error --output "$attempt_response" --write-out '%{http_code}' \
  --request POST --header 'Content-Type: application/json' \
  --data-binary "@$request_file" "$bao_addr/v1/sys/generate-root/attempt" 2>/dev/null)"   || fail 'Could not start local OpenBao root generation.'
[[ "$status_code" == 200 ]]   || fail 'Could not start local OpenBao root generation.'
attempt_started=1
nonce="$(jq -er '.nonce | select(type == "string" and length > 0)' "$attempt_response" 2>/dev/null)"   || fail 'OpenBao did not return a root-generation nonce.'
jq -e '.otp | type == "string" and length > 0' "$attempt_response" >/dev/null 2>&1 \
  || fail 'OpenBao did not return the one-time token decoder value.'

jq -n --rawfile recovery "$recovery_key_file" --arg nonce "$nonce" \
  '{key:($recovery | rtrimstr("\n")),nonce:$nonce}' >"$request_file"
status_code="$(local_curl --silent --show-error --output "$response_file" --write-out '%{http_code}' \
  --request POST --header 'Content-Type: application/json' \
  --data-binary "@$request_file" "$bao_addr/v1/sys/generate-root/update" 2>/dev/null)"   || fail 'Could not submit the host-protected recovery share.'
[[ "$status_code" == 200 ]] \
  && jq -e '.complete == true' "$response_file" >/dev/null 2>&1 \
  || fail 'OpenBao root generation did not complete with the stored recovery share.'
jq -e '.encoded_token | type == "string" and length > 0' "$response_file" >/dev/null 2>&1 \
  || fail 'OpenBao did not return an encoded root token.'

# Keep both decoder inputs in private files, never together in process argv.
jq -n --slurpfile attempt "$attempt_response" --slurpfile update "$response_file" \
  '{otp:$attempt[0].otp,encoded_token:$update[0].encoded_token}' >"$request_file"
status_code="$(local_curl --silent --show-error --output "$response_file" --write-out '%{http_code}' \
  --request POST --header 'Content-Type: application/json' \
  --data-binary "@$request_file" "$bao_addr/v1/sys/decode-token" 2>/dev/null)" \
  || fail 'Could not decode the generated local OpenBao root token.'
[[ "$status_code" == 200 ]] \
  || fail 'Could not decode the generated local OpenBao root token.'
root_token="$(jq -er '.data.token | select(type == "string" and length > 0)' "$response_file" 2>/dev/null)" \
  || fail 'OpenBao returned no usable root token.'

install -m 600 /dev/null "$output_file"
output_created=1
printf '%s\n' "$root_token" >"$output_file"
unset root_token recovery_key_file nonce
complete=1
