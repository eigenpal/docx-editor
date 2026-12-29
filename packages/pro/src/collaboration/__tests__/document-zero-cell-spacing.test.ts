/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// An authored `<w:tblCellSpacing w:w="0" w:type="dxa"/>` (CT_TblWidth, ECMA-376 Part 1 §17.4.87)
// on the table (§17.4.45) or on every row (§17.4.43) keeps each cell's `w:tcBorders`
// (CT_TcBorders, §17.4.66) apart. Row edits must keep that layout the same in both editors.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { paragraphTextOf } from '../../../../core/src/store/store/tree-ops.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('zero-cell-spacing-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const ZERO = '<w:tblCellSpacing w:w="0" w:type="dxa"/>';
const BORDERS = ['top', 'left', 'bottom', 'right']
  .map((side) => `<w:${side} w:val="single" w:sz="16" w:color="000000"/>`)
  .join('');
const cell = (text: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/><w:tcBorders>${BORDERS}</w:tcBorders></w:tcPr>` +
  `<w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
const source = (table: string, row: string) =>
  zipDocument(
    `<w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa"/>${table}<w:tblLayout w:type="fixed"/>` +
      '</w:tblPr><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
      ['Head', 'Item', 'Last']
        .map(
          (text) =>
            `<w:tr>${row ? `<w:trPr>${row}</w:trPr>` : ''}${cell(text)}${cell(`${text} value`)}</w:tr>`
        )
        .join('') +
      '</w:tbl><w:p/>'
  );

test.each([
  ['the table', ZERO, ''],
  ['every row', '', ZERO],
])('row edits keep the borders of a zero on %s apart in both editors', async (_, table, row) => {
  const peers = await harness.pair(source(table, row));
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
  const sync = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
  };
  const boxes = (editor: Editor) => {
    const fragment = editor.surface!.layout().pages[0]!.fragments[0]!;
    if (fragment.kind !== 'table') throw Error('Missing table');
    return {
      table: fragment.box,
      cells: fragment.rows.map(({ cells }) =>
        cells.map(({ box, borders }) => ({
          box,
          sides: new Set(borders?.strokes?.map((stroke) => stroke.side)).size,
        }))
      ),
    };
  };
  const select = (editor: Editor, text: string) => {
    const { session } = editor.surface!;
    const paragraphId = session
      .paragraphIds()
      .find((id) => paragraphTextOf(session.part(), id) === text)!;
    const point = { paragraphId, offset: text.length };
    editor.surface!.setSelection({ anchor: point, head: point });
  };
  const converge = (rows: number) => {
    sync();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    const placed = boxes(alice);
    expect(boxes(bob)).toEqual(placed);
    expect(placed.cells).toHaveLength(rows);
    for (const [index, cells] of placed.cells.entries()) {
      // Every cell draws all four sides, and the boxes meet without a gap.
      expect(cells.map((placedCell) => placedCell.sides)).toEqual([4, 4]);
      const above = placed.cells[index - 1]?.[0]!.box;
      if (above) expect(cells[0]!.box.y).toBeCloseTo(above.y + above.height, 5);
    }
  };
  converge(3);

  peers.pause();
  select(alice, 'Head');
  select(bob, 'Item');
  expect(alice.exec({ type: 'deleteRow' }).ok).toBe(true);
  bob.surface!.type('s');
  sync();
  peers.resume();
  converge(2);
  expect(alice.findMatches('Items')).toHaveLength(1);

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge(3);
  expect(bob.findMatches('Items')).toHaveLength(1);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge(2);

  select(alice, 'Last');
  expect(alice.exec({ type: 'insertRow', where: 'below' }).ok).toBe(true);
  converge(3);
});
