/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Updates from several peers can reach a server out of order. Yjs keeps an update whose
// predecessors are missing in the state, unapplied, and applies it when they arrive. Until
// then the state exports only part of the document. A server must store such a state as it
// is. It must not compact it, migrate it, or use its partial export for an upgrade.
// ECMA-376 Part 1 w:p (CT_P, §17.3.1.22), w:r (CT_R, §17.3.2.25),
// w:t (CT_Text, §17.3.3.31), final w:sectPr (CT_SectPr, §17.6.17).
import { afterEach, describe, expect, test } from 'bun:test';
import * as Y from 'yjs';
import {
  collaborationServerExtension,
  type CollaborationRoomStorage,
  type CollaborationServerEvent,
  type CollaborationServerOptions,
  type StoredCollaborationRoom,
} from '../collaboration-server.ts';
import { DOCUMENT_COLLABORATION_VERSIONS } from '../document-compatibility.ts';
import { readCollaborationDocument } from '../document-read.ts';
import { awaitingUpdates } from '../document/yjs-items.ts';
import { CollaborationSchemaError } from '../errors.ts';
import { compactCollaborationState } from '../room-generation.ts';
import { migrateCollaborationRoom } from '../room-migration.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { readOoxmlPackage, type OoxmlNode } from '@docx-editor.dev/core/store';

const ROOM = 'pending-updates-room';
const META = 'docx-package-meta-v1';
const harness = createPeerHarness(ROOM, { offlineEditing: true }, { alice: 1, bob: 2 });
const opened = new Set<Y.Doc>();

function serverDocument() {
  const document = new Y.Doc();
  opened.add(document);
  return document;
}

afterEach(() => {
  harness.cleanup();
  for (const document of opened) document.destroy();
  opened.clear();
});

/** The body paragraphs' text of a `.docx` file. */
function textsOfDocx(bytes: Uint8Array): string[] {
  const loaded = readOoxmlPackage(bytes);
  if (!loaded.ok) throw new Error(loaded.reason);
  const main = loaded.package.parts.get(loaded.package.mainDocumentPart)!;
  const texts: string[] = [];
  const textOf = (node: OoxmlNode): string =>
    node.kind === 'textValue' ? node.value : node.children.map(textOf).join('');
  const visit = (node: OoxmlNode): void => {
    if (node.kind === 'paragraph') texts.push(textOf(node));
    else if (node.kind !== 'textValue') for (const child of node.children) visit(child);
  };
  visit(main.root);
  return texts;
}

const textsOf = (state: Uint8Array, ...later: Uint8Array[]): string[] => {
  const room = new Y.Doc();
  try {
    Y.applyUpdate(room, state);
    for (const update of later) Y.applyUpdate(room, update);
    return textsOfDocx(readCollaborationDocument(room));
  } finally {
    room.destroy();
  }
};

const awaiting = (state: Uint8Array): { structs: boolean; deletions: boolean } => {
  const room = new Y.Doc();
  try {
    Y.applyUpdate(room, state);
    return {
      structs: room.store.pendingStructs !== null,
      deletions: room.store.pendingDs !== null,
    };
  } finally {
    room.destroy();
  }
};

const sha256Hex = async (bytes: Uint8Array) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes.slice())), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('');

interface PendingRoom {
  /** The room before both edits. */
  readonly seed: Uint8Array;
  /** The update that waits for `first`. */
  readonly second: Uint8Array;
  /** The room that a server stored: the seed and the second update, which waits. */
  readonly stored: Uint8Array;
  /** The update that the second one depends on. */
  readonly first: Uint8Array;
  /** The same room with both updates. */
  readonly complete: Uint8Array;
}

/**
 * Two paragraphs, `A` and `D`, after 20 temporary paragraphs were deleted, so that a
 * compaction gains more than the default. Alice then makes two edits, and the server receives
 * only the second: a join, more typing after `X`, or the erase of `X`. For `undo-typing`, the
 * second update is the first that Alice's undo publishes. It deletes the typed text
 * and nothing else, so only a deletion waits.
 */
