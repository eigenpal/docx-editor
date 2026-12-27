/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// "Upgrade rooms to format 1.7.7.2": a room holds its seed as one compressed baseline. A server
// upgrades a room of an earlier format from its export the first time it loads it, keeps the
// earlier state as a backup, and participants then edit the same document in a small room.
import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as Y from 'yjs';
import {
  collaborationServerExtension,
  type CollaborationServerEvent,
  type StoredCollaborationRoom,
} from '../collaboration-server.ts';
import { PACKAGE_META_KEY } from '../document/schema.ts';
import { DOCUMENT_COLLABORATION_VERSIONS } from '../document-compatibility.ts';
import { COLLABORATION_FORMAT_VERSION } from '../document-format.ts';
import { readCollaborationDocument } from '../document-read.ts';
import { readCollaborationRoomGeneration } from '../room-generation.ts';
import { collaborationMigrationNeed } from '../room-migration.ts';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';
import { loadPackage, packageFingerprint } from './document-support.ts';
import { VERSIONS_1662, roomWithoutBaseline } from './room-records-support.ts';

const DOCUMENT_ID = 'compact-upgrade-1234567890';
const SAMPLE = new Uint8Array(
  readFileSync(resolve(import.meta.dir, '../../../../../examples/vite/public/sample.docx'))
);
const LINES = zipDocument(
  Array.from(
    { length: 200 },
    (_, index) => `<w:p><w:r><w:t>Line ${index} of the agreement</w:t></w:r></w:p>`
  ).join('') + '<w:sectPr/>'
);
const VERSIONS_1551 = {
  ...DOCUMENT_COLLABORATION_VERSIONS,
  sharedSchemaVersion: 5,
  repairVersion: 5,
  canonicalModelVersion: 1,
};

const harness = createPeerHarness(DOCUMENT_ID);
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  harness.cleanup();
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const digestOf = async (bytes: Uint8Array) =>
  Buffer.from(await crypto.subtle.digest('SHA-256', bytes.slice())).toString('hex');
const contentOf = (docx: Uint8Array) => packageFingerprint(loadPackage(docx));

/** A room as a server of an earlier format stored it, with the export of its state. */
async function storedEarlier(versions: Readonly<Record<string, number>>, source = LINES) {
  const room = await roomWithoutBaseline(source, DOCUMENT_ID);
  const docx = readCollaborationDocument(room);
  const meta = room.getMap(PACKAGE_META_KEY);
  for (const [field, value] of Object.entries(versions)) meta.set(field, value);
  const state = Y.encodeStateAsUpdate(room);
  room.destroy();
  return { state, export: { docx, stateDigest: await digestOf(state) } };
}

/** A server over one stored room, and what it wrote. */
function serverOver(stored: StoredCollaborationRoom) {
  const events: CollaborationServerEvent[] = [];
  const writes: StoredCollaborationRoom[] = [];
  const backups: Uint8Array[] = [];
  let current = stored;
  const server = collaborationServerExtension({
    backfillExports: false,
    onEvent: (event) => events.push(event),
    storage: {
      load: () => current,
      backUp: (_, previous) => void backups.push(previous.slice()),
      save: (_, replacement) => {
        writes.push(replacement);
        current = { state: replacement.state, export: replacement.export ?? null };
      },
    },
  });
  cleanups.push(() => server.onDestroy());
  return {
    events,
    writes,
    backups,
    async load(): Promise<Y.Doc> {
      const document = new Y.Doc();
      cleanups.push(() => document.destroy());
      await server.onLoadDocument({ documentName: DOCUMENT_ID, document, context: {} });
      return document;
    },
    unload: () => server.afterUnloadDocument({ documentName: DOCUMENT_ID }),
  };
}

describe('upgrade rooms to format 1.7.7.2', () => {
  test.each([
    ['1.6.6.2', VERSIONS_1662, SAMPLE],
    ['1.5.5.1', VERSIONS_1551, LINES],
  ] as const)('a server upgrades a %s room once, on first load', async (from, versions, source) => {
    expect(COLLABORATION_FORMAT_VERSION).toBe('docx-collaboration:1.7.7.2');
    const stored = await storedEarlier(versions, source);
    expect(collaborationMigrationNeed(stored.state)).toBe('earlier-format');
    const server = serverOver(stored);
    const document = await server.load();

    // The document, its ID and its media are the ones people left.
    expect(contentOf(readCollaborationDocument(document))).toBe(contentOf(stored.export.docx));
    const meta = document.getMap(PACKAGE_META_KEY);
    expect(meta.get('documentId')).toBe(DOCUMENT_ID);
    expect(readCollaborationRoomGeneration(document)).not.toBe('');
    // The earlier state is kept before its replacement is stored.
    expect(server.backups).toEqual([stored.state]);
    expect(server.writes).toHaveLength(1);
    expect(server.events).toContainEqual(
      expect.objectContaining({
        type: 'room-upgraded',
        from: `docx-collaboration:${from}`,
        to: COLLABORATION_FORMAT_VERSION,
      })
    );
    const [{ state }] = server.writes as [StoredCollaborationRoom];
    expect(collaborationMigrationNeed(state)).toBe('current');
    expect(state.byteLength * 10).toBeLessThan(stored.state.byteLength);

    // The next load finds a current room.
    await server.unload();
    await server.load();
    expect(server.backups).toHaveLength(1);
    expect(server.writes).toHaveLength(1);
  });

  test('participants edit, undo and save an upgraded room', async () => {
    const stored = await storedEarlier(VERSIONS_1662);
    const server = serverOver(stored);
    const document = await server.load();
    const alice = await harness.join({ ydoc: document } as Peer, 'alice');
    const bob = await harness.join(alice, 'bob');
    const before = contentOf(readCollaborationDocument(bob.ydoc));
    harness.apply(alice, [
      {
        op: 'insertText',
        paragraphId: harness.paragraphIdAt(alice, 1),
        offset: 0,
        text: 'After the upgrade ',
      },
    ]);
    harness.expectConverged(alice, bob);
    const edited = contentOf(readCollaborationDocument(bob.ydoc));
    expect(edited).not.toBe(before);
    expect(alice.room.session.undo()).toBe(true);
    alice.port.flushPendingJournals();
    harness.expectConverged(alice, bob);
    expect(contentOf(readCollaborationDocument(bob.ydoc))).toBe(before);
    expect(alice.room.session.redo()).toBe(true);
    alice.port.flushPendingJournals();
    expect(contentOf(readCollaborationDocument(bob.ydoc))).toBe(edited);
  });

  test('a room whose export is not of its state stays as it is', async () => {
    const stored = await storedEarlier(VERSIONS_1662);
    const server = serverOver({
      state: stored.state,
      export: { ...stored.export, stateDigest: await digestOf(new Uint8Array([1])) },
    });
    await expect(server.load()).rejects.toThrow();
    expect(server.events).toContainEqual(expect.objectContaining({ type: 'room-upgrade-refused' }));
    expect(server.backups).toEqual([]);
    expect(server.writes).toEqual([]);
  });
});
