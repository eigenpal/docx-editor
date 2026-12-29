/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The absolute w:tcW (CT_TblWidth, ECMA-376 Part 1 §17.4.71) of a cell with a w:gridSpan
// (CT_DecimalNumber, §17.4.17) includes the w:tblCellSpacing (CT_TblWidth, §17.4.43 and §17.4.45)
// between its columns. Row edits must keep the same column edges in both editors.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { paragraphTextOf } from '../../../../core/src/store/store/tree-ops.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('spanned-cell-spacing-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const GRID = [1412, 1412, 1412, 1412, 1412, 1415];
const SPACING = 40;
const GAP = `<w:tblCellSpacing w:w="${SPACING}" w:type="dxa"/>`;
/** Each cell as its text, first column and span. */
const ROWS = [
  [
    ['Item', 0, 1],
    ['Unit', 1, 1],
    ['Note', 2, 2],
    ['Total', 4, 2],
  ],
  [
    ['Code', 0, 1],
    ['Wide', 1, 3],
    ['Price', 4, 2],
  ],
  [
    ['Name', 0, 1],
    ['Pair', 1, 2],
    ['Size', 3, 1],
    ['Last', 4, 2],
  ],
] as const;
const widthOf = (start: number, span: number) =>
  GRID.slice(start, start + span).reduce((total, width) => total + width, 0) -
  SPACING * (2 + (start === 0 ? 1 : 0) + (start + span === GRID.length ? 1 : 0));
const WIDTHS = ROWS.map((row) => row.map(([, start, span]) => widthOf(start, span)));
const SOURCE =
  `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/>${GAP}<w:tblLayout w:type="fixed"/></w:tblPr>` +
  `<w:tblGrid>${GRID.map((width) => `<w:gridCol w:w="${width}"/>`).join('')}</w:tblGrid>` +
  ROWS.map(
    (row) =>
      `<w:tr><w:trPr>${GAP}</w:trPr>` +
      row
        .map(
          ([text, start, span]) =>
            `<w:tc><w:tcPr><w:tcW w:w="${widthOf(start, span)}" w:type="dxa"/>` +
            `<w:gridSpan w:val="${span}"/></w:tcPr><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`
        )
        .join('') +
      '</w:tr>'
  ).join('') +
  '</w:tbl><w:p/>';

test('deleting a row converges with typing and keeps the column edges in both editors', async () => {
  const peers = await harness.pair(zipDocument(SOURCE));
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
  const select = (editor: Editor, text: string) => {
    const { session } = editor.surface!;
    const paragraphId = session
      .paragraphIds()
      .find((id) => paragraphTextOf(session.part(), id) === text)!;
    const point = { paragraphId, offset: text.length };
    editor.surface!.setSelection({ anchor: point, head: point });
  };
  const converge = (widths: readonly (readonly number[])[]) => {
    sync();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    for (const editor of [alice, bob]) {
      const table = editor.surface!.layout().pages[0]!.fragments[0]!;
      if (table.kind !== 'table') throw Error('Missing table');
      expect(
        table.rows.map((row) => row.cells.map(({ box }) => Math.round(box.width * 20)))
      ).toEqual(widths.map((row) => [...row]));
      const starts = table.rows.map((row) => Math.round(row.cells.at(-1)!.box.x * 20));
      expect(new Set(starts).size).toBe(1);
      expect(table.box.width).toBeCloseTo(423.75, 5);
    }
  };
  converge(WIDTHS);

  peers.pause();
  select(alice, 'Pair');
  select(bob, 'Wide');
  expect(alice.exec({ type: 'deleteRow' }).ok).toBe(true);
  bob.surface!.type('r');
  sync();
  peers.resume();
  converge(WIDTHS.slice(0, 2));
  expect(alice.findMatches('Wider')).toHaveLength(1);

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge(WIDTHS);
  expect(bob.findMatches('Pair')).toHaveLength(1);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge(WIDTHS.slice(0, 2));
});
