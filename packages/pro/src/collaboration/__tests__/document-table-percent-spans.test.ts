/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// In an AutoFit table (w:tblLayout, CT_TblLayoutType, ECMA-376 Part 1 §17.4.52) of percentage
// widths (w:tblW and w:tcW, CT_TblWidth, §17.4.63 and §17.4.71), a cell that spans columns
// (w:gridSpan, CT_DecimalNumber, §17.4.17) widens them for a long word. The other columns give
// up equal parts. Two editors must agree as that word comes and goes.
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
const harness = createPeerHarness('table-percent-spans-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const cell = (text: string, pct: number, span = 1) =>
  `<w:tc><w:tcPr><w:tcW w:w="${pct}" w:type="pct"/>` +
  (span > 1 ? `<w:gridSpan w:val="${span}"/>` : '') +
  `</w:tcPr><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
// 20, 40, 100, and 240pt of a 400pt text column.
const source = (word: string) =>
  '<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/></w:tblPr><w:tblGrid>' +
  [400, 800, 2000, 4800].map((width) => `<w:gridCol w:w="${width}"/>`).join('') +
  `</w:tblGrid><w:tr>${cell(word, 750, 2)}${cell('Code', 1250)}${cell('Note', 3000)}</w:tr>` +
  `<w:tr>${cell('Unit', 2000, 3)}${cell('Area', 3000)}</w:tr></w:tbl><w:p/>` +
  '<w:sectPr><w:pgSz w:w="9000" w:h="6000"/>' +
  '<w:pgMar w:left="500" w:right="500" w:top="600" w:bottom="600"/></w:sectPr>';

const near = (actual: number, expected: number) =>
  expect(Math.abs(actual - expected)).toBeLessThan(0.1);

test.each([14, 15])('both editors share out a widened span in mode %d', async (mode) => {
  await checkPeers(source('Identification'), mode, [['Code', 'Note', 'Unit', 'Area']], {
    measurer: createFixedMeasurer(6, 14),
    checkTable(table) {
      const [spanning, code, note] = table.rows[0]!.cells.map(({ box }) => box.width);
      expect(spanning!).toBeGreaterThan(65);
      near(100 - code!, 240 - note!);
      near(spanning! + code! + note!, 400);
    },
  });
});

test('a word that widens a span converges with an edit in a column that gives way', async () => {
  const peers = await harness.pair(zipDocument(source('Item')));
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
  const widths = (editor: Editor) => {
    const table = editor.surface!.layout().pages[0]!.fragments[0]!;
    if (table.kind !== 'table') throw Error('Missing table');
    return table.rows.map((row) => row.cells.map(({ box }) => box.width));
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
    expect(widths(bob)).toEqual(widths(alice));
  };
  const select = (editor: Editor, text: string) => {
    const { session } = editor.surface!;
    const paragraphId = session
      .paragraphIds()
      .find((id) => paragraphTextOf(session.part(), id) === text)!;
    const point = { paragraphId, offset: text.length };
    editor.surface!.setSelection({ anchor: point, head: point });
  };
  converge();
  const settled = widths(alice);

  peers.pause();
  select(alice, 'Item');
  select(bob, 'Code');
  alice.surface!.type('W'.repeat(12));
  bob.surface!.type(' one two');
  sync();
  const widened = widths(alice);
  expect(widened[0]![0]!).toBeGreaterThan(settled[0]![0]! + 1);
  near(settled[0]![1]! - widened[0]![1]!, settled[0]![2]! - widened[0]![2]!);
  peers.resume();
  converge();
  // Text that wraps in a column that gives way does not change its part.
  expect(widths(bob)).toEqual(widened);

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(widths(bob)).toEqual(settled);
  expect(bob.findMatches('one two')).toHaveLength(1);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(widths(bob)).toEqual(widened);

  // One editor deletes the row that the other still types in.
  peers.pause();
  select(bob, 'Unit');
  expect(bob.exec({ type: 'deleteRow' }).ok).toBe(true);
  select(alice, 'Unit');
  alice.surface!.type('x');
  sync();
  peers.resume();
  converge();
  expect(widths(alice)).toHaveLength(1);
  expect(widths(alice)[0]).toEqual(widened[0]!);
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(widths(alice)).toEqual(widened);
});
