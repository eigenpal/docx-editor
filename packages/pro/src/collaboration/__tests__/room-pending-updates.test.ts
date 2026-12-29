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
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import * as Y from 'yjs';
import { HocuspocusProvider } from '@hocuspocus/provider';
import {
  collaborationServerExtension,
  type CollaborationBackfillResult,
  type CollaborationRoomStorage,
  type CollaborationServerEvent,
  type CollaborationServerOptions,
  type StoredCollaborationRoom,
} from '../collaboration-server.ts';
import { DOCUMENT_COLLABORATION_VERSIONS } from '../document-compatibility.ts';
import { readCollaborationDocument } from '../document-read.ts';
import { materializedNodeReads, materializedPassCounts } from '../document/materialize-freeze.ts';
import { INLINE_FIELD } from '../document/paragraph-text.ts';
import { asLogicalId } from '../document/identity.ts';
import {
  childArrayOf,
  makeElementRecord,
  makeTextRecord,
  NODE_TEXT_FIELD,
  PACKAGE_NODES_KEY,
  readNodeShell,
} from '../document/schema.ts';
import { awaitingUpdates } from '../document/yjs-items.ts';
import { CollaborationSchemaError } from '../errors.ts';
import { withCollaborationFormatParameter } from '../format-parameter.ts';
import {
  compactCollaborationState,
  readCollaborationRoomGeneration,
  roomGenerationMessage,
} from '../room-generation.ts';
import { migrateCollaborationRoom } from '../room-migration.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { recordsUpdate } from './room-records-support.ts';
import { startServer, until } from './room-pending-transport.ts';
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
 * compaction can reduce the state by half. Alice then makes two edits, and the server receives
 * only the second: a join, more typing after `X`, or the erase of `X`. For `undo-typing`, send
 * only the deletion set of the undo, so no inserted record waits.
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
    expect(alice.room.session.undo()).toBe(true);
    alice.port.flushPendingJournals();
    // A compact undo publishes repairs and deletions together. Supplying the
    // current vector selects only deletions, as a partially synced peer can.
    second = Y.encodeStateAsUpdate(alice.ydoc, Y.encodeStateVector(alice.ydoc));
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
    backfillExports(): Promise<CollaborationBackfillResult>;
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
      expect(await compactCollaborationState(room.stored, { minimumGain: 2 })).toBeNull();
      // The result for the same bytes must survive a cache hit.
      expect(await compactCollaborationState(room.stored.slice(), { minimumGain: 2 })).toBeNull();
      expect(textsOf(room.stored, room.first)).toEqual(COMPLETE_TEXTS[edit]);
      const compacted = await compactCollaborationState(room.complete, { minimumGain: 2 });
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
      expect((refusal as CollaborationSchemaError).message).toContain('isolated copy');
      expect((refusal as CollaborationSchemaError).message).toContain('last complete export');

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