type PendingEdits = 'type-and-join' | 'type-after' | 'erase' | 'undo-typing';

/** The body text of each room when both updates arrived. */
const COMPLETE_TEXTS: Readonly<Record<PendingEdits, string[]>> = {
  'type-and-join': ['AXD'],
  'type-after': ['AXY', 'D'],
  erase: ['A', 'D'],
  'undo-typing': ['A', 'D'],
};

async function pendingRoom(edits: PendingEdits): Promise<PendingRoom> {
  const temporary = Array.from(
    { length: 20 },
    (_, index) => `<w:p><w:r><w:t>Temporary paragraph ${index} with some text</w:t></w:r></w:p>`
  ).join('');
  const { alice, bob, pause } = await harness.pair(
    zipDocument(
      `<w:p><w:r><w:t>A</w:t></w:r></w:p><w:p><w:r><w:t>D</w:t></w:r></w:p>${temporary}<w:sectPr/>`
    )
  );
  for (let index = 21; index >= 2; index -= 1) {
    harness.apply(bob, [{ op: 'deleteBlock', blockId: harness.paragraphIdAt(bob, index) }]);
  }
  pause();
  harness.expectConverged(alice, bob);
  const seed = Y.encodeStateAsUpdate(bob.ydoc);
  const v0 = Y.encodeStateVector(alice.ydoc);
  const paragraphId = harness.paragraphIdAt(alice, 0);
  harness.apply(alice, [{ op: 'insertText', paragraphId, offset: 1, text: 'X' }]);
  const first = Y.encodeStateAsUpdate(alice.ydoc, v0);
  const v1 = Y.encodeStateVector(alice.ydoc);
  let second: Uint8Array;
  if (edits === 'type-and-join') {
    harness.apply(alice, [
      {
        op: 'joinParagraphs',
        firstId: harness.paragraphIdAt(alice, 0),
        secondId: harness.paragraphIdAt(alice, 1),
      },
    ]);
    second = Y.encodeStateAsUpdate(alice.ydoc, v1);
  } else if (edits === 'type-after') {
    harness.apply(alice, [{ op: 'insertText', paragraphId, offset: 2, text: 'Y' }]);
    second = Y.encodeStateAsUpdate(alice.ydoc, v1);
  } else if (edits === 'erase') {
    harness.apply(alice, [{ op: 'deleteText', paragraphId, start: 1, end: 2 }]);
    second = Y.encodeStateAsUpdate(alice.ydoc, v1);
  } else {
    const published: Uint8Array[] = [];
    const record = (update: Uint8Array) => published.push(update);
    alice.ydoc.on('update', record);
    expect(alice.room.session.undo()).toBe(true);
    alice.port.flushPendingJournals();
    alice.ydoc.off('update', record);
    expect(published.length).toBeGreaterThan(0);
    second = published[0]!;
  }
  const server = new Y.Doc();
  try {
    Y.applyUpdate(server, seed);
    Y.applyUpdate(server, second);
    expect(awaitingUpdates(server)).toBe(true);
    const stored = Y.encodeStateAsUpdate(server);
    Y.applyUpdate(server, first);
    expect(awaitingUpdates(server)).toBe(false);
    return { seed, second, stored, first, complete: Y.encodeStateAsUpdate(server) };
  } finally {
    server.destroy();
  }
}

/** Storage in memory that compares the state it replaces, as the save condition asks. */
function memoryStorage(initial: StoredCollaborationRoom | null, list = false) {
  let room: StoredCollaborationRoom | null = initial;
  const saves: StoredCollaborationRoom[] = [];
  const backups: Uint8Array[] = [];
  const storage: CollaborationRoomStorage = {
    load: () => room,
    save: async (_name, next, condition) => {
      const current = room ? await sha256Hex(room.state) : null;
      if (condition && condition.replaces !== current) return false;
      saves.push(next);
      room = { state: next.state, export: next.export ?? room?.export ?? null };
      return true;
    },
    backUp: (_name, state) => {
      backups.push(state);
    },
    ...(list ? { list: () => [ROOM] } : {}),
  };
  return { storage, saves, backups, stored: () => room };
}

