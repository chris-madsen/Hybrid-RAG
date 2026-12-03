import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
const commandArgs = process.argv.slice(2);

const log = (value) => {
  if (process.env.ACE_CBM_TEST_LOG) {
    appendFileSync(process.env.ACE_CBM_TEST_LOG, JSON.stringify({ pid: process.pid, ...value }) + '\n');
  }
};

if (commandArgs.includes('--version')) {
  process.stdout.write(`codebase-memory-mcp ${commandArgs.includes('--wrong-version') ? '0.0.0' : '0.12.1'}\n`);
  process.exit(0);
}

const daemonIndex = commandArgs.indexOf('daemon');
if (daemonIndex >= 0) {
  const action = commandArgs[daemonIndex + 1];
  log({ method: 'daemon', action });
  let daemonExitCode = 0;
  if (action === 'start') {
    if (commandArgs.includes('--daemon-start-fail')) {
      process.stderr.write('daemon startup failed\n');
      process.exit(69);
    }
    process.stdout.write('daemon started\n');
  } else if (action === 'status') {
    let anotherClientStoppedDaemon = false;
    const logPath = process.env.ACE_CBM_TEST_LOG;
    if (commandArgs.includes('--daemon-status-inactive-after-stop') && logPath && existsSync(logPath)) {
      anotherClientStoppedDaemon = readFileSync(logPath, 'utf8').split('\n').filter(Boolean)
        .some((line) => {
          try {
            const entry = JSON.parse(line);
            return entry.method === 'daemon' && entry.action === 'stop';
          } catch { return false; }
        });
    }
    if (anotherClientStoppedDaemon) {
      process.stdout.write('daemon: not running\n');
      daemonExitCode = 1;
    } else {
      process.stdout.write(commandArgs.includes('--daemon-start-fail')
        ? 'daemon: inactive\n'
        : commandArgs.includes('--daemon-status-indented')
          ? 'daemon: active (permanent)\n  pid: 42\n  build: 0.12.1 (fixture)\n  committed clients: 0\n'
          : 'daemon: active (persistent)\npid: 42\nbuild: 0.12.1 (fixture)\ncommitted clients: 0\n');
    }
  } else if (action === 'stop') {
    process.stdout.write('daemon stopped\n');
  } else {
    process.stderr.write('unsupported daemon action\n');
    process.exit(64);
  }
  process.exit(daemonExitCode);
}

const cliIndex = commandArgs.indexOf('cli');
if (cliIndex < 0) {
  process.stderr.write('CLI invocation required\n');
  process.exit(64);
}
const tool = commandArgs[cliIndex + 1] === '--quiet'
  ? commandArgs[cliIndex + 2] : commandArgs[cliIndex + 1];
if (commandArgs.includes('--format')) {
  process.stderr.write('CLI output format must be supplied in the JSON arguments\n');
  process.exit(67);
}
let inputJson = '';
for await (const chunk of process.stdin) inputJson += chunk;
let argumentsValue;
try {
  argumentsValue = JSON.parse(inputJson);
} catch {
  process.stderr.write('JSON arguments on stdin required\n');
  process.exit(65);
}
const input = { name: tool, arguments: argumentsValue };
if ((tool === 'index_repository' && argumentsValue.format !== undefined)
  || (tool !== 'index_repository' && argumentsValue.format !== 'json')) {
  process.stderr.write('JSON arguments must use the pinned tool schema output format\n');
  process.exit(68);
}
log({ method: 'cli', tool,
  ...(tool === 'detect_changes' ? {
    baseBranch: argumentsValue.base_branch,
    since: argumentsValue.since,
  } : {}),
});
if (commandArgs.includes(`--hang-tool=${tool}`)) {
  if (commandArgs.includes('--ignore-termination')) process.on('SIGTERM', () => undefined);
  setInterval(() => undefined, 1000);
  await new Promise(() => undefined);
}

