import { expect, test } from 'bun:test';
import { finishRecovery } from '../../examples/collaboration-hocuspocus/server/recover-rooms.ts';

const complete = { asked: 1, answered: 1 };
const late = { asked: 1, answered: 0 };
type Reply = { asked: number; answered: number; unsupported?: number };

function recovery(replies: Reply[], stopError?: Error) {
  const calls: string[] = [];
  const rooms = {
    allReconnected: () => true,
    prepareRecovery(asked: number) {
      calls.push('prepare ' + asked);
      return () => calls.push('commit');
    },
  };
  const extension = {
    async drain(options?: { timeoutMs?: number }) {
      calls.push('drain ' + options?.timeoutMs);
      const result = replies.shift();
      if (!result) throw new Error('Unexpected drain');
      return result;
    },
  };
  const server = {
    async destroy() {
      calls.push('stop');
      if (stopError) throw stopError;
    },
  };
  return { calls, finish: () => finishRecovery(rooms, extension, server, 0) };
}

test('one complete drain commits after shutdown without a retry', async () => {
  const run = recovery([complete]);
  await run.finish();
  expect(run.calls).toEqual(['drain 10000', 'prepare 1', 'stop', 'commit']);
});

test('one retry lets a delayed participant confirm its edits', async () => {
  const run = recovery([late, complete]);
  await run.finish();
  expect(run.calls).toEqual(['drain 10000', 'drain 10000', 'prepare 1', 'stop', 'commit']);
});

test('a different connection count or an unsupported client on retry prevents recovery', async () => {
  for (const second of [
    { asked: 0, answered: 0 },
    { asked: 2, answered: 2 },
    { ...complete, unsupported: 1 },
  ]) {
    const run = recovery([late, second]);
    await expect(run.finish()).rejects.toThrow('Incomplete recovery drain');
    expect(run.calls).toEqual(['drain 10000', 'drain 10000', 'stop']);
  }
});

test('a failed shutdown keeps the recovery pending', async () => {
  const run = recovery([complete], new Error('Final save failed'));
  await expect(run.finish()).rejects.toThrow('Final save failed');
  expect(run.calls).toEqual(['drain 10000', 'prepare 1', 'stop']);
});

test('a failed shutdown preserves the original drain error', async () => {
  const stopError = new Error('Final save failed');
  const run = recovery([late, late], stopError);
  const failure = await run.finish().catch((error) => error);
  expect(failure).toBeInstanceOf(AggregateError);
  expect(failure.errors[0].message).toBe('Incomplete recovery drain');
  expect(failure.errors[1]).toBe(stopError);
  expect(run.calls).toEqual(['drain 10000', 'drain 10000', 'stop']);
});
