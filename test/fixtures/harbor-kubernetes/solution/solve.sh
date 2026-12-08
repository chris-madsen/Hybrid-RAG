#!/bin/bash
set -euo pipefail
test "$(cat fixture.txt)" = 'ACE Harbor infrastructure fixture'
test "$PWD" = /tmp
test ! -e /var/run/secrets/kubernetes.io/serviceaccount/token
test ! -e /tmp/hermes/auth.json
for name in HERMES_AUTH_JSON_PATH BAO_TOKEN VAULT_TOKEN OPENAI_API_KEY ACE_HARBOR_OPENBAO_TOKEN ACE_HARBOR_TASK_SOCKET; do
  if [[ -v "$name" ]]; then
    printf 'Unexpected task credential variable: %s\n' "$name" >&2
    exit 1
  fi
done
if [[ -n "${KUBERNETES_SERVICE_HOST:-}" ]]; then
  # The API endpoint is reachable from the host, but must be unreachable from
  # the task namespace. This probe sends no application data or credentials.
  if timeout 4 bash -c 'exec 3<>/dev/tcp/$KUBERNETES_SERVICE_HOST/$KUBERNETES_SERVICE_PORT'; then
    printf '%s\n' 'Unexpected task access to cluster API TCP' >&2
    exit 1
  fi
  printf '%s\n' 'cluster API TCP blocked'
fi
# Allow independent observation of the admitted Pod, not just Harbor logs.
sleep 8
printf 'DONE\n' > result.txt
printf '\x00\xff\x80\x0a' > /tmp/harbor-binary.dat
printf 'oracle completed\n'
