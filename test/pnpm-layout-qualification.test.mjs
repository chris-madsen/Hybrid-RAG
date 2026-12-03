// Offline regression for the pnpm list optional-platform representation.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, linkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
const cli = fileURLToPath(new URL('../scripts/qualify-pnpm-layout.mjs', import.meta.url));
test('only known optional absent package identities may be excluded', () => {
  const root = mkdtempSync(join(tmpdir(), 'ace-pnpm-layout-'));
  try {
    const [a, b, store, out] = ['a', 'b', 'store', 'out'].map(x => join(root, x));
    for (const dir of [a, b, store, out]) mkdirSync(dir);
    const json = (path, value) => writeFileSync(path, JSON.stringify(value));
    json(join(a, 'package.json'), { dependencies: { main: '1.0.0' } });
    const lock = { packages: {
      '': {},
      'node_modules/main': { version: '1.0.0' },
      'node_modules/platform-other': { version: '2.0.0', optional: true, os: ['darwin'] },
    } };
    json(join(a, 'package-lock.json'), lock);
    for (const [label, checkout] of [['a', a], ['b', b]]) {
      const dir = join(checkout, 'node_modules', 'main');
      mkdirSync(dir, { recursive: true });
      if (label === 'a') json(join(dir, 'package.json'), { name: 'main', version: '1.0.0' });
      else linkSync(join(a, 'node_modules', 'main', 'package.json'), join(dir, 'package.json'));
      json(join(out, `graph-${label}.json`), [{ dependencies: {
        main: { from: 'main', version: '1.0.0', path: dir, dependencies: {
          'platform-other': { from: 'platform-other', version: '2.0.0', path: join(checkout, 'node_modules', 'platform-other') },
        } },
      } }]);
    }
    const run = () => spawnSync(process.execPath, [cli, a, b, store, out, 'project', 'ext4'], { encoding: 'utf8' });
    let result = run();
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /"absentOptional":\["platform-other@2.0.0"\]/);
    lock.packages['node_modules/platform-other'].optional = false;
    json(join(a, 'package-lock.json'), lock);
    result = run();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /ENOENT/);
    delete lock.packages['node_modules/platform-other'];
    json(join(a, 'package-lock.json'), lock);
    result = run();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /ENOENT/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
