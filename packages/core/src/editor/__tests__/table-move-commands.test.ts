// moveRow and moveColumn through the Editor contract: one undo step, selection kept on the
// moved cells, merge groups kept whole, refusals that say why, and the suggesting-mode forms.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { zipSync, strToU8 } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import type { PaginatedSurface } from '../paginated-surface.ts';
import { selectCellRectangle } from './paginated-surface-fixtures.ts';
import { paragraphTextOf } from '@docx-editor.dev/core/store';
import { serializeOoxmlPart } from '../../store/package/ooxml-tree.ts';
import { revisionItemsOf } from '../../store/store/review-reads.ts';
import {
  MOVE_COLUMN_AT_LEFT,
  MOVE_ROW_AT_TOP,
  MOVE_ROWS_SPLIT_MERGE,
  MOVE_COLUMNS_MERGED_TO_EDGE,
  MOVE_COLUMN_AT_RIGHT,
  SUGGESTING_COLUMN_MOVE_REFUSAL,
} from '../table-move-plan.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

const p = (t: string) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`;
const tc = (c: string, tcPr = '') => `<w:tc>${tcPr ? `<w:tcPr>${tcPr}</w:tcPr>` : ''}${c}</w:tc>`;
const tr = (c: string) => `<w:tr>${c}</w:tr>`;
const GRID =
  '<w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>' +
  '<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>';
const rows = (labels: string) =>
  [...labels].map((label) => tr(tc(p(`${label}1`)) + tc(p(`${label}2`)))).join('');
const TABLE = `<w:tbl>${GRID}${rows('ABCD')}</w:tbl>`;

function docxOf(body: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}${p('after')}</w:body></w:document>`
    ),
  });
}

function mount(body: string): DocxEditorInstance & Disposable {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({ container, document: docxOf(body), author: 'Grace Hopper' });
  if (!editor.surface) throw new Error('surface failed to mount');
  return Object.assign(editor, {
    [Symbol.dispose]: () => {
      editor.destroy();
      container.remove();
    },
  });
}

const texts = (surface: PaginatedSurface): string[] =>
  surface.session.paragraphIds().map((id) => paragraphTextOf(surface.session.part(), id));

function caretIn(surface: PaginatedSurface, text: string): void {
  const id = surface.session
    .paragraphIds()
    .find((candidate) => paragraphTextOf(surface.session.part(), candidate) === text)!;
  surface.setSelection({
    anchor: { paragraphId: id, offset: 1 },
    head: { paragraphId: id, offset: 1 },
  });
}

