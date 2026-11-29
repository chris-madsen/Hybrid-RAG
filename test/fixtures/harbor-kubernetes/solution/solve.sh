#!/bin/bash
set -euo pipefail
test "$(cat fixture.txt)" = 'ACE Harbor infrastructure fixture'
test "$PWD" = /tmp
test ! -e /var/run/secrets/kubernetes.io/serviceaccount/token
printf 'DONE\n' > result.txt
printf '\x00\xff\x80\x0a' > /tmp/harbor-binary.dat
printf 'oracle completed\n'
