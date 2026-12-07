#!/usr/bin/env python3
"""Run the pinned native CBM CLI with one request forwarded by the trusted Runner."""
from __future__ import annotations

import os
import subprocess
import sys

BINARY = "/tmp/hermes/native/codebase-memory-mcp"
ALLOWED_TOOLS = {"index_repository", "index_status", "search_graph"}
MAX_REQUEST_BYTES = 8 * 1024 * 1024
REMOTE_ENV = (
    "CBM_ALLOWED_ROOT",
    "CBM_CACHE_DIR",
    "CBM_RUNTIME_DIR",
    "CBM_DIAGNOSTICS",
)


def main() -> None:
    if len(sys.argv) != 2 or sys.argv[1] not in ALLOWED_TOOLS:
        raise SystemExit("unsupported native CBM CLI operation")
    request = sys.stdin.buffer.readline(MAX_REQUEST_BYTES + 1)
    if not request.endswith(b"\n") or len(request) > MAX_REQUEST_BYTES:
        raise SystemExit("invalid native CBM CLI request")
    env = {key: os.environ[key] for key in REMOTE_ENV if key in os.environ}
    env["HERMES_HOME"] = "/tmp/hermes"
    env["PATH"] = "/tmp/hermes/venv/bin:/usr/local/bin:/usr/bin:/bin"
    timeout = 600 if sys.argv[1] == "index_repository" else 30
    result = subprocess.run(
        [BINARY, "cli", "--quiet", sys.argv[1]],
        input=request[:-1],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        env=env,
        timeout=timeout,
        check=False,
    )
    sys.stdout.buffer.write(result.stdout)
    sys.stdout.buffer.flush()
    if result.stderr:
        sys.stderr.buffer.write(result.stderr)
        sys.stderr.buffer.flush()
    raise SystemExit(result.returncode)


if __name__ == "__main__":
    main()
