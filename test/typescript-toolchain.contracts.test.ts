import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

test('native compiler is distinct from the upstream JavaScript API and is used by all compile entry points', () => {
  const manifest = JSON.parse(readFileSync('package.json', 'utf8')) as {
    scripts: Record<string, string>;
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
  };
  const sdk = JSON.parse(readFileSync('typespec/package.json', 'utf8')) as {
    scripts: Record<string, string>;
    devDependencies: Record<string, string>;
  };
  const pin = manifest.devDependencies['typescript-native'];
  assert.match(pin ?? '', /^npm:typescript@7\.\d+\.\d+$/u);
  assert.equal(sdk.devDependencies['typescript-native'], pin);
  const version = execFileSync(process.execPath, ['node_modules/typescript-native/bin/tsc', '--version'], { encoding: 'utf8' }).trim();
  assert.equal(version, 'Version ' + pin?.replace('npm:typescript@', ''));
  assert.equal(ts.version, manifest.dependencies.typescript);
  assert.equal(sdk.devDependencies.typescript, manifest.dependencies.typescript);
  assert.match(ts.version, /^6\./u);
  assert.equal(typeof ts.createSourceFile, 'function');
  assert.equal(typeof ts.SyntaxKind.AnyKeyword, 'number');
  for (const script of [manifest.scripts.build, manifest.scripts.check, manifest.scripts['check:public-contract-types'], sdk.scripts['check:sdk']]) {
    assert.match(script ?? '', /node node_modules\/typescript-native\/bin\/tsc /u);
  }
});
