#!/usr/bin/env bash
set -euo pipefail

if [[ "$#" != 2 || ! "$1" =~ ^[0-9]+([.][0-9]+)?$ || ! "$1" =~ [1-9] || ! "$2" =~ ^[1-9][0-9]*$ ]]; then
  printf '%s\n' 'Usage: sudo-timestamp-keepalive.sh POSITIVE_INTERVAL_SECONDS OWNER_PID' >&2
  exit 2
fi
readonly refresh_interval="$1" owner_pid="$2"
sleep_pid=''

stop_keepalive() {
  trap - INT TERM
  if [[ -n "$sleep_pid" ]]; then
    kill -TERM "$sleep_pid" 2>/dev/null || true
    wait "$sleep_pid" 2>/dev/null || true
  fi
  exit 0
}
trap stop_keepalive INT TERM

while :; do
  # A killed operator shell must not leave an orphan refreshing privileges.
  # The kernel's current PPid, unlike Bash's cached PPID, detects reparenting.
  grep -Eq "^PPid:[[:space:]]+$owner_pid$" "/proc/$$/status" || exit 0
  if ! sudo -n -v >/dev/null 2>&1; then
    printf '%s\n' 'ACE sudo timestamp refresh failed; privileged commands remain fail-closed.' >&2
    exit 1
  fi
  sleep "$refresh_interval" &
  sleep_pid=$!
  wait "$sleep_pid"
  sleep_pid=''
done