describe('the server', () => {
  test('an edit can follow a split out of the story while an update waits', async () => {
    const xml =
      '<w:p><w:r><w:t>ABCDEF</w:t></w:r></w:p><w:p><w:r><w:t>Q</w:t></w:r></w:p><w:sectPr/>';
    const { alice, bob } = await harness.pair(zipDocument(xml));
    const source = harness.paragraphIdAt(bob, 0);
    const old = serverDocument();
    Y.applyUpdate(old, Y.encodeStateAsUpdate(bob.ydoc));
    harness.apply(bob, [{ op: 'splitParagraph', paragraphId: source, offset: 2 }]);
    const tail = asLogicalId(harness.paragraphIdAt(bob, 1));
    const seed = Y.encodeStateAsUpdate(bob.ydoc);
    const paragraphId = harness.paragraphIdAt(alice, 2);
    harness.apply(alice, [{ op: 'insertText', paragraphId, offset: 1, text: 'X' }]);
    const afterX = Y.encodeStateVector(alice.ydoc);
    harness.apply(alice, [{ op: 'insertText', paragraphId, offset: 2, text: 'Y' }]);

    // A raw peer lists the tail under an OPC Relationship (CT_Relationship,
    // ECMA-376 Part 2 §6.5.3.4). The next edit changes only the source Y.Text.
    const raw = serverDocument();
    Y.applyUpdate(raw, seed);
    const nodes = raw.getMap(PACKAGE_NODES_KEY);
    const body = [...nodes.values()].map(childArrayOf).find((a) => a?.toArray().includes(tail))!;
    body.delete(body.toArray().indexOf(tail), 1);
    childArrayOf(nodes.get('/_rels/.rels#0.0'))!.push([tail]);
    const memory = memoryStorage({ state: seed, export: null });
    const extension = extensionOf({ storage: memory.storage, exportIntervalMs: 60_000 });
    const document = serverDocument();
    const payload = { documentName: ROOM, document, clientsCount: 2 };
    await extension.onLoadDocument(loadPayload(document));
    await extension.onStoreDocument(payload);
    Y.applyUpdate(document, Y.encodeStateAsUpdate(raw));
    Y.applyUpdate(document, Y.encodeStateAsUpdate(alice.ydoc, afterX));
    expect(awaitingUpdates(document)).toBe(true);
    await extension.onStoreDocument(payload);
    const good = memory.stored()!;
    expect(textsOf(good.state)).toEqual(['AB', 'Q']);

    Y.applyUpdate(
      document,
      recordsUpdate(old, (records) => {
        const record = records.getMap<Y.Map<unknown>>(PACKAGE_NODES_KEY).get(source)!;
        const text = record.get(INLINE_FIELD) as Y.Text;
        text.insert(text.toString().indexOf('D') + 1, '\u0001');
      })
    );
    expect(() => exportOf(Y.encodeStateAsUpdate(document))).toThrow('XML');
    await extension.onStoreDocument(payload);
    expect(memory.stored() === good).toBe(true);
    await extensionOf({ storage: memory.storage }).onLoadDocument(loadPayload(serverDocument()));
  });

  for (const kind of ['text', 'paragraph']) {
    test(`an edit outside the story cannot bypass a fresh check while updates wait (${kind})`, async () => {
      const room = await pendingRoom('type-after');
      const memory = memoryStorage({ state: room.seed, export: null });
      const document = serverDocument();
      const peer = serverDocument();
      const events: CollaborationServerEvent[] = [];
      const extension = extensionOf({
        storage: memory.storage,
        exportIntervalMs: 60_000,
        onEvent: (event) => events.push(event),
      });
      const payload = { documentName: ROOM, document, clientsCount: 2 };
      await extension.onLoadDocument(loadPayload(document));
      await extension.onStoreDocument(payload);

      // A raw peer can put text under an OPC Relationship (CT_Relationship,
      // ECMA-376 Part 2 §6.5.3.4). A cached projection can hide its next edit.
      Y.applyUpdate(peer, room.seed);
      const nodes = peer.getMap(PACKAGE_NODES_KEY);
      const id = asLogicalId('outside');
      const text =
        kind === 'text'
          ? makeTextRecord('plain')
          : makeElementRecord({
              logicalId: id,
              kind: 'paragraph',
              namespaceId: 'w',
              namespaceUri: 'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
              prefix: 'w',
              localName: 'p',
            });
      if (kind === 'paragraph') text.set(INLINE_FIELD, new Y.Text('plain'));
      peer.transact(() => {
        nodes.set(id, text);
        childArrayOf(nodes.get('/_rels/.rels#0.0'))!.push([id]);
      });
      const send = () =>
        Y.applyUpdate(document, Y.encodeStateAsUpdate(peer, Y.encodeStateVector(document)));
      send();
      Y.applyUpdate(document, room.second);
      expect(awaitingUpdates(document)).toBe(true);
      await extension.onStoreDocument(payload);
      const good = memory.stored()!;
      expect(textsOf(good.state, room.first)).toEqual(['AXY', 'D']);

      const raw = text.get(kind === 'text' ? NODE_TEXT_FIELD : INLINE_FIELD) as Y.Text;
      raw.insert(0, '\u0001');
      send();
      expect(() => exportOf(Y.encodeStateAsUpdate(document))).toThrow('XML');
      await extension.onStoreDocument(payload);
      expect(memory.stored() === good).toBe(true);
      expect(events.at(-1)).toMatchObject({ type: 'room-export-failed' });

      raw.delete(0, 1);
      send();
      Y.applyUpdate(document, room.first);
      await extension.onStoreDocument(payload);
      expect(textsOfDocx(memory.stored()!.export!.docx)).toEqual(['AXY', 'D']);
    });
  }

  for (const end of ['recovery', 'unload', 'conflict', 'invalid-record'] as const) {
    test(`releases the waiting reader after ${end}`, async () => {
      const room = await pendingRoom('type-after');
      const memory = memoryStorage({ state: room.seed, export: null });
      const document = serverDocument();
      const events: CollaborationServerEvent[] = [];
      let conflict = false;
      const extension = extensionOf({
        storage: {
          ...memory.storage,
          save: (...args) => (conflict ? false : memory.storage.save(...args)),
        },
        exportIntervalMs: 60_000,
        onEvent: (event) => events.push(event),
      });
      const payload = { documentName: ROOM, document, clientsCount: 1 };
      await extension.onLoadDocument(loadPayload(document));
      await extension.onStoreDocument(payload);
      Y.applyUpdate(document, room.second);
      const on = spyOn(document, 'on');
      const off = spyOn(document, 'off');
      try {
        await extension.onStoreDocument(payload);
        const listeners = () => on.mock.calls.filter(([name]) => name === 'afterTransaction');
        const active = listeners().length;
        expect(active).toBeGreaterThan(0);
        await extension.onStoreDocument(payload);
        expect(listeners()).toHaveLength(active);
        const last = memory.stored();
        if (end === 'unload') {
          await extension.beforeUnloadDocument({ ...payload, clientsCount: 0 });
          await extension.afterUnloadDocument(payload);
        } else if (end === 'recovery') {
          Y.applyUpdate(document, room.first);
          await extension.onStoreDocument(payload);
          expect(textsOfDocx(memory.stored()!.export!.docx)).toEqual(['AXY', 'D']);
        } else if (end === 'conflict') {
          // A different writer now owns the room. Our pending edits must not replace it.
          conflict = true;
          document.getMap('other').set('test-key', 'value');
          await extension.onStoreDocument(payload);
          expect(events.at(-1)).toMatchObject({ type: 'room-store-conflict' });
          expect(memory.stored()).toBe(last);
        } else {
          Y.applyUpdate(
            document,
            recordsUpdate(document, (records) => {
              const nodes = records.getMap<Y.Map<unknown>>(PACKAGE_NODES_KEY);
              const entry = [...nodes].find(
                ([, node]) =>
                  readNodeShell(node).kind === 'paragraph' &&
                  (node.get(INLINE_FIELD) as Y.Text)?.toString() === 'A'
              )!;
              nodes.delete(entry[0]);
            })
          );
          await extension.onStoreDocument(payload);
          expect(events.at(-1)).toMatchObject({
            type: 'room-export-failed',
            code: 'materialize-dropped-content',
          });
          expect(memory.stored()).toBe(last);
        }
        for (const [name, handler] of listeners()) expect(off).toHaveBeenCalledWith(name, handler);
      } finally {
        on.mockRestore();
        off.mockRestore();
      }
    });
  }

  for (const edit of ['type-after', 'undo-typing'] as const) {
    test(`an export interval keeps unrelated edits without rereading the room (${edit})`, async () => {
      const { alice, bob, pause } = await harness.pair(
        zipDocument(
          '<w:p><w:r><w:t>A</w:t></w:r></w:p>' +
            '<w:p><w:r><w:t>D</w:t></w:r></w:p>'.repeat(64) +
            '<w:sectPr/>'
        )
      );
      pause();
      const seed = Y.encodeStateAsUpdate(bob.ydoc);
      const complete = { docx: exportOf(seed), stateDigest: await sha256Hex(seed) };
      const memory = memoryStorage({ state: seed, export: complete });
      const document = serverDocument();
      const extension = extensionOf({ storage: memory.storage, exportIntervalMs: 60_000 });
      const payload = { documentName: ROOM, document, clientsCount: 2 };
      await extension.onLoadDocument(loadPayload(document));
      await extension.onStoreDocument(payload);
      const original = memory.stored()!.export!;
      const id = harness.paragraphIdAt(alice, 0);
      const start = Y.encodeStateVector(alice.ydoc);
      harness.apply(alice, [{ op: 'insertText', paragraphId: id, offset: 1, text: 'X' }]);
      const first = Y.encodeStateAsUpdate(alice.ydoc, start);
      const updates: Uint8Array[] = [];
      const record = (update: Uint8Array) => updates.push(update);
      alice.ydoc.on('update', record);
      if (edit === 'undo-typing') {
        expect(alice.room.session.undo()).toBe(true);
        alice.port.flushPendingJournals();
      } else {
        harness.apply(alice, [{ op: 'insertText', paragraphId: id, offset: 2, text: 'Y' }]);
      }
      alice.ydoc.off('update', record);
      Y.applyUpdate(document, updates[0]!);
      expect(awaitingUpdates(document)).toBe(true);
      const expected = edit === 'type-after' ? 'AXY' : 'A';
      for (let i = 1; i <= 5; i++) {
        const before = Y.encodeStateVector(bob.ydoc);
        harness.apply(bob, [
          { op: 'insertText', paragraphId: harness.paragraphIdAt(bob, 1), offset: i, text: 'B' },
        ]);
        Y.applyUpdate(document, Y.encodeStateAsUpdate(bob.ydoc, before));
        const full = materializedPassCounts().full;
        const reads = materializedNodeReads();
        await extension.onStoreDocument(payload);
        // The first store can start a reader. Later typing checks only affected records.
        if (i > 1) {
          expect(materializedPassCounts().full - full).toBe(0);
          expect(materializedNodeReads() - reads).toBeLessThan(12);
        }
        expect(memory.saves).toHaveLength(i + 1);
        expect(memory.stored()!.export).toBe(original);
        const state = memory.stored()!.state;
        expect(await sha256Hex(state)).not.toBe(original.stateDigest);
        expect(textsOf(state, first).slice(0, 2)).toEqual([expected, 'D' + 'B'.repeat(i)]);
      }
      Y.applyUpdate(document, first);
      await extension.onStoreDocument(payload);
      const current = memory.stored()!;
      expect(current.export!.stateDigest).toBe(await sha256Hex(current.state));
      expect(textsOfDocx(current.export!.docx).slice(0, 2)).toEqual([expected, 'DBBBBB']);
    });
  }

  for (const interval of [0, 60_000]) {
    test(`an invalid XML character cannot replace a waiting room (interval ${interval})`, async () => {
      const room = await pendingRoom('type-after');
      const memory = memoryStorage({ state: room.seed, export: null });
      const document = serverDocument();
      const events: CollaborationServerEvent[] = [];
      const extension = extensionOf({
        storage: memory.storage,
        exportIntervalMs: interval,
        onEvent: (event) => events.push(event),
      });
      const payload = { documentName: ROOM, document, clientsCount: 2 };
      await extension.onLoadDocument(loadPayload(document));
      await extension.onStoreDocument(payload);
      Y.applyUpdate(document, room.second);
      await extension.onStoreDocument(payload);
      const valid = memory.stored();
      expect(awaitingUpdates(document)).toBe(true);

      // Another peer sends a pure text edit. The materialized w:t can contain
      // this character in memory, but it cannot be written to XML.
      const peer = serverDocument();
      Y.applyUpdate(peer, room.seed);
      const before = Y.encodeStateVector(peer);
      const nodes = peer.getMap<Y.Map<unknown>>(PACKAGE_NODES_KEY);
      const text = [...nodes.values()]
        .map((node) => node.get(INLINE_FIELD))
        .find((value): value is Y.Text => value instanceof Y.Text && value.toString() === 'D')!;
      text.insert(1, '\u0000');
      Y.applyUpdate(document, Y.encodeStateAsUpdate(peer, before));
      expect(() => readCollaborationDocument(document)).toThrow('XML');
      await extension.onStoreDocument(payload);
      expect(memory.stored() === valid).toBe(true);
      expect(events.at(-1)).toMatchObject({ type: 'room-export-failed' });

      // Restart from storage. The valid waiting state must still apply Y after X.
      const restart = extensionOf({ storage: memory.storage });
      const reopened = serverDocument();
      await restart.onLoadDocument(loadPayload(reopened));
      expect(awaitingUpdates(reopened)).toBe(true);
      Y.applyUpdate(reopened, room.first);
      expect(textsOfDocx(readCollaborationDocument(reopened))).toEqual(['AXY', 'D']);
    });
  }

  test('delivery cannot admit unreadable state or bypass a blocked unload', async () => {
    const room = await pendingRoom('type-after');
    const memory = memoryStorage({ state: room.seed, export: null });
    const document = serverDocument();
    const extension = extensionOf({ storage: memory.storage, exportIntervalMs: 60_000 });
    const payload = { documentName: ROOM, document, clientsCount: 1 };
    await extension.onLoadDocument(loadPayload(document));
    await extension.onStoreDocument(payload);
    Y.applyUpdate(document, room.second);
    await extension.onStoreDocument(payload);
    const valid = memory.stored();
    document.getMap(META).delete('initialized');
    await extension.onStoreDocument(payload);
    expect(memory.stored()).toBe(valid);
    Y.applyUpdate(document, room.first);
    expect(awaitingUpdates(document)).toBe(false);
    await extension.onStoreDocument(payload);
    expect(memory.stored()).toBe(valid);
    await expect(
      extension.beforeUnloadDocument({ ...payload, clientsCount: 0 })
    ).rejects.toMatchObject({ reason: 'invalid-saved-room' });
    document.getMap(META).set('initialized', true);
    await extension.beforeUnloadDocument({ ...payload, clientsCount: 0 });
    expect(textsOfDocx(memory.stored()!.export!.docx)).toEqual(['AXY', 'D']);
  });

  test('a deferred export cannot replace a valid room with an unreadable pending state', async () => {
    const room = await pendingRoom('type-after');
    const memory = memoryStorage({ state: room.seed, export: null });
    const document = serverDocument();
    const events: CollaborationServerEvent[] = [];
    const extension = extensionOf({
      storage: memory.storage,
      exportIntervalMs: 60_000,
      onEvent: (event) => events.push(event),
    });
    const payload = { documentName: ROOM, document, clientsCount: 1 };
    await extension.onLoadDocument(loadPayload(document));
    await extension.onStoreDocument(payload);
    const valid = memory.stored();
    // Exercise the state-only interval. This document cannot be reopened yet.
    Y.applyUpdate(document, room.second);
    document.getMap(META).delete('initialized');
    expect(awaitingUpdates(document)).toBe(true);
    await extension.onStoreDocument(payload);
    expect(memory.stored()).toBe(valid);
    expect(events.at(-1)).toMatchObject({ type: 'room-export-failed', code: 'not-initialized' });
    await expect(
      extension.beforeUnloadDocument({ ...payload, clientsCount: 0 })
    ).rejects.toMatchObject({ reason: 'invalid-saved-room' });
    expect(memory.stored()).toBe(valid);
    // The host can keep the live room, restore its metadata, and retry after delivery.
    document.getMap(META).set('initialized', true);
    Y.applyUpdate(document, room.first);
    await extension.beforeUnloadDocument({ ...payload, clientsCount: 0 });
    expect(textsOf(memory.stored()!.state)).toEqual(['AXY', 'D']);
    expect(textsOfDocx(memory.stored()!.export!.docx)).toEqual(['AXY', 'D']);
  });

  test('a storage error keeps the pending delta available for another unload', async () => {
    const room = await pendingRoom('undo-typing');
    const complete = { docx: exportOf(room.seed), stateDigest: await sha256Hex(room.seed) };
    const memory = memoryStorage({ state: room.seed, export: complete });
    const document = serverDocument();
    let down = true;
    const extension = extensionOf({
      storage: {
        ...memory.storage,
        save(...args) {
          if (down) throw new Error('test storage unavailable');
          return memory.storage.save(...args);
        },
      },
    });
    const payload = { documentName: ROOM, document, clientsCount: 0 };
    await extension.onLoadDocument(loadPayload(document));
    Y.applyUpdate(document, room.second);
    await expect(extension.beforeUnloadDocument(payload)).rejects.toThrow(
      'test storage unavailable'
    );
    expect(memory.saves).toHaveLength(0);
    expect(awaitingUpdates(document)).toBe(true);
    down = false;
    await extension.beforeUnloadDocument(payload);
    expect(memory.saves).toHaveLength(1);
    expect(memory.stored()!.export).toBe(complete);
    expect(textsOf(memory.stored()!.state, room.first)).toEqual(['A', 'D']);
  });

  for (const compactOnLoad of [true, false]) {
    test(`loads a state that waits as stored, with compactOnLoad ${compactOnLoad}`, async () => {
      const room = await pendingRoom('type-and-join');
      const memory = memoryStorage({ state: room.stored, export: null });
      const document = serverDocument();
      await extensionOf({ storage: memory.storage, compactOnLoad }).onLoadDocument(
        loadPayload(document)
      );
      // No new generation, and no export of the applied part.
      expect(memory.saves).toHaveLength(0);
      expect(readCollaborationRoomGeneration(document)).toBe('');
      expect(awaitingUpdates(document)).toBe(true);
      // The update that completes the room still arrives.
      Y.applyUpdate(document, room.first);
      expect(textsOfDocx(readCollaborationDocument(document))).toEqual(['AXD']);
    });
  }

  test('keeps an earlier export whose digest matches a state that waits', async () => {
    const room = await pendingRoom('type-and-join');
    const partial = { docx: exportOf(room.stored), stateDigest: await sha256Hex(room.stored) };
    const memory = memoryStorage({ state: room.stored, export: partial });
    await extensionOf({ storage: memory.storage, compactOnLoad: true }).onLoadDocument(
      loadPayload(serverDocument())
    );
    expect(memory.saves).toHaveLength(0);
    expect(memory.stored()!.export).toBe(partial);
  });

  test('compacts and exports the complete room', async () => {
    const room = await pendingRoom('type-and-join');
    const memory = memoryStorage({ state: room.complete, export: null });
    const document = serverDocument();
    await extensionOf({
      storage: memory.storage,
      compactOnLoad: { minimumGain: 2 },
    }).onLoadDocument(loadPayload(document));
    expect(memory.saves).toHaveLength(1);
    expect(readCollaborationRoomGeneration(document)).not.toBe('');
    const stored = memory.stored()!;
    expect(textsOfDocx(stored.export!.docx)).toEqual(['AXD']);
    expect(stored.export!.stateDigest).toBe(await sha256Hex(stored.state));
  });

  test('stores a room that waits only when it changed, and exports it when complete', async () => {
    const room = await pendingRoom('type-and-join');
    const memory = memoryStorage({ state: room.stored, export: null });
    const document = serverDocument();
    const extension = extensionOf({ storage: memory.storage });
    await extension.onLoadDocument(loadPayload(document));
    await extension.onStoreDocument({ documentName: ROOM, document, clientsCount: 1 });
    await extension.beforeUnloadDocument({ documentName: ROOM, document, clientsCount: 0 });
    expect(memory.saves).toHaveLength(0);
    Y.applyUpdate(document, room.first);
    await extension.onStoreDocument({ documentName: ROOM, document, clientsCount: 1 });
    expect(memory.saves).toHaveLength(1);
    expect(textsOfDocx(memory.stored()!.export!.docx)).toEqual(['AXD']);
  });

  for (const edits of ['type-and-join', 'type-after', 'erase', 'undo-typing'] as const) {
    test(`a store keeps the complete export while an update waits (${edits})`, async () => {
      const room = await pendingRoom(edits);
      const complete = { docx: exportOf(room.seed), stateDigest: await sha256Hex(room.seed) };
      const memory = memoryStorage({ state: room.seed, export: complete });
      const document = serverDocument();
      const extension = extensionOf({ storage: memory.storage });
      await extension.onLoadDocument(loadPayload(document));
      Y.applyUpdate(document, room.second);
      await extension.onStoreDocument({ documentName: ROOM, document, clientsCount: 1 });
      expect(memory.saves).toEqual([{ state: expect.any(Uint8Array), export: null }]);
      const stored = memory.stored()!;
      expect(stored.export).toBe(complete);
      expect(textsOf(stored.state, room.first)).toEqual(textsOf(room.complete));
    });

    test(`an unload stores an update that waits and started no store (${edits})`, async () => {
      const room = await pendingRoom(edits);
      const complete = { docx: exportOf(room.seed), stateDigest: await sha256Hex(room.seed) };
      const memory = memoryStorage({ state: room.seed, export: complete });
      const document = serverDocument();
      const extension = extensionOf({ storage: memory.storage });
      await extension.onLoadDocument(loadPayload(document));
      // Hocuspocus stores a room when it changes. A deletion that only waits changes nothing.
      let updates = 0;
      document.on('update', () => (updates += 1));
      Y.applyUpdate(document, room.second);
      // Only the join applies something at once: its deletion of a known paragraph.
      expect(updates).toBe(edits === 'type-and-join' ? 1 : 0);
      await extension.beforeUnloadDocument({ documentName: ROOM, document, clientsCount: 0 });
      expect(memory.saves).toHaveLength(1);
      const stored = memory.stored()!;
      expect(stored.export).toBe(complete);
      expect(textsOf(stored.state, room.first)).toEqual(textsOf(room.complete));
      expect(textsOf(room.complete)).toEqual(COMPLETE_TEXTS[edits]);
      // Nothing changed since, so a second unload stores nothing.
      await extension.beforeUnloadDocument({ documentName: ROOM, document, clientsCount: 0 });
      expect(memory.saves).toHaveLength(1);
      await extension.afterUnloadDocument({ documentName: ROOM, document });

      // Start a separate server from the saved bytes. Only the missing update crosses over.
      const restarted = extensionOf({ storage: memory.storage });
      const reloaded = serverDocument();
      await restarted.onLoadDocument(loadPayload(reloaded));
      expect(awaitingUpdates(reloaded)).toBe(true);
      expect(memory.stored()!.export).toBe(complete);
      Y.applyUpdate(reloaded, room.first);
      expect(awaitingUpdates(reloaded)).toBe(false);
      await restarted.beforeUnloadDocument({
        documentName: ROOM,
        document: reloaded,
        clientsCount: 0,
      });
      const recovered = memory.stored()!;
      expect(textsOf(recovered.state)).toEqual(COMPLETE_TEXTS[edits]);
      expect(textsOfDocx(recovered.export!.docx)).toEqual(COMPLETE_TEXTS[edits]);
      expect(recovered.export!.stateDigest).toBe(await sha256Hex(recovered.state));
    });
  }

  test('stores a created room that waits without an export', async () => {
    const room = await pendingRoom('type-and-join');
    const memory = memoryStorage(null);
    const document = serverDocument();
    await extensionOf({ storage: memory.storage, createRoom: () => room.stored }).onLoadDocument(
      loadPayload(document)
    );
    expect(memory.saves).toEqual([{ state: room.stored, export: null }]);
    Y.applyUpdate(document, room.first);
    expect(textsOfDocx(readCollaborationDocument(document))).toEqual(['AXD']);
  });

  test('startup keeps the last complete export without a client connection', async () => {
    const room = await pendingRoom('type-and-join');
    const complete = { docx: exportOf(room.seed), stateDigest: await sha256Hex(room.seed) };
    const memory = memoryStorage({ state: room.stored, export: complete });
    let finished = false;
    memory.storage.list = function* () {
      yield ROOM;
      finished = true;
    };
    const extension = collaborationServerExtension({ storage: memory.storage });
    await extension.onConfigure({ instance: { documents: new Map() } });
    await until(() => finished, 'startup backfill');
    expect(memory.saves).toHaveLength(0);
    expect(memory.stored()!.export).toBe(complete);
  });

  test('the export backfill skips a state that waits, though its export digest matches', async () => {
    const room = await pendingRoom('type-and-join');
    const partial = { docx: exportOf(room.stored), stateDigest: await sha256Hex(room.stored) };
    const memory = memoryStorage({ state: room.stored, export: partial }, true);
    const result = await extensionOf({ storage: memory.storage }).backfillExports();
    expect(result).toEqual({ exported: 0, current: 0, skipped: 1, failed: 0 });
    expect(memory.saves).toHaveLength(0);
  });

  test('the export backfill exports the complete room', async () => {
    const room = await pendingRoom('type-and-join');
    const memory = memoryStorage({ state: room.complete, export: null }, true);
    const result = await extensionOf({ storage: memory.storage }).backfillExports();
    expect(result).toEqual({ exported: 1, current: 0, skipped: 0, failed: 0 });
    expect(textsOfDocx(memory.stored()!.export!.docx)).toEqual(['AXD']);
  });
});

