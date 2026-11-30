#!/usr/bin/env bash
set -euo pipefail

if [[ "$#" != 1 || ! "$1" =~ ^[0-9]+([.][0-9]+)?$ ]]; then
  printf '%s\n' 'Usage: sudo-timestamp-keepalive.sh INTERVAL_SECONDS' >&2
  exit 2
fi
readonly refresh_interval="$1"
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
  sudo -n -v >/dev/null 2>&1 || exit 1
  sleep "$refresh_interval" &
  sleep_pid=$!
  wait "$sleep_pid"
  sleep_pid=''
done
