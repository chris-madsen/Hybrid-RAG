#!/usr/bin/env node
/** A thin local verdict over existing ACE checks and an approved live runner. */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, constants, createWriteStream, fstatSync, mkdtempSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gradeCollectedCbm, verifyCbmCohort } from './cbm-savings-benchmark.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const COMMON = ['hermes_session', 'cbm_tool_call', 'bifrost_physical_send', 'task_verifier'];
const EXTENDED = ['tool_continuation', 'compaction_resume', 'source_freshness', 'policy_negative_case'];
const MODES = new Set(['offline', 'smoke', 'full', 'benchmark']);
const SHA = /^[a-f0-9]{64}$/u;
const HEAD = /^[a-f0-9]{40}$/u;

export function parseArgs(args) {
  const options = { mode: 'offline', output: join(homedir(), '.local', 'state', 'ace-e2e') };
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === '--') continue; // Accept npm/pnpm argument separators.
    if (!['--mode', '--output', '--live-runner', '--benchmark-results', '--benchmark-cohort'].includes(flag) || !args[i + 1] || args[i + 1].startsWith('--')) {
      throw new Error('Usage: pnpm run e2e:local -- --mode offline|smoke|full|benchmark [--output PRIVATE_DIR] [--live-runner ABSOLUTE_EXECUTABLE] [--benchmark-results COLLECTOR_DIRECTORY] [--benchmark-cohort xhigh|medium]');
    }
    options[flag.slice(2).replace(/-([a-z])/gu, (_, c) => c.toUpperCase())] = args[++i];
  }
  if (!MODES.has(options.mode)) throw new Error('Unsupported E2E mode');
  if (options.benchmarkCohort !== undefined && (options.mode !== 'benchmark' || !['xhigh', 'medium'].includes(options.benchmarkCohort))) {
    throw new Error('Unsupported benchmark cohort or mode');
  }
  return options;
}

const digest = (data) => createHash('sha256').update(data).digest('hex');

// Verify retained evidence bytes, not just a self-reported PASS string.
export function gradeLiveResult(raw, { mode, sourceHead, runDirectory }) {
  if (!raw || typeof raw !== 'object' || raw.schemaVersion !== 1 || raw.mode !== mode ||
      raw.sourceCommit !== sourceHead || !HEAD.test(sourceHead) ||
      !raw.checks || typeof raw.checks !== 'object' || Array.isArray(raw.checks)) {
    return { status: 'FAIL', reason: 'Missing/invalid live result schema, source commit, mode or checks' };
  }
  const required = mode === 'full' ? [...COMMON, ...EXTENDED] : COMMON;
  const checks = [];
  for (const id of required) {
    const check = raw.checks[id];
    if (!check || !['PASS', 'FAIL', 'BLOCKED'].includes(check.status)) {
      checks.push({ id, status: 'BLOCKED', reason: 'Missing independent check verdict' });
      continue;
    }
    if (check.status !== 'PASS') {
      checks.push({ id, status: check.status, reason: 'External verifier did not report PASS' });
      continue;
    }
    const item = check.evidence;
    if (!item || typeof item.path !== 'string' || typeof item.sha256 !== 'string' || !SHA.test(item.sha256)) {
      checks.push({ id, status: 'FAIL', reason: 'PASS missing evidence path and SHA-256' });
      continue;
    }
    try {
      // Evidence is created by the approved runner inside this private run.
      if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/u.test(item.path) || item.path === '..') {
        throw new Error('Evidence path must be a flat filename');
      }
      const fd = openSync(join(runDirectory, item.path), constants.O_RDONLY | constants.O_NOFOLLOW);
      let bytes;
      try {
        if (!fstatSync(fd).isFile()) throw new Error('Evidence is not a regular file');
        bytes = readFileSync(fd);
      } finally {
        closeSync(fd);
      }
      if (bytes.length === 0 || digest(bytes) !== item.sha256) throw new Error('Evidence hash mismatch');
      checks.push({ id, status: 'PASS', evidenceSha256: item.sha256 });
    } catch {
      checks.push({ id, status: 'FAIL', reason: 'Evidence missing, empty, outside run or checksum mismatch' });
    }
  }
  const status = checks.some((c) => c.status === 'FAIL') ? 'FAIL'
    : checks.some((c) => c.status === 'BLOCKED') ? 'BLOCKED' : 'PASS';
  return { status, checks, reason: status === 'PASS'
    ? 'All required live checks have external-runner evidence; not independent provider certification' : 'Live checks incomplete' };
}

