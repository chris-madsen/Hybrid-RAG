#!/usr/bin/env bash
set -euo pipefail

python_bin="${ACE_LOCAL_PYTHON:-python3.13}"
harbor_cli="${ACE_LOCAL_HARBOR_CLI:-$(command -v harbor 2>/dev/null || true)}"
[[ -x "$python_bin" ]] || { printf 'Nix-managed Python interpreter is unavailable: %s\n' "$python_bin" >&2; exit 2; }
if [[ "${1:-}" == --graphiti-only ]]; then
  "$python_bin" -c 'from importlib.metadata import version; from graphiti_core.driver.falkordb_driver import FalkorDriver; assert version("graphiti-core") == "0.31.2"'
  printf '%s\n' 'Pinned Graphiti Core and FalkorDB driver verified; Harbor is provisioned as an OCI Runner.'
  exit 0
fi
[[ "$#" == 0 ]] || exit 2
[[ -x "$harbor_cli" ]] || { printf 'Pinned Harbor CLI is unavailable: %s\n' "$harbor_cli" >&2; exit 2; }

"$python_bin" - "$harbor_cli" <<'PY'
from importlib import metadata
from pathlib import Path
import sys

expected = {"graphiti-core": "0.31.2", "harbor": "0.24.0"}
for distribution, version in expected.items():
    actual = metadata.version(distribution)
    if actual != version:
        raise SystemExit(f"{distribution} version mismatch: expected {version}, got {actual}")

from graphiti_core.driver.falkordb_driver import FalkorDriver

harbor_cli = Path(sys.argv[1])
if not harbor_cli.is_file():
    raise SystemExit(f"Harbor console script is missing: {harbor_cli}")
print("Graphiti Core 0.31.2 and FalkorDB driver import passed; Harbor CLI 0.24.0 is installed.")
PY