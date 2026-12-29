// `w:lastRenderedPageBreak` (CT_Empty, ECMA-376 Part 1 §17.3.3.13) records where the last save
// ended a page. It does not place content. An empty paragraph (`w:p`, CT_P, §17.3.1.22) stays on
// a page only when its line (`w:spacing`, CT_Spacing, §17.3.1.33) fits above the bottom margin
// (`w:pgMar`, CT_PageMar, §17.6.11), with or without a record in the text that follows. The mark
// that ends a section (`w:sectPr`, CT_SectPr, §17.6.18) is the exception: it opens no sheet.
// A body that ends with a table (`w:tbl`, CT_Tbl, §17.4.37) reads an empty paragraph after it,
// so the tables with exact positions here have their own paragraph after them.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, serializeOoxmlPart, type OoxmlPart } from '@docx-editor.dev/core/store';
import { applyTreeOp } from '../../store/store/tree-ops.ts';
import type { TreeDocOp } from '../../store/store/tree-op-types.ts';
import { caretAt } from '../semantic-interaction.ts';
import {
  createFixedMeasurer,
  createLayoutSession,
  layoutSemanticDocument,
} from '../semantic-layout.ts';
import type { BlockFragmentRecord, SemanticLayout } from '../semantic-records.ts';

/** The height of the content box, in points. */
const BODY = 100;
/** The height of each exact line, in points. */
const LINE = 14;
const RECORD = '<w:lastRenderedPageBreak/>';
const SECTION =
  '<w:sectPr><w:pgSz w:w="4400" w:h="2400"/><w:pgMar w:top="200" w:right="200" ' +
  'w:bottom="200" w:left="200" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr>';
const measurer = createFixedMeasurer(5, 12);

const exact = (points: number, run = '', extra = '') =>
  '<w:p><w:pPr><w:spacing w:before="0" w:after="0" ' +
  `w:line="${Math.round(points * 20)}" w:lineRule="exact"/>${extra}</w:pPr>` +
  `${run ? `<w:r>${run}</w:r>` : ''}</w:p>`;
const words = (text: string) => `<w:t>${text}</w:t>`;
const table = (cell: string) =>
  '<w:tbl><w:tblPr><w:tblW w:w="3000" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
  '<w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>' +
  `<w:tr><w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>${cell}</w:tc></w:tr></w:tbl>`;

/** Two paragraphs that leave `room` points above the bottom margin. */
const lead = (room: number) => exact(BODY - LINE - room, words('Top')) + exact(LINE, words('Lead'));
const BLANK = exact(LINE);
/** The height of the line after a table, in points. */
const END_LINE = 10;

