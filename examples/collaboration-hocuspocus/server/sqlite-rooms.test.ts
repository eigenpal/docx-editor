import { expect, test } from 'bun:test';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openSqliteRooms } from './sqlite-rooms.ts';
import { finishRecovery, recoverBeforeListen } from './recover-rooms.ts';

const state = Uint8Array.of(1, 2, 3);
const hash = createHash('sha256').update(state).digest('hex');
const room = { state, export: { docx: Uint8Array.of(4), stateDigest: hash } };
const hold = (serverId: string, format = 'bridge') => ({
  serverId,
  format,
  until: Date.now() + 30000,
});

async function fixture(run: (file: string) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'sqlite-rooms-'));
  try {
    await run(join(dir, 'rooms.db'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('separate connections fence empty rooms, stale saves, renewals and releases', () =>
  fixture(async (file) => {
    const a = openSqliteRooms(file, 'a', 'bridge');
    const b = openSqliteRooms(file, 'b', 'bridge');
    const sql = new DatabaseSync(file);
    try {
      const first = a.storage,
        second = b.storage;
      expect(await first.hold!('r', hold('a'), null)).toBe(true);
      expect(await second.hold!('r', hold('b'), null)).toBe(false);
      expect(await second.load('r')).toBeNull();
      expect(await first.hold!('r', hold('a'), 'a')).toBe(true);
      expect(await first.save('r', room, { serverId: 'a', replaces: null })).toBe(true);
      expect(await second.save('r', room, { serverId: 'b', replaces: hash })).toBe(false);
      expect(await first.save('r', room, { serverId: 'a', replaces: null })).toBe(false);
      expect(() =>
        first.save('r', { state, export: { ...room.export, stateDigest: 'wrong' } })
      ).toThrow();
      sql.exec('UPDATE rooms SET expiry=0');
      expect(await first.hold!('r', hold('a'), 'a')).toBe(false);
      expect(
        await first.save('r', { state: Uint8Array.of(8), export: null }, { replaces: hash })
      ).toBe(false);
      expect(await first.save('r', room, { replaces: hash })).toBe(true);
      expect(await second.hold!('r', hold('b'), null)).toBe(true);
      expect(await first.hold!('r', null, 'a')).toBe(false);
      expect(await first.save('r', room, { serverId: 'a', replaces: hash })).toBe(false);
      expect(() => first.backUp!('r', state)).toThrow();
      await second.backUp!('r', state);
      expect(sql.prepare('SELECT previous FROM rooms').get()?.previous).toEqual(state);
      expect(
        await second.save(
          'r',
          { state: Uint8Array.of(5), export: null },
          { serverId: 'b', replaces: hash }
        )
      ).toBe(true);
      expect(await second.hold!('r', null, 'b')).toBe(true);
    } finally {
      a.close();
      b.close();
      sql.close();
    }
    const reopened = openSqliteRooms(file, 'c', 'later');
    try {
      expect(reopened.storage.list!()).toEqual(['r']);
      expect(await reopened.storage.load('r')).toEqual({
        state: Uint8Array.of(5),
        export: room.export,
        holder: null,
      });
    } finally {
      reopened.close();
    }
  }));

test('a missing peer, failed drain or missing durable state blocks a format change', () =>
  fixture(async (file) => {
    const a = openSqliteRooms(file, 'a', 'bridge');
    const b = openSqliteRooms(file, 'b', 'later');
    const c = openSqliteRooms(file, 'c', 'bridge', true);
    const socket = {
      documentName: 'r',
      socketId: 'old',
      requestParameters: new URLSearchParams({ collaborationReplica: randomUUID() }),
      connection: { sendStateless() {} },
    };
    try {
      await a.storage.hold!('r', hold('a'), null);
      await a.presence.connected(socket);
      await expect(c.presence.onAuthenticate(socket)).rejects.toThrow('room-upgrade-pending');
      await a.storage.hold!('r', null, 'a');
      expect(b.pendingFormats()).toEqual(['bridge']);
      await expect(recoverBeforeListen(b, 'relative.ts')).rejects.toThrow('installation');
      expect(await b.storage.hold!('r', hold('b', 'later'), null)).toBe(false);
      await c.storage.hold!('r', hold('c'), null);
      let attempts = 0;
      const drain = {
        async drain() {
          attempts += 1;
          return { asked: 1, answered: 0 };
        },
      };
      let stops = 0;
      const server = {
        async destroy() {
          stops += 1;
        },
      };
      await finishRecovery(
        c,
        {
          async drain() {
            return { asked: 0, answered: 0 };
          },
        },
        { async destroy() {} },
        0
      );
      expect(b.pendingRooms()).toBe(1);
      await expect(b.recoveryGuard.onAuthenticate({ documentName: 'r' })).rejects.toThrow(
        'room-upgrade-pending'
      );
      await b.recoveryGuard.onAuthenticate({ documentName: 'unrelated' });
      await expect(
        c.presence.onAuthenticate({
          ...socket,
          requestParameters: new URLSearchParams({ collaborationReplica: randomUUID() }),
        })
      ).rejects.toThrow('room-upgrade-pending');
      await c.presence.onAuthenticate(socket);
      await c.presence.connected({ ...socket, socketId: 'new' });
      await a.presence.onDisconnect({ ...socket, clientsCount: 0 });
      expect(c.allReconnected()).toBe(false);
      await c.presence.onStateless({
        documentName: 'r',
        connection: { socketId: 'new' },
        payload: 'docx-replica-synced',
      });
      expect(c.allReconnected()).toBe(true);
      await expect(finishRecovery(c, drain, server, 0)).rejects.toThrow(
        'Incomplete recovery drain'
      );
      expect(attempts).toBe(2);
      expect(stops).toBe(1);
      expect(b.pendingRooms()).toBe(1);
      await expect(
        finishRecovery(
          c,
          {
            async drain() {
              attempts += 1;
              return { asked: 1, answered: 1, unsupported: 1 };
            },
          },
          server,
          0
        )
      ).rejects.toThrow('Incomplete recovery drain');
      expect(attempts).toBe(3);
      expect(stops).toBe(2);
      c.prepareRecovery(1)();
      expect(b.pendingRooms()).toBe(1);
      await c.storage.hold!('r', null, 'c');
      expect(await b.storage.hold!('r', hold('b', 'later'), null)).toBe(false);
    } finally {
      a.close();
      b.close();
      c.close();
    }
  }));
