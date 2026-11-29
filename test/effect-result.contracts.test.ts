import assert from 'node:assert/strict';
import test from 'node:test';
import { Effect, Exit } from 'effect';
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
