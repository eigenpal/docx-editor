/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// An AutoFit table (w:tblLayout, CT_TblLayoutType, ECMA-376 Part 1 §17.4.52) with a stated
// w:tblW and automatic w:tcW (CT_TblWidth, §17.4.63 and §17.4.71) shares its spare width by
// content, where an empty column counts as 6 twips. Two editors must agree as that column
// gains and loses its text.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('table-empty-spare-width-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const cell = (text = '') =>
  '<w:tc><w:tcPr><w:tcW w:w="0" w:type="auto"/></w:tcPr><w:p>' +
  `${text && `<w:r><w:t>${text}</w:t></w:r>`}</w:p></w:tc>`;
// A 400pt table. Each cell has margins of 5pt on both sides.
const source =
  '<w:tbl><w:tblPr><w:tblW w:w="8000" w:type="dxa"/><w:tblCellMar>' +
  '<w:left w:w="100" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr>' +
  '<w:tblGrid><w:gridCol w:w="4000"/><w:gridCol w:w="4000"/></w:tblGrid>' +
  `<w:tr>${cell()}${cell('Code')}</w:tr><w:tr>${cell()}${cell('Note')}</w:tr></w:tbl><w:p/>` +
  '<w:sectPr><w:pgSz w:w="9000" w:h="6000"/>' +
  '<w:pgMar w:left="500" w:right="500" w:top="600" w:bottom="600"/></w:sectPr>';

test('an empty column converges as one editor fills it and the other edits beside it', async () => {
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
  const tableOf = (editor: Editor) => {
    const table = editor.surface!.layout().pages[0]!.fragments[0]!;
    if (table.kind !== 'table') throw Error('Missing table');
    return table;
  };
  const widths = (editor: Editor) =>
    tableOf(editor).rows.map((row) => row.cells.map(({ box }) => box.width));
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
  const select = (editor: Editor, row: number, column: number, offset: number) => {
    const block = tableOf(editor).rows[row]!.cells[column]!.blocks[0]!;
    if (block.kind !== 'paragraph') throw Error('Missing paragraph');
    const point = { paragraphId: block.paragraphId, offset };
    editor.surface!.setSelection({ anchor: point, head: point });
  };
  // The text of the second column decides its weight, so derive it from the settled widths.
  const textWeight = ([first, second]: readonly number[]) => (second! * 10.3) / first! - 10;

  converge();
  const settled = widths(alice);
  expect(settled[0]![0]! + settled[0]![1]!).toBeCloseTo(400, 6);
  const text = textWeight(settled[0]!);
  // "Code" and "Note" have four characters each.
  expect(text).toBeGreaterThan(4);

  // One editor fills the empty column while the other doubles the text beside it.
  peers.pause();
  select(alice, 0, 0, 0);
  select(bob, 1, 1, 4);
  alice.surface!.type('Item');
  bob.surface!.type('Note');
  sync();
  expect(widths(alice)[0]![0]!).toBeGreaterThan(settled[0]![0]! + 1);
  expect(widths(bob)[0]![0]!).toBeLessThan(settled[0]![0]! - 1);
  peers.resume();
  converge();
  const filled = widths(alice);

  // Undo empties the column again, beside the longer text of the other editor.
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  const emptied = widths(bob);
  expect(textWeight(emptied[0]!)).toBeGreaterThan(text + 1);
  expect(emptied[0]![0]!).toBeLessThan(settled[0]![0]!);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(widths(bob)).toEqual(filled);

  // One editor deletes the row that the other still types in.
  peers.pause();
  select(bob, 0, 0, 0);
  expect(bob.exec({ type: 'deleteRow' }).ok).toBe(true);
  select(alice, 0, 0, 4);
  alice.surface!.type('x');
  sync();
  peers.resume();
  converge();
  expect(widths(alice)).toEqual([emptied[1]!]);
});
