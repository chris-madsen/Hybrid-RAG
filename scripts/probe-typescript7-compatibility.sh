#!/usr/bin/env bash
# Research only: reproduce upstream blockers without changing the ACE toolchain.
set -euo pipefail

root="$(git rev-parse --show-toplevel)"
cd "$root"
evidence="$(realpath -m -- "$1")"
case "$evidence/" in
  "$root/"*) echo 'Evidence must be outside the tracked checkout' >&2; exit 1 ;;
esac
mkdir -p -- "$evidence"
scratch="$(mktemp -d)"
trap 'rm -rf -- "$scratch"' EXIT
readonly version=7.0.2
npm_flags=(--ignore-scripts --strict-peer-deps --no-audit --no-fund)
# Never allow a caller's npm environment/configuration to force peer resolution.
export npm_config_legacy_peer_deps=false npm_config_force=false

git rev-parse HEAD | tee "$evidence/source-sha.txt"
node --version | tee "$evidence/node-version.txt"
npm --version | tee "$evidence/npm-version.txt"
git diff --exit-code
git grep -l -E "['\"]typescript(/[^'\"]*)?['\"]" -- src scripts test typespec \
  ':!scripts/probe-typescript7-compatibility.sh' ':!typespec/package-lock.json' \
  | tee "$evidence/typescript-references.txt"

# Positive control: actual pinned root dependency, not a TS7 substitute.
npm ci "${npm_flags[@]}" >"$evidence/root-baseline-install.log" 2>&1 || {
  cat "$evidence/root-baseline-install.log" >&2; exit 1;
}
node -e '
  const assert = require("node:assert/strict");
  const ts = require("typescript");
  assert.equal(ts.version, require("./package.json").dependencies.typescript);
  assert.equal(typeof ts.createSourceFile, "function");
  assert.equal(typeof ts.SyntaxKind.AnyKeyword, "number");
  assert.equal(typeof ts.createProgram, "function");
  require.resolve("typescript/lib/tsserver.js");
  console.log("Pinned JavaScript compiler API and tsserver present:", ts.version);
' | tee "$evidence/baseline-api.txt"
npm run check >"$evidence/root-baseline-check.log" 2>&1 || {
  cat "$evidence/root-baseline-check.log" >&2; exit 1;
}
npm run test:impact:self | tee "$evidence/baseline-affected-selector.log"

# Standalone upstream native compiler. No alias, replacement, shim or persistent
# runtime dependency; npm creates a lock in the disposable directory.
mkdir -- "$scratch/native"
printf '{"name":"ace-typescript7-probe","version":"0.0.0","private":true}\n' >"$scratch/native/package.json"
npm --prefix "$scratch/native" install --package-lock-only --save-exact "${npm_flags[@]}" "typescript@$version" >"$evidence/native-lock.log" 2>&1 || {
  cat "$evidence/native-lock.log" >&2; exit 1;
}
npm --prefix "$scratch/native" ci "${npm_flags[@]}" >"$evidence/native-install.log" 2>&1 || {
  cat "$evidence/native-install.log" >&2; exit 1;
}
cp -- "$scratch/native/package-lock.json" "$evidence/native-package-lock.json"
native="$scratch/native/node_modules/.bin/tsc"
"$native" --version | tee "$evidence/native-version.txt"
grep -Fx "Version $version" "$evidence/native-version.txt"
(
  cd "$scratch/native"
  node -e '
    const assert = require("node:assert/strict");
    const ts = require("typescript");
    assert.equal(ts.version, "7.0.2");
    assert.equal(ts.SyntaxKind, undefined);
    assert.equal(ts.createSourceFile, undefined);
    assert.equal(ts.createProgram, undefined);
    assert.throws(() => require.resolve("typescript/lib/tsserver.js"));
    console.log("Native compiler package has no legacy AST API or tsserver.");
  '
) | tee "$evidence/native-api.txt"

