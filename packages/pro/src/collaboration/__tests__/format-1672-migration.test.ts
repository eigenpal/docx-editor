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
import * as Y from 'yjs';
import { DOCUMENT_COLLABORATION_VERSIONS } from '../document-compatibility.ts';
import { readCollaborationDocument } from '../document-read.ts';
import {
  COLLABORATION_FORMAT_VERSION,
  readCollaborationFormatVersion,
} from '../document-format.ts';
import { CollaborationSchemaError } from '../errors.ts';
import { collaborationMigrationNeed, migrateCollaborationRoom } from '../room-migration.ts';
import { PACKAGE_META_KEY } from '../document/schema.ts';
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
  const seed = new Y.Doc();
  const meta = seed.getMap(PACKAGE_META_KEY);
  meta.set('initialized', true);
  meta.set('documentId', 'join-room-1234567890abcdef');
  // Migration seeds only a room of an earlier format.
  for (const [field, value] of Object.entries(EARLIER_VERSIONS)) meta.set(field, value);
  const seeded = await migrateCollaborationRoom({
    state: Y.encodeStateAsUpdate(seed),
    exported: zipDocument(BODY),
  });
  if (!seeded.ok) throw new Error(seeded.reason);
  const room = new Y.Doc();
  Y.applyUpdate(room, seeded.state);
  const exported = readCollaborationDocument(room);
  const earlierMeta = room.getMap(PACKAGE_META_KEY);
  for (const [field, value] of Object.entries(EARLIER_VERSIONS)) earlierMeta.set(field, value);
  return { state: Y.encodeStateAsUpdate(room), exported };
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