describe('moveRow', () => {
  test('moves the caret row one step, keeps the caret, and undoes in one step', () => {
    using editor = mount(TABLE);
    const surface = editor.surface!;
    caretIn(surface, 'C1');
    expect(editor.exec({ type: 'moveRow', direction: 'up' })).toEqual({ ok: true, changed: true });
    expect(texts(surface).slice(0, 8)).toEqual(['A1', 'A2', 'C1', 'C2', 'B1', 'B2', 'D1', 'D2']);
    expect(
      paragraphTextOf(surface.session.part(), surface.state().selection.head.paragraphId)
    ).toBe('C1');
    // Repeating the gesture keeps moving the same row.
    expect(editor.exec({ type: 'moveRow', direction: 'up' }).ok).toBe(true);
    expect(texts(surface).slice(0, 2)).toEqual(['C1', 'C2']);
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(texts(surface).slice(0, 8)).toEqual(['A1', 'A2', 'B1', 'B2', 'C1', 'C2', 'D1', 'D2']);
    expect(editor.exec({ type: 'redo' }).ok).toBe(true);
    expect(texts(surface).slice(0, 4)).toEqual(['A1', 'A2', 'C1', 'C2']);
  });

  test('refuses at the top of the story with the reason', () => {
    using editor = mount(TABLE);
    const surface = editor.surface!;
    caretIn(surface, 'A2');
    expect(editor.can({ type: 'moveRow', direction: 'up' })).toMatchObject({
      ok: false,
      reason: MOVE_ROW_AT_TOP,
    });
    caretIn(surface, 'D1');
    expect(editor.can({ type: 'moveRow', direction: 'down' })).toEqual({ ok: true });
    expect(editor.can({ type: 'moveRow', direction: 'up' })).toEqual({ ok: true });
  });

  test('moves an edge row out of the table past one paragraph, in one undo step', () => {
    using editor = mount(p('before') + TABLE);
    const surface = editor.surface!;
    caretIn(surface, 'A2');
    expect(editor.exec({ type: 'moveRow', direction: 'up' })).toEqual({ ok: true, changed: true });
    expect(texts(surface).slice(0, 4)).toEqual(['A1', 'A2', 'before', 'B1']);
    const part = surface.session.part();
    expect(serializeOoxmlPart(part).match(/<w:tbl>/g)).toHaveLength(2);
    // The caret stays in the moved row.
    expect(paragraphTextOf(part, surface.state().selection.head.paragraphId)).toBe('A2');
    expect(editor.can({ type: 'moveRow', direction: 'up' })).toMatchObject({
      ok: false,
      reason: MOVE_ROW_AT_TOP,
    });
    // Down brings it back past the paragraph, into the table it came from.
    expect(editor.exec({ type: 'moveRow', direction: 'down' }).ok).toBe(true);
    expect(texts(surface).slice(0, 4)).toEqual(['before', 'A1', 'A2', 'B1']);
    expect(serializeOoxmlPart(surface.session.part()).match(/<w:tbl>/g)).toHaveLength(1);
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(texts(surface).slice(0, 4)).toEqual(['A1', 'A2', 'before', 'B1']);
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(texts(surface).slice(0, 4)).toEqual(['before', 'A1', 'A2', 'B1']);
    expect(serializeOoxmlPart(surface.session.part()).match(/<w:tbl>/g)).toHaveLength(1);
    expect(editor.exec({ type: 'redo' }).ok).toBe(true);
    expect(texts(surface).slice(0, 4)).toEqual(['A1', 'A2', 'before', 'B1']);
  });

  test('moves the last row past the last paragraph and adds an empty paragraph', () => {
    using editor = mount(TABLE);
    const surface = editor.surface!;
    caretIn(surface, 'D1');
    expect(editor.exec({ type: 'moveRow', direction: 'down' }).ok).toBe(true);
    expect(texts(surface)).toEqual(['A1', 'A2', 'B1', 'B2', 'C1', 'C2', 'after', 'D1', 'D2', '']);
  });

  test('moves every edge row a cell rectangle covers out of the table', () => {
    using editor = mount(p('before') + TABLE);
    const surface = editor.surface!;
    selectCellRectangle(surface, { row: 0, column: 0 }, { row: 1, column: 1 });
    expect(editor.exec({ type: 'moveRow', direction: 'up' }).ok).toBe(true);
    expect(texts(surface).slice(0, 6)).toEqual(['A1', 'A2', 'B1', 'B2', 'before', 'C1']);
    // The rectangle follows its cells into their new table, so the next step moves them back.
    const selected = surface.state().cellSelection;
    expect(selected?.cellIds).toHaveLength(4);
    expect(editor.exec({ type: 'moveRow', direction: 'down' })).toEqual({
      ok: true,
      changed: true,
    });
    expect(texts(surface).slice(0, 6)).toEqual(['before', 'A1', 'A2', 'B1', 'B2', 'C1']);
  });

  test('at the edge, part of a vertical merge stays, and the whole merge leaves', () => {
    // w:vMerge (CT_VMerge, 17.4.84) joins the first two rows.
    const merged =
      `<w:tbl>${GRID}` +
      tr(tc(p('A1'), '<w:vMerge w:val="restart"/>') + tc(p('A2'))) +
      tr(tc(p(''), '<w:vMerge/>') + tc(p('B2'))) +
      `${rows('C')}</w:tbl>`;
    using editor = mount(p('before') + merged);
    const surface = editor.surface!;
    const before = texts(surface);
    caretIn(surface, 'A2');
    expect(editor.exec({ type: 'moveRow', direction: 'up' })).toEqual({
      ok: false,
      code: 'unsupported',
      reason: MOVE_ROWS_SPLIT_MERGE,
    });
    expect(texts(surface)).toEqual(before);
    selectCellRectangle(surface, { row: 0, column: 0 }, { row: 1, column: 1 });
    expect(editor.exec({ type: 'moveRow', direction: 'up' }).ok).toBe(true);
    expect(texts(surface).slice(0, 6)).toEqual(['A1', 'A2', '', 'B2', 'before', 'C1']);
    const xml = serializeOoxmlPart(surface.session.part());
    expect(xml.indexOf('<w:vMerge/>')).toBeLessThan(xml.indexOf('before'));
  });

  test('suggesting proposes the edge move in the moved form, in an untracked new table', () => {
    using editor = mount(p('before') + TABLE);
    const surface = editor.surface!;
    surface.setEditingMode('suggest');
    caretIn(surface, 'A1');
    expect(editor.exec({ type: 'moveRow', direction: 'up' }).ok).toBe(true);
    const xml = serializeOoxmlPart(surface.session.part());
    expect(xml.match(/<w:tbl>/g)).toHaveLength(2);
    expect(xml).not.toMatch(/<w:trPr>|w:ins |w:del /);
    expect(xml.match(/<w:moveTo w:author="Grace Hopper"[^>]*\/>/g)).toHaveLength(2);
    expect(xml.match(/<w:moveFrom w:author="Grace Hopper"[^>]*\/>/g)).toHaveLength(2);
    expect(revisionItemsOf(surface.session.part())).toHaveLength(2);
  });

  test('moves every row a cell rectangle covers and keeps the rectangle', () => {
    using editor = mount(TABLE);
    const surface = editor.surface!;
    selectCellRectangle(surface, { row: 1, column: 0 }, { row: 2, column: 1 });
    const cells = surface.state().cellSelection?.cellIds;
    expect(cells).toHaveLength(4);
    expect(editor.exec({ type: 'moveRow', direction: 'down' }).ok).toBe(true);
    expect(texts(surface).slice(0, 8)).toEqual(['A1', 'A2', 'D1', 'D2', 'B1', 'B2', 'C1', 'C2']);
    expect(surface.state().cellSelection?.cellIds).toEqual(cells);
  });

  test('moves every row a text range across cells covers, as after undo of a rectangle move', () => {
    using editor = mount(TABLE);
    const surface = editor.surface!;
    const idOf = (text: string) =>
      surface.session
        .paragraphIds()
        .find((candidate) => paragraphTextOf(surface.session.part(), candidate) === text)!;
    // A range from B1 to C2 crosses two rows. The surface reads it as the cell rectangle of
    // those rows, and the move takes both.
    surface.setSelection({
      anchor: { paragraphId: idOf('B1'), offset: 0 },
      head: { paragraphId: idOf('C2'), offset: 2 },
    });
    expect(surface.state().cellSelection?.rows).toEqual({ from: 1, to: 2 });
    expect(editor.exec({ type: 'moveRow', direction: 'up' }).ok).toBe(true);
    expect(texts(surface).slice(0, 8)).toEqual(['B1', 'B2', 'C1', 'C2', 'A1', 'A2', 'D1', 'D2']);

    // Undo of a rectangle move leaves such a range; the next move takes both rows again.
    selectCellRectangle(surface, { row: 2, column: 0 }, { row: 3, column: 1 });
    expect(editor.exec({ type: 'moveRow', direction: 'up' }).ok).toBe(true);
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(editor.exec({ type: 'moveRow', direction: 'up' }).ok).toBe(true);
    expect(texts(surface).slice(0, 8)).toEqual(['B1', 'B2', 'A1', 'A2', 'D1', 'D2', 'C1', 'C2']);
  });

  test('a text range inside one cell moves only that row', () => {
    using editor = mount(TABLE);
    const surface = editor.surface!;
    const id = surface.session
      .paragraphIds()
      .find((candidate) => paragraphTextOf(surface.session.part(), candidate) === 'C1')!;
    surface.setSelection({
      anchor: { paragraphId: id, offset: 0 },
      head: { paragraphId: id, offset: 2 },
    });
    expect(editor.exec({ type: 'moveRow', direction: 'down' }).ok).toBe(true);
    expect(texts(surface).slice(0, 8)).toEqual(['A1', 'A2', 'B1', 'B2', 'D1', 'D2', 'C1', 'C2']);
  });

  test('passes a vertically merged group as one step', () => {
    const merged =
      `<w:tbl>${GRID}${rows('A')}` +
      tr(tc(p('B1'), '<w:vMerge w:val="restart"/>') + tc(p('B2'))) +
      tr(tc(p(''), '<w:vMerge/>') + tc(p('C2'))) +
      `${rows('D')}</w:tbl>`;
    using editor = mount(merged);
    const surface = editor.surface!;
    caretIn(surface, 'D1');
    expect(editor.exec({ type: 'moveRow', direction: 'up' }).ok).toBe(true);
    expect(texts(surface).slice(0, 8)).toEqual(['A1', 'A2', 'D1', 'D2', 'B1', 'B2', '', 'C2']);
  });

  test('refuses part of a vertical merge, and moves the merge when every row is selected', () => {
    // w:vMerge (CT_VMerge, 17.4.84) joins B and C. A caret in either row, or a selection
    // that takes one of them with other rows, is refused, and the table does not change.
    const merged =
      `<w:tbl>${GRID}${rows('A')}` +
      tr(tc(p('B1'), '<w:vMerge w:val="restart"/>') + tc(p('B2'))) +
      tr(tc(p(''), '<w:vMerge/>') + tc(p('C2'))) +
      `${rows('D')}</w:tbl>`;
    using editor = mount(merged);
    const surface = editor.surface!;
    const before = texts(surface);
    const refusal = { ok: false, code: 'unsupported', reason: MOVE_ROWS_SPLIT_MERGE };
    for (const [text, direction] of [
      ['C2', 'up'],
      ['B2', 'down'],
      ['B2', 'up'],
      ['C2', 'down'],
    ] as const) {
      caretIn(surface, text);
      expect(editor.can({ type: 'moveRow', direction })).toEqual(refusal);
      expect(editor.exec({ type: 'moveRow', direction })).toEqual(refusal);
    }
    // C2 and D2 take row C without row B.
    selectCellRectangle(surface, { row: 2, column: 1 }, { row: 3, column: 1 });
    expect(editor.exec({ type: 'moveRow', direction: 'up' })).toEqual(refusal);
    expect(texts(surface)).toEqual(before);
    selectCellRectangle(surface, { row: 1, column: 0 }, { row: 2, column: 1 });
    expect(editor.exec({ type: 'moveRow', direction: 'up' }).ok).toBe(true);
    expect(texts(surface).slice(0, 8)).toEqual(['B1', 'B2', '', 'C2', 'A1', 'A2', 'D1', 'D2']);
  });

  test('suggesting proposes the move in the moved form, and moving the arrived row again moves the proposal', () => {
    using editor = mount(TABLE);
    const surface = editor.surface!;
    surface.setEditingMode('suggest');
    caretIn(surface, 'C1');
    expect(editor.exec({ type: 'moveRow', direction: 'up' }).ok).toBe(true);
    expect(texts(surface).slice(0, 10)).toEqual([
      'A1',
      'A2',
      'C1',
      'C2',
      'B1',
      'B2',
      'C1',
      'C2',
      'D1',
      'D2',
    ]);
    const xml = serializeOoxmlPart(surface.session.part());
    expect(xml).not.toMatch(/<w:trPr>|w:ins |w:del /);
    expect(xml.match(/<w:moveTo w:author="Grace Hopper"[^>]*\/>/g)).toHaveLength(2);
    expect(xml.match(/<w:moveFrom w:author="Grace Hopper"[^>]*\/>/g)).toHaveLength(2);
    // Moving the arrived row again moves the proposal: the source copy stays, and the arrived
    // range closes right after the row again.
    expect(editor.exec({ type: 'moveRow', direction: 'up' }).ok).toBe(true);
    expect(texts(surface).slice(0, 4)).toEqual(['C1', 'C2', 'A1', 'A2']);
    const again = serializeOoxmlPart(surface.session.part());
    expect(again.match(/<w:moveFrom w:author="Grace Hopper"[^>]*\/>/g)).toHaveLength(2);
    expect(again).toMatch(/C2<\/w:t><\/w:r><\/w:moveTo><\/w:p><\/w:tc><\/w:tr><w:moveToRangeEnd /);
    expect(revisionItemsOf(surface.session.part())).toHaveLength(2);
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(texts(surface).slice(0, 8)).toEqual(['A1', 'A2', 'B1', 'B2', 'C1', 'C2', 'D1', 'D2']);
  });
});

