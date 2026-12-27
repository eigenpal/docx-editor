/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The baseline of a compact room comes from the room, so any participant can have written it.
// It must give back the seed's records exactly, and a damaged or hostile one must be refused
// with a code, in bounded time and memory, before a session shows any of it.
import { afterEach, describe, expect, test } from 'bun:test';
import * as Y from 'yjs';
import { packBaseline, unpackBaseline } from '../compact/baseline.ts';
import { PACKAGE_BASELINE_KEY } from '../compact/bridge.ts';
import { ByteReader, ByteWriter, deflate, inflateWithin } from '../compact/bytes.ts';
import { SeedLayout, isBaselineClient } from '../compact/layout.ts';
import { readCollaborationDocument } from '../document-read.ts';
import { CollaborationSchemaError } from '../errors.ts';
import { createCollaborationState } from '../server-document.ts';
import { createPeerHarness, nodeText, zipDocument, type Peer } from './document-peer-support.ts';
import { collectKind, loadPackage } from './document-support.ts';
import { recordsUpdate } from './room-records-support.ts';

const DOCUMENT_ID = 'compact-baseline-1234567890';
const LINES = Array.from({ length: 80 }, (_, index) => `Line ${index} 🙂 of the agreement`);
const docx = () =>
  zipDocument(LINES.map((text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join(''));

const harness = createPeerHarness(DOCUMENT_ID);
const documents: Y.Doc[] = [];
afterEach(() => {
  harness.cleanup();
  for (const document of documents.splice(0)) document.destroy();
});

function newDocument(): Y.Doc {
  const document = new Y.Doc();
  documents.push(document);
  return document;
}

const seeded = createCollaborationState(docx(), { documentId: DOCUMENT_ID });

/** A new room, and a copy of its baseline. */
async function seededRoom(): Promise<{ room: Y.Doc; baseline: Uint8Array }> {
  const room = newDocument();
  Y.applyUpdate(room, await seeded);
  return { room, baseline: (room.getMap(PACKAGE_BASELINE_KEY).get('v1') as Uint8Array).slice() };
}

const saved = (room: Y.Doc) =>
  collectKind(loadPackage(readCollaborationDocument(room)), 'paragraph').map(nodeText);

/** The layout and records of a baseline, inflated. */
function partsOf(baseline: Uint8Array): { layout: Uint8Array; records: Uint8Array } {
  const reader = new ByteReader(baseline);
  const layout = inflateWithin(reader.sized(), 2 ** 24);
  return { layout, records: inflateWithin(reader.rest(), 2 ** 24) };
}

const baselineOf = (parts: { layout: Uint8Array; records: Uint8Array }) =>
  new ByteWriter().sized(deflate(parts.layout)).raw(deflate(parts.records)).done();

const layoutOf = (...numbers: number[]) => {
  const writer = new ByteWriter();
  for (const number of numbers) writer.uint(number);
  return writer.done();
};

/** A version 2 update as a baseline holds it, with an empty string column. */
function recordsOfUpdate(encoder: Y.UpdateEncoderV2): Uint8Array {
  const reader = new ByteReader(encoder.toUint8Array());
  const records = new ByteWriter().uint(reader.uint());
  for (let column = 0; column < 9; column += 1) {
    const bytes = reader.sized();
    const empty = new Uint8Array();
    records.sized(
      column === 5 ? new ByteWriter().sized(empty).sized(empty).sized(empty).done() : bytes
    );
  }
  return records.raw(reader.rest()).done();
}

const SEED = 2 ** 33;

test('a baseline gives back every record, and packs to the same bytes again', async () => {
  const { baseline } = await seededRoom();
  const first = newDocument();
  const layout = unpackBaseline(baseline, first);
  expect([...first.store.clients.keys()]).toEqual([layout.seed]);
  const again = packBaseline(first, layout);
  expect(Buffer.from(again).equals(Buffer.from(baseline))).toBe(true);
  const second = newDocument();
  unpackBaseline(again, second);
  expect(Y.encodeStateAsUpdate(second)).toEqual(Y.encodeStateAsUpdate(first));
});

test('no group names an item of another, so a participant can add one alone', async () => {
  const cell = (text: string) => `<w:tc><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
  const rows = LINES.map((text) => `<w:tr>${cell(text)}${cell('')}</w:tr>`).join('');
  const room = newDocument();
  Y.applyUpdate(
    room,
    await createCollaborationState(zipDocument(`<w:tbl>${rows}</w:tbl><w:p/><w:sectPr/>`), {
      documentId: DOCUMENT_ID,
    })
  );
  const records = newDocument();
  const layout = unpackBaseline(room.getMap(PACKAGE_BASELINE_KEY).get('v1') as Uint8Array, records);
  const groups = new Set<number>();
  for (const item of records.store.clients.get(layout.seed)!) {
    if (!(item instanceof Y.Item)) continue;
    const { client } = layout.toRoom(item.id);
    groups.add(client);
    const { _item: parent } = item.parent as Y.AbstractType<unknown>;
    for (const id of [item.origin, item.rightOrigin, parent?.id]) {
      if (id) expect(layout.toRoom(id).client).toBe(client);
    }
  }
  expect(groups.size).toBeGreaterThan(10);
});

test('each clock of a seed has one place in the room, and maps back to itself', async () => {
  const { baseline } = await seededRoom();
  const layout = unpackBaseline(baseline, newDocument());
  const places = new Set<string>();
  for (let clock = 0; clock < layout.end; clock += 1) {
    const place = layout.toRoom(Y.createID(layout.seed, clock));
    expect(layout.isGroup(place.client)).toBe(true);
    places.add(`${place.client}:${place.clock}`);
    expect(layout.toSession(place)).toEqual(Y.createID(layout.seed, clock));
  }
  expect(places.size).toBe(layout.end);
  // Ranges cover the same clocks as the IDs one by one.
  let covered = 0;
  for (const range of layout.rangesInRoom(layout.seed, 0, layout.end)) {
    for (const back of layout.rangesInSession(range.client, range.clock, range.length)) {
      expect(back.clock).toBe(covered);
      covered += back.length;
    }
  }
  expect(covered).toBe(layout.end);
});

describe('a baseline nobody can read', () => {
  const refused: [name: string, make: (baseline: Uint8Array) => unknown, reason: RegExp][] = [
    ['is not bytes', () => 'text', /type/],
    ['is empty', () => new Uint8Array(), /truncated/],
    ['ends early', (baseline) => baseline.slice(0, -40), /truncated|compression/],
    [
      'inflates past its limit',
      (baseline) => baselineOf({ ...partsOf(baseline), layout: new Uint8Array(33 * 1024 * 1024) }),
      /too-large/,
    ],
    [
      "uses a participant's ID",
      (baseline) => baselineOf({ ...partsOf(baseline), layout: layoutOf(7, 1, 1, 0, 1) }),
      /client/,
    ],
    [
      'names more runs than it holds',
      (baseline) => baselineOf({ ...partsOf(baseline), layout: layoutOf(SEED, 9, 2 ** 40, 0, 9) }),
      /range/,
    ],
    [
      'names a group outside its IDs',
      (baseline) => baselineOf({ ...partsOf(baseline), layout: layoutOf(SEED, 9, 1, 2 ** 20, 9) }),
      /group/,
    ],
    [
      'has a layout of another length than its records',
      (baseline) => baselineOf({ ...partsOf(baseline), layout: layoutOf(SEED, 9, 1, 0, 9) }),
      /client|records/,
    ],
    [
      'repeats one record without end',
      () => {
        const encoder = new Y.UpdateEncoderV2();
        const count = 2 ** 31;
        const rest = new ByteWriter().uint(1).uint(count);
        encoder.writeClient(SEED);
        encoder.writeInfo(0);
        encoder.writeLen(1);
        Object.assign(encoder.infoEncoder, { count });
        Object.assign(encoder.lenEncoder, { count });
        encoder.restEncoder.cbuf = new Uint8Array(rest.uint(0).uint(0).done());
        encoder.restEncoder.cpos = encoder.restEncoder.cbuf.length;
        return baselineOf({
          layout: layoutOf(SEED, 9, 1, 0, 9),
          records: recordsOfUpdate(encoder),
        });
      },
      /records/,
    ],
  ];

  test.each(refused)('%s: a reader refuses the room', async (_, make, reason) => {
    const { room, baseline } = await seededRoom();
    room.getMap(PACKAGE_BASELINE_KEY).set('v1', make(baseline));
    const before = Y.encodeStateAsUpdate(room);
    const started = performance.now();
    let failure: unknown;
    try {
      readCollaborationDocument(room);
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(CollaborationSchemaError);
    expect((failure as CollaborationSchemaError).code).toBe('invalid-baseline');
    expect((failure as CollaborationSchemaError).message).toMatch(reason);
    expect(performance.now() - started).toBeLessThan(5_000);
    expect(Y.encodeStateAsUpdate(room)).toEqual(before);
  });

  test('one damaged bit anywhere never keeps a reader busy or writes to the room', async () => {
    const { baseline } = await seededRoom();
    const parts = partsOf(baseline);
    let state = 1;
    const random = (below: number) => {
      state = (state * 48_271) % 2_147_483_647;
      return state % below;
    };
    let refusals = 0;
    for (let round = 0; round < 200; round += 1) {
      const damaged = { layout: parts.layout.slice(), records: parts.records.slice() };
      const target = round % 4 === 0 ? damaged.layout : damaged.records;
      target[random(target.length)]! ^= 1 << random(8);
      const { room } = await seededRoom();
      room.getMap(PACKAGE_BASELINE_KEY).set('v1', baselineOf(damaged));
      const before = Y.encodeStateVector(room);
      const started = performance.now();
      try {
        // A changed letter of the text is a valid baseline of another document.
        readCollaborationDocument(room);
      } catch {
        refusals += 1;
      }
      expect(performance.now() - started).toBeLessThan(2_000);
      expect(Y.encodeStateVector(room)).toEqual(before);
    }
    expect(refusals).toBeGreaterThan(50);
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

  /** Text in a root of its own under `client`, from `clock` on. */
  function foreign(client: number, clock: number): Uint8Array {
    const writer = newDocument();
    writer.clientID = client;
    writer.getText('foreign').insert(0, 'x'.repeat(clock + 3));
    return Y.encodeStateAsUpdate(writer, new Uint8Array([1, ...layoutOf(client, clock)]));
  }

  const type = (peer: Peer, text: string) =>
    harness.apply(peer, [
      { op: 'insertText', paragraphId: harness.paragraphIdAt(peer, 10), offset: 0, text },
    ]);

  test("past the group's end: editing and saving continue", async () => {
    const { alice, bob } = await harness.pair(docx());
    const { group } = editOf(alice.ydoc);
    type(alice, 'A');
    const clock = Y.getState(alice.ydoc.store, group);
    Y.applyUpdate(alice.ydoc, foreign(group, clock));
    expect(Y.getState(bob.ydoc.store, group)).toBe(clock + 3);
    type(bob, 'B');
    const carol = await harness.join(alice, 'carol');
    type(carol, 'C');
    harness.expectConverged(alice, bob);
    harness.expectConverged(alice, carol);
    for (const { ydoc } of [alice, bob, carol]) expect(saved(ydoc)[10]).toBe(`CBA${LINES[10]}`);
  });

  test('in place of its first items: everyone is refused, also who joins later', async () => {
    const { alice, bob } = await harness.pair(docx());
    Y.applyUpdate(alice.ydoc, foreign(editOf(alice.ydoc).group, 0));
    for (const { room } of [alice, bob]) {
      expect(room.session.status()).toBe('error');
      expect(room.session.statusSnapshot().reason).toMatchObject({ code: 'invalid-baseline' });
    }
    await expect(harness.join(alice, 'carol')).rejects.toMatchObject({ code: 'invalid-baseline' });
    expect(() => readCollaborationDocument(alice.ydoc)).toThrow('invalid-baseline');
  });
});

test('a layout must cover its seed without gaps', () => {
  const read = (...numbers: number[]) => SeedLayout.read(new ByteReader(layoutOf(...numbers)));
  expect(read(SEED, 9, 2, 0, 1, 4, 5).end).toBe(9);
  expect(() => read(SEED, 9, 2, 0, 1, 4, 4)).toThrow('range');
  expect(() => read(SEED, 9, 2, 0, 1, 9, 0)).toThrow('range');
  expect(() => read(SEED, 2 ** 40, 1, 0, 2 ** 40)).toThrow('range');
  expect(() => read(SEED + 1, 9, 1, 0, 9)).toThrow('client');
  expect(() => read(SEED, 9, 2, 0)).toThrow();
});
