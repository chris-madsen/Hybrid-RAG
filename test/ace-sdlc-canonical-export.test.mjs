import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const checker = fileURLToPath(new URL('../scripts/ace-phase-plan-check.mjs', import.meta.url));
const change = 'export-fixture';
const home = 'openspec/changes/' + change;
const hash = (s) => createHash('sha256').update(s).digest('hex');
const blob = (s) => createHash('sha1').update('blob ' + Buffer.byteLength(s) + '\0').update(s).digest('hex');

function fixture({ typed = 'SD01', duplicate = false, missing = false, stale = false, exportMode = true, writePath = 'test/demo.py', duplicateWrite = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'ace-sdlc-export-'));
  const put = (p, s) => {
    const target = join(root, p);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, s);
  };
  try {
    const specPath = home + '/specs/demo/spec.md';
    const spec = '# Spec\n## ADDED Requirements\n### Requirement: Demo\n#### Scenario: DEMO-001 — first\n- WHEN valid\n- THEN pass\n#### Scenario: DEMO-002 — second\n- WHEN valid\n- THEN pass\n';
    const design = '# Design\n## Decisions\nDEMO-001 DEMO-002\n';
    const acs = duplicate ? 'DEMO-001, DEMO-002' : 'DEMO-002';
    const tasks = [
      '# Tasks', '', '## Dependency DAG and LOC budget', '',
      '| ID / title | Blocked by | Acceptance IDs | LOC | Observable result |',
      '| --- | --- | --- | --- | --- |',
      '| SD01 — Code | none | DEMO-001 | 10 | first |',
      '| SD02 — Verify | SD01 | ' + acs + ' | 10 | second |', '',
      '- [ ] SD01 — [Code](phases/SD01.md)',
      '- [ ] SD02 — [Verify](phases/SD02.md)', '',
    ].join('\n');
    const brief = [
      '# Phase SD02', '**Phase ID:** SD02', '**Phase dependencies:** SD01',
      '**Stage dependencies:** none', '**Code dependencies:** none',
      ...(missing ? [] : ['**Integration dependencies:** ' + typed]),
      '**Conflict dependencies:** none',
      '**Acceptance IDs:** ' + acs,
      '**Design blob SHA:** ' + blob(design),
      '**Specs SHA-256:** ' + hash(specPath + '\n' + spec + '\n'),
      '## Identity', '## Objective', '## Requirements and invariants',
      'require: exact input; ensure: exact result; invariant: no bypass; frame: unchanged; exceptional: deny.',
      '## Architecture contract', '## File map', '| Create | `' + writePath + '` | fixture |',
      ...(duplicateWrite ? ['| Modify | `' + writePath + '` | duplicate |'] : []),
      '## Task steps', 'RED GREEN rollback', '## Verification commands and expected proof',
      'node test/demo.mjs', '## Gate review', '## Completion', '',
    ].join('\n');
    put(home + '/.openspec.yaml', 'schema: spec-driven\n');
    put(home + '/design.md', design + (stale ? 'changed\n' : ''));
    put(home + '/tasks.md', tasks);
    put(specPath, spec);
    put(home + '/phases/SD02.md', brief);
    const args = [checker, '--root', root, '--change', change, '--phase', 'SD02', '--json'];
    if (exportMode) args.push('--emit-canonical');
    const result = spawnSync(process.execPath, args, { encoding: 'utf8' });
    return { status: result.status, report: JSON.parse(result.stdout), brief, tasks, design, spec, specPath };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('canonical phase export binds exact artifacts and typed edges without granting authority', () => {
  const { status, report, brief, tasks, design, spec, specPath } = fixture();
  assert.equal(status, 0, JSON.stringify(report));
  assert.equal(report.verdict, 'READY_FOR_PHASE_REVIEW');
  assert.equal(report.g02, 'NOT_VERIFIED_BY_THIS_CHECK');
  assert.deepEqual(report.canonical, {
    schema: 'ace.sdlc.canonical-phase.v1', change, phase: 'SD02',
    design_blob_sha: blob(design), spec_sha256: hash(specPath + '\n' + spec + '\n'),
    tasks_sha256: hash(tasks), brief: home + '/phases/SD02.md', brief_sha256: hash(brief),
    required_acs: ['DEMO-001', 'DEMO-002'], phase_ids: ['SD01', 'SD02'],
    owns: ['DEMO-002'], depends: [{ phase: 'SD01', kind: 'integration' }], writes: ['test/demo.py'],
  });
});

test('export rejects absent or mismatched edge types and duplicate AC owners', () => {
  for (const options of [{ missing: true }, { typed: 'none' }, { typed: 'SD99' }, { duplicate: true }]) {
    const { status, report } = fixture(options);
    assert.equal(status, 2, JSON.stringify(report));
    assert.equal(report.canonical, undefined);
    assert.ok(report.checks.some((c) => c.id === 'CANONICAL_EXPORT' && c.status === 'BLOCKED'));
  }
});

test('export denies ambiguous or unsafe write scope', () => {
  for (const options of [{ writePath: '../outside' }, { writePath: '.git/config' }, { writePath: '/tmp/x' },
                         { writePath: 'test/*' }, { duplicateWrite: true }]) {
    const { status, report } = fixture(options);
    assert.equal(status, 2, JSON.stringify(report));
    assert.equal(report.canonical, undefined);
    assert.ok(report.checks.some((c) => c.id === 'CANONICAL_EXPORT' && c.status === 'BLOCKED'));
  }
});

test('stale input cannot export; ordinary structural check does not require new declarations', () => {
  const stale = fixture({ stale: true });
  assert.equal(stale.status, 2);
  assert.equal(stale.report.canonical, undefined);
  const legacy = fixture({ missing: true, exportMode: false });
  assert.equal(legacy.status, 0);
  assert.equal(legacy.report.canonical, undefined);
});
