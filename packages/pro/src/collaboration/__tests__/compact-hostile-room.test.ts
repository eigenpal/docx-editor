/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Any participant can write anything to a compact room, and a host can share its document with
// more than one session. Participants must never divide: they all read the same document as a
// new reader of the room, or they all refuse the room.
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { PACKAGE_BASELINE_KEY } from '../compact/bridge.ts';
import { ByteReader, ByteWriter } from '../compact/bytes.ts';
import {
  RoomChange,
  SeedLayout,
  drawBaselineIds,
  hostOfSession,
  isBaselineClient,
  sessionClientOf,
} from '../compact/layout.ts';
import { DocumentRegistry, seedPackage } from '../document/index.ts';
import {
  PACKAGE_DEFAULTS_KEY,
  PACKAGE_META_KEY,
  PACKAGE_NAMESPACES_KEY,
  PACKAGE_NODES_KEY,
  PACKAGE_SHARED_SCHEMA_VERSION,
} from '../document/schema.ts';
import { TEXT_MARKS_KEY } from '../document/paragraph-text-marks.ts';
import { openBaselinePackage } from '../document-bootstrap.ts';
import { createDocumentCollaboration } from '../document-session.ts';
import { readCollaborationDocument } from '../document-read.ts';
import { migrateCollaborationRoom } from '../room-migration.ts';
import { createCollaborationState } from '../server-document.ts';
import { SHARED_BLOBS_KEY } from '../shared-blob-store.ts';
import {
  createPeerHarness,
  nodeText,
  walk,
  zipDocument,
  type Peer,
} from './document-peer-support.ts';
import { collectKind, loadPackage } from './document-support.ts';
import {
  VERSIONS_1662,
  recordsOf,
  recordsUpdate,
  roomWithoutBaseline,
} from './room-records-support.ts';

