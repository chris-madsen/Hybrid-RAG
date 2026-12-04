#!/usr/bin/env bash
# Qualify dependency storage, not a production build. Use committed sources only.
set -euo pipefail
source_root="$(git rev-parse --show-toplevel)"
source_root="$(cd "$source_root" && pwd -P)"
source_sha="$(git -C "$source_root" rev-parse HEAD)"
mode="${2:-project}"
case "$mode" in project|global) ;; *) echo 'expected project or global' >&2; exit 2;; esac
output="$(realpath -m "${1:?pass an output directory outside the source checkout}")"
case "$output/" in "$source_root/"*) echo 'output must be outside source checkout' >&2; exit 2;; esac
if [[ -e "$output" && ( ! -d "$output" || -n "$(ls -A "$output")" ) ]]; then
  echo 'output must be a new or empty directory' >&2; exit 2
fi
git -C "$source_root" diff --quiet HEAD -- package.json package-lock.json pnpm-lock.yaml pnpm-workspace.yaml scripts/qualify-pnpm-worktrees.sh scripts/qualify-pnpm-layout.mjs
test "$(pnpm --version)" = 11.29.0
node --test "$source_root/test/pnpm-layout-qualification.test.mjs"
root="$(mktemp -d)"
trap 'rm -rf -- "$root"' EXIT
# Do not reuse the operator's pnpm configuration/cache or expose its auth file.
# This qualification only downloads the public dependency set from npmjs.
unset PNPM_CONFIG_STORE_DIR PNPM_CONFIG_CACHE_DIR
export CI=true XDG_CONFIG_HOME="$root/config" XDG_CACHE_HOME="$root/cache" XDG_DATA_HOME="$root/data" PNPM_HOME="$root/pnpm-home" NPM_CONFIG_USERCONFIG=/dev/null
git clone -q --no-hardlinks --no-checkout "$source_root" "$root/repo"
for checkout in a b; do
  git -C "$root/repo" worktree add -q --detach "$root/$checkout" "$source_sha"
  test "$(git -C "$root/$checkout" rev-parse HEAD)" = "$source_sha"
  test ! -e "$root/$checkout/node_modules"
  printf '\nstoreDir: "%s"\n' "$root/store" >> "$root/$checkout/pnpm-workspace.yaml"
  # Exercise both native layouts. The repository/agent default is now global.
  sed -i "s/^virtualStoreType: global$/virtualStoreType: $mode/" "$root/$checkout/pnpm-workspace.yaml"
  grep -qx "virtualStoreType: $mode" "$root/$checkout/pnpm-workspace.yaml"
done
mkdir -p "$output"
# Registry packument data can disagree with the published, integrity-locked
# tarball. Validate the two exact override edges against the latter before
# accepting any import. This is a candidate correction, never a generic
# suppression of dependency drift.
archive="$root/language-server.tgz"
curl --proto '=https' --tlsv1.2 --fail --silent --show-error \
  https://registry.npmjs.org/typescript-language-server/-/typescript-language-server-6.1.0.tgz -o "$archive"
