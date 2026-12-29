/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Compare the interval reader with a new reader from persisted bytes.
// w:p (CT_P, ECMA-376 Part 1 §17.3.1.22), w:r (CT_R, §17.3.2.25),
// w:t (CT_Text, §17.3.3.31), final w:sectPr (CT_SectPr, §17.6.17).
import { recordsUpdate } from './room-records-support.ts';
import { afterEach, expect, test } from 'bun:test';
import { readOoxmlPackage } from '@docx-editor.dev/core/store';
import * as Y from 'yjs';
import { intervalRoomCheck, readCollaborationDocument } from '../document-read.ts';
import { materializedNodeReads, materializedPassCounts } from '../document/materialize-freeze.ts';
import { INLINE_FIELD } from '../document/paragraph-text.ts';
import { PACKAGE_META_KEY, PACKAGE_NODES_KEY, readNodeShell } from '../document/schema.ts';
import { RoomValidation } from '../room-validation.ts';
import { createPeerHarness, nodeText, walk, zipDocument } from './document-peer-support.ts';

const body = '<w:p><w:r><w:t>abc</w:t></w:r></w:p>'.repeat(8) + '<w:sectPr/>';
const harness = createPeerHarness(
  'interval-checks',
  { offlineEditing: true },
  { alice: 1, bob: 2 }
);
const documents = new Set<Y.Doc>();
const checks = new RoomValidation();

afterEach(() => {
  checks.clear();
  harness.cleanup();
  for (const document of documents) document.destroy();
  documents.clear();
});

function load(bytes: Uint8Array) {
  const document = new Y.Doc();
  documents.add(document);
  Y.applyUpdate(document, bytes);
  return document;
}

function readBack(document: Y.Doc) {
  const copy = load(Y.encodeStateAsUpdate(document));
  return readCollaborationDocument(copy);
}

test('after split redo, a typing group and its history reuse the unaffected paragraphs', async () => {
  const pair = await harness.pair(zipDocument(body));
  pair.pause();
  const { alice } = pair;
  const room = load(Y.encodeStateAsUpdate(alice.ydoc));
  function deliver(full: boolean, ...first: string[]) {
    const delta = Y.encodeStateAsUpdate(alice.ydoc, Y.encodeStateVector(room));
    Y.applyUpdate(room, delta);
    const before = materializedPassCounts().full;
    const bytes = Y.encodeStateAsUpdate(room).byteLength;
    const reads = materializedNodeReads();
    checks.check('one', room, bytes);
    expect(materializedPassCounts().full - before).toBe(full ? 1 : 0);
    if (!full) expect(materializedNodeReads() - reads).toBeLessThanOrEqual(1);
    const docx = readBack(room);
    expect(docx).toEqual(readCollaborationDocument(alice.ydoc));
    // Two readers can agree on the wrong side of a restored break.
    const loaded = readOoxmlPackage(docx);
    if (!loaded.ok) throw new Error(loaded.reason);
    const texts: string[] = [];
    walk(loaded.package.parts.get(loaded.package.mainDocumentPart)!.root, (node) => {
      if (node.kind === 'paragraph') texts.push(nodeText(node));
    });
    expect(texts).toEqual([...first, ...Array(7).fill('abc')]);
    Y.applyUpdate(room, delta);
    const duplicate = materializedPassCounts().full;
    checks.check('one', room, bytes);
    expect(materializedPassCounts().full).toBe(duplicate);
  }
  const start = alice.room.session.beginUndoGroup();
  harness.apply(alice, [
    { op: 'splitParagraph', paragraphId: harness.paragraphIdAt(alice, 0), offset: 2 },
  ]);
  start.end();
  deliver(true, 'ab', 'c');
  expect(alice.room.session.undo()).toBe(true);
  deliver(true, 'abc');
  expect(alice.room.session.redo()).toBe(true);
  deliver(true, 'ab', 'c');
  const type = alice.room.session.beginUndoGroup();
  harness.apply(alice, [
    { op: 'insertText', paragraphId: harness.paragraphIdAt(alice, 1), offset: 1, text: 'X' },
  ]);
  type.end();
  deliver(false, 'ab', 'cX');
  expect(alice.room.session.undo()).toBe(true);
  deliver(false, 'ab', 'c');
  expect(alice.room.session.redo()).toBe(true);
  deliver(false, 'ab', 'cX');
});