export function outcome(steps) {
  if (steps.some((s) => s.status === 'FAIL')) return 'FAIL';
  if (steps.some((s) => s.status === 'BLOCKED' || s.status === 'NOT_RUN')) return 'BLOCKED';
  return 'PASS';
}

function commandExists(command) {
  return spawnSync('which', [command], { stdio: 'ignore' }).status === 0;
}

async function runCommand(id, command, args, folder, timeoutMs) {
  const started = Date.now();
  const log = join(folder, `${id}.log`);
  const stream = createWriteStream(log, { flags: 'wx', mode: 0o600 });
  const result = await new Promise((done) => {
    let completed = false;
    let timedOut = false;
    let error = null;
    const child = spawn(command, args, { cwd: ROOT, env: process.env, shell: false, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    const finish = (code, signal) => {
      if (completed) return;
      completed = true;
      clearTimeout(timer);
      stream.end(() => done({ code, signal, timedOut, error }));
    };
    child.stdout?.pipe(stream, { end: false });
    child.stderr?.pipe(stream, { end: false });
    child.on('error', (err) => { error = err.code || 'SPAWN_ERROR'; });
    child.on('close', finish);
    const timer = setTimeout(() => {
      timedOut = true;
      try { process.kill(process.platform === 'win32' ? child.pid : -child.pid, 'SIGKILL'); } catch { /* Already exited. */ }
    }, timeoutMs);
  });
  const status = result.timedOut || result.error ? 'BLOCKED' : result.code === 0 ? 'PASS' : 'FAIL';
  return { id, status, exitCode: result.code, durationMs: Date.now() - started, log: basename(log),
    ...(result.timedOut ? { reason: 'Command timed out' } : {}),
    ...(result.error ? { reason: `Unable to spawn command: ${result.error}` } : {}) };
}

async function main() {
  process.umask(0o077);
  const config = parseArgs(process.argv.slice(2));
  const output = resolve(config.output);
  mkdirSync(output, { recursive: true, mode: 0o700 });
  const runDirectory = mkdtempSync(join(output, 'run-'));
  const report = { schemaVersion: 1, mode: config.mode, startedAt: new Date().toISOString(), sourceCommit: 'UNKNOWN', steps: [], status: 'BLOCKED' };
  const add = (step) => {
    report.steps.push(step);
    console.log(`[${step.status}] ${step.id}${step.reason ? `: ${step.reason}` : ''}`);
  };
  try {
    const git = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' });
    if (git.status === 0 && HEAD.test(git.stdout.trim())) report.sourceCommit = git.stdout.trim();
    else add({ id: 'source_identity', status: 'BLOCKED', reason: 'Not a valid Git checkout' });
    if (config.mode !== 'offline' && report.sourceCommit !== 'UNKNOWN') {
      const status = spawnSync('git', ['status', '--porcelain=v1', '--untracked-files=all'],
        { cwd: ROOT, encoding: 'utf8' });
      if (status.status !== 0 || status.stdout.trim().length > 0) {
        add({ id: 'source_cleanliness', status: 'BLOCKED',
          reason: 'Live/benchmark E2E requires a clean exact Git worktree' });
      }
    }
    if (config.mode === 'benchmark' && outcome(report.steps) === 'PASS') {
      const fixture = verifyCbmCohort(ROOT, config.benchmarkCohort);
      add({ id: 'cbm_upstream_questions', status: fixture.status,
        reason: fixture.status === 'PASS' ? 'Original CBM v0.12.1 TypeScript D1-D5, 15 frozen pairs' : fixture.reason,
        ...(fixture.status === 'PASS' ? { questionSha256: fixture.questionSha256, cohort: fixture.variant, preregistrationSha256: fixture.preregistrationSha256 } : {}) });
      if (fixture.status === 'PASS' && report.sourceCommit !== 'UNKNOWN') {
        let directory = config.benchmarkResults || process.env.ACE_E2E_BENCHMARK_RESULTS;
        if (!directory) {
          const runner = config.liveRunner || process.env.ACE_E2E_LIVE_RUNNER;
          if (runner && isAbsolute(runner)) {
            const receiptPath = join(runDirectory, 'benchmark-run-result.json');
            const runnerArgs = ['--mode', 'benchmark', '--result', receiptPath];
            if (config.benchmarkCohort !== undefined) runnerArgs.push('--benchmark-cohort', config.benchmarkCohort);
            const run = await runCommand('cbm_harbor_run', runner, runnerArgs, runDirectory, 10800000);
            add(run);
            if (run.status === 'PASS') {
              try {
                const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
                if (receipt.sourceCommit === report.sourceCommit && isAbsolute(receipt.resultDirectory)) {
                  directory = receipt.resultDirectory;
                } else add({ id: 'cbm_harbor_receipt', status: 'BLOCKED', reason: 'Benchmark receipt source/directory identity mismatch' });
              } catch {
                add({ id: 'cbm_harbor_receipt', status: 'BLOCKED', reason: 'No valid Harbor collection receipt' });
              }
            }
          }
        }
        const graded = gradeCollectedCbm({ root: ROOT, resultDirectory: directory, sourceCommit: report.sourceCommit, variant: config.benchmarkCohort });
        add({ id: 'cbm_savings', ...graded });
      }
    } else if (!commandExists('pnpm')) add({ id: 'pnpm', status: 'BLOCKED', reason: 'Install the repository-pinned pnpm and dependencies' });
    else if (report.sourceCommit !== 'UNKNOWN' && outcome(report.steps) === 'PASS') {
      add(await runCommand('responses_contracts', 'pnpm', ['exec', 'tsx', '--test',
        'test/hermes-responses-agent-e2e.contracts.test.ts',
        'test/hermes-task-runtime-probe.contracts.test.ts',
        'test/native-cbm-source-verification.contracts.test.ts',
        'test/responses-harbor-attribution.contracts.test.ts'], runDirectory, 180000));
      add(await runCommand('native_cbm_contracts', 'pnpm', ['run', 'test:cbm-native-contracts'], runDirectory, 180000));
      add(await runCommand('gateway_policy_contracts', 'node', ['--test', 'test/gateway-only-audit.test.mjs'], runDirectory, 120000));
    }
    if (config.mode !== 'offline' && config.mode !== 'benchmark' && outcome(report.steps) === 'PASS') {
      const preflightOutput = join(runDirectory, 'preflight');
      const preflight = await runCommand('live_preflight', 'pnpm', ['exec', 'tsx', 'scripts/feedback-loop-preflight.ts', '--output', preflightOutput], runDirectory, 120000);
      let verified;
      try {
        verified = JSON.parse(readFileSync(join(preflightOutput, 'manifest.json'), 'utf8'));
      } catch { /* A missing preflight manifest is a blocker. */ }
      if (verified?.status !== 'READY') {
        add({ ...preflight, status: 'BLOCKED', reason: 'Bifröst/Hermes subscription preflight not READY; inspect private manifest/log' });
      } else if (preflight.status !== 'PASS') {
        add({ ...preflight, status: 'FAIL', reason: 'Preflight process failed despite READY manifest' });
      } else {
        add(preflight);
        const executable = config.liveRunner || process.env.ACE_E2E_LIVE_RUNNER;
        if (!executable || !isAbsolute(executable)) {
          add({ id: 'live_runner', status: 'BLOCKED', reason: 'Set an absolute executable ACE_E2E_LIVE_RUNNER for the approved local Hermes/k3s run' });
        } else {
          const resultFile = join(runDirectory, 'live-result.json');
          const live = await runCommand('live_runner', executable, ['--mode', config.mode, '--result', resultFile], runDirectory, config.mode === 'full' ? 3600000 : 900000);
          let graded;
          try { graded = gradeLiveResult(JSON.parse(readFileSync(resultFile, 'utf8')), { mode: config.mode, sourceHead: report.sourceCommit, runDirectory }); }
          catch { graded = { status: 'BLOCKED', reason: 'No valid live evidence report was written' }; }
          add({ ...live, status: live.status === 'FAIL' || graded.status === 'FAIL' ? 'FAIL'
            : live.status === 'BLOCKED' || graded.status === 'BLOCKED' ? 'BLOCKED' : 'PASS',
          reason: graded.reason, checks: graded.checks });
        }
      }
    } else if (config.mode !== 'offline' && config.mode !== 'benchmark') {
      add({ id: 'live_suite', status: 'BLOCKED', reason: 'Offline prerequisites failed or are blocked' });
    }
  } catch (error) {
    add({ id: 'runner', status: 'FAIL', reason: error instanceof Error ? error.message : 'Unexpected runner error' });
  } finally {
    report.finishedAt = new Date().toISOString();
    report.status = outcome(report.steps);
    writeFileSync(join(runDirectory, 'report.json'), `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
    console.log(`Overall: ${report.status} | Report: ${join(runDirectory, 'report.json')}`);
    process.exitCode = report.status === 'PASS' ? 0 : report.status === 'FAIL' ? 1 : 2;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(`E2E runner error: ${error.message}`); process.exitCode = 1; });
}
