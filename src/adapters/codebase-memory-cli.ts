import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { accessSync, constants, realpathSync } from 'node:fs';
import { basename, delimiter, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { domainError, type DomainError } from '../domain/errors.js';
import { err, ok, type Result } from '../domain/result.js';
import type { ProviderTraceSink } from '../application/ports.js';

/**
 * Application-owned one-shot interface to the pinned Codebase Memory CLI.
 *
 * ACE chooses and invokes every operation locally. The CLI receives one JSON
 * argument document on stdin and returns payload JSON; it does not open an
 * long-lived stdio session or expose commands as tools to Hermes, Bifröst, or a model.
 *
 * Upstream: DeusData/codebase-memory-mcp v0.12.1, documented `cli` mode.
 */
export interface CodebaseMemoryCliOptions {
  readonly rootPath: string;
  readonly command?: string;
  /** Prefix arguments are useful for deterministic CLI process fixtures. */
  readonly args?: readonly string[];
  readonly timeoutMs?: number;
  readonly indexTimeoutMs?: number;
  /** Optional safe provider evidence; never receives query arguments/results. */
  readonly trace?: ProviderTraceSink;
  /** Invalidate ACE's published graph identity after a lost CLI boundary. */
  readonly onLost?: () => void;
}

export interface CodebaseMemoryCli {
  readonly invoke: (tool: string, args: Readonly<Record<string, unknown>>, requestId?: string) => Promise<Result<unknown, DomainError>>;
  /** Stop active one-shot operations and refuse dispatch until resume. */
  readonly suspend: () => Promise<void>;
  readonly resume: () => void;
  readonly close: () => Promise<void>;
}

const expectedVersion = '0.12.1';
const allowedCommands = new Set([
  'index_repository', 'get_file_outline', 'search_graph',
  'trace_path', 'query_graph', 'detect_changes',
]);
const maxOutputBytes = 16 * 1024 * 1024;
const versionTimeoutMs = 15_000;

const object = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;

/** CLI `--format json` returns the tool payload directly, without a transport envelope. */
export const parseCodebaseMemoryCliResult = (value: unknown): Result<unknown, DomainError> => {
  const output = object(value);
  if (output === undefined || output.error !== undefined || output.isError === true) {
    return err(domainError('INVALID_EXTERNAL_RESPONSE', 'codebase_memory', 'native CLI returned an invalid JSON payload'));
  }
  return ok(output);
};

/** Resolve the package shim to the verified native binary; never invoke its downloader. */
export const resolveCodebaseMemoryCliCommand = (command: string): string => {
  const locations = isAbsolute(command) || command.includes(sep)
    ? [resolve(command)]
    : (process.env.PATH ?? '').split(delimiter).filter(Boolean).map((directory) => join(directory, command));
  for (const location of locations) {
    try {
      accessSync(location, constants.X_OK);
      const actual = realpathSync(location);
      if (basename(actual) === 'bin.js' && basename(dirname(actual)) === 'codebase-memory-mcp') {
        return join(dirname(actual), 'bin', process.platform === 'win32' ? 'codebase-memory-mcp.exe' : 'codebase-memory-mcp');
      }
      return actual;
    } catch { /* preserve normal PATH lookup on absent candidates */ }
  }
  return command;
};

interface ProcessResult {
  readonly stdout: string;
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly timedOut: boolean;
  readonly outputExceeded: boolean;
  readonly spawnFailed: boolean;
  readonly terminated: boolean;
}

const waitFor = async (promise: Promise<void>, timeoutMs: number): Promise<boolean> => {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise.then(() => true),
      new Promise<false>((resolveTimeout) => {
        timer = setTimeout(() => resolveTimeout(false), timeoutMs);
        timer.unref();
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
};

export const makeCodebaseMemoryCli = (options: CodebaseMemoryCliOptions): CodebaseMemoryCli => {
  const root = resolve(options.rootPath);
  const timeoutMs = options.timeoutMs ?? 120_000;
  const indexTimeoutMs = options.indexTimeoutMs ?? 600_000;
  const command = resolveCodebaseMemoryCliCommand(options.command?.trim() || 'codebase-memory-mcp');
  const commandPrefix = options.args ?? [];
  const active = new Map<ChildProcessWithoutNullStreams, Promise<void>>();
  let closed = false;
  let suspended = false;
  let epoch = 0;
  let versionCheck: Promise<Result<void, DomainError>> | undefined;
  let daemonStartAttempted = false;
  let daemonStarted = false;
  let daemonStartCheck: Promise<Result<void, DomainError>> | undefined;
  let closeCheck: Promise<void> | undefined;
  const daemonTimeoutMs = Math.max(timeoutMs, 30_000);

  const stop = async (
    child: ChildProcessWithoutNullStreams,
    exited: Promise<void>,
  ): Promise<boolean> => {
    // An exit code is not proof of a closed process/pipe boundary. Wait
    // for close even if a descendant still holds an inherited descriptor.
    if (child.exitCode === null && child.signalCode === null) {
      try { child.kill('SIGTERM'); } catch { /* confirm close below */ }
    }
    if (await waitFor(exited, 750)) return true;
    if (child.exitCode === null && child.signalCode === null) {
      try { child.kill('SIGKILL'); } catch { /* confirm close below */ }
    }
    return waitFor(exited, 1_000);
  };

  const run = async (
    args: readonly string[],
    input: string | undefined,
    deadlineMs: number,
    allowSuspended = false,
  ): Promise<ProcessResult> => {
    if (closed || suspended && !allowSuspended) {
      return { stdout: '', exitCode: null, signal: null, timedOut: false, outputExceeded: false, spawnFailed: true, terminated: true };
    }
    const env: NodeJS.ProcessEnv = { ...process.env, CBM_ALLOWED_ROOT: root };
    delete env.GIT_DIR;
    delete env.GIT_WORK_TREE;
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(command, [...commandPrefix, ...args], {
        cwd: root,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        env,
      });
    } catch {
      return { stdout: '', exitCode: null, signal: null, timedOut: false, outputExceeded: false, spawnFailed: true, terminated: true };
    }

    const exited = new Promise<void>((resolveExit) => {
      child.once('close', () => {
        active.delete(child);
        resolveExit();
      });
    });
    active.set(child, exited);
    child.stderr.resume();
    child.stdin.on('error', () => undefined);
    const chunks: Buffer[] = [];
    let outputBytes = 0;
    let timedOut = false;
    let outputExceeded = false;
    let spawnFailed = false;
    let terminated = true;
    const result = await new Promise<ProcessResult>((resolveResult) => {
      let settled = false;
      let timer: NodeJS.Timeout | undefined;
      const finish = (exitCode: number | null, signal: NodeJS.Signals | null): void => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        // Unconfirmed processes remain owned until their actual close event.
        if (!terminated) suspended = true;
        resolveResult({
          stdout: Buffer.concat(chunks).toString('utf8'),
          exitCode,
          signal,
          timedOut,
          outputExceeded,
          spawnFailed,
          terminated,
        });
      };
      child.once('error', () => { spawnFailed = true; });
      child.stdout.on('data', (chunk: Buffer) => {
        if (outputExceeded || settled) return;
        outputBytes += chunk.byteLength;
        if (outputBytes > maxOutputBytes) {
          outputExceeded = true;
          void stop(child, exited).then((stopped) => {
            terminated = stopped;
            if (!stopped) finish(null, null);
          });
        } else chunks.push(chunk);
      });
      child.once('close', (exitCode, signal) => finish(exitCode, signal));
      timer = setTimeout(() => {
        timedOut = true;
        void stop(child, exited).then((stopped) => {
          terminated = stopped;
          if (!stopped) finish(null, null);
        });
      }, deadlineMs);
      timer.unref();
      try {
        child.stdin.end(input ?? '');
      } catch {
        spawnFailed = true;
        void stop(child, exited).then((stopped) => {
          terminated = stopped;
          if (!stopped) finish(null, null);
        });
      }
    });
    return result;
  };

  const processSucceeded = (result: ProcessResult): boolean =>
    result.exitCode === 0 && result.signal === null && !result.timedOut
      && !result.outputExceeded && !result.spawnFailed && result.terminated;

  const daemonIsActiveForPinnedVersion = (output: string): boolean =>
    /^\s*daemon:\s+active\b/mu.test(output)
    && /^\s*build:\s+0\.12\.1(?:\s|\()/mu.test(output);

  const daemonIsInactive = (output: string): boolean =>
    /^\s*daemon:\s+(?:inactive|stopped|not running)\b/mu.test(output);

  const ensureDaemon = (): Promise<Result<void, DomainError>> => {
    if (daemonStarted) return Promise.resolve(ok(undefined));
    if (daemonStartCheck !== undefined) return daemonStartCheck;
    const attempt = (async (): Promise<Result<void, DomainError>> => {
      daemonStartAttempted = true;
      const started = await run(['daemon', 'start'], undefined, daemonTimeoutMs);
      if (!processSucceeded(started)) {
        return err(domainError('NOT_READY', 'codebase_memory.daemon',
          'pinned coordination daemon failed to start'));
      }
      const status = await run(['daemon', 'status'], undefined, daemonTimeoutMs);
      if (!processSucceeded(status) || !daemonIsActiveForPinnedVersion(status.stdout)) {
        return err(domainError('NOT_READY', 'codebase_memory.daemon',
          'pinned coordination daemon readiness was not confirmed'));
      }
      daemonStarted = true;
      return ok(undefined);
    })();
    daemonStartCheck = attempt;
    void attempt.then((result) => {
      if (result._tag === 'Err' && daemonStartCheck === attempt) daemonStartCheck = undefined;
    });
    return attempt;
  };

  const validateVersion = (): Promise<Result<void, DomainError>> => {
    if (versionCheck !== undefined) return versionCheck;
    const attempt = (async (): Promise<Result<void, DomainError>> => {
      const result = await run(['--version'], undefined, versionTimeoutMs);
      const versionMatches = /(?:^|\s)0\.12\.1(?:\s|$)/u.test(result.stdout.trim());
      if (result.exitCode !== 0 || !versionMatches || result.timedOut || result.spawnFailed || result.outputExceeded) {
        return err(domainError('UNSUPPORTED_PROVIDER', 'codebase_memory.version', 'native CLI version is unavailable or not pinned to 0.12.1'));
      }
      return ok(undefined);
    })();
    versionCheck = attempt;
    void attempt.then((result) => {
      if (result._tag === 'Err' && versionCheck === attempt) versionCheck = undefined;
    });
    return attempt;
  };

  const invoke: CodebaseMemoryCli['invoke'] = async (tool, args, requestId) => {
    if (!allowedCommands.has(tool)) {
      return err(domainError('INVALID_INPUT', 'codebase_memory.cli_command', 'command is not authorized for ACE internal retrieval'));
    }
    if (closed || suspended) return err(domainError('NOT_READY', 'codebase_memory', 'native CLI is closed or suspended'));
    if (args.format !== undefined && args.format !== 'json') {
      return err(domainError('INVALID_INPUT', 'codebase_memory.format', 'ACE requires machine-readable CLI payloads'));
    }
    const invocationEpoch = epoch;
    const cancelled = (): boolean => closed || invocationEpoch !== epoch;
    const cancellationError = () => err(domainError('NOT_READY', 'codebase_memory', 'native CLI invocation was cancelled'));
    const startedAtMs = Date.now();
    const trace = (status: 'success' | 'failure', errorCode?: string, operation = tool): void => {
      try {
        options.trace?.record({
          timestampMs: Date.now(),
          provider: 'codebase_memory',
          providerVersion: `codebase-memory-mcp/${expectedVersion}`,
          operation,
          status,
          durationMs: Math.max(0, Date.now() - startedAtMs),
          ...(requestId === undefined ? {} : { requestId }),
          ...(errorCode === undefined ? {} : { errorCode }),
        });
      } catch { /* Trace persistence must not change provider semantics. */ }
    };

    const version = await validateVersion();
    if (cancelled()) return cancellationError();
    if (version._tag === 'Err') {
      options.onLost?.();
      trace('failure', version.error.code);
      return version;
    }

    const daemon = await ensureDaemon();
    if (cancelled()) return cancellationError();
    if (daemon._tag === 'Err') {
      options.onLost?.();
      trace('failure', daemon.error.code, 'daemon_start');
      return daemon;
    }

    if (tool === 'index_repository' || tool === 'search_graph') {
      // Dispatch observation only; the terminal trace below owns result status.
      trace('success', undefined, `${tool}_request_queued`);
    }
    if (cancelled()) return cancellationError();
    const toolArguments = tool === 'index_repository' ? args : { ...args, format: 'json' };
    const result = await run(
      ['cli', '--quiet', tool],
      JSON.stringify(toolArguments),
      tool === 'index_repository' ? indexTimeoutMs : timeoutMs,
    );
    if (cancelled()) {
      trace('failure', 'NOT_READY');
      return cancellationError();
    }
    if (result.exitCode !== 0 || result.timedOut || result.outputExceeded || result.spawnFailed || !result.terminated) {
      options.onLost?.();
      trace('failure', result.timedOut ? 'TIMEOUT' : 'NOT_READY');
      return err(domainError('NOT_READY', 'codebase_memory', 'native CLI operation failed or exceeded its deadline'));
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(result.stdout);
    } catch {
      options.onLost?.();
      trace('failure', 'INVALID_EXTERNAL_RESPONSE');
      return err(domainError('INVALID_EXTERNAL_RESPONSE', 'codebase_memory', 'native CLI returned invalid JSON'));
    }
    const decoded = parseCodebaseMemoryCliResult(parsed);
    if (decoded._tag === 'Err') options.onLost?.();
    trace(decoded._tag === 'Ok' ? 'success' : 'failure', decoded._tag === 'Err' ? decoded.error.code : undefined);
    return decoded;
  };

  const suspend = async (): Promise<void> => {
    suspended = true;
    epoch += 1;
    versionCheck = undefined;
    const results = await Promise.all([...active.entries()].map(([child, exited]) => stop(child, exited)));
    if (results.some((stopped) => !stopped)) {
      throw new Error('Codebase Memory CLI did not exit after cancellation');
    }
  };

  const close: CodebaseMemoryCli['close'] = () => {
    if (closeCheck !== undefined) return closeCheck;
    closeCheck = (async () => {
      if (closed) return;
      try {
        await suspend();
        if (daemonStartAttempted) {
          const pendingStart = daemonStartCheck;
          if (pendingStart !== undefined) {
            try { await pendingStart; } catch { /* status below owns cleanup evidence */ }
          }
          const status = await run(['daemon', 'status'], undefined, daemonTimeoutMs, true);
          const inactiveDaemonConfirmed = status.exitCode === 1
            && status.signal === null && !status.timedOut && !status.outputExceeded
            && !status.spawnFailed && status.terminated && daemonIsInactive(status.stdout);
          if (inactiveDaemonConfirmed) {
            daemonStarted = false;
            return;
          }
          if (!processSucceeded(status)) {
            throw new Error('Codebase Memory daemon status could not be confirmed during shutdown');
          }
          if (daemonIsActiveForPinnedVersion(status.stdout)) {
            const stopped = await run(['daemon', 'stop'], undefined, daemonTimeoutMs, true);
            if (!processSucceeded(stopped)) {
              throw new Error('Codebase Memory daemon did not confirm shutdown');
            }
            daemonStarted = false;
          } else if (daemonIsInactive(status.stdout)) {
            daemonStarted = false;
          } else {
            throw new Error('Codebase Memory daemon status was unrecognized during shutdown');
          }
        }
      } finally {
        closed = true;
      }
    })();
    return closeCheck;
  };

  const resume = (): void => {
    if (closed) return;
    if (suspended && active.size > 0) throw new Error('Codebase Memory CLI still owns an unclosed process');
    suspended = false;
  };

  return { invoke, suspend, resume, close };
};