node --input-type=module - "$root/a/package-lock.json" "$archive" <<'JS'
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
const entry = JSON.parse(readFileSync(process.argv[2], 'utf8')).packages['node_modules/typescript-language-server'];
assert.equal(entry.version, '6.1.0');
assert.equal(entry.resolved, 'https://registry.npmjs.org/typescript-language-server/-/typescript-language-server-6.1.0.tgz');
assert.equal('sha512-' + createHash('sha512').update(readFileSync(process.argv[3])).digest('base64'), entry.integrity);
JS
tar -xOf "$archive" package/package.json > "$output/language-server-tarball-manifest.json"
node --input-type=module - "$output/language-server-tarball-manifest.json" <<'JS'
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const p = JSON.parse(readFileSync(process.argv[2], 'utf8'));
assert.equal(p.name, 'typescript-language-server');
assert.equal(p.version, '6.1.0');
for (const name of ['vscode-jsonrpc', 'vscode-languageserver-protocol']) {
  for (const group of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
    assert.ok(!Object.hasOwn(p[group] ?? {}, name), 'published manifest requires ' + name + '; remove the candidate override and reconcile the npm lock');
  }
}
JS
printf '%s\n' "$source_sha" > "$output/source-commit.txt"
printf '%s\n' "$(pnpm --version)" > "$output/pnpm-version.txt"
printf '%s\n' "$mode" > "$output/virtual-store-mode.txt"
# The first install downloads; the second runs strictly offline with the same
# isolated store. Do not select a different resolved graph for the second tree.
cd "$root/a"
# The verified candidate is now committed. Never resolve a fresh graph
# in qualification; dependency changes must update the candidate explicitly.
test -s pnpm-lock.yaml
if [[ "$mode" == global && -n "${3:-}" ]]; then
  cmp "$3" pnpm-lock.yaml
fi
test -s pnpm-lock.yaml
cp pnpm-lock.yaml "$root/b/pnpm-lock.yaml"
cp pnpm-lock.yaml "$output/pnpm-lock.yaml"
# Decode the exact committed lock with the pinned standard YAML parser.
yq -o=json '.' pnpm-lock.yaml > "$output/pnpm-lock.json"
sha256sum package-lock.json pnpm-lock.yaml > "$output/lockfile-sha256.txt"
# On ext4, hardlinks demonstrate actual physical file reuse, not just
# downloaded=0. Other filesystems may choose native CoW via auto.
fstype="$(findmnt -T "$root" -n -o FSTYPE)"
printf '%s\n' "$fstype" > "$output/filesystem.txt"
start=$SECONDS
pnpm install --frozen-lockfile --ignore-scripts --store-dir "$root/store"
first_seconds=$((SECONDS - start))
cd "$root/b"
start=$SECONDS
pnpm install --offline --frozen-lockfile --ignore-scripts --store-dir "$root/store"
second_seconds=$((SECONDS - start))
printf 'first_install_seconds=%s\nsecond_install_seconds=%s\n' "$first_seconds" "$second_seconds" > "$output/install-timing.txt"
cmp "$root/a/pnpm-lock.yaml" "$root/b/pnpm-lock.yaml"
cmp "$root/a/pnpm-lock.yaml" "$output/pnpm-lock.yaml"
for checkout in a b; do
  cd "$root/$checkout"
  pnpm list --json --depth Infinity > "$output/graph-$checkout.json"
  # Ensure the actual packaged server still starts after the metadata correction.
  test "$(node_modules/.bin/typescript-language-server --version)" = 6.1.0
done
# This report separates same-file hardlinks from distinct inodes (which may
# still share CoW extents). Do not mislabel downloads avoided as bytes saved.
node "$source_root/scripts/qualify-pnpm-layout.mjs" "$root/a" "$root/b" "$root/store" "$output" "$mode" "$fstype"
if [[ "$mode" == global && -n "${3:-}" ]]; then
  # The project-mode run must have completed its checks against the same lock.
  test -s "$(dirname "$3")/result.txt"
  cmp "$(dirname "$3")/graph-normalized.json" "$output/graph-normalized.json"
fi
# Do not invoke the npm-lock-based production provenance generator against a
# pnpm installation. Compile A once, check B, then use a bounded test set.
cd "$root/b"
pnpm run check
cd "$root/a"
pnpm run lint
node node_modules/typescript-native/bin/tsc -p tsconfig.json
test -d dist
test ! -e dist/runtime-provenance.json
pnpm exec tsx --test test/git-worktree-lifecycle.contracts.test.ts
# Exercise the complete maintained TypeScript suite on the shared virtual store.
# This intentionally does not generate npm-based release provenance.
if [[ "$mode" == global ]]; then
  pnpm test
fi
test ! -e "$root/b/dist"
printf '%s\n' 'storage-and-smoke-qualified; migration-not-certified' > "$output/result.txt"
