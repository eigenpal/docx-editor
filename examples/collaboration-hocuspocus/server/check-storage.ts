// Run only against disposable storage. The factory opens independent connections
// to one isolated test database and removes it when the check ends.
import { strict as assert } from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { openSqliteRooms } from './sqlite-rooms.ts';
import type { CollaborationRoomStorage } from '@docx-editor.dev/pro/collaboration';

type Handle = { storage: CollaborationRoomStorage; close(): void | Promise<void> };
type Factory = (directory: string, id: string, format: string) => Handle | Promise<Handle>;
const open: Factory = process.argv[2]
  ? (await import(pathToFileURL(resolve(process.argv[2])).href)).openTestRooms
  : (directory, id, format) => openSqliteRooms(join(directory, 'test.db'), id, format);
const directory = mkdtempSync(join(tmpdir(), 'check-storage-'));
const format = 'docx-collaboration:1.5.5.1';
const ids = [randomUUID(), randomUUID()];
const handles: Handle[] = [];
const hash = (state: Uint8Array) => createHash('sha256').update(state).digest('hex');
const snapshot = (byte: number) => {
  const state = Uint8Array.of(byte);
  return { state, export: { docx: Uint8Array.of(99, byte), stateDigest: hash(state) } };
};
const name = randomUUID();
try {
  for (const id of ids) handles.push(await open(directory, id, format));
  const owners = handles.map(({ storage }, i) => ({
    storage,
    serverId: ids[i]!,
    format,
    until: Date.now() + 30000,
  }));
  const acquire = ({ storage, ...holder }: (typeof owners)[number]) =>
    storage.hold!(name, holder, null);
  const results = await Promise.all(owners.map(acquire));
  assert.equal(
    results.filter((result) => result === false).length,
    1,
    'Expected one winner for an empty room'
  );
  const winner = owners[results[0] === false ? 1 : 0]!;
  const loser = owners[results[0] === false ? 0 : 1]!;
  const { storage, serverId } = winner;
  const initial = snapshot(1);
  assert.notEqual(await storage.save(name, initial, { serverId, replaces: null }), false);
  assert.equal((await loser.storage.load(name))?.holder?.serverId, serverId);
  assert.equal(await loser.storage.hold!(name, null, loser.serverId), false);
  const candidates = [snapshot(2), snapshot(3)];
  const saves = await Promise.all(
    candidates.map((room) =>
      storage.save(name, room, { serverId, replaces: initial.export.stateDigest })
    )
  );
  assert.equal(saves.filter((saved) => saved === false).length, 1, 'Expected one conditional save');
  const current = candidates[saves[0] === false ? 1 : 0]!;
  assert.notEqual(await storage.hold!(name, null, serverId), false);
  assert.notEqual(await acquire(loser), false);
  assert.equal(
    await storage.save(name, initial, { serverId, replaces: current.export.stateDigest }),
    false
  );
  const listed = [];
  for await (const room of loser.storage.list!()) listed.push(room);
  assert.ok(listed.includes(name));
  assert.notEqual(await loser.storage.hold!(name, null, loser.serverId), false);
  while (handles.length) await handles.pop()!.close();
  const reopened = await open(directory, randomUUID(), format);
  handles.push(reopened);
  const saved = await reopened.storage.load(name);
  assert.ok(saved?.export);
  assert.equal(hash(saved.state), current.export.stateDigest);
  assert.equal(saved.export.stateDigest, current.export.stateDigest);
  assert.equal(hash(saved.export.docx), hash(current.export.docx));
  console.log(
    'Storage passed ownership, conditional save, stale writer, listing, and reopen checks.'
  );
} finally {
  try {
    await Promise.all(handles.map((handle) => handle.close()));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