const extensionOf = (options: CollaborationServerOptions) =>
  collaborationServerExtension({ backfillExports: false, ...options }) as unknown as {
    onLoadDocument(payload: unknown): Promise<void>;
    beforeUnloadDocument(payload: unknown): Promise<void>;
    afterUnloadDocument(payload: unknown): Promise<void>;
    onStoreDocument(payload: unknown): Promise<void>;
    backfillExports(): Promise<{
      exported: number;
      current: number;
      skipped: number;
      failed: number;
    }>;
  };

const loadPayload = (document: Y.Doc) => ({ documentName: ROOM, document, context: {} });

/** A room that an earlier build wrote from `state`, with an export whose digest matches. */
async function earlierFormatOf(state: Uint8Array): Promise<StoredCollaborationRoom> {
  const room = new Y.Doc();
  try {
    Y.applyUpdate(room, state);
    const exported = readCollaborationDocument(room);
    room
      .getMap(META)
      .set('sharedSchemaVersion', DOCUMENT_COLLABORATION_VERSIONS.sharedSchemaVersion - 1);
    const earlier = Y.encodeStateAsUpdate(room);
    return { state: earlier, export: { docx: exported, stateDigest: await sha256Hex(earlier) } };
  } finally {
    room.destroy();
  }
}

describe('a room state that waits for updates', () => {
  test('keeps the update that waits, and gives the whole document when it arrives', async () => {
    const room = await pendingRoom('type-and-join');
    expect(awaiting(room.stored).structs).toBe(true);
    // The join alone cannot tell us which text to keep. Check the completed room.
    expect(textsOf(room.stored, room.first)).toEqual(['AXD']);
    expect(textsOf(room.complete)).toEqual(['AXD']);
  });

  test('a deletion that waits is kept too', async () => {
    const room = await pendingRoom('undo-typing');
    expect(awaiting(room.stored)).toEqual({ structs: false, deletions: true });
    expect(textsOf(room.stored)).toEqual(['A', 'D']);
    expect(textsOf(room.seed, room.first)).toEqual(['AX', 'D']);
    // The typed text arrives, and the deletion that waited for it applies.
    expect(textsOf(room.stored, room.first)).toEqual(['A', 'D']);
  });
});

describe('compaction', () => {
  test('a waiting update cannot hide an unreadable room', async () => {
    const room = await pendingRoom('type-after');
    const doc = serverDocument();
    Y.applyUpdate(doc, room.stored);
    doc.getMap(META).delete('initialized');
    expect(awaitingUpdates(doc)).toBe(true);
    await expect(compactCollaborationState(Y.encodeStateAsUpdate(doc))).rejects.toMatchObject({
      code: 'not-initialized',
    });
  });

  for (const edit of Object.keys(COMPLETE_TEXTS) as PendingEdits[]) {
    test(`only compacts a complete room (${edit})`, async () => {
      const room = await pendingRoom(edit);
      expect(await compactCollaborationState(room.stored)).toBeNull();
      // The result for the same bytes must survive a cache hit.
      expect(await compactCollaborationState(room.stored.slice())).toBeNull();
      expect(textsOf(room.stored, room.first)).toEqual(COMPLETE_TEXTS[edit]);
      const compacted = await compactCollaborationState(room.complete);
      expect(compacted).not.toBeNull();
      expect(textsOf(compacted!)).toEqual(COMPLETE_TEXTS[edit]);
    });
  }
});

