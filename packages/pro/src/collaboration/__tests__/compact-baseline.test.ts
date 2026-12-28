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
import { RoomChange, SeedLayout } from '../compact/layout.ts';
import { readCollaborationDocument } from '../document-read.ts';
import { CollaborationSchemaError } from '../errors.ts';
import { createCollaborationState } from '../server-document.ts';
import { zipDocument } from './document-peer-support.ts';

const DOCUMENT_ID = 'compact-baseline-1234567890';
const LINES = Array.from({ length: 80 }, (_, index) => `Line ${index} 🙂 of the agreement`);
const docx = () =>
  zipDocument(LINES.map((text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join(''));

const documents: Y.Doc[] = [];
afterEach(() => {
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

/** The string column of a baseline: `count` strings of `length` units that repeat the first. */
function repeatedStrings(length: number, count: number): Uint8Array {
  // Yjs writes a repeated length with a flag, its low 6 bits, and then the count less two.
  const high = Math.floor(length / 64);
  const lengths = new ByteWriter().uint((length % 64) + 64 + high * 128).uint(count - 2);
  const empty = new Uint8Array();
  return new ByteWriter().sized(empty).sized(empty).sized(empty).raw(lengths.done()).done();
}

/** The string column of a version 2 update as a baseline holds it: no string repeats another. */
function wholeStrings(column: Uint8Array): Uint8Array {
  const reader = new ByteReader(column);
  const text = reader.sized();
  // One number for each string: the text has at least as many bytes, except in a small update.
  const none = new Uint8Array(Math.max(1_000, text.length));
  return new ByteWriter().sized(none).sized(none).sized(text).raw(reader.rest()).done();
}

/** A version 2 update as a baseline holds it. */
function recordsOfUpdate(update: Uint8Array, strings = wholeStrings): Uint8Array {
  const reader = new ByteReader(update);
  const records = new ByteWriter().uint(reader.uint());
  for (let column = 0; column < 9; column += 1) {
    const bytes = reader.sized();
    records.sized(column === 5 ? strings(bytes) : bytes);
  }
  return records.raw(reader.rest()).done();
}

/**
 * A baseline that repeats one item with a shared type `count` times. The encoding holds each
 * value with a count, so the size does not depend on `count`.
 */
function repeatedType(count: number): Uint8Array {
  const encoder = new Y.UpdateEncoderV2();
  encoder.writeClient(SEED);
  encoder.writeInfo(128 + 7);
  encoder.writeLeftID(Y.createID(SEED, 0));
  encoder.writeTypeRef(1);
  for (const column of [
    'infoEncoder',
    'clientEncoder',
    'leftClockEncoder',
    'typeRefEncoder',
  ] as const) {
    Object.assign(encoder[column], { count });
  }
  const rest = new ByteWriter().uint(1).uint(count).uint(0).uint(0).done();
  encoder.restEncoder.cbuf = new Uint8Array(rest);
  encoder.restEncoder.cpos = rest.length;
  return baselineOf({
    layout: layoutOf(SEED, count, 1, 0, count),
    records: recordsOfUpdate(encoder.toUint8Array()),
  });
}

/** What one item of a written seed holds, and where: beside others, or in a root or a map. */
interface Written {
  readonly content: Y.Item['content'];
  readonly after?: number | Y.ID;
  readonly before?: number;
  readonly root?: string;
  readonly key?: string;
}

const text = (value: string) => new Y.ContentString(value);

interface WrittenOptions {
  readonly deletes?: number;
  /** The group of each run, and how many clocks it has. One run has them all without this. */
  readonly runs?: readonly (readonly [group: number, length: number])[];
}

/** A baseline of items that nobody's Yjs wrote, in the order of their clocks. */
function writtenSeed(
  items: readonly Written[],
  { deletes = 0, runs }: WrittenOptions = {}
): Uint8Array {
  let clock = 0;
  const structs = items.map(({ content, after, before, root = 'root', key = null }) => {
    const id = Y.createID(SEED, clock);
    clock += content.getLength();
    const [origin, rightOrigin] = [after, before].map((at) =>
      typeof at === 'number' ? Y.createID(SEED, at) : (at ?? null)
    ) as [Y.ID | null, Y.ID | null];
    // Yjs writes the name of a root in place of the type.
    const parent = root as unknown as Y.Item['parent'];
    return new Y.Item(id, null, origin, null, rightOrigin, parent, key, content);
  });
  const change = new RoomChange((id) => id);
  change.section(
    SEED,
    0,
    structs.map((item) => [item, 0, item.length])
  );
  if (deletes > 0) change.delete({ client: SEED, clock: 0, length: deletes });
  const divided = runs ?? [[0, clock] as const];
  return baselineOf({
    layout: layoutOf(
      SEED,
      clock,
      divided.length,
      ...divided.map(([group]) => group),
      ...divided.map(([, length]) => length)
    ),
    records: recordsOfUpdate(Y.convertUpdateFormatV1ToV2(change.update())),
  });
}

/** A baseline with a format whose name is a number that no name in the update has. */
function unnamedFormat(): Uint8Array {
  const encoder = new Y.UpdateEncoderV2();
  const rest = new ByteWriter().uint(1).uint(1);
  encoder.writeClient(SEED);
  encoder.writeInfo(6);
  encoder.writeParentInfo(true);
  encoder.writeString('root');
  encoder.keyClockEncoder.write(-7);
  // The clock, `null` as the value, and no deletions.
  const bytes = rest
    .uint(0)
    .raw(new Uint8Array([126]))
    .uint(0)
    .done();
  encoder.restEncoder.cbuf = new Uint8Array(bytes);
  encoder.restEncoder.cpos = bytes.length;
  return baselineOf({
    layout: layoutOf(SEED, 1, 1, 0, 1),
    records: recordsOfUpdate(encoder.toUint8Array()),
  });
}

/** A baseline of `count` formats in a row, as a text with many formatted runs has them. */
function manyFormats(count: number): Uint8Array {
  const encoder = new Y.UpdateEncoderV2();
  const rest = new ByteWriter().uint(1).uint(count).uint(0);
  encoder.writeClient(SEED);
  encoder.writeInfo(6);
  encoder.writeParentInfo(true);
  encoder.writeString('r');
  encoder.writeKey('b');
  for (let clock = 1; clock < count; clock += 1) {
    encoder.writeInfo(128 + 6);
    encoder.writeLeftID(Y.createID(SEED, clock - 1));
    encoder.writeKey('b');
  }
  // `null` as each value, and no deletions.
  const bytes = rest.raw(new Uint8Array(count).fill(126)).uint(0).done();
  encoder.restEncoder.cbuf = new Uint8Array(bytes);
  encoder.restEncoder.cpos = bytes.length;
  return baselineOf({
    layout: layoutOf(SEED, count, 1, 0, count),
    records: recordsOfUpdate(encoder.toUint8Array()),
  });
}

const SEED = 2 ** 33;
const EMPTY_UPDATE = new Y.UpdateEncoderV2().toUint8Array();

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

/** Every link and count that Yjs keeps for the records that `client` wrote to `document`. */
function shapeOf(document: Y.Doc, client: number): unknown {
  const at = (item: Y.Item | null | undefined) => item?.id.clock ?? null;
  const shapeOfType = (type: Pick<Y.AbstractType<never>, '_start' | '_length' | '_map'>) => [
    at(type._start),
    type._length,
    [...type._map].map(([key, item]) => [key, at(item)]),
  ];
  const rootNames = new Map<unknown, string>();
  for (const [name, type] of document.share) rootNames.set(type, name);
  return {
    roots: [...document.share].map(([name, type]) => [name, shapeOfType(type)]),
    items: (document.store.clients.get(client) as Y.Item[]).map((item) => {
      const { id, length, origin, rightOrigin, parentSub, countable, deleted, content } = item;
      const parent = item.parent as Y.AbstractType<unknown>;
      return {
        ...{ clock: id.clock, length, origin, rightOrigin, parentSub, countable, deleted },
        neighbours: [at(item.left), at(item.right)],
        parent: rootNames.get(parent) ?? at(parent._item),
        content:
          content instanceof Y.ContentType
            ? [content.type.constructor.name, at(content.type._item), shapeOfType(content.type)]
            : content,
      };
    }),
  };
}

test('a reader puts every record where Yjs would', async () => {
  const written = newDocument();
  written.clientID = SEED;
  const long = 'x'.repeat(200);
  written.transact(() => {
    const nodes = written.getMap<Y.Map<unknown>>('nodes');
    for (let index = 0; index < 40; index += 1) {
      const node = new Y.Map<unknown>();
      nodes.set(`node ${index} é`, node);
      node.set(
        'children',
        Y.Array.from<never>([`a${index}`, `ü${index}`, long, '', null, true, 1.5, 300] as never[])
      );
      const shown = new Y.Text();
      node.set('text', shown);
      shown.insert(0, `Line ${index} 🙂`, { bold: true });
      shown.insertEmbed(shown.length, { id: `é${index}`, run: index });
      shown.insertEmbed(0, { id: long }, { bold: null });
      shown.insert(shown.length, long, { italic: 'ø' });
    }
    written.getArray('order').push(['first']);
    written.getArray('order').insert(0, ['before it']);
  });
  const end = Y.getState(written.store, SEED);
  const single = packBaseline(written, new SeedLayout(SEED, [{ start: 0, group: 0 }], end));
  const { baseline } = await seededRoom();
  for (const packed of [single, baseline]) {
    const [read, byYjs] = [newDocument(), newDocument()];
    const { seed } = unpackBaseline(packed, read);
    Y.applyUpdate(byYjs, Y.encodeStateAsUpdate(read));
    expect(shapeOf(read, seed)).toEqual(shapeOf(byYjs, seed));
  }
  const read = newDocument();
  unpackBaseline(single, read);
  expect(Y.encodeStateAsUpdate(read)).toEqual(Y.encodeStateAsUpdate(written));
  expect(read.getMap('nodes').toJSON()).toEqual(written.getMap('nodes').toJSON());
  expect(read.getArray('order').toArray()).toEqual(['before it', 'first']);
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
    ['repeats one shared type without end', () => repeatedType(2 ** 27), /too-large/],
    [
      'repeats one string without end',
      () =>
        baselineOf({
          layout: layoutOf(SEED, 9, 1, 0, 9),
          records: recordsOfUpdate(EMPTY_UPDATE, () => repeatedStrings(0, 2 ** 40)),
        }),
      /too-large/,
    ],
    [
      'repeats one long string',
      () =>
        baselineOf({
          layout: layoutOf(SEED, 9, 1, 0, 9),
          records: recordsOfUpdate(EMPTY_UPDATE, () => repeatedStrings(2 ** 20, 2 ** 12)),
        }),
      /too-large/,
    ],
    [
      'divides its records into more runs than a document has',
      (baseline) => {
        const count = 2 ** 19 + 1;
        const layout = new ByteWriter().uint(SEED).uint(count).uint(count);
        for (let run = 0; run < count; run += 1) layout.uint(run % 2);
        layout.raw(new Uint8Array(count).fill(1));
        return baselineOf({ ...partsOf(baseline), layout: layout.done() });
      },
      /range/,
    ],
    // Yjs would search among the items it holds for the place of each of these.
    [
      'places items where others are',
      () =>
        writtenSeed([
          { content: text('a') },
          { content: text('b'), before: 0 },
          { content: text('c'), before: 0 },
        ]),
      /order/,
    ],
    [
      'names the middle of an item',
      () =>
        writtenSeed([
          { content: text('abc') },
          { content: new Y.ContentFormat('b', 1), after: 1, before: 2 },
        ]),
      /order/,
    ],
    [
      'holds one text in two items',
      () => writtenSeed([{ content: text('ab') }, { content: text('c'), after: 1 }]),
      /order/,
    ],
    [
      'sets a key of a map twice',
      () =>
        writtenSeed([
          { content: new Y.ContentAny([1]), key: 'a' },
          { content: new Y.ContentAny([2]), key: 'a' },
        ]),
      /order/,
    ],
    [
      'names an item it does not hold',
      () => writtenSeed([{ content: text('a'), after: 7 }]),
      /order|unreadable/,
    ],
    [
      'has more roots than a room',
      () =>
        writtenSeed(
          Array.from({ length: 65 }, (_, root) => ({ content: text('a'), root: `root ${root}` }))
        ),
      /too-large/,
    ],
    // What no seed holds, and what costs a reader far more memory than its bytes.
    [
      'holds a document',
      () => writtenSeed([{ content: new Y.ContentDoc(new Y.Doc()) }]),
      /content/,
    ],
    [
      'holds an XML type',
      () => writtenSeed([{ content: new Y.ContentType(new Y.XmlFragment()) }]),
      /content/,
    ],
    ['holds a list of values', () => writtenSeed([{ content: new Y.ContentAny([[]]) }]), /content/],
    [
      'holds an object within an embed',
      () => writtenSeed([{ content: new Y.ContentEmbed({ n: {} }) }]),
      /content/,
    ],
    ['holds deleted items', () => writtenSeed([{ content: new Y.ContentDeleted(9) }]), /content/],
    [
      'deletes its own items',
      () => writtenSeed([{ content: text('abc') }], { deletes: 2 }),
      /content/,
    ],
    // What a session could read, but not write back to the room with its first edit.
    [
      'begins a group inside an item',
      () =>
        writtenSeed([{ content: text('abc') }], {
          runs: [
            [0, 1],
            [1, 2],
          ],
        }),
      /split/,
    ],
    [
      'names an item of another group',
      () =>
        writtenSeed([{ content: text('a') }, { content: new Y.ContentEmbed({ n: 1 }), after: 0 }], {
          runs: [
            [0, 1],
            [1, 1],
          ],
        }),
      /group/,
    ],
    [
      'names an item of a participant',
      () => writtenSeed([{ content: text('a'), after: Y.createID(7, 0) }]),
      /group/,
    ],
    [
      'holds a value that is not JSON',
      () => writtenSeed([{ content: new Y.ContentAny([undefined]) }]),
      /content/,
    ],
    ['holds a large integer', () => writtenSeed([{ content: new Y.ContentAny([5n]) }]), /content/],
    ['holds a format without a name', () => unnamedFormat(), /content/],
    [
      'holds an embed of many fields',
      () =>
        writtenSeed([
          {
            content: new Y.ContentEmbed(
              Object.fromEntries(Array.from({ length: 9 }, (_, field) => [`f${field}`, 1]))
            ),
          },
        ]),
      /content/,
    ],
  ];

  test('while one that a seed can write is read', () => {
    const document = newDocument();
    const { end } = unpackBaseline(
      writtenSeed([
        { content: text('ab') },
        { content: new Y.ContentEmbed({ n: 'node', r: 1 }), after: 1 },
        { content: text('c'), before: 0 },
        { content: new Y.ContentFormat('b', 1), after: 2 },
        { content: new Y.ContentAny(['value']), key: 'a' },
        { content: new Y.ContentType(new Y.Map()), root: 'other' },
      ]),
      document
    );
    expect(end).toBe(7);
    expect(document.getText('root').toString()).toBe('cab');
  });

  test('while one with the formats of 200,000 runs is read', () => {
    const count = 3_000_000;
    const document = newDocument();
    expect(unpackBaseline(manyFormats(count), document).end).toBe(count);
    expect(document.store.clients.get(SEED)).toHaveLength(count);
  });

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

test('a layout must cover its seed without gaps', () => {
  const read = (...numbers: number[]) => SeedLayout.read(new ByteReader(layoutOf(...numbers)));
  expect(read(SEED, 9, 2, 0, 1, 4, 5).end).toBe(9);
  expect(() => read(SEED, 9, 2, 0, 1, 4, 4)).toThrow('range');
  expect(() => read(SEED, 9, 2, 0, 1, 9, 0)).toThrow('range');
  expect(() => read(SEED, 2 ** 40, 1, 0, 2 ** 40)).toThrow('range');
  expect(() => read(SEED + 1, 9, 1, 0, 9)).toThrow('client');
  expect(() => read(SEED, 9, 2, 0)).toThrow();
});

test('a seed that no reader would take is refused before anybody shares it', () => {
  const runs = Array.from({ length: 2 ** 19 + 1 }, (_, start) => ({ start, group: start % 2 }));
  const layout = new SeedLayout(SEED, runs, runs.length);
  expect(() => layout.write(new ByteWriter())).toThrow('too-large');
  const pack = (write: (text: Y.Text) => void) => {
    const document = newDocument();
    document.clientID = SEED;
    const text = document.getText('root');
    text.insert(0, 'abc');
    write(text);
    const end = Y.getState(document.store, SEED);
    return packBaseline(document, new SeedLayout(SEED, [{ start: 0, group: 0 }], end));
  };
  expect(() => pack((text) => text.insertEmbed(3, { n: 'node' }))).not.toThrow();
  // Yjs divides a text to write into the middle of it.
  expect(() => pack((text) => text.insertEmbed(1, { n: 'node' }))).toThrow('order');
  expect(() => pack((text) => text.delete(0, 3))).toThrow('content');
});