const DOCUMENT_ID = 'compact-hostile-1234567890';
const LINES = Array.from({ length: 80 }, (_, index) => `Line ${index} 🙂 of the agreement`);
const docx = (lines: readonly string[] = LINES) =>
  zipDocument(lines.map((text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join(''));

const harness = createPeerHarness(DOCUMENT_ID);
const cleanups: (() => void)[] = [];
afterEach(() => {
  harness.cleanup();
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function newDocument(): Y.Doc {
  const document = new Y.Doc();
  cleanups.push(() => document.destroy());
  return document;
}

const saved = (room: Y.Doc) =>
  collectKind(loadPackage(readCollaborationDocument(room)), 'paragraph').map(nodeText);

function texts(peer: Peer): string[] {
  const found: string[] = [];
  walk(peer.store.bodyStore().part.root, (node) => {
    if (node.kind === 'paragraph') found.push(nodeText(node));
  });
  return found;
}

const type = (peer: Peer, text: string, index = 10) =>
  harness.apply(peer, [
    { op: 'insertText', paragraphId: harness.paragraphIdAt(peer, index), offset: 0, text },
  ]);

/** The updates a room sends while `run` runs. */
function updatesTo(room: Y.Doc, run: () => void): Uint8Array[] {
  const updates: Uint8Array[] = [];
  const onUpdate = (update: Uint8Array) => void updates.push(update);
  room.on('update', onUpdate);
  run();
  room.off('update', onUpdate);
  return updates;
}

/** Every session of the room ended with `invalid-baseline`, and nobody else can open it. */
async function expectRefused(...peers: Peer[]): Promise<void> {
  for (const { room } of peers) {
    expect(room.session.status()).toBe('error');
    expect(room.session.statusSnapshot().reason).toMatchObject({ code: 'invalid-baseline' });
  }
  const [{ ydoc }] = peers as [Peer];
  expect(() => readCollaborationDocument(ydoc)).toThrow('invalid-baseline');
  await expect(harness.join(peers[0]!, 'late')).rejects.toMatchObject({ code: 'invalid-baseline' });
}

/** Yjs reports these to a host after a transaction starts, and before its change is in there. */
const START_EVENTS = ['beforeAllTransactions', 'beforeTransaction'] as const;

describe('the baseline of a live room', () => {
  test('deleted: everyone is refused at once, also who joins later', async () => {
    const { alice, bob } = await harness.pair(docx());
    type(alice, 'A');
    bob.ydoc.getMap(PACKAGE_BASELINE_KEY).delete('v1');
    await expectRefused(alice, bob);
  });

  test('replaced by bytes nobody can read: everyone is refused', async () => {
    const { alice, bob } = await harness.pair(docx());
    type(alice, 'A');
    bob.ydoc.getMap(PACKAGE_BASELINE_KEY).set('v1', new Uint8Array([1, 2, 3]));
    await expectRefused(alice, bob);
  });

  test('replaced by another document: no session continues with the earlier one', async () => {
    const { alice, bob } = await harness.pair(docx());
    const other = newDocument();
    const state = await createCollaborationState(docx(['Other']), { documentId: DOCUMENT_ID });
    Y.applyUpdate(other, state);
    const baseline = other.getMap(PACKAGE_BASELINE_KEY).get('v1');
    bob.ydoc.getMap(PACKAGE_BASELINE_KEY).set('v1', baseline);
    for (const { room } of [alice, bob]) {
      expect(room.session.status()).toBe('error');
      expect(room.session.statusSnapshot().reason).toMatchObject({ code: 'invalid-baseline' });
    }
  });

  test('left out of a copy that holds edits: a reader refuses it without a wait', async () => {
    const { alice } = await harness.pair(docx());
    type(alice, 'A');
    const writer = Math.min(...[...alice.ydoc.store.clients.keys()].filter(isBaselineClient));
    const copy = newDocument();
    const withoutWriter = new ByteWriter().uint(1).uint(writer).uint(1).done();
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(alice.ydoc, withoutWriter));
    expect(copy.getMap(PACKAGE_META_KEY).get('initialized')).toBe(true);
    expect(() => readCollaborationDocument(copy)).toThrow('missing');
    const started = performance.now();
    await expect(harness.join({ ...alice, ydoc: copy }, 'late')).rejects.toMatchObject({
      code: 'invalid-baseline',
    });
    expect(performance.now() - started).toBeLessThan(4_000);
  });
});

describe("a participant writes under a baseline group's ID", () => {
  /** What another build sends to type `x` in paragraph 10, and the group that comes with it. */
  function editOf(room: Y.Doc): { update: Uint8Array; group: number } {
    const update = recordsUpdate(room, (records) => {
      for (const item of [...records.store.clients.values()].flat()) {
        if (!(item instanceof Y.Item) || !(item.content instanceof Y.ContentString)) continue;
        if (!item.content.str.startsWith('Line 10 ')) continue;
        (item.parent as Y.Text).insert(0, 'x');
        return;
      }
    });
    const { structs } = Y.decodeUpdate(update);
    return { update, group: structs.find(({ id }) => isBaselineClient(id.client))!.id.client };
  }

  /** `length` characters in a root of their own under `client`, from `clock` on. */
  function foreign(client: number, clock: number, length = 3): Uint8Array {
    const writer = newDocument();
    writer.clientID = client;
    writer.getText('foreign').insert(0, 'x'.repeat(clock + length));
    const known = new ByteWriter().uint(1).uint(client).uint(clock).done();
    return Y.encodeStateAsUpdate(writer, known);
  }

  /** The items of a group as collected ones: a client, one struct, and no deletions. */
  function collected(client: number, length: number): Uint8Array {
    const writer = new ByteWriter().uint(1).uint(1).uint(client).uint(0);
    return writer.uint(0).uint(length).uint(0).done();
  }

  /** How long the group of paragraph 10 is, in a room that holds it. */
  function lengthOf(room: Y.Doc): { group: number; length: number } {
    const { update, group } = editOf(room);
    const copy = newDocument();
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(room));
    Y.applyUpdate(copy, update);
    return { group, length: Y.getState(copy.store, group) };
  }

  test("past the group's end: everyone is refused, also who joins later", async () => {
    const { alice, bob } = await harness.pair(docx());
    const { group } = editOf(alice.ydoc);
    type(alice, 'A');
    Y.applyUpdate(alice.ydoc, foreign(group, Y.getState(alice.ydoc.store, group)));
    await expectRefused(alice, bob);
  });

  test('in place of its first items: everyone is refused', async () => {
    const { alice, bob } = await harness.pair(docx());
    Y.applyUpdate(alice.ydoc, foreign(editOf(alice.ydoc).group, 0));
    await expectRefused(alice, bob);
  });

  test('in place of all its items: everyone is refused', async () => {
    const { alice, bob } = await harness.pair(docx());
    const { group, length } = lengthOf(alice.ydoc);
    Y.applyUpdate(alice.ydoc, foreign(group, 0, length));
    await expectRefused(alice, bob);
  });

  test('under an ID of the baseline that no group has: everyone is refused', async () => {
    const { alice, bob } = await harness.pair(docx());
    const writer = Math.min(...[...alice.ydoc.store.clients.keys()].filter(isBaselineClient));
    // The seed, the room's own writer, and the last ID of the baseline.
    for (const client of [writer - 1, writer - 1 + 2 ** 20 - 1]) {
      const copy = newDocument();
      Y.applyUpdate(copy, Y.encodeStateAsUpdate(alice.ydoc));
      Y.applyUpdate(copy, foreign(client, 0));
      expect(() => readCollaborationDocument(copy)).toThrow('invalid-baseline');
    }
    Y.applyUpdate(alice.ydoc, foreign(writer, 1));
    await expectRefused(alice, bob);
  });

  test('its items as collected ones: everyone is refused', async () => {
    const { alice, bob } = await harness.pair(docx());
    const { group, length } = lengthOf(alice.ydoc);
    Y.applyUpdate(alice.ydoc, collected(group, length));
    await expectRefused(alice, bob);
  });

  // The room could not place what somebody writes after that character, and its author could.
  test.each([
    ['collected', (id: Y.ID) => new Y.GC(id, 1)],
    [
      'deleted in another type',
      (id: Y.ID) => {
        const parent = 'foreign' as unknown as Y.Item['parent'];
        return new Y.Item(id, null, null, null, null, parent, 'key', new Y.ContentDeleted(1));
      },
    ],
  ])('its items with the last character %s: everyone is refused', async (_, last) => {
    const { alice, bob } = await harness.pair(docx());
    const { update, group } = editOf(alice.ydoc);
    const items = (Y.decodeUpdate(update).structs as Y.Item[])
      .filter(({ id }) => id.client === group)
      .flatMap((item) => {
        if (!(item.content instanceof Y.ContentString)) return [item];
        if (!item.content.str.startsWith('Line 10 ')) return [item];
        const end = Y.createID(group, item.id.clock + item.length - 1);
        item.content = new Y.ContentString(item.content.str.slice(0, -1));
        item.length -= 1;
        return [item, last(end)];
      });
    const change = new RoomChange((id) => id);
    change.section(
      group,
      0,
      items.map((item) => [item, 0, item.length])
    );
    Y.applyUpdate(alice.ydoc, change.update());
    await expectRefused(alice, bob);
  });
});

type Kind = 'create' | 'create-or-join' | 'join';

async function open(room: Y.Doc, kind: Kind) {
  const awareness = new Awareness(room);
  cleanups.push(() => awareness.destroy());
  const document = docx();
  const times = { probeTimeoutMs: 20, electionWindowMs: 20, timeoutMs: 5_000 };
  const opened = await createDocumentCollaboration({
    ydoc: room,
    awareness,
    documentId: DOCUMENT_ID,
    identity: { actorId: 'erin', name: 'Erin' },
    bootstrap:
      kind === 'join'
        ? { kind, timeoutMs: 5_000 }
        : { kind, document, ...(kind === 'create' ? {} : times) },
  });
  cleanups.push(() => opened.destroy());
  return opened;
}

/** The code that opening the room fails with. */
const codeOf = (opening: Promise<unknown>) =>
  opening.then(
    () => 'opened',
    (error: { code?: string }) => error.code
  );

const randomValues = crypto.getRandomValues.bind(crypto);

/** Client IDs are drawn from 7 upward, again from 7 after each call of the result. */
function drawInOrder(): () => void {
  let next = 7;
  const drawn = spyOn(crypto, 'getRandomValues').mockImplementation((values: ArrayBufferView) =>
    values instanceof Uint32Array && values.length === 1
      ? values.fill(next++)
      : randomValues(values)
  );
  cleanups.push(() => drawn.mockRestore());
  return () => void (next = 7);
}

/** Apply `state` to the room while a seed reads its media. */
function arriveDuringSeed(room: Y.Doc, state: Uint8Array) {
  const digest = crypto.subtle.digest.bind(crypto.subtle);
  const media = spyOn(crypto.subtle, 'digest').mockImplementation((...args) => {
    if (room.store.clients.size === 0) Y.applyUpdate(room, state);
    return digest(...args);
  });
  cleanups.push(() => media.mockRestore());
  return media;
}

describe('a room that nobody completed', () => {
  /** The records that a seed of the earlier format left when it stopped at a limit. */
  async function stoppedSeed(room: Y.Doc): Promise<void> {
    const registry = new DocumentRegistry(room, { maxNodes: 40 });
    const seeded = await seedPackage(registry, openBaselinePackage(docx()));
    expect(seeded).toEqual({ ok: false, code: 'too-many-nodes' });
    registry.destroy();
  }

  async function entries(room: Y.Doc): Promise<void> {
    room.getMap(PACKAGE_DEFAULTS_KEY).set('xml', 'other');
    room.getMap(PACKAGE_NAMESPACES_KEY).set('w', 'other');
    room.getMap(PACKAGE_NAMESPACES_KEY).delete('w');
  }

  /** An update of the host that waits for the one before it. */
  async function waitingUpdate(room: Y.Doc): Promise<void> {
    const host = newDocument();
    host.getMap('host').set('first', 1);
    const known = Y.encodeStateVector(host);
    host.getMap('host').set('second', 2);
    Y.applyUpdate(room, Y.encodeStateAsUpdate(host, known));
    expect(room.store.pendingStructs).not.toBeNull();
  }

  /** An item under the ID that a session of this room would write with. */
  async function sessionItem(room: Y.Doc): Promise<void> {
    const restart = drawInOrder();
    const other = newDocument();
    other.clientID = sessionClientOf(room.clientID);
    restart();
    other.getMap('host').set('first', 1);
    Y.applyUpdate(room, Y.encodeStateAsUpdate(other));
  }

  test.each([
    ['create', 'what a stopped seed left', stoppedSeed],
    ['create', 'entries of a participant', entries],
    ['create', 'an update that waits', waitingUpdate],
    ['create', 'an item under the ID of the session', sessionItem],
    ['create-or-join', 'what a stopped seed left', stoppedSeed],
    ['create-or-join', 'entries of a participant', entries],
    ['create-or-join', 'an update that waits', waitingUpdate],
    ['create-or-join', 'an item under the ID of the session', sessionItem],
  ] as const)('%s with %s: everyone reads one document', async (kind, _, leave) => {
    const room = newDocument();
    await leave(room);
    expect(Y.encodeStateAsUpdate(room).byteLength).toBeGreaterThan(2);
    const created = await open(room, kind);
    const alice = await harness.join({ ydoc: room } as Peer, 'alice');
    const bob = await harness.join(alice, 'bob');
    type(alice, 'A');
    type(bob, 'B', 20);
    Y.applyUpdate(room, Y.encodeStateAsUpdate(bob.ydoc));
    const expected = [...LINES];
    expected[10] = `A${LINES[10]}`;
    expected[20] = `B${LINES[20]}`;
    expect(saved(room)).toEqual(expected);
    harness.expectConverged(alice, bob);
    const nodes = (session: Parameters<typeof recordsOf>[0]) =>
      recordsOf(session).getMap(PACKAGE_NODES_KEY).toJSON();
    expect(nodes({ room: created })).toEqual(nodes(alice));
  });

  /** Entries that a map of the room keeps instead of the entries of the seed. */
  const above = (write: (room: Y.Doc) => void) => async (room: Y.Doc) => {
    const other = newDocument();
    other.clientID = sessionClientOf(2 ** 32 - 1);
    write(other);
    Y.applyUpdate(room, Y.encodeStateAsUpdate(other));
  };
  /** The digests of the files that a seed stores beside the baseline. */
  async function mediaOfSeed(): Promise<string[]> {
    const room = newDocument();
    Y.applyUpdate(room, await createCollaborationState(docx(), { documentId: DOCUMENT_ID }));
    return [...room.getMap(SHARED_BLOBS_KEY).keys()];
  }

  test.each([
    [
      'another state',
      above((room) => void room.getMap(PACKAGE_META_KEY).set('initialized', false)),
    ],
    ['another ID', above((room) => void room.getMap(PACKAGE_META_KEY).set('documentId', 'other'))],
    [
      'other media, and an entry after it',
      async (room: Y.Doc) => {
        const media = await mediaOfSeed();
        expect(media.length).toBeGreaterThan(0);
        await above((other) => {
          for (const key of media) other.getMap(SHARED_BLOBS_KEY).set(key, new Uint8Array(1));
        })(room);
        for (const key of media) room.getMap(SHARED_BLOBS_KEY).set(key, new Uint8Array(2));
      },
    ],
  ] as const)('%s that the room would keep: no seed goes there', async (_, leave) => {
    for (const kind of ['create', 'create-or-join'] as const) {
      const room = newDocument();
      await leave(room);
      const before = Y.encodeStateAsUpdate(room);
      await expect(open(room, kind)).rejects.toMatchObject({ code: 'invalid-baseline' });
      expect(Y.encodeStateAsUpdate(room)).toEqual(before);
    }
  });

  test('another ID that arrives when the seed goes there: no seed goes there', async () => {
    for (const event of START_EVENTS) {
      for (const kind of ['create', 'create-or-join'] as const) {
        const room = newDocument();
        const other = newDocument();
        await above((from) => void from.getMap(PACKAGE_META_KEY).set('documentId', 'other'))(other);
        const before = Y.encodeStateAsUpdate(other);
        room.once(event, () => Y.applyUpdate(room, before));
        await expect(open(room, kind)).rejects.toMatchObject({ code: 'invalid-baseline' });
        expect(Y.encodeStateAsUpdate(room)).toEqual(before);
      }
    }
  });

  test('an item under the ID of the session arrives during a seed: the seed goes on', async () => {
    for (const kind of ['create', 'create-or-join'] as const) {
      const room = newDocument();
      const other = newDocument();
      other.clientID = room.clientID;
      await sessionItem(other);
      const media = arriveDuringSeed(room, Y.encodeStateAsUpdate(other));
      const { session } = await open(room, kind);
      expect(media).toHaveBeenCalled();
      media.mockRestore();
      expect(session.status()).not.toBe('error');
      expect(room.getMap('host').get('first')).toBe(1);
      expect(saved(room)).toEqual(LINES);
    }
  });

  test('somebody completes it while a seed reads its media: nobody seeds twice', async () => {
    const first = await createCollaborationState(docx(['first']), { documentId: DOCUMENT_ID });
    for (const kind of ['create', 'create-or-join'] as const) {
      const room = newDocument();
      const media = arriveDuringSeed(room, first);
      const opening = open(room, kind);
      if (kind === 'create') {
        await expect(opening).rejects.toMatchObject({ code: 'already-initialized' });
      } else {
        expect((await opening).session.status()).not.toBe('error');
      }
      expect(media).toHaveBeenCalled();
      media.mockRestore();
      expect(saved(room)).toEqual(['first']);
      expect(Y.encodeStateVector(room)).toEqual(Y.encodeStateVectorFromUpdate(first));
    }
  });

  test.each(['create', 'create-or-join'] as const)(
    '%s by two participants, each update on its own: both learn what happened',
    async (kind) => {
      const sent = [newDocument(), newDocument()].map((room) => {
        const updates: Uint8Array[] = [];
        room.on('update', (update: Uint8Array) => void updates.push(update));
        return { room, updates };
      });
      const opened = await Promise.all(sent.map(({ room }) => open(room, kind)));
      const updates = sent.map((each) => each.updates.splice(0));
      for (const update of updates[1]!) Y.applyUpdate(sent[0]!.room, update);
      for (const update of updates[0]!) Y.applyUpdate(sent[1]!.room, update);
      for (const { session } of opened) {
        expect(session.statusSnapshot()).toMatchObject({
          status: 'error',
          reason: { code: 'concurrent-seed' },
        });
      }
      expect(() => readCollaborationDocument(sent[0]!.room)).toThrow('concurrent-seed');
    }
  );

  test.each(['create', 'create-or-join'] as const)(
    'a join opens the room with the first update of a %s',
    async (kind) => {
      const [creator, joiner] = [newDocument(), newDocument()];
      creator.once('update', (update: Uint8Array) => Y.applyUpdate(joiner, update));
      const joining = open(joiner, 'join');
      await open(creator, kind);
      expect((await joining).session.status()).not.toBe('error');
      expect(saved(joiner)).toEqual(LINES);
    }
  );
});

describe('a whole room that this build cannot read', () => {
  /** A room of a later format, whose baseline this build does not know. */
  async function laterFormat(): Promise<Uint8Array> {
    const room = newDocument();
    Y.applyUpdate(room, await createCollaborationState(docx(), { documentId: DOCUMENT_ID }));
    room.getMap(PACKAGE_BASELINE_KEY).set('v1', new Uint8Array([1, 2, 3]));
    room.getMap(PACKAGE_META_KEY).set('sharedSchemaVersion', PACKAGE_SHARED_SCHEMA_VERSION + 1);
    return Y.encodeStateAsUpdate(room);
  }

  async function damaged(): Promise<Uint8Array> {
    const room = newDocument();
    Y.applyUpdate(room, await createCollaborationState(docx(), { documentId: DOCUMENT_ID }));
    room.getMap(PACKAGE_BASELINE_KEY).delete('v1');
    return Y.encodeStateAsUpdate(room);
  }

  test.each([
    ['of a later format', laterFormat, 'schema-version-mismatch'],
    ['without its baseline', damaged, 'invalid-baseline'],
  ])('one %s: nobody opens it or writes to it', async (_, make, code) => {
    const state = await make();
    const room = newDocument();
    Y.applyUpdate(room, state);
    const before = Y.encodeStateVector(room);
    expect(() => readCollaborationDocument(room)).toThrow(code);
    expect(await codeOf(open(room, 'join'))).toBe(code);
    expect(await codeOf(open(room, 'create-or-join'))).toBe(code);
    expect(await codeOf(open(room, 'create'))).toBe('already-initialized');
    expect(Y.encodeStateVector(room)).toEqual(before);
    for (const kind of ['create', 'create-or-join'] as const) {
      const late = newDocument();
      const media = arriveDuringSeed(late, state);
      expect(await codeOf(open(late, kind))).toBe(kind === 'create' ? 'already-initialized' : code);
      expect(media).toHaveBeenCalled();
      media.mockRestore();
      expect(Y.encodeStateVector(late)).toEqual(before);
    }
  });

  test.each([
    ['nobody can read', () => 'text'],
    [
      'everybody can read',
      async () => {
        const room = newDocument();
        Y.applyUpdate(room, await createCollaborationState(docx(), { documentId: DOCUMENT_ID }));
        return room.getMap(PACKAGE_BASELINE_KEY).get('v1');
      },
    ],
  ])('a baseline without metadata that %s: a create does not hide it', async (_, make) => {
    const other = newDocument();
    // The highest ID: its entry stays when a seed writes another one.
    other.clientID = 2 ** 35 - 1;
    other.getMap(PACKAGE_BASELINE_KEY).set('v1', await make());
    const state = Y.encodeStateAsUpdate(other);
    for (const kind of ['create', 'create-or-join'] as const) {
      const room = newDocument();
      Y.applyUpdate(room, state);
      expect(await codeOf(open(room, kind))).toBe('invalid-baseline');
      const late = newDocument();
      const media = arriveDuringSeed(late, state);
      expect(await codeOf(open(late, kind))).toBe('invalid-baseline');
      media.mockRestore();
      expect(Y.encodeStateAsUpdate(late)).toEqual(state);
    }
  });

  test('one that a later build rewrites: a live session reports the format', async () => {
    const { alice, bob } = await harness.pair(docx());
    bob.ydoc.getMap(PACKAGE_META_KEY).set('sharedSchemaVersion', PACKAGE_SHARED_SCHEMA_VERSION + 1);
    bob.ydoc.getMap(PACKAGE_BASELINE_KEY).set('v1', new Uint8Array([1, 2, 3]));
    for (const { room } of [alice, bob]) {
      expect(room.session.statusSnapshot()).toMatchObject({
        status: 'error',
        reason: { code: 'schema-version-mismatch' },
      });
    }
  });

  test('one of the earlier format, written with any client ID: it is migrated', async () => {
    const earlier = await roomWithoutBaseline(docx(), DOCUMENT_ID, VERSIONS_1662);
    const room = newDocument();
    room.clientID = 2 ** 33 + 77;
    Y.applyUpdate(room, Y.encodeStateAsUpdate(earlier));
    room.getMap('app').set('key', 1);
    expect(() => readCollaborationDocument(room)).toThrow('schema-version-mismatch');
    const state = Y.encodeStateAsUpdate(room);
    const migrated = await migrateCollaborationRoom({ state, exported: docx() });
    const next = newDocument();
    Y.applyUpdate(next, (migrated as { state: Uint8Array }).state);
    expect(saved(next)).toEqual(LINES);
  });
});

test('a session that cannot send a change ends, and the room stays as it was', async () => {
  const { alice, bob } = await harness.pair(docx());
  type(alice, 'A');
  const before = Y.encodeStateAsUpdate(alice.ydoc);
  const failing = spyOn(RoomChange.prototype, 'itemsFrom').mockImplementationOnce(() => {
    throw new Error('not sent');
  });
  expect(() => type(alice, 'lost ')).toThrow('not sent');
  failing.mockRestore();
  expect(() => type(alice, 'also lost ')).toThrow();
  expect(alice.room.session.statusSnapshot()).toMatchObject({
    status: 'error',
    reason: { code: 'invalid-baseline' },
  });
  expect(Y.encodeStateAsUpdate(alice.ydoc)).toEqual(before);
  type(bob, 'B');
  const late = await harness.join(bob, 'late');
  expect(texts(late)[10]).toBe(`BA${LINES[10]}`);
});

describe('one Yjs document of the host', () => {
  test('two sessions keep the edits both make in one transaction', async () => {
    const { alice, bob } = await harness.pair(docx());
    // The harness attaches a session of its own to the document a peer has.
    const agent = await harness.share(alice, 'agent');
    alice.ydoc.transact(() => {
      type(alice, 'alice ', 20);
      type(agent, 'agent ', 30);
    });
    type(agent, 'again ', 40);
    for (const lines of [texts(alice), texts(agent), texts(bob), saved(alice.ydoc)]) {
      expect(lines[20]).toBe(`alice ${LINES[20]}`);
      expect(lines[30]).toBe(`agent ${LINES[30]}`);
      expect(lines[40]).toBe(`again ${LINES[40]}`);
    }
  });

  test.each([
    ...START_EVENTS,
    'beforeObserverCalls',
    'update',
    'afterTransaction',
    'afterTransactionCleanup',
    'afterAllTransactions',
  ] as const)('two sessions keep an edit that one makes on %s of the other', async (event) => {
    const { alice, bob } = await harness.pair(docx());
    const agent = await harness.share(alice, 'agent');
    (alice.ydoc as Y.Doc).once(event as 'update', () => {
      type(agent, 'g', 30);
      type(agent, 'a', 30);
    });
    type(alice, 'A', 20);
    const expected = [...LINES];
    expected[20] = `A${LINES[20]}`;
    expected[30] = `ag${LINES[30]}`;
    for (const lines of [texts(alice), texts(agent), texts(bob), saved(alice.ydoc)]) {
      expect(lines).toEqual(expected);
    }
  });

  test('a pressure listener reads the edit in the room, and can end the session', async () => {
    // Nodes must be the limit this document is closest to.
    const lines = Array.from({ length: 1_500 }, (_, index) => `Line ${index}`);
    const { alice, bob } = await harness.pair(docx(lines));
    const { session } = alice.room;
    const { nodes, maxNodes } = session.resourceUsage();
    let exported: string[] = [];
    session.subscribeResourcePressure(
      () => {
        exported = saved(alice.ydoc);
        alice.room.destroy();
      },
      { thresholds: [(nodes + 1) / maxNodes] }
    );
    const paragraphId = harness.paragraphIdAt(alice, 10);
    harness.apply(alice, [{ op: 'splitParagraph', paragraphId, offset: 4 }]);
    expect(exported).toHaveLength(lines.length + 1);
    expect(saved(alice.ydoc)).toEqual(exported);
    expect(texts(bob)).toEqual(exported);
  });

  test('a session ends inside a change although a listener of the host throws', async () => {
    const lines = Array.from({ length: 1_500 }, (_, index) => `Line ${index}`);
    const { alice } = await harness.pair(docx(lines));
    const listeners = () => {
      const { _observers } = alice.ydoc as unknown as { _observers: Map<string, Set<unknown>> };
      return [..._observers.values()].reduce((sum, { size }) => sum + size, 0);
    };
    const before = listeners();
    const agent = await harness.share(alice, 'agent');
    const { session } = agent.room;
    const { nodes, maxNodes } = session.resourceUsage();
    session.subscribeResourcePressure(() => agent.room.destroy(), {
      thresholds: [(nodes + 1) / maxNodes],
    });
    const fail = () => {
      throw new Error('the host failed');
    };
    alice.ydoc.on('afterTransaction', fail);
    const paragraphId = harness.paragraphIdAt(agent, 10);
    const split = () => harness.apply(agent, [{ op: 'splitParagraph', paragraphId, offset: 4 }]);
    expect(split).toThrow('the host failed');
    alice.ydoc.off('afterTransaction', fail);
    expect(listeners()).toBe(before);
    expect(saved(alice.ydoc)).toHaveLength(lines.length + 1);
  });

  test('a client ID that Yjs would not draw is refused', async () => {
    const state = await createCollaborationState(docx(), { documentId: DOCUMENT_ID });
    const join = (clientId: number) => {
      const room = newDocument();
      Y.applyUpdate(room, state);
      room.clientID = clientId;
      return open(room, 'join');
    };
    // The IDs of sessions, of baselines, and the ones above both: each could be the ID that a
    // session of another participant writes with, or lead to it.
    for (const clientId of [2 ** 32, 2 ** 32 + 7, 2 ** 33, 2 ** 35 - 1, 2 ** 35 + 7, -1, 0.5]) {
      await expect(join(clientId)).rejects.toThrow(RangeError);
    }
    for (const clientId of [0, 7, 2 ** 32 - 1]) {
      expect((await join(clientId)).session.status()).not.toBe('error');
    }
  });

  test('baseline IDs reject out-of-range draws and keep both ends of the stored range', () => {
    // Of the 15-bit values, 0x6000 through 0x7fff have no slot.
    const draws = [0x6000, 0x7fff, 0x8000, 0xffffdfff];
    const random = spyOn(crypto, 'getRandomValues').mockImplementation(
      (values: ArrayBufferView) => {
        if (!(values instanceof Uint32Array) || values.length !== 1) return randomValues(values);
        const next = draws.shift();
        if (next === undefined) throw new Error('Unexpected draw');
        return values.fill(next);
      }
    );
    cleanups.push(() => random.mockRestore());
    const seeds = [drawBaselineIds(), drawBaselineIds()];
    expect(seeds).toEqual([2 ** 33, 2 ** 35 - 2 ** 20]);
    expect(draws).toHaveLength(0);
    for (const seed of seeds) {
      const writer = new ByteWriter();
      new SeedLayout(seed, [{ start: 0, group: 0 }], 1).write(writer);
      expect(SeedLayout.read(new ByteReader(writer.done())).seed).toBe(seed);
    }
  });

  test('a session draws an ID that nobody has, in the order of the hosts', () => {
    const drawn = [0, 7, 8, 2 ** 32 - 1].map((host) => sessionClientOf(host));
    expect(drawn).toEqual([...drawn].sort((a, b) => a - b));
    expect(drawn.map(hostOfSession)).toEqual([0, 7, 8, 2 ** 32 - 1]);
    for (const client of drawn) {
      expect(Number.isSafeInteger(client) && client >= 2 ** 35).toBe(true);
    }
    // Somebody took every ID of one host.
    const other = sessionClientOf(7, (client) => hostOfSession(client) === 7);
    expect(hostOfSession(other)).not.toBe(7);
  });

  describe('two devices with one fixed client ID keep both edits', () => {
    const fixed = createPeerHarness(DOCUMENT_ID, undefined, { alice: 1, bob: 5, carol: 5 });
    /** Yjs reports an ID that two documents share when it replaces it. */
    function quiet(): void {
      const notices = spyOn(console, 'log').mockImplementation(() => {});
      cleanups.push(fixed.cleanup, () => notices.mockRestore());
    }
    const insert = (peer: Peer, text: string, index: number) =>
      fixed.apply(peer, [
        { op: 'insertText', paragraphId: fixed.paragraphIdAt(peer, index), offset: 0, text },
      ]);
    /** Bob wrote B and carol wrote C: everybody and a new reader have both. */
    function expectBoth(...peers: Peer[]): void {
      for (const from of peers) {
        for (const to of peers) Y.applyUpdate(to.ydoc, Y.encodeStateAsUpdate(from.ydoc), 'relay');
      }
      const expected = [...LINES];
      expected[10] = `B${LINES[10]}`;
      expected[20] = `C${LINES[20]}`;
      for (const peer of peers) {
        expect(peer.room.session.status()).not.toBe('error');
        expect(texts(peer)).toEqual(expected);
        expect(saved(peer.ydoc)).toEqual(expected);
      }
    }

    test('both join before either writes', async () => {
      quiet();
      const { alice, bob, pause } = await fixed.pair(docx());
      pause();
      const carol = await fixed.joinDetached(alice, 'carol');
      insert(bob, 'B', 10);
      insert(carol, 'C', 20);
      expectBoth(alice, bob, carol);
    });

    test('Yjs replaces the ID of one host before its first edit', async () => {
      quiet();
      const { alice, bob, pause } = await fixed.pair(docx());
      pause();
      const carol = await fixed.joinDetached(alice, 'carol');
      const [update] = updatesTo(bob.ydoc, () => bob.ydoc.getMap('host').set('k', 1));
      Y.applyUpdate(carol.ydoc, update!);
      expect(carol.ydoc.clientID).not.toBe(5);
      insert(bob, 'B', 10);
      insert(carol, 'C', 20);
      expectBoth(alice, bob, carol);
    });

    test('one joins while the edit of the other waits for an update', async () => {
      quiet();
      const { alice, bob, pause } = await fixed.pair(docx());
      pause();
      const [, second] = updatesTo(bob.ydoc, () => {
        insert(bob, 'b', 10);
        insert(bob, 'B', 10);
        fixed.apply(bob, [
          {
            op: 'deleteText',
            paragraphId: fixed.paragraphIdAt(bob, 10),
            start: 1,
            end: 2,
          },
        ]);
      });
      const room = newDocument();
      Y.applyUpdate(room, Y.encodeStateAsUpdate(alice.ydoc));
      Y.applyUpdate(room, second!);
      expect(room.store.pendingStructs).not.toBeNull();
      const carol = await fixed.joinDetached({ ydoc: room } as Peer, 'carol');
      insert(carol, 'C', 20);
      expectBoth(alice, bob, carol);
    });

    test('the room arrives after the session starts', async () => {
      quiet();
      const { alice, bob, pause } = await fixed.pair(docx());
      pause();
      insert(bob, 'B', 10);
      const room = newDocument();
      room.clientID = 5;
      const joining = fixed.share({ ydoc: room } as Peer, 'carol');
      Y.applyUpdate(room, Y.encodeStateAsUpdate(bob.ydoc));
      const carol = await joining;
      insert(carol, 'C', 20);
      expectBoth(alice, bob, carol);
    });
  });

  describe('somebody writes with the ID of a session', () => {
    /** Run `edit` as an undo step of its own. */
    function step(bob: Peer, edit: () => void): void {
      const group = bob.room.session.beginUndoGroup();
      edit();
      group.end();
    }

    /** Bob typed B, and nobody sends anything. */
    async function start() {
      const notices = spyOn(console, 'log').mockImplementation(() => {});
      cleanups.push(() => notices.mockRestore());
      const { alice, bob, pause } = await harness.pair(docx());
      type(bob, 'B');
      pause();
      return { alice, bob };
    }

    /** Somebody writes with bob's ID now. The result brings that to bob. */
    function forge(bob: Peer): () => void {
      const other = newDocument();
      Y.applyUpdate(other, Y.encodeStateAsUpdate(bob.ydoc));
      other.clientID = [...bob.ydoc.store.clients.keys()].find(
        (client) => hostOfSession(client) === bob.ydoc.clientID
      )!;
      const [update] = updatesTo(other, () => other.getMap('host').set('k', 1));
      return () => Y.applyUpdate(bob.ydoc, update!, 'relay');
    }

    /** Everybody and a new reader have `typed`, by line, and the entry of somebody else. */
    async function expectShared(alice: Peer, bob: Peer, typed: Readonly<Record<number, string>>) {
      Y.applyUpdate(alice.ydoc, Y.encodeStateAsUpdate(bob.ydoc), 'relay');
      const lines = LINES.map((line, index) => `${typed[index] ?? ''}${line}`);
      const late = await harness.joinDetached(bob, 'late');
      for (const peer of [alice, bob, late]) {
        expect(peer.room.session.status()).not.toBe('error');
        expect(texts(peer)).toEqual(lines);
        expect(saved(peer.ydoc)).toEqual(lines);
      }
      expect(bob.ydoc.getMap('host').get('k')).toBe(1);
    }

    const schedules: readonly (readonly [string, (bob: Peer, receive: () => void) => void])[] = [
      [
        'before an edit',
        (bob, receive) => {
          receive();
          type(bob, 'C', 20);
        },
      ],
      [
        'and a host edits in the same transaction',
        (bob, receive) =>
          bob.ydoc.transact(() => {
            receive();
            type(bob, 'C', 20);
          }),
      ],
      [
        'and an observer of a host edits',
        (bob, receive) => {
          bob.ydoc.getMap('host').observe(() => type(bob, 'C', 20));
          receive();
        },
      ],
    ];

    test.each(schedules)('%s: the session takes another ID', async (_, run) => {
      const { alice, bob } = await start();
      run(bob, forge(bob));
      await expectShared(alice, bob, { 10: 'B', 20: 'C' });
      step(bob, () => type(bob, 'D', 30));
      expect(bob.room.session.undo()).toBe(true);
      await expectShared(alice, bob, { 10: 'B', 20: 'C' });
    });

    test('and a host undoes in the same transaction: the undo marks what it restores', async () => {
      const marks = async (within: (bob: Peer, receive: () => void) => void) => {
        const { alice, bob } = await start();
        const paragraphId = harness.paragraphIdAt(bob, 20);
        // A clock that the few items of the undo do not reach.
        step(bob, () => type(bob, 'typed '.repeat(50), 30));
        step(bob, () => harness.apply(bob, [{ op: 'deleteText', paragraphId, start: 0, end: 5 }]));
        within(bob, forge(bob));
        await expectShared(alice, bob, { 10: 'B', 30: 'typed '.repeat(50) });
        return recordsOf(bob).getMap(TEXT_MARKS_KEY).size;
      };
      const undo = (bob: Peer) => expect(bob.room.session.undo()).toBe(true);
      const apart = await marks((bob, receive) => (receive(), undo(bob)));
      expect(apart).toBeGreaterThan(0);
      expect(await marks((bob, receive) => bob.ydoc.transact(() => (receive(), undo(bob))))).toBe(
        apart
      );
    });

    test('and Yjs replaces it: the session does not write with the ID of a host', async () => {
      const { alice, bob } = await start();
      forge(bob)();
      recordsOf(bob).clientID = 7;
      type(bob, 'C', 20);
      expect(bob.ydoc.store.clients.has(7)).toBe(false);
      await expectShared(alice, bob, { 10: 'B', 20: 'C' });
    });

    const onTheWay: readonly (readonly [string, (bob: Peer) => Y.Doc])[] = [
      ['afterTransaction', recordsOf],
      ...START_EVENTS.map((event) => [event, (bob: Peer) => bob.ydoc] as const),
    ];

    test.each(onTheWay)('on %s of an edit: the session ends with an error', async (event, of) => {
      const { alice, bob } = await start();
      of(bob).once(event as 'afterTransaction', forge(bob));
      type(bob, 'C', 20);
      expectEnded(alice, bob);
      // The author still has the text that nobody else received.
      expect(texts(bob)[20]).toBe(`C${LINES[20]}`);
    });

    test('on the way of an undo: the session ends with an error', async () => {
      const { alice, bob } = await start();
      const paragraphId = harness.paragraphIdAt(bob, 20);
      step(bob, () => harness.apply(bob, [{ op: 'deleteText', paragraphId, start: 0, end: 5 }]));
      bob.ydoc.once('beforeTransaction', forge(bob));
      bob.room.session.undo();
      expectEnded(alice, bob);
      expect(texts(bob)[20]).toBe(LINES[20]!);
      expect(texts(alice)[20]).toBe(LINES[20]!.slice(5));
    });

    /** Bob's session ended, and nobody received a part of its change. */
    function expectEnded(alice: Peer, bob: Peer): void {
      expect(bob.room.session.statusSnapshot()).toMatchObject({
        status: 'error',
        reason: { code: 'invalid-baseline' },
      });
      Y.applyUpdate(alice.ydoc, Y.encodeStateAsUpdate(bob.ydoc), 'relay');
      expect(alice.room.session.status()).not.toBe('error');
      expect(saved(bob.ydoc)).toEqual(texts(alice));
    }
  });
});
