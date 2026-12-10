#!/usr/bin/env bash
# Build the one locked native CBM artifact and emit its verified executable path.
set -euo pipefail
root="$(cd -- "$(dirname -- "$0")/.." && pwd -P)"
native_store="$(nix --extra-experimental-features 'nix-command flakes' build --no-link --no-write-lock-file --print-out-paths "$root#ace-codebase-memory-cli")"
native="$native_store/bin/codebase-memory-mcp"
pin="$(awk -F '"' '/^PINNED_LINUX_AMD64_SHA256 =/ { print $2 }' "$root/integrations/hermes/ace-workspace-routing/native_bootstrap.py")"
[[ "$pin" =~ ^[a-f0-9]{64}$ && -x "$native" ]]
printf '%s  %s\n' "$pin" "$native" | sha256sum --check --status
[[ "$("$native" --version)" == 'codebase-memory-mcp 0.13.0' ]]
printf '%s\n' "$native"