describe('migration', () => {
  for (const edit of Object.keys(COMPLETE_TEXTS) as PendingEdits[]) {
    test(`a matching digest cannot substitute for missing updates (${edit})`, async () => {
      const room = await pendingRoom(edit);
      const earlier = await earlierFormatOf(room.stored);
      const refusal = await migrateCollaborationRoom({
        state: earlier.state,
        exported: earlier.export!.docx,
      }).catch((error: unknown) => error);
      expect(refusal).toBeInstanceOf(CollaborationSchemaError);
      expect((refusal as CollaborationSchemaError).code).toBe('remote-apply-failed');

      const complete = await earlierFormatOf(room.complete);
      const migrated = await migrateCollaborationRoom({
        state: complete.state,
        exported: complete.export!.docx,
      });
      expect(migrated.ok).toBe(true);
      if (migrated.ok) expect(textsOf(migrated.state)).toEqual(COMPLETE_TEXTS[edit]);
    });
  }

  for (const edit of ['type-after', 'undo-typing'] as const) {
    for (const reason of ['no-export', 'too-large', 'stale-export', 'error'] as const) {
      test(`the server keeps the earlier room and reports ${reason} (${edit})`, async () => {
        const room = await pendingRoom(edit);
        const earlier = await earlierFormatOf(room.stored);
        const stored = {
          state: earlier.state,
          export:
            reason === 'no-export'
              ? null
              : reason === 'stale-export'
                ? { ...earlier.export!, stateDigest: await sha256Hex(room.seed) }
                : earlier.export,
        };
        const memory = memoryStorage(stored);
        const events: CollaborationServerEvent[] = [];
        const refusal = await extensionOf({
          storage: memory.storage,
          ...(reason === 'too-large' ? { maxUpgradeStateBytes: 1 } : {}),
          onEvent: (event) => events.push(event),
        })
          .onLoadDocument(loadPayload(serverDocument()))
          .catch((error: unknown) => (error as { reason?: string }).reason);
        // The client has the target format. Only the operator can repair this room.
        expect(refusal).toBe('saved-room-unavailable');
        expect(events).toContainEqual({
          type: 'room-upgrade-refused',
          roomName: ROOM,
          reason,
          ...(reason === 'error' ? { code: 'remote-apply-failed' } : {}),
        });
        expect(memory.saves).toHaveLength(0);
        expect(memory.backups).toHaveLength(0);
        expect(memory.stored()).toBe(stored);
      });
    }

    test(`the server upgrades the recovered room and backs up the earlier bytes (${edit})`, async () => {
      const room = await pendingRoom(edit);
      const earlier = await earlierFormatOf(room.complete);
      const memory = memoryStorage(earlier);
      const loaded = serverDocument();
      await extensionOf({ storage: memory.storage }).onLoadDocument(loadPayload(loaded));
      expect(memory.backups).toEqual([earlier.state]);
      expect(textsOf(memory.stored()!.state)).toEqual(COMPLETE_TEXTS[edit]);
      expect(textsOfDocx(readCollaborationDocument(loaded))).toEqual(COMPLETE_TEXTS[edit]);
    });
  }
});

for (const kind of ['missing', 'stale', 'matching'] as const) {
  test(`on-load compaction keeps the original generation with a ${kind} export`, async () => {
    const room = await pendingRoom('type-and-join');
    const stored = {
      state: room.stored,
      export:
        kind === 'missing'
          ? null
          : {
              docx: exportOf(kind === 'matching' ? room.stored : room.seed),
              stateDigest: await sha256Hex(kind === 'matching' ? room.stored : room.seed),
            },
    };
    const memory = memoryStorage(stored);
    const loaded = serverDocument();
    await extensionOf({ storage: memory.storage, compactOnLoad: true }).onLoadDocument(
      loadPayload(loaded)
    );
    expect(await sha256Hex(memory.stored()!.state)).toBe(await sha256Hex(room.stored));
    expect(awaitingUpdates(loaded)).toBe(true);
    Y.applyUpdate(loaded, room.first);
    expect(textsOfDocx(readCollaborationDocument(loaded))).toEqual(['AXD']);
  });
}

/** The export of the applied part of a state. */
function exportOf(state: Uint8Array): Uint8Array {
  const room = new Y.Doc();
  try {
    Y.applyUpdate(room, state);
    return readCollaborationDocument(room);
  } finally {
    room.destroy();
  }
}
