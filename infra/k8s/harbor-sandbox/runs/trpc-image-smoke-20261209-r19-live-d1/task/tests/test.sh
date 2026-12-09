#!/usr/bin/env bash
set -euo pipefail
answer=/tmp/ace-d1-answer.md
root=/workspace/trpc
status=0
[[ -s "$answer" ]] || status=1
[[ "$(git --no-optional-locks -C "$root" rev-parse --show-toplevel)" == "$root" ]] || status=1
[[ "$(git --no-optional-locks -C "$root" rev-parse HEAD)" == "05ad118fd697c28a596690cb6b071b6d5cb6dbd5" ]] || status=1
[[ "$(git --no-optional-locks -C "$root" rev-parse 'HEAD^{tree}')" == "ad7627ec2208b0d37965e53c6fba996fe520ef2c" ]] || status=1
worktree_status="$(git --no-optional-locks -C "$root" status --porcelain=v1 --untracked-files=all)" || status=1
[[ -z "$worktree_status" ]] || status=1
python3 - "$answer" "$status" <<'PY'
import sys
from pathlib import Path
text = Path(sys.argv[1]).read_text() if Path(sys.argv[1]).is_file() else ""
checks = ["initTRPC", "packages/server/src/unstable-core-do-not-import/initTRPC.ts", "TRPCError", "class", "packages/server/src/unstable-core-do-not-import/error/TRPCError.ts", "callProcedure", "function", "packages/server/src/unstable-core-do-not-import/router.ts"]
ok = sys.argv[2] == "0" and all(value.casefold() in text.casefold() for value in checks)
lines = [line.casefold() for line in text.splitlines() if "inittrpc" in line.casefold()]
ok = ok and any("const" in line and "builder" in line for line in lines)
Path("/logs/verifier").mkdir(parents=True, exist_ok=True)
Path("/logs/verifier/reward.txt").write_text("1\n" if ok else "0\n")
raise SystemExit(0)
PY
