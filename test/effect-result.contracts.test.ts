import assert from 'node:assert/strict';
import test from 'node:test';
import { Effect, Exit, Option, Semaphore } from 'effect';
import { recoverResult } from '../src/application/effect-result.js';
import { domainError } from '../src/domain/errors.js';
import { err, ok } from '../src/domain/result.js';

const denied = domainError('POLICY_DENIED', 'provider', 'not authorized');

test('typed recovery preserves exact domain results and never upgrades a denial', async () => {
  assert.deepEqual(await Effect.runPromise(recoverResult(Effect.succeed(ok('accepted')))), ok('accepted'));
  assert.deepEqual(await Effect.runPromise(recoverResult(Effect.succeed(err(denied)))), err(denied));
  assert.deepEqual(await Effect.runPromise(recoverResult(Effect.fail(denied))), err(denied));
});

test('typed recovery cannot turn a defect or a failed finalizer into a successful result', async () => {
  const defect = new Error('invariant failure');
  const pure = await Effect.runPromiseExit(recoverResult(Effect.die(defect)));
  assert.equal(Exit.isFailure(pure), true);
  const mixed = await Effect.runPromiseExit(recoverResult(
    Effect.fail(denied).pipe(Effect.ensuring(Effect.die(defect))),
  ));
  assert.equal(Exit.isFailure(mixed), true);
});

test('interruption is not a recoverable provider failure and releases the acquired resource once', { timeout: 5000 }, async () => {
  const controller = new AbortController();
  const events: string[] = [];
  let started: (() => void) | undefined;
  const entered = new Promise<void>((resolve) => { started = resolve; });
  const task = Effect.scoped(Effect.gen(function* () {
    yield* Effect.acquireRelease(
      Effect.sync(() => { events.push('acquired'); }),
      () => Effect.sync(() => { events.push('released'); }),
    );
    yield* Effect.sync(() => { started?.(); });
    return yield* Effect.never;
  }));
  const running = Effect.runPromiseExit(recoverResult(task), { signal: controller.signal });
  try {
    await entered;
    controller.abort();
    assert.equal(Exit.isFailure(await running), true);
    assert.deepEqual(events, ['acquired', 'released']);
  } finally {
    controller.abort();
  }
});

test('native semaphore holds the permit until the interrupted transaction finalizer has drained', { timeout: 5000 }, async () => {
  const semaphore = await Effect.runPromise(Semaphore.make(1));
  const controller = new AbortController();
  const events: string[] = [];
  let started: (() => void) | undefined;
  let draining: (() => void) | undefined;
  let finish: (() => void) | undefined;
  const entered = new Promise<void>((resolve) => { started = resolve; });
  const cleanupEntered = new Promise<void>((resolve) => { draining = resolve; });
  const cleanupGate = new Promise<void>((resolve) => { finish = resolve; });
  const task = semaphore.withPermits(1)(Effect.suspend(() => {
    events.push('first');
    started?.();
    return Effect.onInterrupt(Effect.never, () => Effect.promise(async () => {
      draining?.();
      await cleanupGate;
      events.push('drained');
    }));
  }));
  const running = Effect.runPromiseExit(task, { signal: controller.signal });
  try {
    await entered;
    controller.abort();
    await cleanupEntered;
    const premature = await Effect.runPromise(semaphore.withPermitsIfAvailable(1)(Effect.sync(() => {
      events.push('premature');
    })));
    assert.equal(Option.isNone(premature), true);
    finish?.();
    assert.equal(Exit.isFailure(await running), true);
    await Effect.runPromise(semaphore.withPermits(1)(Effect.sync(() => { events.push('second'); })));
    assert.deepEqual(events, ['first', 'drained', 'second']);
  } finally {
    controller.abort();
    finish?.();
    await running;
  }
});
