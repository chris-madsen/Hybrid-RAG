import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { validateFeedbackTaskManifest, type FeedbackTaskIdentity } from '../src/domain/feedback-loop-experiment.js';

const revisionPattern = /^[a-f0-9]{40,64}$/iu;
const digestPattern = /^[a-f0-9]{64}$/u;
const nonEmpty = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

const usage = (): never => {
  throw new Error(
    'Usage: tsx scripts/freeze-feedback-task-manifest.ts --tasks <tasks.json|tasks.jsonl> --dataset-revision <40+hex> --dataset-sha256 <sha256> --output <external-dir> [--repetitions N] (--smoke-id <id> | --main-id <id> xN --holdout-id <id> xN | --holdout-only-id <id> xN); only the fixed upstream D1-D5 main cohort may omit all --holdout-id flags',
  );
};

const datasetTaskCounts = {
  'scale-ai/swe-atlas-qna': 10,
  'local/ace-suite': 10,
  'upstream/codebase-memory-typescript': 5,
  'princeton-nlp/SWE-bench_Verified': 10,
} as const;

const parseArgs = (): {
  readonly tasksPath: string;
  readonly datasetRevision: string;
  readonly datasetSha256: string;
  readonly datasetId: keyof typeof datasetTaskCounts;
  readonly repetitions: number;
  readonly outputDirectory: string;
  readonly smokeId?: string;
  readonly mainIds: readonly string[];
  readonly holdoutIds: readonly string[];
  readonly holdoutOnlyIds: readonly string[];
} => {
  const args = process.argv.slice(2);
  let tasksPath: string | undefined;
  let datasetRevision: string | undefined;
  let datasetSha256: string | undefined;
  let datasetId: string = 'scale-ai/swe-atlas-qna';
  let repetitions = 1;
  let outputDirectory: string | undefined;
  let smokeId: string | undefined;
  const mainIds: string[] = [];
  const holdoutIds: string[] = [];
  const holdoutOnlyIds: string[] = [];
  const handlers: Readonly<Record<string, (value: string) => void>> = {
    '--tasks': (value) => { tasksPath = value; },
    '--dataset-revision': (value) => { datasetRevision = value; },
    '--dataset-sha256': (value) => { datasetSha256 = value; },
    '--dataset-id': (value) => { datasetId = value; },
    '--repetitions': (value) => { repetitions = Number(value); },
    '--output': (value) => { outputDirectory = value; },
    '--smoke-id': (value) => { smokeId = value; },
    '--main-id': (value) => { mainIds.push(value); },
    '--holdout-id': (value) => { holdoutIds.push(value); },
    '--holdout-only-id': (value) => { holdoutOnlyIds.push(value); },
  };
  while (args.length > 0) {
    const name = args.shift();
    const value = args.shift();
    const handler = name === undefined ? undefined : handlers[name];
    if (handler === undefined || value === undefined) return usage();
    handler(value);
  }
  const baseTaskCount = Object.hasOwn(datasetTaskCounts, datasetId)
    ? datasetTaskCounts[datasetId as keyof typeof datasetTaskCounts] : undefined;
  const smokeSelection = smokeId !== undefined
    && mainIds.length === 0 && holdoutIds.length === 0 && holdoutOnlyIds.length === 0;
  const mainSelection = smokeId === undefined && baseTaskCount !== undefined
    && mainIds.length === baseTaskCount && holdoutOnlyIds.length === 0
    && (holdoutIds.length === baseTaskCount
      || datasetId === 'upstream/codebase-memory-typescript' && holdoutIds.length === 0);
  const holdoutSelection = smokeId === undefined && baseTaskCount !== undefined
    && mainIds.length === 0 && holdoutIds.length === 0 && holdoutOnlyIds.length === baseTaskCount;
  if (tasksPath === undefined || datasetRevision === undefined || datasetSha256 === undefined || outputDirectory === undefined
    || !Number.isSafeInteger(repetitions) || repetitions < 1 || repetitions > 10
    || [smokeSelection, mainSelection, holdoutSelection].filter(Boolean).length !== 1) return usage();
  const selectedIds = smokeSelection ? [smokeId!] : mainSelection ? [...mainIds, ...holdoutIds] : holdoutOnlyIds;
  if (!revisionPattern.test(datasetRevision) || !digestPattern.test(datasetSha256)
    || new Set(selectedIds).size !== selectedIds.length || selectedIds.some((id) => !nonEmpty(id))) return usage();
  return {
    tasksPath: resolve(tasksPath),
    datasetRevision,
    datasetSha256,
    datasetId: datasetId as keyof typeof datasetTaskCounts,
    repetitions,
    outputDirectory: resolve(outputDirectory),
    ...(smokeId === undefined ? {} : { smokeId }),
    mainIds,
    holdoutIds,
    holdoutOnlyIds,
  };
};

