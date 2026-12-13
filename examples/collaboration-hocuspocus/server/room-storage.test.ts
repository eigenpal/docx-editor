import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { stateDigest } from './room-files.ts';
import { createRoomStorage } from './room-storage.ts';

const ROOM = 'room-1234567890abcdefghij';
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function directory(): string {
  const created = mkdtempSync(path.join(tmpdir(), 'room-storage-'));
  directories.push(created);
  return created;
}

const reasonOf = async (run: () => unknown): Promise<string | undefined> => {
  try {
    await run();
  } catch (error) {
    return (error as { reason?: string }).reason;
  }
  return undefined;
};

describe('room storage', () => {
  test('a room that was never stored loads as no room', async () => {
    expect(await createRoomStorage(directory()).load(ROOM)).toBeNull();
  });

  test('a stored room loads with its export and the digest of the exported state', async () => {
    const dir = directory();
    const storage = createRoomStorage(dir);
    const room = {
      state: new Uint8Array([1, 2, 3]),
      export: { docx: new Uint8Array([80, 75]), stateDigest: 'abc123' },
    };
    await storage.save(ROOM, room);
    expect(await storage.load(ROOM)).toEqual(room);
    expect(readdirSync(dir).sort()).toEqual([
      `${ROOM}.room`,
      `${ROOM}.ydoc`,
      `${ROOM}.ydoc.docx`,
      `${ROOM}.ydoc.docx.sha256`,
    ]);
  });

  test('a store without an export keeps the stored export and its digest', async () => {
    const storage = createRoomStorage(directory());
    const exported = { docx: new Uint8Array([80, 75]), stateDigest: 'abc123' };
    await storage.save(ROOM, { state: new Uint8Array([1]), export: exported });
    await storage.save(ROOM, { state: new Uint8Array([2]), export: null });
    // The digest still names the first state, so the export reads as stale.
    expect(await storage.load(ROOM)).toEqual({ state: new Uint8Array([2]), export: exported });
  });

  test('a second creation, stale replacement, or unsupported hold leaves stored state intact', async () => {
    const storage = createRoomStorage(directory());
    const initial = { state: new Uint8Array([1]), export: null };
    const next = { state: new Uint8Array([2]), export: null };
    const replaces = stateDigest(initial.state);
    await storage.save(ROOM, initial, { replaces: null });
    expect(await storage.save(ROOM, next, { replaces: null })).toBe(false);
    expect(await storage.save(ROOM, next, { replaces, serverId: 'old' })).toBe(false);
    expect(await storage.load(ROOM)).toEqual(initial);
    await storage.save(ROOM, next, { replaces });
    expect(await storage.save(ROOM, initial, { replaces })).toBe(false);
    expect(await storage.load(ROOM)).toEqual(next);
  });

  test('a failed export after the state write still permits saving the next edit', async () => {
    const dir = directory();
    const storage = createRoomStorage(dir);
    const file = path.join(dir, ROOM + '.ydoc.docx');
    const snapshot = (byte: number) => {
      const state = new Uint8Array([byte]);
      return { state, export: { docx: state, stateDigest: stateDigest(state) } };
    };
    // A directory at the export path makes the rename fail after the state reaches disk.
    mkdirSync(file);
    await expect(storage.save(ROOM, snapshot(1), { replaces: null })).rejects.toThrow();
    rmSync(file, { recursive: true });
    expect(await storage.save(ROOM, snapshot(2), { replaces: null })).not.toBe(false);
    expect(await storage.load(ROOM)).toEqual(snapshot(2));
    expect(await storage.save(ROOM, snapshot(3), { replaces: null })).toBe(false);
  });

  test('a failed export cannot authorize a retry over someone else’s state', async () => {
    const dir = directory();
    const storage = createRoomStorage(dir);
    const file = path.join(dir, ROOM + '.ydoc.docx');
    const room = { state: new Uint8Array([5]), export: null };
    await storage.save(ROOM, room);
    const condition = { replaces: stateDigest(room.state) };
    mkdirSync(file);
    const next = new Uint8Array([6]);
    await expect(
      storage.save(
        ROOM,
        { state: next, export: { docx: next, stateDigest: stateDigest(next) } },
        condition
      )
    ).rejects.toThrow();
    rmSync(file, { recursive: true });
    const outside = { state: new Uint8Array([7]), export: null };
    await createRoomStorage(dir).save(ROOM, outside);
    expect(await storage.save(ROOM, room, condition)).toBe(false);
    expect(await storage.load(ROOM)).toEqual(outside);
  });

  test('an export without its digest is no export', async () => {
    const dir = directory();
    const storage = createRoomStorage(dir);
    await storage.save(ROOM, {
      state: new Uint8Array([1]),
      export: { docx: new Uint8Array([80, 75]), stateDigest: 'abc123' },
    });
    unlinkSync(path.join(dir, `${ROOM}.ydoc.docx.sha256`));
    expect((await storage.load(ROOM))!.export).toBeNull();
  });

  test('a known room whose state is missing is refused, never created again', async () => {
    const dir = directory();
    const storage = createRoomStorage(dir);
    await storage.save(ROOM, { state: new Uint8Array([1]), export: null });
    unlinkSync(path.join(dir, `${ROOM}.ydoc`));
    expect(await reasonOf(() => storage.load(ROOM))).toBe('saved-room-unavailable');
  });

  test('a backup keeps the earlier state beside the room', async () => {
    const dir = directory();
    const storage = createRoomStorage(dir);
    await storage.backUp!(ROOM, new Uint8Array([9]));
    expect(readdirSync(dir)).toEqual([`${ROOM}.ydoc.previous`]);
  });

  test('a name that is not a room ID reaches no file', async () => {
    const dir = directory();
    const storage = createRoomStorage(dir);
    writeFileSync(path.join(dir, 'secret.ydoc'), new Uint8Array([7]));
    for (const name of ['../secret', 'secret', `../${ROOM}`, `${ROOM}/x`]) {
      expect(await storage.load(name)).toBeNull();
      await expect(
        storage.save(name, { state: new Uint8Array([1]), export: null })
      ).rejects.toThrow('not a room ID');
      await expect(storage.backUp!(name, new Uint8Array([1]))).rejects.toThrow('not a room ID');
    }
    expect(readdirSync(dir)).toEqual(['secret.ydoc']);
  });
});
