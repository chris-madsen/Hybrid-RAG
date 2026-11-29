#!/bin/bash
set -euo pipefail
test "$(cat /tmp/result.txt)" = DONE
test "$(od -An -tx1 /tmp/harbor-binary.dat | tr -d ' \n')" = 00ff800a
printf '1.0\n' > /logs/verifier/reward.txt