test('a real server stores a deletion that waits when its last client leaves', async () => {
  const room = await pendingRoom('undo-typing');
  const complete = { docx: exportOf(room.seed), stateDigest: await sha256Hex(room.seed) };
  const memory = memoryStorage({ state: room.seed, export: complete });
  const server = startServer(memory.storage, ROOM);
  // A replica that holds the deletion, but not the text it deletes, sends it in its sync.
  const replica = new Y.Doc();
  Y.applyUpdate(replica, room.seed);
  Y.applyUpdate(replica, room.second);
  const provider = new HocuspocusProvider({
    url: withCollaborationFormatParameter(server.url),
    name: ROOM,
    document: replica,
  });
  provider.on('open', () => provider.sendStateless(roomGenerationMessage(replica)));
  try {
    await until(() => {
      const loaded = server.room();
      return loaded !== undefined && awaitingUpdates(loaded);
    }, 'the server to hold the deletion');
    expect(memory.saves).toHaveLength(0);
    provider.destroy();
    await until(() => memory.saves.length > 0, 'the unload to store the room');
    const stored = memory.stored()!;
    expect(stored.export).toBe(complete);
    expect(textsOf(stored.state, room.first)).toEqual(textsOf(room.complete));
  } finally {
    provider.destroy();
    replica.destroy();
    await server.stop();
  }
}, 30_000);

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
