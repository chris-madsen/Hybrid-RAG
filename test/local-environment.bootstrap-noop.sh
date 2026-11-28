#!/usr/bin/env bash
set -euo pipefail

repository_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
temporary_root="$(mktemp -d "${TMPDIR:-/tmp}/ace-local-nix-noop.XXXXXX")"
trap 'rm -rf -- "$temporary_root"' EXIT
mkdir -p "$temporary_root/bin"

cat >"$temporary_root/bin/nix" <<'EOF'
#!/bin/sh
printf '%s\n' 'nix (Nix) 2.36.0'
EOF

cat >"$temporary_root/bin/curl" <<'EOF'
#!/bin/sh
printf '%s\n' 'curl must not be called for an existing installation' >&2
exit 99
EOF

cat >"$temporary_root/bin/sudo" <<'EOF'
#!/bin/sh
printf '%s\n' 'sudo must not be called for an existing installation' >&2
exit 99
EOF

chmod 700 "$temporary_root/bin/nix" "$temporary_root/bin/curl" "$temporary_root/bin/sudo"
PATH="$temporary_root/bin:$PATH" bash "$repository_root/scripts/bootstrap-local-nix.sh"

