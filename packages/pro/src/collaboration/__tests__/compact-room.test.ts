/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A room holds its seed as one compressed baseline, and the records somebody edited since. A
// session works on a document of its own with every record. These cases run real sessions on
// real rooms: what each one adds to the room, and that nothing else about editing changes.
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { PACKAGE_BASELINE_KEY, readRoom } from '../compact/bridge.ts';
import { createDocumentCollaboration } from '../document-session.ts';
import { readCollaborationDocument } from '../document-read.ts';
import { PACKAGE_META_KEY } from '../document/schema.ts';
import {
  createPeerHarness,
  nodeText,
  walk,
  zipDocument,
  type Peer,
} from './document-peer-support.ts';
import { collectKind, loadPackage, packageFingerprint } from './document-support.ts';
import { recordsOf, roomWithoutBaseline } from './room-records-support.ts';

const DOCUMENT_ID = 'compact-room-1234567890';
const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const LINES = Array.from({ length: 400 }, (_, index) => `Line ${index} of the agreement`);
const docx = (lines: readonly string[] = LINES) =>
  zipDocument(lines.map(paragraph).join('') + '<w:sectPr/>');

const harness = createPeerHarness(DOCUMENT_ID);
const keeping = createPeerHarness(DOCUMENT_ID, undefined, undefined, false);
const cleanups: (() => void)[] = [];
afterEach(() => {
  harness.cleanup();
  keeping.cleanup();
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function newRoom(): Y.Doc {
  const room = new Y.Doc();
  cleanups.push(() => room.destroy());
  return room;
}

const size = (room: Y.Doc) => Y.encodeStateAsUpdate(room).byteLength;
const saved = (room: Y.Doc) =>
  collectKind(loadPackage(readCollaborationDocument(room)), 'paragraph').map(nodeText);

function texts(peer: Peer): string[] {
  const found: string[] = [];
  walk(peer.store.bodyStore().part.root, (node) => {
    if (node.kind === 'paragraph') found.push(nodeText(node));
  });
  return found;
}

function type(peer: Peer, index: number, text: string, offset = 0): void {
  harness.apply(peer, [
    { op: 'insertText', paragraphId: harness.paragraphIdAt(peer, index), offset, text },
  ]);
}

function history(peer: Peer, step: 'undo' | 'redo'): boolean {
  const changed = peer.room.session[step]();
  peer.port.flushPendingJournals();
  return changed;
}

/** The updates a room sends while `run` runs. */
function updatesTo(room: Y.Doc, run: () => void): Uint8Array[] {
  const updates: Uint8Array[] = [];
  const onUpdate = (update: Uint8Array) => void updates.push(update);
  room.on('update', onUpdate);
  run();
  room.off('update', onUpdate);
  return updates;
}

/** What each of those updates weighs. */
const updatesOf = (room: Y.Doc, run: () => void) =>
  updatesTo(room, run).map((update) => update.byteLength);

function expectSaved(...peers: Peer[]): void {
  for (const peer of peers) expect(saved(peer.ydoc)).toEqual(texts(peer));
}

describe('what a compact room holds', () => {
  test('a new room is a small part of its records, and forms the same document', async () => {
    const { alice, bob } = await harness.pair(docx());
    const records = readRoom(alice.ydoc, (all) => size(all));
    expect(size(alice.ydoc) * 15).toBeLessThan(records);
    // The room tracks its participants and the baseline's writer, not the blocks.
    expect(alice.ydoc.store.clients.size).toBeLessThanOrEqual(3);
    expect(saved(alice.ydoc)).toEqual(LINES);
    harness.expectConverged(alice, bob);
  });

  test('the first edit in a block adds its records once', async () => {
    const { alice, bob } = await harness.pair(docx());
    const before = size(alice.ydoc);
    const [first, ...none] = updatesOf(alice.ydoc, () => type(alice, 200, 'A'));
    expect(none).toEqual([]);
    expect(first).toBeLessThan(16 * 1024);
    const [second] = updatesOf(alice.ydoc, () => type(alice, 200, 'B', 1));
    expect(second).toBeLessThan(200);
    // Bob edits the same block after Alice: its records are in the room already.
    const [third] = updatesOf(bob.ydoc, () => type(bob, 200, 'C', 2));
    expect(third).toBeLessThan(400);
    expect(size(alice.ydoc) - before).toBeLessThan(first! + second! + third! + 200);
    expect(texts(bob)[200]).toBe(`ABC${LINES[200]}`);
    harness.expectConverged(alice, bob);
    expectSaved(alice, bob);
  });

  test('the first edit in a formatted paragraph adds a bounded share for each run', async () => {
    const run = (text: string, bold: boolean) =>
      `<w:r>${bold ? '<w:rPr><w:b/></w:rPr>' : ''}<w:t>${text}</w:t></w:r>`;
    const runs = Array.from({ length: 1_000 }, (_, index) => run('a', index % 2 === 1)).join('');
    const { alice, bob } = await harness.pair(zipDocument(`<w:p>${runs}</w:p><w:sectPr/>`));
    const [first] = updatesOf(alice.ydoc, () => type(alice, 0, 'X'));
    // The guide gives this number, so an app can plan for such paragraphs.
    expect(first! / 1_000).toBeWithin(200, 400);
    const [second] = updatesOf(alice.ydoc, () => type(alice, 0, 'Y', 1));
    expect(second!).toBeLessThan(100);
    harness.expectConverged(alice, bob);
  });

  test('reading a room writes nothing to it', async () => {
    const { alice } = await harness.pair(docx());
    type(alice, 3, 'x');
    const before = Y.encodeStateAsUpdate(alice.ydoc);
    expect(updatesOf(alice.ydoc, () => void readCollaborationDocument(alice.ydoc))).toEqual([]);
    expect(Y.encodeStateAsUpdate(alice.ydoc)).toEqual(before);
  });
});

describe('editing in a compact room', () => {
  test('two participants edit one untouched block at the same time', async () => {
    const { alice, bob, pause, resume } = await harness.pair(docx());
    pause();
    type(alice, 10, 'left ');
    type(bob, 10, ' right', LINES[10]!.length);
    // A neighbour in the same group, and a paragraph that one participant deletes.
    type(bob, 11, 'next ');
    harness.apply(alice, [
      { op: 'splitParagraph', paragraphId: harness.paragraphIdAt(alice, 12), offset: 4 },
    ]);
    resume();
    expect(texts(alice)[10]).toBe(`left ${LINES[10]} right`);
    harness.expectConverged(alice, bob);
    expectSaved(alice, bob);
    // Both added the same records, so the two rooms hold the same items.
    expect(Y.encodeStateVector(alice.ydoc)).toEqual(Y.encodeStateVector(bob.ydoc));
    expect(size(alice.ydoc)).toBe(size(bob.ydoc));
  });

  test('one participant deletes text while another types in it', async () => {
    const { alice, bob, pause, resume } = await harness.pair(docx());
    pause();
    harness.apply(alice, [
      {
        op: 'deleteText',
        paragraphId: harness.paragraphIdAt(alice, 5),
        start: 0,
        end: LINES[5]!.length,
      },
    ]);
    type(bob, 5, 'kept', 4);
    resume();
    expect(texts(alice)[5]).toBe('kept');
    harness.expectConverged(alice, bob);
    expect(history(alice, 'undo')).toBe(true);
    harness.expectConverged(alice, bob);
    expect(texts(bob)[5]).toContain('kept');
    expect(history(alice, 'redo')).toBe(true);
    harness.expectConverged(alice, bob);
    expectSaved(alice, bob);
  });

  test('undo and redo follow the first edit of a block', async () => {
    const { alice, bob } = await harness.pair(docx());
    type(alice, 7, 'new ');
    expect(history(alice, 'undo')).toBe(true);
    expect(texts(bob)).toEqual(LINES);
    expect(history(alice, 'redo')).toBe(true);
    expect(texts(bob)[7]).toBe(`new ${LINES[7]}`);
    harness.expectConverged(alice, bob);
    expectSaved(alice, bob);
  });

  test('a document that keeps deleted content edits the same way', async () => {
    const { alice, bob } = await keeping.pair(docx());
    const paragraphId = keeping.paragraphIdAt(alice, 9);
    keeping.apply(alice, [{ op: 'deleteText', paragraphId, start: 0, end: 4 }]);
    type(bob, 9, 'B');
    expect(history(alice, 'undo')).toBe(true);
    keeping.expectConverged(alice, bob);
    expectSaved(alice, bob);
  });

  test('a participant joins an edited room, and one leaves and comes back', async () => {
    const { alice, bob } = await harness.pair(docx());
    type(alice, 1, 'one ');
    type(bob, 300, 'two ');
    const carol = await harness.join(alice, 'carol');
    harness.expectConverged(alice, carol);
    type(carol, 1, 'three ');
    const notices = spyOn(console, 'log').mockImplementation(() => {});
    cleanups.push(() => notices.mockRestore());
    const again = await harness.remount(bob);
    type(again, 300, 'four ');
    expect(texts(alice)[300]).toBe(`four two ${LINES[300]}`);
    harness.expectConverged(alice, again);
    // Yjs reports a client ID that two documents share, and changes it.
    expect(notices).not.toHaveBeenCalled();
    expectSaved(alice, again, carol);
  });

  test('updates that arrive out of order wait in the room', async () => {
    const { alice } = await harness.pair(docx());
    const carol = await harness.joinDetached(alice, 'carol');
    const updates: Uint8Array[] = [];
    alice.ydoc.on('update', (update: Uint8Array) => void updates.push(update));
    type(alice, 20, 'first ');
    type(alice, 20, 'second ', 6);
    const [first, second] = updates;
    Y.applyUpdate(carol.ydoc, second!, 'relay');
    expect(carol.ydoc.store.pendingStructs).not.toBeNull();
    expect(texts(carol)).toEqual(LINES);
    // An edit elsewhere goes on while the update waits.
    type(carol, 30, 'mine ');
    Y.applyUpdate(carol.ydoc, first!, 'relay');
    expect(carol.ydoc.store.pendingStructs).toBeNull();
    expect(texts(carol)[20]).toBe(`first second ${LINES[20]}`);
    expect(texts(carol)[30]).toBe(`mine ${LINES[30]}`);
    Y.applyUpdate(alice.ydoc, Y.encodeStateAsUpdate(carol.ydoc), 'relay');
    harness.expectConverged(alice, carol);
    expectSaved(alice, carol);
  });

  test('an edit that adds the records an update waits for shows that update', async () => {
    const { alice } = await harness.pair(docx());
    const bob = await harness.joinDetached(alice, 'bob-apart');
    const carol = await harness.joinDetached(alice, 'carol');
    // Alice's edit adds the block's records. Bob's edit names them, and reaches Carol first.
    type(alice, 20, 'alice ');
    Y.applyUpdate(bob.ydoc, Y.encodeStateAsUpdate(alice.ydoc), 'relay');
    const [late] = updatesTo(bob.ydoc, () => type(bob, 20, 'bob ', LINES[20]!.length));
    Y.applyUpdate(carol.ydoc, late!, 'relay');
    expect(carol.ydoc.store.pendingStructs).not.toBeNull();
    expect(texts(carol)).toEqual(LINES);
    // Carol's edit adds the same records, so Bob's edit waits no longer.
    type(carol, 20, 'carol ');
    expect(carol.ydoc.store.pendingStructs).toBeNull();
    expect(texts(carol)[20]).toContain('bob ');
    expectSaved(carol);
    // Only Carol's own edit is hers to undo.
    expect(history(carol, 'undo')).toBe(true);
    expect(texts(carol)[20]).toContain('bob ');
    expect(texts(carol)[20]).not.toContain('carol ');
    expect(history(carol, 'undo')).toBe(false);
    expect(history(carol, 'redo')).toBe(true);
    for (const from of [alice, bob, carol]) {
      for (const to of [alice, bob, carol]) {
        Y.applyUpdate(to.ydoc, Y.encodeStateAsUpdate(from.ydoc), 'relay');
      }
    }
    Y.applyUpdate(alice.ydoc, Y.encodeStateAsUpdate(carol.ydoc), 'relay');
    harness.expectConverged(alice, bob);
    harness.expectConverged(alice, carol);
    for (const word of ['alice ', 'bob ', 'carol ']) expect(texts(alice)[20]).toContain(word);
    expectSaved(alice, bob, carol);
  });

  test('a provider can send the version 2 encoding', async () => {
    const { alice } = await harness.pair(docx());
    const carol = await harness.joinDetached(alice, 'carol');
    type(alice, 40, 'A');
    type(carol, 40, 'C', 4);
    const swap = (from: Peer, to: Peer) =>
      Y.applyUpdateV2(
        to.ydoc,
        Y.encodeStateAsUpdateV2(from.ydoc, Y.encodeStateVector(to.ydoc)),
        'relay'
      );
    swap(alice, carol);
    swap(carol, alice);
    harness.expectConverged(alice, carol);
    expect(texts(alice)[40]).toContain('A');
    expect(texts(alice)[40]).toContain('C');
    expectSaved(alice, carol);
  });
});

describe('the host shares the document with the session', () => {
  test('a host writes its own data while an edit and an undo arrive', async () => {
    const { alice, bob } = await harness.pair(docx());
    const notes = alice.ydoc.getMap<number>('host-notes');
    let writes = 0;
    alice.ydoc.on('update', (_update: Uint8Array, origin: unknown) => {
      if (origin === 'host') return;
      alice.ydoc.transact(() => notes.set('writes', (writes += 1)), 'host');
    });
    type(alice, 2, 'typed ');
    expect(history(alice, 'undo')).toBe(true);
    expect(history(alice, 'redo')).toBe(true);
    type(bob, 2, 'peer ');
    expect(writes).toBeGreaterThanOrEqual(4);
    expect(bob.ydoc.getMap('host-notes').get('writes')).toBe(writes);
    expect(texts(alice)[2]).toBe(`peer typed ${LINES[2]}`);
    harness.expectConverged(alice, bob);
    expectSaved(alice, bob);
  });

  test('edits inside a transaction of the host reach the room together', async () => {
    const { alice, bob } = await harness.pair(docx());
    const updates = updatesOf(alice.ydoc, () =>
      alice.ydoc.transact(() => {
        alice.ydoc.getMap('host-notes').set('batch', true);
        type(alice, 50, 'A');
        type(alice, 60, 'B');
      }, 'host-batch')
    );
    expect(updates).toHaveLength(1);
    expect(texts(bob)[50]).toBe(`A${LINES[50]}`);
    expect(texts(bob)[60]).toBe(`B${LINES[60]}`);
    harness.expectConverged(alice, bob);
    expectSaved(alice, bob);
  });

  test('an error in a host listener keeps no change from the session', async () => {
    const room = newRoom();
    let fail = false;
    // Registered before the session, so Yjs calls it first.
    room.on('afterTransaction', () => {
      if (fail) throw new Error('host listener');
    });
    const { alice } = await harness.pair(docx());
    Y.applyUpdate(room, Y.encodeStateAsUpdate(alice.ydoc));
    const awareness = new Awareness(room);
    const joined = await createDocumentCollaboration({
      ydoc: room,
      awareness,
      documentId: DOCUMENT_ID,
      identity: { actorId: 'dana', name: 'Dana' },
      bootstrap: { kind: 'join', timeoutMs: 5_000 },
    });
    cleanups.push(() => (joined.destroy(), awareness.destroy()));
    const [one] = updatesTo(alice.ydoc, () => type(alice, 4, 'one '));
    const [two] = updatesTo(alice.ydoc, () => type(alice, 4, 'two '));
    fail = true;
    expect(() => Y.applyUpdate(room, one!, 'relay')).toThrow('host listener');
    fail = false;
    Y.applyUpdate(room, two!, 'relay');
    expect(saved(room)[4]).toBe(`two one ${LINES[4]}`);
    const inSession = recordsOf({ room: joined });
    for (const [client, structs] of alice.ydoc.store.clients) {
      if (client < 2 ** 33 && structs.length > 0) {
        expect(Y.getState(inSession.store, client)).toBe(Y.getState(alice.ydoc.store, client));
      }
    }
  });

  test('a closed session leaves the room to the host', async () => {
    const { alice } = await harness.pair(docx());
    const { ydoc } = alice;
    const listeners = () => [...ydoc._observers.values()].reduce((sum, set) => sum + set.size, 0);
    const before = listeners();
    alice.detach();
    alice.room.destroy();
    expect(listeners()).toBeLessThan(before);
    expect(updatesOf(ydoc, () => ydoc.getMap('host-notes').set('later', 1))).toHaveLength(1);
    expect(saved(ydoc)).toEqual(LINES);
  });
});

describe('rooms a session refuses', () => {
  const join = (room: Y.Doc, timeoutMs = 60_000) => {
    const awareness = new Awareness(room);
    cleanups.push(() => awareness.destroy());
    return createDocumentCollaboration({
      ydoc: room,
      awareness,
      documentId: DOCUMENT_ID,
      identity: { actorId: 'erin', name: 'Erin' },
      bootstrap: { kind: 'join', timeoutMs },
    });
  };

  test('a refused seed publishes nothing, and the same room takes another', async () => {
    const room = newRoom();
    const awareness = new Awareness(room);
    cleanups.push(() => awareness.destroy());
    const create = (document: Uint8Array) =>
      createDocumentCollaboration({
        ydoc: room,
        awareness,
        documentId: DOCUMENT_ID,
        identity: { actorId: 'erin', name: 'Erin' },
        bootstrap: { kind: 'create', document },
      });
    await expect(create(docx(['a']).slice(0, 40))).rejects.toMatchObject({
      code: 'invalid-baseline',
    });
    // The seed reads this one, and stops at a text over the shared limit after the first blocks.
    let random = 7;
    const long = Array.from({ length: 220_000 }, () => {
      random = (random * 16_807) % 2_147_483_647;
      return random.toString(36).padStart(6, '0').slice(-5);
    }).join('');
    await expect(create(docx(['a', long]))).rejects.toMatchObject({ code: 'text-too-long' });
    expect(room.store.clients.size).toBe(0);
    const created = await create(docx(['good']));
    cleanups.push(() => created.destroy());
    expect(saved(room)).toEqual(['good']);
  });

  test('a baseline nobody can read ends the wait at once', async () => {
    const { alice } = await harness.pair(docx());
    const room = newRoom();
    const waiting = join(room);
    Y.applyUpdate(room, Y.encodeStateAsUpdate(alice.ydoc));
    // The value that arrives last wins the key: here, bytes no build wrote.
    const hostile = newRoom();
    hostile.getMap(PACKAGE_BASELINE_KEY).set('v1', new Uint8Array([1, 2, 3]));
    const broken = newRoom();
    for (const [key, value] of alice.ydoc.getMap(PACKAGE_META_KEY).entries()) {
      broken.getMap(PACKAGE_META_KEY).set(key, value);
    }
    Y.applyUpdate(broken, Y.encodeStateAsUpdate(hostile));
    await expect(join(broken)).rejects.toMatchObject({ code: 'invalid-baseline' });
    expect(() => readCollaborationDocument(broken)).toThrow('invalid-baseline');
    const opened = await waiting;
    cleanups.push(() => opened.destroy());
    expect(packageFingerprint(loadPackage(opened.document))).toBe(
      packageFingerprint(harness.packageOf(alice))
    );
  });

  test('two seeds of one room are refused, whichever baseline won', async () => {
    const rooms = [newRoom(), newRoom()] as const;
    for (const room of rooms) {
      const awareness = new Awareness(room);
      const created = await createDocumentCollaboration({
        ydoc: room,
        awareness,
        documentId: DOCUMENT_ID,
        identity: { actorId: 'erin', name: 'Erin' },
        bootstrap: { kind: 'create', document: docx(['one', 'two']) },
      });
      cleanups.push(() => (created.destroy(), awareness.destroy()));
    }
    const merged = newRoom();
    for (const room of rooms) Y.applyUpdate(merged, Y.encodeStateAsUpdate(room));
    await expect(join(merged)).rejects.toMatchObject({ code: 'concurrent-seed' });
    expect(() => readCollaborationDocument(merged)).toThrow('concurrent-seed');
  });
});

test('a room without a baseline opens, edits, and saves', async () => {
  const room = await roomWithoutBaseline(docx(), DOCUMENT_ID);
  cleanups.push(() => room.destroy());
  expect(room.share.has(PACKAGE_BASELINE_KEY)).toBe(false);
  const host = { ydoc: room } as Peer;
  const alice = await harness.join(host, 'alice');
  const bob = await harness.join(alice, 'bob');
  type(alice, 8, 'plain ');
  type(bob, 8, 'room ', 6);
  expect(texts(alice)[8]).toBe(`plain room ${LINES[8]}`);
  expect(alice.ydoc.share.has(PACKAGE_BASELINE_KEY)).toBe(false);
  harness.expectConverged(alice, bob);
  expectSaved(alice, bob);
});
