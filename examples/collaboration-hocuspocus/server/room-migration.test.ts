import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as Y from 'yjs';
import {
  DOCUMENT_COLLABORATION_VERSIONS,
  collaborationMigrationNeed,
  migrateCollaborationRoom,
} from '@docx-editor.dev/pro/collaboration';
import { zipDocument } from '../../../packages/pro/src/collaboration/__tests__/document-peer-support.ts';
import {
  collectKind,
  loadPackage,
  nodeText,
} from '../../../packages/pro/src/collaboration/__tests__/document-support.ts';
import { stateDigest } from './room-files.ts';
import {
  allRoomsServable,
  exportDigestFileOf,
  exportFileOf,
  migrateStoredRooms,
} from './room-migration.ts';

// An export of a room that concurrent property edits left with two `w:pPr` in one paragraph.
const EXPORT = zipDocument(
  '<w:p><w:r><w:t>Before</w:t></w:r></w:p>' +
    '<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:pPr><w:jc w:val="right"/></w:pPr>' +
    '<w:r><w:t>Doubled</w:t></w:r></w:p>' +
    '<w:p><w:r><w:t>After</w:t></w:r></w:p><w:sectPr/>'
);

const ROOMS = {
  earlier: 'earlier-room-1234567890abcdefg',
  current: 'current-room-1234567890abcdefg',
  noExport: 'no-export-room-1234567890abcd',
  later: 'later-room-1234567890abcdefghi',
};

/** Room state whose shared schema version is this build's plus `shift`. */
function roomOfSchema(shift: number): Uint8Array {
  const room = new Y.Doc();
  try {
    const meta = room.getMap('docx-package-meta-v1');
    meta.set('initialized', true);
    meta.set('documentId', 'stored-room-1234567890abcdefg');
    for (const [field, value] of Object.entries(DOCUMENT_COLLABORATION_VERSIONS)) {
      meta.set(field, value);
    }
    meta.set('sharedSchemaVersion', DOCUMENT_COLLABORATION_VERSIONS.sharedSchemaVersion + shift);
    return Y.encodeStateAsUpdate(room);
  } finally {
    room.destroy();
  }
}

let directory = '';
afterEach(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
});

async function storedRooms(): Promise<Record<string, Uint8Array>> {
  directory = await mkdtemp(path.join(tmpdir(), 'room-migration-'));
  const current = await migrateCollaborationRoom({ state: roomOfSchema(-1), exported: EXPORT });
  if (!current.ok) throw new Error('could not seed the current room');
  const states = {
    [ROOMS.earlier]: roomOfSchema(-1),
    [ROOMS.current]: current.state,
    [ROOMS.noExport]: roomOfSchema(-1),
    [ROOMS.later]: roomOfSchema(1),
  };
  for (const [room, state] of Object.entries(states)) {
    await writeFile(path.join(directory, `${room}.ydoc`), state);
  }
  await writeFile(exportFileOf(directory, ROOMS.earlier), EXPORT);
  await writeFile(
    exportDigestFileOf(directory, ROOMS.earlier),
    stateDigest(states[ROOMS.earlier]!)
  );
  return states;
}

const bytesOf = async (file: string): Promise<Uint8Array> =>
  new Uint8Array(await readFile(path.join(directory, file)));
const stateOf = (room: string): Promise<Uint8Array> => bytesOf(`${room}.ydoc`);

// A dependency can arrive after an insertion or a deletion. The other room
// records already form a readable document, so opening the DOCX cannot tell.
function missingUpdate(state: Uint8Array, kind: 'insertion' | 'deletion') {
  const replica = new Y.Doc();
  const writer = new Y.Doc();
  try {
    Y.applyUpdate(replica, state);
    const text = writer.getText('delayed');
    text.insert(0, 'X');
    const first = Y.encodeStateAsUpdate(writer);
    const before = Y.encodeStateVector(writer);
    if (kind === 'insertion') text.insert(1, 'Y');
    else text.delete(0, 1);
    Y.applyUpdate(replica, Y.encodeStateAsUpdate(writer, before));
    expect(replica.store.pendingStructs !== null).toBe(kind === 'insertion');
    expect(replica.store.pendingDs !== null).toBe(kind === 'deletion');
    const waiting = Y.encodeStateAsUpdate(replica);
    Y.applyUpdate(replica, first);
    expect(replica.getText('delayed').toString()).toBe(kind === 'insertion' ? 'XY' : '');
    return { waiting, recovered: Y.encodeStateAsUpdate(replica) };
  } finally {
    writer.destroy();
    replica.destroy();
  }
}

function runExport(...options: string[]) {
  const result = Bun.spawnSync([
    process.execPath,
    path.join(import.meta.dir, 'export-rooms.ts'),
    '--data-dir',
    directory,
    ...options,
  ]);
  return { status: result.exitCode, error: result.stderr.toString() };
}

