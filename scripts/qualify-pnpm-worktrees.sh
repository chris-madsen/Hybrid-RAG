#!/usr/bin/env bash
# Qualify pnpm in disposable Git worktrees. Never change the operator checkout.
set -euo pipefail
source_root="$(git rev-parse --show-toplevel)"
output="$(realpath -m "${1:?pass an output directory outside the source checkout}")"
case "$output/" in "$source_root/"*) echo 'output must be outside source checkout' >&2; exit 2;; esac
test "$(pnpm --version)" = 11.27.0
root="$(mktemp -d)"
trap 'rm -rf -- "$root"' EXIT
export CI=true
git clone -q --no-hardlinks --no-checkout "$source_root" "$root/repo"
git -C "$root/repo" worktree add -q --detach "$root/a" HEAD
git -C "$root/repo" worktree add -q --detach "$root/b" HEAD
test ! -e "$root/a/node_modules"
test ! -e "$root/b/node_modules"
# Pin the store to this qualification run; both checkouts share it.
cd "$root/a"
pnpm import
test -s pnpm-lock.yaml
cp pnpm-lock.yaml "$root/b/pnpm-lock.yaml"
pnpm install --frozen-lockfile --ignore-scripts --store-dir "$root/store"
# Reuse the same store offline; separate node_modules trees and build outputs.
cd "$root/b"
pnpm install --offline --frozen-lockfile --ignore-scripts --store-dir "$root/store"
cmp "$root/a/pnpm-lock.yaml" "$root/b/pnpm-lock.yaml"
for checkout in "$root/a" "$root/b"; do
  cd "$checkout"
  node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import {readFileSync, realpathSync} from 'node:fs';
import {join, sep} from 'node:path';
const manifest = JSON.parse(readFileSync('package.json', 'utf8'));
const root = realpathSync('node_modules') + sep;
for (const [name, spec] of Object.entries({...manifest.dependencies, ...manifest.devDependencies})) {
  const resolved = realpathSync(join('node_modules', name));
  assert.ok(resolved.startsWith(root), 'dependency escaped the local virtual store: ' + name);
  const pkg = JSON.parse(readFileSync(join(resolved, 'package.json'), 'utf8'));
  const version = spec.startsWith('npm:') ? spec.slice(spec.lastIndexOf('@') + 1) : spec;
  assert.equal(pkg.version, version, name + ' direct dependency version drift');
}
JS
  pnpm run check
done
# Only one lint/build/test pass; the second check above establishes installation
# validity without repeating the full suite.
cd "$root/a"
pnpm run lint
pnpm run build
pnpm exec tsx --test test/git-worktree-lifecycle.contracts.test.ts
test ! -e "$root/b/dist"
mkdir -p "$output"
cp pnpm-lock.yaml "$output/pnpm-lock.yaml"
sha256sum package-lock.json pnpm-lock.yaml > "$output/lockfile-sha256.txt"
printf '%s\n' "$(pnpm --version)" > "$output/pnpm-version.txt"