function read(body: string): OoxmlPart {
  const result = readOoxmlPart(
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      `<w:body>${body}${SECTION}</w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'application/xml' }
  );
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

let revision = 0;
const lay = (part: OoxmlPart, session?: ReturnType<typeof createLayoutSession>) =>
  layoutSemanticDocument(part, ++revision, { measurer, ...(session ? { session } : {}) });

const textOf = (block: BlockFragmentRecord): string =>
  block.kind === 'table'
    ? block.rows.flatMap((row) => row.cells.flatMap((cell) => cell.blocks.map(textOf))).join('')
    : block.lines.flatMap((line) => line.spans.map((span) => span.text)).join('');

/** The boxes and the text of a block, without the node ids that a record can shift. */
const geometryOf = (block: BlockFragmentRecord): unknown =>
  block.kind === 'table'
    ? [block.box, block.rows.map((row) => row.cells.map((cell) => cell.blocks.map(geometryOf)))]
    : [
        block.box,
        block.outOfFlow === true,
        block.lines.map((line) => [line.box, line.spans.map((span) => span.text).join('')]),
      ];
const geometry = (layout: SemanticLayout) =>
  layout.pages.map((page) => page.fragments.map(geometryOf));

const rounded = (points: number) => Number(points.toFixed(3));
/** The body blocks of each page, as `[text, top]`. */
const placed = (layout: SemanticLayout) =>
  layout.pages.map((page) =>
    page.fragments.map((block): [string, number] => [textOf(block), rounded(block.box.y)])
  );

/** The paragraph at a position of the body. */
function paragraphIdAt(layout: SemanticLayout, position: number): string {
  const block = layout.pages.flatMap((page) => page.fragments)[position];
  if (block?.kind !== 'paragraph') throw new Error(`No paragraph at ${position}`);
  return block.paragraphId;
}

function edit(part: OoxmlPart, op: TreeDocOp): OoxmlPart {
  const result = applyTreeOp(part, op);
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

const STATES = [
  ['body text', false, ''],
  ['body text with a saved position', false, RECORD],
  ['a table', true, ''],
  ['a table with a saved position', true, RECORD],
] as const;
const target = (inTable: boolean, record: string) => {
  const paragraph = exact(LINE, record + words('Target'));
  return inTable ? table(paragraph) + exact(END_LINE, words('End')) : paragraph;
};
/** The paragraph after the table, at `top`. Body text has no paragraph after it. */
const afterTable = (inTable: boolean, top: number): [string, number][] =>
  inTable ? [['End', top]] : [];

describe.each(STATES)('an empty paragraph before %s', (_, inTable, record) => {
  const load = (room: number) => read(lead(room) + BLANK + target(inTable, record));

  test.each([0, 0.5, 2, 6, 9.5, 12, 13.5, 13.95])(
    'opens the next page when %p points stay free',
    (room) => {
      const layout = lay(load(room));
      expect(placed(layout)).toEqual([
        [
          ['Top', 0],
          ['Lead', rounded(BODY - LINE - room)],
        ],
        [['', 0], ['Target', LINE], ...afterTable(inTable, 2 * LINE)],
      ]);
      const caret = caretAt(layout, { paragraphId: paragraphIdAt(layout, 2), offset: 0 });
      expect(caret?.pageIndex).toBe(1);
      expect(caret?.height).toBeGreaterThan(0);
    }
  );

  test.each([14, 16, 23])('ends the page when %p points stay free', (room) => {
    const layout = lay(load(room));
    expect(placed(layout)).toEqual([
      [
        ['Top', 0],
        ['Lead', rounded(BODY - LINE - room)],
        ['', BODY - room],
      ],
      [['Target', 0], ...afterTable(inTable, LINE)],
    ]);
    const blank = layout.pages[0]!.fragments[2]!;
    expect(blank.kind === 'paragraph' && blank.outOfFlow).toBeFalsy();
    const caret = caretAt(layout, { paragraphId: paragraphIdAt(layout, 2), offset: 0 });
    expect(caret?.pageIndex).toBe(0);
    expect(caret?.height).toBeGreaterThan(0);
  });

  test('stays on one page with all of the text when it fits', () => {
    expect(placed(lay(load(40)))).toEqual([
      [
        ['Top', 0],
        ['Lead', BODY - LINE - 40],
        ['', BODY - 40],
        ['Target', BODY - 40 + LINE],
        ...afterTable(inTable, BODY - 40 + 2 * LINE),
      ],
    ]);
  });

  test('typing in it keeps the text and the caret together', () => {
    for (const [room, page] of [
      [2, 1],
      [16, 0],
    ] as const) {
      const session = createLayoutSession();
      let part = load(room);
      const paragraphId = paragraphIdAt(lay(part, session), 2);
      for (const [offset, text] of [...'Typed'].entries()) {
        part = edit(part, { op: 'insertText', paragraphId, offset, text });
        const warm = lay(part, session);
        expect(warm.pages).toEqual(lay(part).pages);
        expect(caretAt(warm, { paragraphId, offset: offset + 1 })?.pageIndex).toBe(page);
      }
      part = edit(part, { op: 'deleteText', paragraphId, start: 0, end: 5 });
      const warm = lay(part, session);
      expect(warm.pages).toEqual(lay(part).pages);
      expect(geometry(warm)).toEqual(geometry(lay(load(room))));
    }
  });

  test('moves over the page edge and back when the text above it changes', () => {
    const session = createLayoutSession();
    const start = load(16);
    const first = lay(start, session);
    const above = paragraphIdAt(first, 1);
    const blank = paragraphIdAt(first, 2);
    const pageOfBlank = (layout: SemanticLayout) =>
      caretAt(layout, { paragraphId: blank, offset: 0 })?.pageIndex;
    expect(pageOfBlank(first)).toBe(0);

    // The second line leaves 2 points, so the empty line no longer fits.
    const added = ' word'.repeat(10);
    const longer = edit(start, { op: 'insertText', paragraphId: above, offset: 4, text: added });
    const pushed = lay(longer, session);
    expect(pushed.pages).toEqual(lay(longer).pages);
    expect(pageOfBlank(pushed)).toBe(1);

    const shorter = edit(longer, {
      op: 'deleteText',
      paragraphId: above,
      start: 4,
      end: 4 + added.length,
    });
    const returned = lay(shorter, session);
    expect(returned.pages).toEqual(lay(shorter).pages);
    expect(pageOfBlank(returned)).toBe(0);
    expect(geometry(returned)).toEqual(geometry(first));
  });
});

describe('a saved page position', () => {
  const plain = (pPr: string, content = '') => `<w:p><w:pPr>${pPr}</w:pPr>${content}</w:p>`;
  const text = (record: string) => exact(LINE, record + words('Target'));
  const cases: readonly (readonly [string, string, (record: string) => string])[] = [
    ['a bare paragraph', '<w:p/>', text],
    ['no empty paragraph', '', text],
    ['two empty paragraphs', BLANK + BLANK, text],
    ['an indent', plain('<w:ind w:left="360"/>'), text],
    ['a hanging indent', plain('<w:ind w:left="720" w:hanging="360"/>'), text],
    ['a sized mark', plain('<w:rPr><w:sz w:val="24"/></w:rPr>'), text],
    ['an empty text run', plain('', '<w:r><w:t/></w:r>'), text],
    ['a space', plain('', '<w:r><w:t xml:space="preserve"> </w:t></w:r>'), text],
    ['shading', plain('<w:shd w:val="clear" w:fill="CCCCCC"/>'), text],
    ['spacing after', plain('<w:spacing w:before="0" w:after="80"/>'), text],
    ['spacing before', plain('<w:spacing w:before="80" w:after="0"/>'), text],
    ['a line break after it', BLANK, (record) => exact(LINE, `${record}<w:br/>${words('T')}`)],
    ['text before it', BLANK, (record) => exact(LINE, words('A') + record + words('T'))],
  ];

  test.each(cases)('changes nothing with %s', (_, blank, following) => {
    for (const wrap of [(cell: string) => cell, table]) {
      const layouts = ['', RECORD].map((record) =>
        lay(read(lead(2) + blank + wrap(following(record))))
      );
      expect(geometry(layouts[1]!)).toEqual(geometry(layouts[0]!));
      for (const layout of layouts) {
        expect(layout.pages).toHaveLength(2);
        expect(placed(layout)[0]!.map(([text]) => text)).toEqual(['Top', 'Lead']);
      }
    }
  });

  test('keeps an authored page start after the empty paragraph', () => {
    // `w:pageBreakBefore` (CT_OnOff, §17.3.1.23) starts a page by itself.
    for (const record of ['', RECORD]) {
      const start = exact(LINE, record + words('Target')).replace(
        '<w:pPr>',
        '<w:pPr><w:pageBreakBefore/>'
      );
      const texts = (room: number) =>
        placed(lay(read(lead(room) + BLANK + start))).map((page) => page.map(([text]) => text));
      expect(texts(2)).toEqual([['Top', 'Lead'], [''], ['Target']]);
      expect(texts(16)).toEqual([['Top', 'Lead', ''], ['Target']]);
    }
  });

  test('leaves the mark that ends a section at the bottom of its full page', () => {
    for (const record of ['', RECORD]) {
      const layout = lay(read(lead(0) + exact(LINE, '', SECTION) + target(false, record)));
      expect(placed(layout)).toEqual([
        [
          ['Top', 0],
          ['Lead', BODY - LINE],
          ['', BODY],
        ],
        [['Target', 0]],
      ]);
      const mark = layout.pages[0]!.fragments[2]!;
      expect(mark.kind === 'paragraph' && mark.outOfFlow).toBe(true);
      const caret = caretAt(layout, { paragraphId: paragraphIdAt(layout, 2), offset: 0 });
      expect(caret?.pageIndex).toBe(0);
    }
  });

  test.each([false, true])('can come and go without a stale page (table=%s)', (inTable) => {
    for (const room of [2, 16]) {
      const session = createLayoutSession();
      const expected = geometry(lay(read(lead(room) + BLANK + target(inTable, ''))));
      for (const record of ['', RECORD, '', RECORD]) {
        const part = read(lead(room) + BLANK + target(inTable, record));
        const warm = lay(part, session);
        expect(warm.pages).toEqual(lay(part).pages);
        expect(geometry(warm)).toEqual(expected);
      }
    }
  });

  test('stays in the saved file after layout and an edit', () => {
    const part = read(lead(2) + BLANK + target(false, RECORD));
    const xml = serializeOoxmlPart(part);
    const layout = lay(part);
    expect(serializeOoxmlPart(part)).toBe(xml);
    const paragraphId = paragraphIdAt(layout, 2);
    const edited = edit(part, { op: 'insertText', paragraphId, offset: 0, text: 'Typed' });
    expect(serializeOoxmlPart(edited).match(/<w:lastRenderedPageBreak\b/g)).toHaveLength(1);
  });
});