const parseTask = (value: unknown, index: number): FeedbackTaskIdentity => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`BLOCKED: task ${index} is not an object`);
  const task = value as Record<string, unknown>;
  const id = task.id ?? task.task_id;
  const sourceRevision = task.sourceRevision ?? task.source_revision ?? task.repo_commit;
  const sourceDigest = task.sourceDigest ?? task.source_digest;
  const taskDigest = task.taskDigest ?? task.task_digest;
  const taskPath = task.taskPath ?? task.task_path;
  if (!nonEmpty(id) || !nonEmpty(sourceRevision) || !nonEmpty(sourceDigest) || !nonEmpty(taskDigest)
    || !revisionPattern.test(sourceRevision) || !digestPattern.test(sourceDigest) || !digestPattern.test(taskDigest)) {
    throw new Error(`BLOCKED: task ${index} must carry exact source revision, source digest and task digest`);
  }
  if (taskPath !== undefined && !nonEmpty(taskPath)) throw new Error(`BLOCKED: task ${id} has an invalid task path`);
  return {
    id,
    sourceRevision,
    sourceDigest,
    taskDigest,
    ...(taskPath === undefined ? {} : { taskPath }),
  };
};

const readTasks = async (path: string): Promise<readonly FeedbackTaskIdentity[]> => {
  const bytes = await readFile(path);
  const text = bytes.toString('utf8').trim();
  const values: readonly unknown[] = text.startsWith('[')
    ? JSON.parse(text) as readonly unknown[]
    : text.split(/\r?\n/u).filter((line) => line.trim().length > 0).map((line) => JSON.parse(line) as unknown);
  const tasks = values.map(parseTask);
  const ids = new Set<string>();
  for (const task of tasks) {
    if (ids.has(task.id)) throw new Error(`BLOCKED: duplicate dataset task ID ${task.id}`);
    ids.add(task.id);
  }
  return tasks;
};

const main = async (): Promise<void> => {
  const args = parseArgs();
  try {
    if (existsSync(resolve(args.outputDirectory, 'task-manifest.json'))) throw new Error('BLOCKED: frozen task manifest already exists and cannot be overwritten');
    const tasks = await readTasks(args.tasksPath);
    const byId = new Map(tasks.map((task) => [task.id, task] as const));
    const expand = (ids: readonly string[], name: string): readonly FeedbackTaskIdentity[] => ids.flatMap((id) => {
      const task = byId.get(id);
      if (task === undefined) throw new Error(`BLOCKED: ${name} task ${id} is missing from the pinned dataset export`);
      return Array.from({ length: args.repetitions }, (_, offset) => {
        const repetitionIndex = offset + 1;
        const repeated = args.repetitions === 1 ? task : {
          ...task,
          id: `${task.id}-r${repetitionIndex}`,
          baseTaskId: task.id,
          repetitionIndex,
          ...(task.taskPath === undefined ? {} : { taskPath: `${task.taskPath}/r${repetitionIndex}` }),
        };
        return {
          ...repeated,
          baseTaskId: repeated.baseTaskId ?? task.id,
          repetitionIndex: repeated.repetitionIndex ?? repetitionIndex,
        };
      });
    });
    const smokeTasks = args.smokeId === undefined ? [] : expand([args.smokeId], 'smoke');
    if (args.smokeId !== undefined && smokeTasks.length === 0) throw new Error('BLOCKED: smoke task selection is empty');
    const manifest = {
      schemaVersion: 1 as const,
      selection: args.smokeId !== undefined ? 'smoke' as const : args.holdoutOnlyIds.length > 0 ? 'holdout' as const : 'main' as const,
      repetitions: args.repetitions,
      dataset: {
        id: args.datasetId,
        revision: args.datasetRevision,
        rawSha256: args.datasetSha256,
      },
      tasks: args.smokeId !== undefined ? smokeTasks : args.holdoutOnlyIds.length > 0
        ? expand(args.holdoutOnlyIds, 'holdout-only') : expand(args.mainIds, 'main'),
      holdout: args.smokeId !== undefined || args.holdoutOnlyIds.length > 0 ? [] : expand(args.holdoutIds, 'holdout'),
    };
    const validated = validateFeedbackTaskManifest(manifest);
    if (validated._tag === 'Err') throw new Error(`BLOCKED: ${validated.error.path}: ${validated.error.message}`);
    await mkdir(args.outputDirectory, { recursive: true });
    const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    await writeFile(resolve(args.outputDirectory, 'task-manifest.json'), manifestBytes);
    await writeFile(resolve(args.outputDirectory, 'selection.json'), `${JSON.stringify({
      schemaVersion: 1,
      taskInputSha256: sha256(await readFile(args.tasksPath)),
      taskManifestSha256: sha256(manifestBytes),
      ...(args.smokeId === undefined
        ? args.holdoutOnlyIds.length > 0
          ? { holdoutOnlyIds: args.holdoutOnlyIds }
          : { mainIds: args.mainIds, holdoutIds: args.holdoutIds }
        : { smokeId: args.smokeId }),
    }, null, 2)}\n`, 'utf8');
    process.stdout.write(`${JSON.stringify({ status: 'READY', output: resolve(args.outputDirectory, 'task-manifest.json'), taskManifestSha256: sha256(manifestBytes) })}\n`);
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'task manifest freeze failed';
    await mkdir(args.outputDirectory, { recursive: true });
    await writeFile(resolve(args.outputDirectory, 'manifest.json'), `${JSON.stringify({ schemaVersion: 1, status: 'BLOCKED', reason }, null, 2)}\n`, 'utf8');
    process.stderr.write(`${reason}\n`);
    process.exitCode = 2;
  }
};

await main();
