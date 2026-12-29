/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Rows that split the same columns differently settle them from the cells that end at each
// edge: w:tcW (CT_TblWidth, ECMA-376 Part 1 §17.4.71) over w:gridSpan (CT_DecimalNumber,
// §17.4.17), as ST_TblLayoutType (§17.18.87) describes.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { paragraphTextOf } from '../../../../core/src/store/store/tree-ops.ts';
import { createFixedMeasurer } from '../../../../core/src/layout/fixed-measurer.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { checkPeers } from './document-form-peer-support.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('table-overlapping-widths-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const cell = (text: string, width: number, span = 1) =>
  `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>` +
  (span > 1 ? `<w:gridSpan w:val="${span}"/>` : '') +
  `</w:tcPr><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
const SOURCE =
  '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>' +
  '<w:tblGrid><w:gridCol w:w="1700"/><w:gridCol w:w="2000"/><w:gridCol w:w="1900"/></w:tblGrid>' +
  `<w:tr>${cell('Item', 3100, 2)}${cell('Code', 1900)}</w:tr>` +
  `<w:tr>${cell('Unit', 1700)}${cell('Note', 4500, 2)}</w:tr></w:tbl><w:p/>` +
  '<w:sectPr><w:pgSz w:w="9000" w:h="6000"/>' +
  '<w:pgMar w:left="600" w:right="600" w:top="600" w:bottom="600"/></w:sectPr>';

/** Two editors in one room, with the checks that every step repeats. */
async function openPair(source: string) {
  const peers = await harness.pair(zipDocument(source));
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    const editor = createDocxEditor({
      container: document.createElement('div'),
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
    editors.push(editor);
    return editor;
  }) as [Editor, Editor];
  const rows = (editor: Editor) => {
    const table = editor.surface!.layout().pages[0]!.fragments[0]!;
    if (table.kind !== 'table') throw Error('Missing table');
    return table.rows.map((row) => row.cells.map(({ box }) => Math.round(box.width * 20)));
  };
  const sync = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
  };
  const converge = () => {
    sync();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    expect(rows(bob)).toEqual(rows(alice));
  };
  const select = (editor: Editor, text: string) => {
    const { session } = editor.surface!;
    const paragraphId = session
      .paragraphIds()
      .find((id) => paragraphTextOf(session.part(), id) === text)!;
    const point = { paragraphId, offset: text.length };
    editor.surface!.setSelection({ anchor: point, head: point });
  };
  return { alice, bob, peers, rows, sync, converge, select };
}

test.each([14, 15])(
  'both editors settle columns from overlapping cells in mode %d',
  async (mode) => {
    await checkPeers(SOURCE, mode, [['Item', 'Code', 'Unit', 'Note']], {
      checkTable(table) {
        const widths = table.rows.map((row) => row.cells.map(({ box }) => box.width));
        for (const [index, expected] of [
          [155, 155],
          [85, 225],
        ].entries())
          for (const [column, width] of expected.entries())
            expect(widths[index]![column]).toBeCloseTo(width, 5);
      },
    });
  }
);

// Preferences of 150, 150 and 300pt over a 390pt text column. No cell measures the middle one.
const NARROWED =
  '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>' +
  '<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/><w:gridCol w:w="6000"/></w:tblGrid>' +
  `<w:tr>${cell('Item', 6000, 2)}${cell('Code', 6000)}</w:tr>` +
  `<w:tr>${cell('Unit', 3000)}${cell('Note', 9000, 2)}</w:tr></w:tbl><w:p/>` +
  SOURCE.slice(SOURCE.indexOf('<w:sectPr>'));

test.each([14, 15])(
  'both editors narrow a column that only spanning cells cover in mode %d',
  async (mode) => {
    const measurer = createFixedMeasurer(6, 14);
    await checkPeers(NARROWED, mode, [['Item', 'Code', 'Unit', 'Note']], {
      measurer,
      checkTable(table) {
        const [spanning, trailing] = table.rows[0]!.cells.map(({ box }) => box.width);
        const [first, rest] = table.rows[1]!.cells.map(({ box }) => box.width);
        const middle = spanning! - first!;
        expect(first! + rest!).toBeCloseTo(spanning! + trailing!, 5);
        expect(spanning! + trailing!).toBeLessThan(600);
        // The first two columns ask for the same width. The one without content gives more.
        expect(middle).toBeGreaterThan(1);
        expect(first! - middle).toBeGreaterThan(5);
      },
    });
  }
);

test('deleting a row converges with typing that takes room from the column across it', async () => {
  const { alice, bob, peers, rows, sync, converge, select } = await openPair(NARROWED);
  converge();
  const narrowed = rows(alice);
  expect(narrowed[0]![0]! - narrowed[1]![0]!).toBeLessThan(narrowed[1]![0]!);

  peers.pause();
  select(alice, 'Item');
  select(bob, 'Unit');
  expect(alice.exec({ type: 'deleteRow' }).ok).toBe(true);
  bob.surface!.type('W'.repeat(24));
  sync();
  // The word widens its own column, and the column that only spans cover gives way.
  const widened = rows(bob);
  expect(widened[1]![0]!).toBeGreaterThan(narrowed[1]![0]!);
  expect(widened[0]![0]! - widened[1]![0]!).toBeLessThan(narrowed[0]![0]! - narrowed[1]![0]!);
  peers.resume();
  converge();
  expect(rows(alice)).toHaveLength(1);

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(rows(alice)).toEqual(widened);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(rows(bob)).toHaveLength(1);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(rows(alice)).toEqual(narrowed);
});

test('text that wraps in one editor keeps the columns that a word in the other widens', async () => {
  const { alice, bob, peers, rows, sync, converge, select } = await openPair(SOURCE);
  converge();
  const settled = rows(alice);

  peers.pause();
  select(alice, 'Unit');
  alice.surface!.type(' one two'.repeat(12));
  sync();
  expect(rows(alice)).toEqual(settled);
  // A word of the spanning cell needs more than its two columns ask for.
  select(bob, 'Item');
  bob.surface!.type('W'.repeat(24));
  sync();
  const widened = rows(bob);
  expect(widened[0]![0]!).toBeGreaterThan(settled[0]![0]!);
  expect(widened[1]![0]!).toBeGreaterThan(settled[1]![0]!);
  peers.resume();
  converge();
  expect(rows(alice)).toEqual(widened);

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(alice.findMatches('one two')).toHaveLength(0);
  expect(rows(bob)).toEqual(widened);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(rows(bob)).toEqual(widened);
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(alice.findMatches('one two')).toHaveLength(12);
  expect(rows(alice)).toEqual(settled);
});

test('deleting a row that settles an edge converges with typing in the other row', async () => {
  const { alice, bob, peers, rows, sync, converge, select } = await openPair(SOURCE);
  const settled = [
    [3100, 3100],
    [1700, 4500],
  ];
  converge();
  expect(rows(alice)).toEqual(settled);

  peers.pause();
  select(alice, 'Unit');
  select(bob, 'Code');
  expect(alice.exec({ type: 'deleteRow' }).ok).toBe(true);
  bob.surface!.type('s');
  sync();
  peers.resume();
  converge();
  expect(rows(alice)).toHaveLength(1);
  expect(bob.findMatches('Codes')).toHaveLength(1);

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(rows(bob)).toEqual(settled);
  expect(alice.findMatches('Codes')).toHaveLength(1);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(rows(bob)).toHaveLength(1);
});
