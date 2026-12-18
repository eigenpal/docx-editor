import { expect, test } from 'bun:test';
import { finishRecovery } from '../../examples/collaboration-hocuspocus/server/recover-rooms.ts';

test('a late drain can recover once, but a smaller connection count cannot confirm it', async () => {
  const calls: string[] = [];
  const rooms = {
    allReconnected: () => true,
    prepareRecovery(asked: number) {
      calls.push('prepare ' + asked);
      return () => calls.push('commit');
    },
  };
  const server = {
    async destroy() {
      calls.push('stop');
    },
  };
  const replyAfterTimeout = (remaining: number) => ({
    async drain(options?: { timeoutMs?: number }) {
      calls.push('drain ' + options?.timeoutMs);
      return calls.length === 1
        ? { asked: 1, answered: 0 }
        : { asked: remaining, answered: remaining };
    },
  });
  await finishRecovery(rooms, replyAfterTimeout(1), server, 0);
  expect(calls).toEqual(['drain 10000', 'drain 10000', 'prepare 1', 'stop', 'commit']);
  calls.length = 0;
  await expect(finishRecovery(rooms, replyAfterTimeout(0), server, 0)).rejects.toThrow(
    'Incomplete recovery drain'
  );
  expect(calls).toEqual(['drain 10000', 'drain 10000', 'stop']);
  calls.length = 0;
  await expect(
    finishRecovery(
      rooms,
      replyAfterTimeout(1),
      {
        async destroy() {
          throw new Error('Final save failed');
        },
      },
      0
    )
  ).rejects.toThrow('Final save failed');
  expect(calls).not.toContain('commit');
});
