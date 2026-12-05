#!/usr/bin/env bash
# Disposable hosted test only: a separate process, mount/PID/network namespace
# and a read-only allowlisted source view. No new runtime or production launcher.
set -euo pipefail
jail="$1"; state="$2"; source="$3"; upstream="$4"; native="$5"; tests="$6"
uid="$7"; gid="$8"; side="$9"; shift 9
[[ "$(id -u)" == 0 && "$uid" != 0 && "$side" =~ ^(left|right)$ ]]
[[ "$jail" == /tmp/ace-cbm-view.*/jail-* && -d "$jail" && ! -L "$jail" ]]
[[ "$state" == /tmp/ace-cbm-view.*/state-* && -d "$state" && ! -L "$state" ]]
nix_store_closure=""
if [[ "${1:-}" == "--nix-store-closure" ]]; then
  [[ "$#" -ge 2 ]] || { echo "missing Nix runtime closure manifest" >&2; exit 2; }
  nix_store_closure="$2"; shift 2
  [[ "$nix_store_closure" == /tmp/ace-cbm-view.*/nix-store-closure.txt \
    && -f "$nix_store_closure" && ! -L "$nix_store_closure" ]]
fi
mount --make-rprivate /
mount -t tmpfs -o mode=0755,nosuid,nodev tmpfs "$jail"
bind_ro() {
  local from="$1" to="$jail$2"
  if [[ -d "$from" ]]; then mkdir -p "$to"; else mkdir -p "$(dirname "$to")"; touch "$to"; fi
  mount --bind "$from" "$to"
  mount -o remount,bind,ro,nosuid,nodev "$to"
}
bind_ro /usr /usr
for name in bin sbin lib lib64; do
  if [[ -L "/$name" ]]; then ln -s "$(readlink "/$name")" "$jail/$name"
  elif [[ -d "/$name" ]]; then bind_ro "/$name" "/$name"; fi
done
# Only public pinned runtime code and its interpreter are visible. Hosted CI
# provides Python under /opt; Nix hosts pass only the interpreter/binary closure
# below. Do not mount the runner's checkout, home, Git store or credentials.
if [[ -d /opt/hostedtoolcache/Python ]]; then
  bind_ro /opt/hostedtoolcache/Python /opt/hostedtoolcache/Python
fi
if [[ -n "$nix_store_closure" ]]; then
  while IFS= read -r store_path; do
    [[ -n "$store_path" ]] || continue
    [[ "$store_path" =~ ^/nix/store/[0-9a-z]{32}-[^/]+$ && -e "$store_path" && ! -L "$store_path" ]] \
      || { echo "invalid Nix runtime closure path" >&2; exit 2; }
    bind_ro "$store_path" "$store_path"
  done < "$nix_store_closure"
fi
bind_ro "$upstream" "$upstream"
bind_ro "$native" /native/codebase-memory-mcp
bind_ro "$tests/hermes_native_cbm_source_view.py" /ace-test/hermes_native_cbm_source_view.py
bind_ro "$tests/hermes_native_cbm_probe.py" /ace-test/hermes_native_cbm_probe.py
bind_ro "$tests/../integrations/hermes/ace-workspace-routing/native_bootstrap.py" /ace-test/native_bootstrap.py
mkdir -p "$jail/etc" "$jail/dev" "$jail/proc" "$jail/state" "$jail/tmp" "$jail/workspaces/$side"
for name in passwd group nsswitch.conf ld.so.cache; do
  if [[ -f "/etc/$name" ]]; then cp "/etc/$name" "$jail/etc/$name"; fi
done
for name in null zero random urandom; do
  touch "$jail/dev/$name"
  mount --bind "/dev/$name" "$jail/dev/$name"
done
mount -t proc -o nosuid,nodev,noexec proc "$jail/proc"
mount -t tmpfs -o mode=1777,nosuid,nodev tmpfs "$jail/tmp"
mount --bind "$state" "$jail/state"
mount -o remount,bind,nosuid,nodev "$jail/state"
bind_ro "$source/fixture.py" "/workspaces/$side/fixture.py"
other=left; [[ "$side" == left ]] && other=right
ln -s "/workspaces/$other/fixture.py" "$jail/workspaces/$side/escape.py"
mount -o remount,ro,nosuid,nodev "$jail"
exec chroot "$jail" /usr/bin/setpriv --reuid "$uid" --regid "$gid" --clear-groups \
  --no-new-privs /usr/bin/env -i PATH="$upstream/.venv/bin:/native:/usr/bin:/bin" \
  HOME=/state/home HERMES_HOME=/state/profile CBM_CACHE_DIR=/state/cache \
  CBM_RUNTIME_DIR=/state/runtime CBM_ALLOWED_ROOT="/workspaces/$side" \
  XDG_CACHE_HOME=/state/home/.cache XDG_CONFIG_HOME=/state/home/.config \
  XDG_DATA_HOME=/state/home/.local/share XDG_STATE_HOME=/state/home/.local/state \
  GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null LANG=C.UTF-8 \
  TERMINAL_CWD="/workspaces/$side" TERMINAL_ENV=local \
  "$upstream/.venv/bin/python" -I -B /ace-test/hermes_native_cbm_source_view.py \
  --upstream "$upstream" --side "$side" "$@"