test('a mixed transaction cannot reuse the story reader after a metadata change', async () => {
  const { alice } = await harness.pair(zipDocument(body));
  const room = load(Y.encodeStateAsUpdate(alice.ydoc));
  const reader = intervalRoomCheck(room);
  try {
    expect(reader.validate()).toEqual(readBack(room));
    const edit = recordsUpdate(room, (records) => {
      const nodes = records.getMap<Y.Map<unknown>>(PACKAGE_NODES_KEY);
      const paragraph = [...nodes.values()].find(
        (node) => readNodeShell(node).kind === 'paragraph'
      )!;
      (paragraph.get(INLINE_FIELD) as Y.Text).insert(0, '!');
    });
    room.transact(() => {
      Y.applyUpdate(room, edit);
      room.getMap(PACKAGE_META_KEY).set('initialized', false);
    });
    expect(reader.appliesTo(room)).toBe(false);
    expect(() => readBack(room)).toThrow();
  } finally {
    reader.destroy();
  }
});

test('removing a paragraph from the shared map invalidates the cached representation', async () => {
  const { alice } = await harness.pair(zipDocument(body));
  const room = load(Y.encodeStateAsUpdate(alice.ydoc));
  const check = () => checks.check('one', room, Y.encodeStateAsUpdate(room).byteLength);
  check();
  Y.applyUpdate(
    room,
    recordsUpdate(room, (records) => {
      const nodes = records.getMap<Y.Map<unknown>>(PACKAGE_NODES_KEY);
      const [id] = [...nodes].find(([, node]) => readNodeShell(node).kind === 'paragraph')!;
      nodes.delete(id);
    })
  );
  expect(check).toThrow();
  expect(() => readBack(room)).toThrow();
});

test('failed admission forces a full check of the next store', async () => {
  const { alice } = await harness.pair(zipDocument(body));
  const bytes = Y.encodeStateAsUpdate(alice.ydoc);
  const room = load(bytes);
  const check = () => checks.check('one', room, Y.encodeStateAsUpdate(room).byteLength);
  checks.start('one', room, bytes.byteLength);
  const meta = room.getMap(PACKAGE_META_KEY);
  meta.set('initialized', false);
  expect(check).toThrow();
  meta.set('initialized', true);
  const before = materializedPassCounts().full;
  check();
  expect(materializedPassCounts().full).toBeGreaterThan(before);
  const after = materializedPassCounts().full;
  check();
  expect(materializedPassCounts().full).toBe(after);
});

for (const limit of ['rooms', 'encoded states'] as const) {
  test('eviction bounds ' + limit + ' without refusing a save', async () => {
    const { alice } = await harness.pair(zipDocument(body));
    const bytes = Y.encodeStateAsUpdate(alice.ydoc);
    // Charge a larger input size without allocating a large synthetic file.
    const charge = limit === 'rooms' ? bytes.byteLength : 16 * 1024 * 1024;
    const capacity = limit === 'rooms' ? 16 : 2;
    const rooms = Array.from({ length: capacity + 1 }, () => load(bytes));
    const fullPasses = (index: number) => {
      const before = materializedPassCounts().full;
      checks.check(String(index), rooms[index]!, charge);
      return materializedPassCounts().full - before;
    };
    for (let i = 0; i < capacity; i++) expect(fullPasses(i)).toBe(1);
    expect(fullPasses(0)).toBe(0);
    expect(fullPasses(capacity)).toBe(1);
    expect(fullPasses(0)).toBe(0);
    expect(fullPasses(1)).toBe(1);
    checks.clear();
    expect(fullPasses(0)).toBe(1);
    const oversized = 32 * 1024 * 1024 + 1;
    expect(checks.start('0', rooms[0]!, oversized)).toEqual(readBack(rooms[0]!));
    expect(fullPasses(0)).toBe(1);
  });
}
