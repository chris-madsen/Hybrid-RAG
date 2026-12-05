#!/usr/bin/env node
// All maintained text documentation must use reviewable PR terminology.
// This is a read-only repo audit: no dependency on a hosted GitHub session.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { isAdvisoryDocumentation, readAuditPathBytes, selectAuditPaths } from './read-audit-path.mjs';

const files = selectAuditPaths(execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' })
  .split('\0').filter(Boolean));
// The pinned upstream Matt Pocock skill files are immutable, verified separately
// by Git-blob and SHA-256 provenance. Do not rewrite their original vocabulary.
const manifest = JSON.parse(readFileSync('.agents/matt-pocock-skills-v1.3.2-manifest.json', 'utf8'));
if (manifest.schemaVersion !== 1 || !Array.isArray(manifest.files)) throw new Error('pinned skill manifest missing');
const vendored = new Set(manifest.files.map((entry) => entry.path));
const trackedDocumentation = files.filter((file) => /\.(?:md|mdx|rst|txt)$/iu.test(file));
const documentation = trackedDocumentation.filter((file) => !vendored.has(file));
const forbidden = /\bdraft(?:s|ed|ing)?\b|чернов/iu;
const violations = [];
for (const path of documentation) {
  const bytes = readAuditPathBytes(path);
  if (bytes === null || bytes.includes(0)) continue; // Do not parse binary Git fixtures as prose.
  const lines = bytes.toString('utf8').split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (forbidden.test(lines[i])) violations.push({ path, line: i + 1, advisory: isAdvisoryDocumentation(path) });
  }
}
const blocking = violations.filter((entry) => !entry.advisory);
const advisory = violations.filter((entry) => entry.advisory);
process.stdout.write(JSON.stringify({
  schemaVersion: 'ace.reviewable-pr-docs-audit.v1',
  checkedFiles: documentation.length,
  provenancePinnedExclusions: trackedDocumentation.length - documentation.length,
  violations,
  blockingFindings: blocking.length,
  advisoryFindings: advisory.length,
  verdict: blocking.length ? 'FAIL' : advisory.length ? 'WARN' : 'PASS',
}) + '\n');
if (advisory.length) console.warn('[reviewable-pr] Advisory documentation findings: ' + advisory.length);
if (blocking.length) process.exitCode = 1;