describe('moveColumn', () => {
  test('moves the caret column and refuses past the edge', () => {
    using editor = mount(TABLE);
    const surface = editor.surface!;
    caretIn(surface, 'B1');
    expect(editor.can({ type: 'moveColumn', direction: 'left' })).toMatchObject({
      ok: false,
      reason: MOVE_COLUMN_AT_LEFT,
    });
    expect(editor.exec({ type: 'moveColumn', direction: 'right' }).ok).toBe(true);
    expect(texts(surface).slice(0, 4)).toEqual(['A2', 'A1', 'B2', 'B1']);
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(texts(surface).slice(0, 4)).toEqual(['A1', 'A2', 'B1', 'B2']);
  });

  test('moves every column a text range across cells covers', () => {
    const wide =
      '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>' +
      '<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
      tr(tc(p('A1')) + tc(p('A2')) + tc(p('A3'))) +
      tr(tc(p('B1')) + tc(p('B2')) + tc(p('B3'))) +
      '</w:tbl>';
    using editor = mount(wide);
    const surface = editor.surface!;
    const idOf = (text: string) =>
      surface.session
        .paragraphIds()
        .find((candidate) => paragraphTextOf(surface.session.part(), candidate) === text)!;
    surface.setSelection({
      anchor: { paragraphId: idOf('A1'), offset: 0 },
      head: { paragraphId: idOf('A2'), offset: 2 },
    });
    expect(editor.exec({ type: 'moveColumn', direction: 'right' }).ok).toBe(true);
    expect(texts(surface).slice(0, 6)).toEqual(['A3', 'A1', 'A2', 'B3', 'B1', 'B2']);
  });

  test('a merged title row names itself, not the table edge, when it blocks the move', () => {
    // A title cell spans every column (w:gridSpan, 17.4.17), so the move widens to the whole
    // table and nothing is left to pass, although B1 is not at the right edge.
    const titled =
      `<w:tbl>${GRID}` + tr(tc(p('Title'), '<w:gridSpan w:val="2"/>')) + rows('AB') + '</w:tbl>';
    using editor = mount(titled);
    const surface = editor.surface!;
    caretIn(surface, 'B1');
    expect(editor.can({ type: 'moveColumn', direction: 'right' })).toMatchObject({
      ok: false,
      reason: MOVE_COLUMNS_MERGED_TO_EDGE,
    });
    expect(editor.can({ type: 'moveColumn', direction: 'left' })).toMatchObject({
      ok: false,
      reason: MOVE_COLUMN_AT_LEFT,
    });
    caretIn(surface, 'B2');
    expect(editor.can({ type: 'moveColumn', direction: 'left' })).toMatchObject({
      ok: false,
      reason: MOVE_COLUMNS_MERGED_TO_EDGE,
    });
    expect(editor.can({ type: 'moveColumn', direction: 'right' })).toMatchObject({
      ok: false,
      reason: MOVE_COLUMN_AT_RIGHT,
    });
  });

  test('a right-to-left table names the merged cell for the visual direction', () => {
    // w:bidiVisual (17.4.1) mirrors the grid: visual right is toward the first grid column.
    const titled =
      '<w:tbl><w:tblPr><w:bidiVisual/><w:tblW w:w="0" w:type="auto"/></w:tblPr>' +
      '<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
      tr(tc(p('Title'), '<w:gridSpan w:val="2"/>')) +
      rows('AB') +
      '</w:tbl>';
    using editor = mount(titled);
    const surface = editor.surface!;
    caretIn(surface, 'B2');
    expect(editor.can({ type: 'moveColumn', direction: 'right' })).toMatchObject({
      ok: false,
      reason: MOVE_COLUMNS_MERGED_TO_EDGE,
    });
    expect(editor.can({ type: 'moveColumn', direction: 'left' })).toMatchObject({
      ok: false,
      reason: MOVE_COLUMN_AT_LEFT,
    });
  });

  test('a partial title span still moves its columns together past an open column', () => {
    const grid3 =
      '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>' +
      '<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
      tr(tc(p('T12'), '<w:gridSpan w:val="2"/>') + tc(p('T3'))) +
      tr(tc(p('A1')) + tc(p('A2')) + tc(p('A3'))) +
      '</w:tbl>';
    using editor = mount(grid3);
    const surface = editor.surface!;
    caretIn(surface, 'A1');
    expect(editor.exec({ type: 'moveColumn', direction: 'right' }).ok).toBe(true);
    expect(texts(surface).slice(0, 5)).toEqual(['T3', 'T12', 'A3', 'A1', 'A2']);
    caretIn(surface, 'A2');
    expect(editor.can({ type: 'moveColumn', direction: 'right' })).toMatchObject({
      ok: false,
      reason: MOVE_COLUMN_AT_RIGHT,
    });
  });

  test('suggesting refuses a column move with the reason', () => {
    using editor = mount(TABLE);
    const surface = editor.surface!;
    surface.setEditingMode('suggest');
    caretIn(surface, 'B1');
    expect(editor.can({ type: 'moveColumn', direction: 'right' })).toMatchObject({
      ok: false,
      reason: SUGGESTING_COLUMN_MOVE_REFUSAL,
    });
  });

  test('rejects a malformed direction', () => {
    using editor = mount(TABLE);
    caretIn(editor.surface!, 'B1');
    expect(
      editor.can({ type: 'moveColumn', direction: 'up' } as unknown as Parameters<
        typeof editor.can
      >[0])
    ).toMatchObject({ ok: false });
  });
});
