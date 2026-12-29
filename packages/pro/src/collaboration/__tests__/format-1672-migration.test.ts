/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// "Upgrade rooms to format 1.6.7.2": repair version 7 shows text typed into an empty paragraph
// that a concurrent join removed (#2947). A format 1.6.6.2 replica shows that text nowhere, so
// this build refuses a format 1.6.6.2 room unchanged, and a room seeded again from its export
// opens in the current format with its paragraphs in order.
import { describe, expect, test } from 'bun:test';
import { unzipSync, zipSync } from 'fflate';
import * as Y from 'yjs';
import {
  collaborationServerExtension,
  type CollaborationServerEvent,
  type StoredCollaborationRoom,
} from '../collaboration-server.ts';
import { seedGeneration } from '../room-generation.ts';
import { DOCUMENT_COLLABORATION_VERSIONS } from '../document-compatibility.ts';
import { readCollaborationDocument } from '../document-read.ts';
import {
  COLLABORATION_FORMAT_VERSION,
  readCollaborationFormatVersion,
} from '../document-format.ts';
import { CollaborationSchemaError } from '../errors.ts';
import { collaborationMigrationNeed, migrateCollaborationRoom } from '../room-migration.ts';
import { INLINE_FIELD } from '../document/paragraph-text.ts';
import { PACKAGE_NODES_KEY, NODE_DELETED_FIELD, PACKAGE_META_KEY } from '../document/schema.ts';
import { nodeText, zipDocument } from './document-peer-support.ts';
import { collectKind, loadPackage } from './document-support.ts';

const PIECES = ['First', 'Second', '', 'Third'];
const BODY = PIECES.map((text) =>
  text ? `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>` : '<w:p/>'
).join('');

/** Format 1.6.6.2 stores records as this format does, and has repair version 6. */
const EARLIER_VERSIONS = { ...DOCUMENT_COLLABORATION_VERSIONS, repairVersion: 6 };

/** A room as format 1.6.6.2 saved it, with its export. */
async function formatRoom1662(): Promise<{ state: Uint8Array; exported: Uint8Array }> {
  const room = new Y.Doc();
  try {
    const state = await seedGeneration(zipDocument(BODY), 'join-room-1234567890abcdef');
    Y.applyUpdate(room, state);
    const exported = readCollaborationDocument(room);
    const meta = room.getMap(PACKAGE_META_KEY);
    for (const [field, value] of Object.entries(EARLIER_VERSIONS)) meta.set(field, value);
    return { state: Y.encodeStateAsUpdate(room), exported };
  } finally {
    room.destroy();
  }
}

const paragraphs = (docx: Uint8Array) => collectKind(loadPackage(docx), 'paragraph').map(nodeText);

describe('upgrade rooms to format 1.6.7.2', () => {
  test('the current format is 1.6.7.2', () => {
    expect(COLLABORATION_FORMAT_VERSION).toBe('docx-collaboration:1.6.7.2');
  });

  test('this build refuses a format 1.6.6.2 room before reading it, and leaves it unchanged', async () => {
    const { state } = await formatRoom1662();
    expect(collaborationMigrationNeed(state)).toBe('earlier-format');
    const room = new Y.Doc();
    Y.applyUpdate(room, state);
    const before = Buffer.from(Y.encodeStateAsUpdate(room)).toString('hex');
    expect(() => readCollaborationDocument(room)).toThrow(CollaborationSchemaError);
    // The refused read writes nothing to the room.
    expect(Buffer.from(Y.encodeStateAsUpdate(room)).toString('hex')).toBe(before);
  });

  test('a room seeded again from its export opens in the current format, in order', async () => {
    const earlier = await formatRoom1662();
    expect(paragraphs(earlier.exported)).toEqual(PIECES);
    const migrated = await migrateCollaborationRoom({
      state: earlier.state,
      exported: earlier.exported,
    });
    if (!migrated.ok) throw new Error(migrated.reason);
    expect(collaborationMigrationNeed(migrated.state)).toBe('current');
    const room = new Y.Doc();
    Y.applyUpdate(room, migrated.state);
    expect(readCollaborationFormatVersion(room)).toBe(COLLABORATION_FORMAT_VERSION);
    expect(paragraphs(readCollaborationDocument(room))).toEqual(PIECES);
  });
});

// CC-68. A state digest identifies the bytes used to make a file. It cannot
// prove that the export included each w:t (CT_Text, ECMA-376 Part 1 §17.3.3.31)
// in every w:r (CT_R, §17.3.2.25) and w:p (CT_P, §17.3.1.22) of w:body
// (CT_Body, §17.2.2). Never publish a replacement from an incomplete file.
test('upgrade the same document in a different ZIP archive', async () => {
  const { state, exported } = await formatRoom1662();
  const repacked = zipSync(unzipSync(exported), { level: 0 });
  expect(repacked).not.toEqual(exported);
  const migrated = await migrateCollaborationRoom({ state, exported: repacked });
  if (!migrated.ok) throw new Error(migrated.reason);
  const room = new Y.Doc();
  try {
    Y.applyUpdate(room, migrated.state);
    expect(paragraphs(readCollaborationDocument(room))).toEqual(PIECES);
  } finally {
    room.destroy();
  }
});

