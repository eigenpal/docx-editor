import { expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { confirmEdits } from '../../benchmarks/collaboration-server/upgrade/hands-off/client-sync.mjs';

function participant() {
  const provider = Object.assign(new EventEmitter(), { isSynced: true, hasUnsyncedChanges: false });
  const status = new EventEmitter();
  const session = {
    ready: true,
    statusSnapshot: () => ({ status: session.ready ? 'ready' : 'disconnected' }),
    subscribeStatus(listener: () => void) {
      status.on('change', listener);
      return () => status.off('change', listener);
    },
  };
  return { provider, session, status };
}

function checkCleanup(room: ReturnType<typeof participant>) {
  expect(room.provider.listenerCount('synced')).toBe(0);
  expect(room.provider.listenerCount('unsyncedChanges')).toBe(0);
  expect(room.status.listenerCount('change')).toBe(0);
}

test('a participant can finish when confirmation preceded shutdown', async () => {
  const room = participant();
  expect(await confirmEdits(room, 0)).toBe(true);
  checkCleanup(room);
});

for (const last of ['status', 'sync', 'acknowledgement']) {
  test('rollback waits for the last ' + last + ' after a disconnect', async () => {
    const room = participant();
    room.session.ready = false;
    room.provider.isSynced = false;
    room.provider.hasUnsyncedChanges = true;
    const pending = confirmEdits(room, 1000);
    const update = (event: string) => {
      if (event === 'status') {
        room.session.ready = true;
        room.status.emit('change');
      } else if (event === 'sync') {
        room.provider.isSynced = true;
        room.provider.emit('synced');
      } else {
        room.provider.hasUnsyncedChanges = false;
        room.provider.emit('unsyncedChanges');
      }
    };
    for (const event of ['status', 'sync', 'acknowledgement']) {
      if (event !== last) update(event);
    }
    expect(room.provider.listenerCount('synced')).toBe(1);
    update(last);
    expect(await pending).toBe(true);
    checkCleanup(room);
  });
}

test('a ready participant with unconfirmed edits times out and fails the check', async () => {
  const room = participant();
  room.provider.hasUnsyncedChanges = true;
  const pending = confirmEdits(room, 0);
  // An event about an earlier edit can arrive while later edits still wait.
  room.provider.emit('unsyncedChanges', { number: 0 });
  room.provider.emit('synced', { state: true });
  expect(await pending).toBe(false);
  checkCleanup(room);
});

test('an absent pending count does not prove that the server confirmed every edit', async () => {
  const room = participant();
  Reflect.deleteProperty(room.provider, 'hasUnsyncedChanges');
  expect(await confirmEdits(room, 0)).toBe(false);
  checkCleanup(room);
});