for (const kind of ['insertion', 'deletion'] as const) {
  test(`an export keeps the last copy while an update waits (${kind})`, async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'room-export-'));
    const complete = await migrateCollaborationRoom({ state: roomOfSchema(-1), exported: EXPORT });
    if (!complete.ok) throw new Error('could not seed the current room');
    const room = ROOMS.current;
    const { waiting, recovered } = missingUpdate(complete.state, kind);
    const file = path.join(directory, room + '.ydoc');
    const docx = exportFileOf(directory, room);
    const digest = exportDigestFileOf(directory, room);
    // ECMA-376 Part 1 w:p (CT_P, §17.3.1.22) and w:sectPr (CT_SectPr, §17.6.17).
    const previous = zipDocument('<w:p/><w:sectPr/>').slice();
    await writeFile(file, waiting);
    await writeFile(docx, previous);
    await writeFile(digest, 'previous');
    for (const options of [[], ['--check']]) {
      const { status, error } = runExport(...options);
      expect(status).toBe(1);
      expect(error).toContain(room + ':');
      expect(error).toContain('missing updates');
      expect(error).toContain('isolated copy');
      expect(error).toContain('last complete export');
      expect(await stateOf(room)).toEqual(waiting);
      expect(new Uint8Array(await readFile(docx))).toEqual(previous);
      expect(await readFile(digest, 'utf8')).toBe('previous');
    }
    await writeFile(file, recovered);
    expect(runExport('--check')).toEqual({ status: 0, error: '' });
    expect(await readFile(digest, 'utf8')).toBe('previous');
    expect(new Uint8Array(await readFile(docx))).toEqual(previous);
    expect(runExport()).toEqual({ status: 0, error: '' });
    expect(await readFile(digest, 'utf8')).toBe(stateDigest(recovered));
    const reopened = loadPackage(new Uint8Array(await readFile(docx)));
    expect(collectKind(reopened, 'paragraph').map(nodeText)).toEqual([
      'Before',
      'Doubled',
      'After',
    ]);
    expect(await stateOf(room)).toEqual(recovered);
  });
}

describe('migrating the rooms the server stores', () => {
  test('a dry run reports every room and writes nothing', async () => {
    const states = await storedRooms();
    const before = (await readdir(directory)).sort();
    const results = await migrateStoredRooms(directory, { dryRun: true });
    expect(results.map((result) => [result.room, result.outcome])).toEqual([
      [ROOMS.current, 'current'],
      [ROOMS.earlier, 'would-migrate'],
      [ROOMS.later, 'later-format'],
      [ROOMS.noExport, 'no-export'],
    ]);
    expect((await readdir(directory)).sort()).toEqual(before);
    expect(await stateOf(ROOMS.earlier)).toEqual(states[ROOMS.earlier]!);
    expect(allRoomsServable(results)).toBe(false);
  });

  test('a run replaces only the checked room, keeps its earlier state, and resumes', async () => {
    const states = await storedRooms();
    const results = await migrateStoredRooms(directory);
    const earlier = results.find((result) => result.room === ROOMS.earlier)!;
    expect(earlier.outcome).toBe('migrated');
    if ('report' in earlier) {
      expect(earlier.report).toMatchObject({
        ok: true,
        failed: [],
        // The earlier room's own ID: its clients open the migrated room with it.
        documentId: 'stored-room-1234567890abcdefg',
        paragraphs: 3,
        hidden: 0,
        differenceCount: 0,
      });
    }
    expect(collaborationMigrationNeed(await stateOf(ROOMS.earlier))).toBe('current');
    expect(await bytesOf(`${ROOMS.earlier}.ydoc.previous`)).toEqual(states[ROOMS.earlier]!);
    // Rooms that were not migrated are untouched.
    for (const room of [ROOMS.current, ROOMS.noExport, ROOMS.later]) {
      expect(await stateOf(room)).toEqual(states[room]!);
    }
    // A second run finds the migrated room current and changes nothing.
    const migrated = await stateOf(ROOMS.earlier);
    const again = await migrateStoredRooms(directory);
    expect(again.find((result) => result.room === ROOMS.earlier)!.outcome).toBe('current');
    expect(await stateOf(ROOMS.earlier)).toEqual(migrated);
  });

  test('a current-format room with no document fails validation without writes', async () => {
    await storedRooms();
    const invalid = roomOfSchema(0);
    await writeFile(path.join(directory, `${ROOMS.current}.ydoc`), invalid);
    const files = (await readdir(directory)).sort();
    const results = await migrateStoredRooms(directory, { dryRun: true });
    expect(results.find((result) => result.room === ROOMS.current)!.outcome).toBe('error');
    expect(allRoomsServable(results)).toBe(false);
    expect(await stateOf(ROOMS.current)).toEqual(invalid);
    expect((await readdir(directory)).sort()).toEqual(files);
  });

  test('a room edited after its export is refused and left as it is', async () => {
    const states = await storedRooms();
    // People edited the room after the export: its state is no longer the one exported.
    const edited = roomOfSchema(-1);
    const changed = new Y.Doc();
    try {
      Y.applyUpdate(changed, edited);
      changed.getMap('docx-package-meta-v1').set('editedAfterExport', true);
      await writeFile(
        path.join(directory, `${ROOMS.earlier}.ydoc`),
        Y.encodeStateAsUpdate(changed)
      );
    } finally {
      changed.destroy();
    }
    const before = await stateOf(ROOMS.earlier);
    const results = await migrateStoredRooms(directory);
    expect(results.find((result) => result.room === ROOMS.earlier)!.outcome).toBe('stale-export');
    expect(await stateOf(ROOMS.earlier)).toEqual(before);
    expect(await stateOf(ROOMS.earlier)).not.toEqual(states[ROOMS.earlier]!);
    expect(allRoomsServable(results)).toBe(false);
  });
});