for (const word of ['', 'Secoond', 'Seocnd']) {
  test(`refuse an export that changes the second word to "${word}"`, async () => {
    const { state } = await formatRoom1662();
    const exported = zipDocument(BODY.replace('Second', word));
    const original = { state: state.slice(), exported: exported.slice() };
    await expect(migrateCollaborationRoom({ state, exported })).rejects.toMatchObject({
      code: 'invalid-baseline',
    });
    expect({ state, exported }).toEqual(original);
  });
}

for (const deletion of [true, false]) {
  test(`do not upgrade bytes waiting for a missing update, deletion=${deletion}`, async () => {
    const { state, exported } = await formatRoom1662();
    const writer = new Y.Doc();
    const receiver = new Y.Doc();
    try {
      Y.applyUpdate(receiver, state);
      const text = writer.getText('later');
      text.insert(0, 'A');
      const first = Y.encodeStateAsUpdate(writer);
      const vector = Y.encodeStateVector(writer);
      if (deletion) text.delete(0, 1);
      else text.insert(1, 'B');
      Y.applyUpdate(receiver, Y.encodeStateAsUpdate(writer, vector));
      expect(receiver.store.pendingDs !== null).toBe(deletion);
      expect(receiver.store.pendingStructs !== null).toBe(!deletion);
      const pending = Y.encodeStateAsUpdate(receiver);
      await expect(migrateCollaborationRoom({ state: pending, exported })).rejects.toMatchObject({
        code: 'remote-apply-failed',
      });
      Y.applyUpdate(receiver, first);
      expect(receiver.store.pendingDs).toBeNull();
      expect(receiver.store.pendingStructs).toBeNull();
      const recovered = Y.encodeStateAsUpdate(receiver);
      expect((await migrateCollaborationRoom({ state: recovered, exported })).ok).toBe(true);
    } finally {
      writer.destroy();
      receiver.destroy();
    }
  });
}

for (const complete of [false, true]) {
  test(`check the export before backup or replacement, complete=${complete}`, async () => {
    const documentName = 'join-room-1234567890abcdef';
    const { state, exported } = await formatRoom1662();
    const docx = complete ? exported : zipDocument(BODY.replace('Second', ''));
    const stateDigest = Array.from(
      new Uint8Array(await crypto.subtle.digest('SHA-256', state.slice())),
      (byte) => byte.toString(16).padStart(2, '0')
    ).join('');
    const original = { state: state.slice(), export: { docx: docx.slice(), stateDigest } };
    const stored = { state, export: { docx, stateDigest } };
    const events: CollaborationServerEvent[] = [];
    const writes: StoredCollaborationRoom[] = [];
    const backups: Uint8Array[] = [];
    const document = new Y.Doc();
    const server = collaborationServerExtension({
      backfillExports: false,
      onEvent: (event) => events.push(event),
      storage: {
        load: () => stored,
        backUp: (_, previous) => {
          backups.push(previous);
        },
        save: (_, replacement) => {
          writes.push(replacement);
        },
      },
    });
    try {
      const load = server.onLoadDocument({ documentName, document, context: {} });
      if (complete) {
        await load;
        expect(paragraphs(readCollaborationDocument(document))).toEqual(PIECES);
      } else {
        await expect(load).rejects.toMatchObject({ reason: 'saved-room-unavailable' });
        expect(events).toContainEqual({
          type: 'room-upgrade-refused',
          roomName: documentName,
          reason: 'error',
          code: 'invalid-baseline',
        });
        expect(JSON.stringify(events)).not.toContain('Second');
      }
    } finally {
      await server.afterUnloadDocument({ documentName });
      await server.onDestroy();
      document.destroy();
    }
    expect(stored).toEqual(original);
    expect(backups).toEqual(complete ? [original.state] : []);
    expect(writes).toHaveLength(complete ? 1 : 0);
    if (complete) expect(collaborationMigrationNeed(writes[0]!.state)).toBe('current');
  });
}

// Earlier joins can remove a paragraph before offline typing arrives. Simulate
// the stored result with no join metadata. Both readers omit the same text.
for (const removed of [false, true]) {
  test('check hidden typing against a matching export, explicit deletion=' + removed, async () => {
    const { state } = await formatRoom1662();
    const room = new Y.Doc();
    try {
      Y.applyUpdate(room, state);
      const nodes = room.getMap<Y.Map<unknown>>(PACKAGE_NODES_KEY);
      const paragraph = [...nodes.values()].find((record) => {
        const text = record.get(INLINE_FIELD);
        return text instanceof Y.Text && text.length === 0;
      })!;
      const text = paragraph.get(INLINE_FIELD) as Y.Text;
      paragraph.set(NODE_DELETED_FIELD, true);
      text.insert(0, 'First');
      if (removed) text.delete(0, 5);
      const input = {
        state: Y.encodeStateAsUpdate(room),
        exported: zipDocument(BODY.replace('<w:p/>', '')),
      };
      const before = input.state.slice();
      const result = migrateCollaborationRoom(input);
      if (removed) expect((await result).ok).toBe(true);
      else await expect(result).rejects.toMatchObject({ code: 'invalid-baseline' });
      expect(input.state).toEqual(before);
    } finally {
      room.destroy();
    }
  });
}