# Independent compiler-only checks. A genuine compiler diagnostic is retained
# as a negative result, not converted into a successful typecheck.
compiler_check() {
  local name="$1" log
  shift
  log="$evidence/native-$name.log"
  if "$native" "$@" >"$log" 2>&1; then
    printf 'PASS\n' >"$evidence/native-$name.status"
  elif grep -Eq 'error TS[0-9]+:' "$log"; then
    printf 'BLOCKED_COMPILER_DIAGNOSTICS\n' >"$evidence/native-$name.status"
  else
    cat "$log" >&2
    echo "Unexpected native compiler execution failure: $name" >&2
    return 1
  fi
  printf '%s: ' "$name"
  cat "$evidence/native-$name.status"
  cat "$log"
}
compiler_check runtime -p tsconfig.json --noEmit --tsBuildInfoFile "$scratch/runtime.tsbuildinfo"
compiler_check public-contracts -p tsconfig.public-contracts.json --noEmit --tsBuildInfoFile "$scratch/public.tsbuildinfo"
compiler_check sdk -p typespec/tsconfig.sdk.json

# Attempt real root dependency resolution with the exact current manifests.
# Only the documented peer conflict is an expected negative result.
mkdir -- "$scratch/root-candidate"
cp -- package.json package-lock.json "$scratch/root-candidate/"
if npm --prefix "$scratch/root-candidate" install --package-lock-only --save-exact "${npm_flags[@]}" "typescript@$version" >"$evidence/root-candidate.log" 2>&1; then
  echo 'Root peer blocker changed; a new full migration review is required.' >&2
  exit 1
fi
cat "$evidence/root-candidate.log"
grep -q 'ERESOLVE' "$evidence/root-candidate.log"
grep -q '@typescript-eslint/' "$evidence/root-candidate.log"
grep -Fq '<6.1.0' "$evidence/root-candidate.log"

# Isolated full TypeSpec project from the exact checkout. No generated output
# or lock is copied back into the real workspace.
mkdir -- "$scratch/codegen"
git archive HEAD typespec src/generated/ace-context | tar -xf - -C "$scratch/codegen"
candidate="$scratch/codegen/typespec"
npm --prefix "$candidate" install --package-lock-only --save-dev --save-exact "${npm_flags[@]}" "typescript@$version" >"$evidence/codegen-lock.log" 2>&1 || {
  cat "$evidence/codegen-lock.log" >&2; exit 1;
}
npm --prefix "$candidate" ci "${npm_flags[@]}" >"$evidence/codegen-install.log" 2>&1 || {
  cat "$evidence/codegen-install.log" >&2; exit 1;
}
cp -- "$candidate/package-lock.json" "$evidence/codegen-package-lock.json"
npm --prefix "$candidate" run clean:generated
npm --prefix "$candidate" run generate:tsp | tee "$evidence/typespec-native.log"
# The upstream TypeSpec emitter must produce the existing contracts unchanged.
diff -u -- typespec/generated/openapi.json "$candidate/generated/openapi.json"
diff -ru -- typespec/generated/schema "$candidate/generated/schema"
if npm --prefix "$candidate" run generate:sdk >"$evidence/sdk-candidate.log" 2>&1; then
  echo 'Hey API blocker changed; regenerate and review SDK and server DTOs before a new migration.' >&2
  exit 1
fi
cat "$evidence/sdk-candidate.log"
grep -Fq "Cannot read properties of undefined (reading 'AnyKeyword')" "$evidence/sdk-candidate.log"
grep -Fq '@hey-api/openapi-ts/' "$evidence/sdk-candidate.log"

git diff --exit-code
jq -n \
  --arg source "$(git rev-parse HEAD)" \
  --arg candidate "$version" \
  --arg runtime "$(cat "$evidence/native-runtime.status")" \
  --arg publicContracts "$(cat "$evidence/native-public-contracts.status")" \
  --arg sdk "$(cat "$evidence/native-sdk.status")" \
  '{schemaVersion:"ace.typescript7-compatibility.v1",sourceSha:$source,candidate:$candidate,verdict:"BLOCKED",baseline:"PASS",nativeCompiler:{runtime:$runtime,publicContracts:$publicContracts,sdk:$sdk},rootPeerResolution:"BLOCKED_ERESOLVE_TYPESCRIPT_ESLINT",typescriptCompilerApi:"ABSENT",legacyTsserver:"ABSENT",typeSpecOpenApiAndSchema:"BYTE_IDENTICAL",sdkGeneration:"BLOCKED_ANY_KEYWORD",productionDependencyChanged:false,migrationAccepted:false,fullCandidateRuntimeRegression:"NOT_RUN_UNINSTALLABLE_ROOT"}' \
  | tee "$evidence/assessment.json"
