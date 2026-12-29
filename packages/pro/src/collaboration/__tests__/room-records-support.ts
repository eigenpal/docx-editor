/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A participant's `ydoc` is the shared room. It holds a baseline and the records somebody
// edited, and the session works on a document of its own with every record. These helpers reach
// the records for a test that reads or damages them.
import * as Y from 'yjs';
import { RoomBridge, readRoom } from '../compact/bridge.ts';
import { DocumentRegistry, seedPackage } from '../document/index.ts';
import { PACKAGE_META_KEY } from '../document/schema.ts';
import { DOCUMENT_COLLABORATION_VERSIONS } from '../document-compatibility.ts';
import { openBaselinePackage, recordFreshSize, recordSeed } from '../document-bootstrap.ts';
import { SHARED_BLOBS_KEY, SharedBlobStore } from '../shared-blob-store.ts';

/** The document with every record that a participant's session works on. */
export function recordsOf(peer: { readonly room: { readonly session: object } }): Y.Doc {
  return (peer.room.session as unknown as { registry: DocumentRegistry }).registry.doc;
}

/** A document of its own with every record of `room`, as a new reader finds them. */
export function recordsCopy(room: Y.Doc): Y.Doc {
  const copy = new Y.Doc();
  Y.applyUpdate(
    copy,
    readRoom(room, (records) => Y.encodeStateAsUpdate(records))
  );
  return copy;
}

/** Change the records of a copy of `room`, as another build could, and return the update. */
export function recordsUpdate(room: Y.Doc, change: (records: Y.Doc) => void): Uint8Array {
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(room));
  const bridge = new RoomBridge(copy);
  try {
    change(bridge.document);
    return Y.encodeStateAsUpdate(copy, Y.encodeStateVector(room));
  } finally {
    bridge.close();
    copy.destroy();
  }
}

/** The versions of the format before the baseline, 1.6.6.2. */
export const VERSIONS_1662 = {
  ...DOCUMENT_COLLABORATION_VERSIONS,
  sharedSchemaVersion: 6,
  repairVersion: 6,
} as const;

/** A room that holds every record itself, as the formats before 1.7.7.2 wrote it. */
export async function roomWithoutBaseline(
  document: Uint8Array,
  documentId: string,
  versions: Readonly<Record<string, number>> = { ...DOCUMENT_COLLABORATION_VERSIONS }
): Promise<Y.Doc> {
  const room = new Y.Doc();
  const registry = new DocumentRegistry(room);
  const blobs = new SharedBlobStore(room.getMap<Uint8Array>(SHARED_BLOBS_KEY));
  const seeded = await seedPackage(registry, openBaselinePackage(document), blobs);
  if (!seeded.ok) throw new Error(seeded.code);
  const meta = room.getMap(PACKAGE_META_KEY);
  room.transact(() => {
    meta.set('documentId', documentId);
    recordSeed(room);
    for (const [field, version] of Object.entries(versions)) meta.set(field, version);
  });
  recordFreshSize(room);
  registry.destroy();
  return room;
}