{
  if (input.name === 'search_graph'
    && (input.arguments?.query ?? input.arguments?.semantic_query?.[0]) === 'crash-provider') {
    process.exit(19);
  }
  if (input.name === 'search_graph'
    && (input.arguments?.query ?? input.arguments?.semantic_query?.[0]) === 'hang-provider') {
    if (process.argv.includes('--ignore-termination')) {
      process.on('SIGTERM', () => undefined);
      // Keep the process alive after SIGTERM to exercise bounded escalation.
      setInterval(() => undefined, 1000);
    }
    await new Promise(() => undefined);
  }
  let data;
  switch (input.name) {
    case 'index_repository': {
      const startedPath = process.env.ACE_CBM_TEST_INDEX_STARTED_FILE;
      const releasePath = process.env.ACE_CBM_TEST_INDEX_RELEASE_FILE;
      if (startedPath !== undefined && releasePath !== undefined) {
        writeFileSync(startedPath, 'started\n');
        const deadline = Date.now() + 30_000;
        while (!existsSync(releasePath)) {
          if (Date.now() >= deadline) {
            process.stderr.write('test index barrier timed out\n');
            process.exit(70);
          }
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      }
      data = { status: 'indexed', project: 'test-cbm' };
      break;
    }
    case 'get_file_outline':
      data = {
        file_path: input.arguments.file_path,
        total: 1,
        has_more: false,
        cols: ['name', 'label', 'lines', 'qn'],
        rows: [['handler', 'Function', '1-3', 'test-cbm.src.handler']],
      };
      break;
    case 'search_graph':
      if (process.env.ACE_CBM_TEST_RETURN_CANDIDATE === 'true') {
        data = {
          cols: ['qn', 'file', 'rank'], rows: [['test-cbm.src.handler', 'src/handler.ts', -0.1]],
          has_more: false, truncated: false, next_offset: 1, total: 1,
          semantic: { cols: ['qn', 'label', 'file', 'score'],
            rows: [['test-cbm.src.handler', 'Function', 'src/handler.ts', 0.9]] },
          semantic_total: 1, semantic_total_relation: 'eq', semantic_returned: 1,
          semantic_has_more: false,
        };
      } else if (process.argv.includes('--native-bm25')) {
        const query = input.arguments.query;
        if (input.arguments.semantic_query !== undefined) {
          const keywords = input.arguments.semantic_query;
          const offset = input.arguments.semantic_offset ?? 0;
          if (input.arguments.query !== undefined || !Array.isArray(keywords)
            || keywords.some((keyword) => typeof keyword !== 'string')
            || input.arguments.semantic_limit !== 20) {
            data = { error: 'expected a keyword-only native semantic request with bounded paging' };
          } else if (keywords.join(' ') === 'retry database connection') {
            const rows = offset === 0 || offset === 20
              ? Array.from({ length: 20 }, (_, index) =>
                ['fixture.unowned.' + (offset + index), 'Function', 'src/unindexed.ts', 0.99 - index / 1000])
              : offset === 40
                ? [['fixture.semantic', 'Function', 'src/semantic.ts', 0.75]]
                : [];
            const hasMore = offset === 0 || offset === 20;
            data = { semantic: { cols: ['qn', 'label', 'file', 'score'], rows },
              semantic_total: offset === 0 ? 21 : 41, semantic_total_relation: hasMore ? 'gte' : 'eq',
              semantic_returned: rows.length, semantic_has_more: hasMore,
              ...(hasMore ? { semantic_next_offset: offset + rows.length } : {}) };
          } else if (['shrinking', 'changingexact'].includes(keywords.join(' '))) {
            const rows = offset === 0
              ? Array.from({ length: 20 }, (_, index) =>
                ['fixture.unowned.' + index, 'Function', 'src/unindexed.ts', 0.99 - index / 1000])
              : keywords[0] === 'shrinking' ? [] : [['fixture.semantic', 'Function', 'src/semantic.ts', 0.75]];
            const total = offset === 0 ? (keywords[0] === 'shrinking' ? 21 : 25)
              : offset + rows.length;
            data = { semantic: { cols: ['qn', 'label', 'file', 'score'], rows },
              semantic_total: total,
              semantic_total_relation: offset === 0 && keywords[0] === 'shrinking' ? 'gte' : 'eq',
              semantic_returned: rows.length, semantic_has_more: offset === 0,
              ...(offset === 0 ? { semantic_next_offset: 20 } : {}) };
          } else if (keywords.join(' ') === 'malformed') {
            const rows = [['fixture.semantic', 'Function', 'src/semantic.ts', 0.75]];
            data = { semantic: { cols: ['qn', 'label', 'file', 'score'], rows },
              semantic_total: 2, semantic_total_relation: 'eq', semantic_returned: rows.length,
              semantic_has_more: true };
          } else {
            data = { semantic: { cols: ['qn', 'label', 'file', 'score'], rows: [] },
              semantic_total: 0, semantic_total_relation: 'eq', semantic_returned: 0,
              semantic_has_more: false };
          }
        } else if (!['find exact evidence', 'startup handler', 'empty lexical', 'duplicate lexical', 'unowned lexical',
          'unmatched lexical', 'full lexical', 'Find exactEvidence and third', 'paged lexical',
          'short page lexical', 'malformed page lexical', 'bounded lexical', 'terminal truncated lexical',
          'budget no cursor lexical', 'contradictory page lexical', 'false terminal lexical',
          'changing total lexical', 'malformed lexical'].includes(query)) {
          data = { error: 'expected unchanged native BM25 query' };
        } else if (query === 'startup handler') {
          data = { cols: ['qn', 'file', 'rank'], rows: [['test-cbm.src.handler', 'src/handler.ts', -0.1]],
            has_more: false, truncated: false, next_offset: 1, total: 1 };
        } else if (query === 'empty lexical') {
          data = { cols: ['qn', 'file', 'rank'], rows: [], has_more: false, truncated: false,
            next_offset: 0, total: 0 };
        } else if (query === 'malformed lexical') {
          data = { cols: ['qn', 'file'], rows: [] };
        } else if (query === 'paged lexical') {
          const offset = input.arguments.offset ?? 0;
          const rows = offset === 0
            ? Array.from({ length: input.arguments.limit }, (_, index) =>
              ['fixture.unowned.' + index, 'src/unindexed.ts', -1 + index / 100])
            : [['fixture.semantic', 'src/semantic.ts', -0.1]];
          data = { cols: ['qn', 'file', 'rank'], rows, has_more: offset === 0,
            truncated: offset === 0, ...(offset === 0 ? { truncation_reason: 'page_limit' } : {}),
            next_offset: offset === 0 ? 20 : 21, total: 21 };
        } else if (query === 'short page lexical') {
          const offset = input.arguments.offset ?? 0;
          const rows = offset === 0
            ? [['fixture.unowned.a', 'src/unindexed.ts', -1], ['fixture.unowned.b', 'src/unindexed.ts', -0.9]]
            : [['fixture.semantic', 'src/semantic.ts', -0.1]];
          data = { cols: ['qn', 'file', 'rank'], rows, has_more: offset === 0,
            truncated: offset === 0, ...(offset === 0 ? { truncation_reason: 'output_budget' } : {}),
            next_offset: offset === 0 ? 2 : 3, total: 3, total_relation: 'eq' };
        } else if (query === 'malformed page lexical') {
          data = { cols: ['qn', 'file', 'rank'], rows: [['fixture.unowned.a', 'src/unindexed.ts', -1]],
            has_more: true, truncated: true, truncation_reason: 'page_limit', total: 2 };
        } else if (query === 'bounded lexical') {
          const offset = input.arguments.offset ?? 0;
          const allRows = [
            ...Array.from({ length: 500 }, (_, index) =>
              ['fixture.unowned.' + index, 'src/unindexed.ts', -1 + index / 1000]),
            ['fixture.semantic', 'src/semantic.ts', -0.1],
          ];
          const rows = allRows.slice(offset, offset + input.arguments.limit);
          const nextOffset = offset + rows.length;
          const hasMore = nextOffset < allRows.length;
          data = { cols: ['qn', 'file', 'rank'], rows, has_more: hasMore, truncated: hasMore,
            ...(hasMore ? { truncation_reason: 'page_limit', next_offset: nextOffset } : {}),
            total: allRows.length, total_relation: 'eq' };
        } else if (query === 'terminal truncated lexical') {
          const rows = [['fixture.unowned.a', 'src/unindexed.ts', -1]];
          data = { cols: ['qn', 'file', 'rank'], rows, has_more: false, truncated: true,
            truncation_reason: 'output_budget', total: rows.length, total_relation: 'eq' };
        } else if (query === 'budget no cursor lexical') {
          data = { cols: ['qn', 'file', 'rank'], rows: [], has_more: true, truncated: true,
            truncation_reason: 'output_budget', continuation_requires_higher_budget: true,
            total: 1, total_relation: 'eq' };
        } else if (query === 'false terminal lexical') {
          data = { cols: ['qn', 'file', 'rank'], rows: [['fixture.unowned.a', 'src/unindexed.ts', -1]],
            has_more: false, truncated: false, total: 2, total_relation: 'eq' };
        } else if (query === 'changing total lexical') {
          const offset = input.arguments.offset ?? 0;
          const rows = offset === 0 ? [['fixture.unowned.a', 'src/unindexed.ts', -1]]
            : [['fixture.semantic', 'src/semantic.ts', -0.1]];
          data = { cols: ['qn', 'file', 'rank'], rows, has_more: offset === 0, truncated: offset === 0,
            ...(offset === 0 ? { next_offset: 1 } : {}), total: offset === 0 ? 3 : 2, total_relation: 'eq' };
        } else if (query === 'contradictory page lexical') {
          const offset = input.arguments.offset ?? 0;
          const rows = offset === 0 ? [['fixture.unowned.a', 'src/unindexed.ts', -1]] : [];
          data = { cols: ['qn', 'file', 'rank'], rows, has_more: offset === 0, truncated: false,
            next_offset: offset === 0 ? 1 : 1, total: offset === 0 ? 2 : 1, total_relation: 'eq' };
        } else {
          const rows = [
            ['fixture.semantic', 'src/semantic.ts', -0.9],
            ...(query === 'duplicate lexical' ? [['fixture.semantic', 'src/semantic.ts', -0.8]] : []),
            ...(query === 'unowned lexical' ? [['fixture.other', 'src/unindexed.ts', -0.8]] : []),
            ...(query === 'unmatched lexical' ? [['fixture.other', 'src/exact-evidence.ts', -0.8]] : []),
            ['fixture.exactEvidence', 'src/exact-evidence.ts', -0.7],
            ...(query === 'Find exactEvidence and third' ? [
              ['fixture.third', 'src/third.ts', -0.6],
              ['fixture.fourth', 'src/fourth.ts', -0.5],
            ] : []),
          ];
          data = { cols: ['qn', 'file', 'rank'], rows, has_more: false, truncated: false,
            next_offset: rows.length, total: rows.length };
        }
      } else {
        data = input.arguments.semantic_query
          ? { semantic: { cols: ['qn', 'file', 'score'], rows: [] } }
          : { cols: ['qn', 'file', 'rank'], rows: [], has_more: false, truncated: false,
            next_offset: 0, total: 0 };
      }
      break;
    case 'trace_path':
      data = { callees: { cols: ['name', 'hop'], groups: [] } };
      break;
    case 'query_graph':
      data = { columns: ['qn', 'file'], rows: [] };
      break;
    case 'detect_changes':
      data = { files: [] };
      break;
    default:
      data = { error: 'unsupported' };
  }
  if (input.name === 'search_graph' && data.cols?.includes('rank')) {
    // Match the native v0.12.1 BM25 metadata emitter.
    data = { total_relation: 'eq', search_mode: 'bm25', returned: data.rows.length, count: data.rows.length, ...data };
  }
  if (input.name === 'query_graph' && commandArgs.includes('--tool-error')) {
    data = { error: 'query failed' };
  }
  process.stdout.write(`${JSON.stringify(data)}\n`);
}
