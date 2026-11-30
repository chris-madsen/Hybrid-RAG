#!/usr/bin/env bash
set -euo pipefail

repository_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
python_bin="${ACE_LOCAL_PYTHON:-python3.13}"
harbor_cli="${ACE_LOCAL_HARBOR_CLI:-$(command -v harbor 2>/dev/null || true)}"
[[ -x "$python_bin" ]] || { printf '%s\n' 'Nix-managed Python interpreter is unavailable: %s' "$python_bin" >&2; exit 2; }
mode=reference
if [[ "${1:-}" == --graphiti-only && "$#" == 1 ]]; then
  mode=graphiti-only
else
  [[ "$#" == 0 ]] || exit 2
  [[ -x "$harbor_cli" ]] || { printf '%s\n' 'Pinned Harbor CLI is unavailable: %s' "$harbor_cli" >&2; exit 2; }
fi

"$python_bin" - "$repository_root/pyproject.toml" "$mode" "$harbor_cli" <<'PY'
from importlib import metadata
from pathlib import Path
import sys
import tomllib

with open(sys.argv[1], "rb") as manifest:
    dependencies = tomllib.load(manifest)["project"]["dependencies"]
expected = {}
for pin in dependencies:
    name, separator, version = pin.partition("==")
    if not separator or not version:
        raise SystemExit(f"Host tool dependency must use an exact pin: {pin}")
    expected[name.split("[", 1)[0]] = version

distributions = ("graphiti-core",) if sys.argv[2] == "graphiti-only" else ("graphiti-core", "harbor")
for distribution in distributions:
    actual = metadata.version(distribution)
    if actual != expected[distribution]:
        raise SystemExit(f"{distribution} version mismatch: expected {expected[distribution]}, got {actual}")

from graphiti_core.driver.falkordb_driver import FalkorDriver
if not callable(FalkorDriver):
    raise SystemExit("FalkorDB driver unavailable")

if sys.argv[2] == "graphiti-only":
    print(f"Pinned Graphiti Core {expected['graphiti-core']} and FalkorDB driver verified; Harbor is provisioned as an OCI Runner.")
else:
    if not Path(sys.argv[3]).is_file():
        raise SystemExit(f"Harbor console script is missing: {sys.argv[3]}")
    print(f"Graphiti Core {expected['graphiti-core']} and FalkorDB driver import passed; reference Harbor CLI {expected['harbor']} is installed.")
PY
