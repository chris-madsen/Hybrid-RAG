// Evidence-only dependency inventory and storage comparison; no resolver.
import assert from 'node:assert/strict';
import { readFileSync, realpathSync, statSync, writeFileSync, readdirSync } from 'node:fs';
import { join, sep } from 'node:path';

const [a, b, store, output, mode, fstype] = process.argv.slice(2);
const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const manifest = read(join(a, 'package.json'));
const locked = read(join(a, 'package-lock.json'));
const lockEntries = Object.entries(locked.packages).filter(([path, p]) => path && p.version)
  .map(([path, p]) => [`${p.name ?? path.split('node_modules/').at(-1)}@${p.version}`, p]);
const lockVersions = new Set(lockEntries.map(([id]) => id));
const optionalVersions = new Set(lockEntries.filter(([, p]) => p.optional === true).map(([id]) => id));
const requiredVersions = new Set(lockEntries.filter(([, p]) => p.optional !== true).map(([id]) => id));
const direct = Object.entries({ ...manifest.dependencies, ...manifest.devDependencies });
const storeRoot = realpathSync(store) + sep;
const targets = { a: {}, b: {} };
for (const [label, root] of Object.entries({ a, b })) {
  const local = realpathSync(join(root, 'node_modules')) + sep;
  for (const [name, spec] of direct) {
    const target = realpathSync(join(root, 'node_modules', name));
    assert.ok(target.startsWith(mode === 'global' ? storeRoot : local), `unexpected ${mode} target: ${name}`);
    const pkg = read(join(target, 'package.json'));
    const expected = spec.startsWith('npm:') ? spec.slice(spec.lastIndexOf('@') + 1) : spec;
    assert.equal(pkg.version, expected, `direct version drift: ${name}`);
    targets[label][name] = target;
  }
}
assert.notEqual(realpathSync(join(a, 'node_modules')), realpathSync(join(b, 'node_modules')));
for (const [name] of direct) {
  if (mode === 'global') assert.equal(targets.a[name], targets.b[name], `not one shared global package: ${name}`);
  else assert.notEqual(targets.a[name], targets.b[name], `unexpected shared virtual directory: ${name}`);
}

// Read pnpm's own graph, then the resolved package manifests for exact
// names/versions including aliases. A set comparison is not edge/integrity
// equivalence; platform-excluded lock entries are reported, not called losses.
function inventory(label) {
  const ids = new Set();
  const absentOptional = new Set();
  const walk = (item) => {
    for (const group of ['dependencies', 'devDependencies', 'optionalDependencies']) {
      for (const dep of Object.values(item[group] ?? {})) {
        assert.equal(typeof dep.path, 'string', 'pnpm list dependency path is missing');
        // pnpm list includes optional platform variants that were never linked
        // on this host, even under a nested "dependencies" key. Only tolerate
        // ENOENT when the exact npm-lock identity is explicitly optional and
        // no required lock entry has that identity. Never swallow other errors.
        let pkg;
        try {
          pkg = read(join(dep.path, 'package.json'));
        } catch (error) {
          const id = `${dep.from}@${dep.version}`;
          if (error.code !== 'ENOENT' || !optionalVersions.has(id) || requiredVersions.has(id)) throw error;
          absentOptional.add(id);
          continue;
        }
        ids.add(`${pkg.name}@${pkg.version}`);
        walk(dep);
      }
    }
  };
  for (const project of read(join(output, `graph-${label}.json`))) walk(project);
  assert.ok(ids.size >= direct.length, 'incomplete installed dependency inventory');
  return { ids, absentOptional };
}
const one = inventory('a'), two = inventory('b');
assert.deepEqual([...one.ids].sort(), [...two.ids].sort(), 'installed graph inventories differ');
assert.deepEqual([...one.absentOptional].sort(), [...two.absentOptional].sort(), 'optional inventory differs');
const introduced = [...one.ids].filter(id => !lockVersions.has(id)).sort();
const notObserved = [...lockVersions].filter(id => !one.ids.has(id)).sort();
const missingRequired = [...requiredVersions].filter(id => !one.ids.has(id)).sort();

// Compare regular files in the direct package trees, without following
// directory symlinks or counting the same inode pair repeatedly.
const pairs = new Set();
let sameInodeFiles = 0, sameInodeBytes = 0, comparedFiles = 0;
function compareDirectories(left, right) {
  for (const entry of readdirSync(left, { withFileTypes: true })) {
    const x = join(left, entry.name), y = join(right, entry.name);
    if (entry.isDirectory()) compareDirectories(x, y);
    else if (entry.isFile()) {
      const first = statSync(x), second = statSync(y);
      comparedFiles++;
      if (first.dev === second.dev && first.ino === second.ino) {
        const key = `${first.dev}:${first.ino}`;
        if (!pairs.has(key)) {
          pairs.add(key);
          sameInodeFiles++;
          sameInodeBytes += first.size;
        }
      }
    }
  }
}
for (const [name] of direct) compareDirectories(targets.a[name], targets.b[name]);
const report = { mode, fstype, packageVersionInventory: { installed: one.ids.size, npmLock: lockVersions.size, introduced, notObserved, missingRequired, absentOptional: [...one.absentOptional].sort() }, storage: {
  comparedFiles, sameInodeFiles, sameInodeLogicalBytes: sameInodeBytes,
  interpretation: 'same inode proves reuse; distinct inode may be CoW or a copy; this is not extent accounting',
}, migrationParity: introduced.length || missingRequired.length ? 'BLOCKED_VERSION_DRIFT' : 'NOT_CERTIFIED_EDGES_INTEGRITY_PLATFORM' };
writeFileSync(join(output, 'qualification-report.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report));
assert.equal(introduced.length, 0, 'pnpm installed versions absent from the source npm lock; review candidate, do not migrate');
assert.equal(missingRequired.length, 0, 'required npm lock versions not observed; review candidate, do not migrate');
if (mode === 'global' || fstype === 'ext4') assert.ok(sameInodeFiles > 0, 'physical file reuse not demonstrated');
