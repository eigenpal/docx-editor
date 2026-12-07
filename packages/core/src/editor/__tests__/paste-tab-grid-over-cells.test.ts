// A copied paragraph with tab characters (`w:tab`, §17.3.3.32), pasted over a cell rectangle
// (`w:tc`, CT_Tc, ECMA-376 Part 1 §17.4.65), fills the cells one part per cell, in the rich and
// the plain lane alike. Each cell keeps its own shading (`w:shd`, §17.4.32).

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { createDocxEditor } from '../docx-editor.ts';
import { paragraphTextOf } from '../../store/store/tree-ops.ts';
import { serializeOoxmlPart } from '../../store/package/ooxml-serialize.ts';
import { docx, selectCellRectangle } from './paginated-surface-fixtures.ts';

const opened: (() => void)[] = [];
afterEach(() => opened.splice(0).forEach((close) => close()));

const FILLS = ['FFC7CE', 'C6EFCE', 'BDD7EE'];
const tc = (text: string, fill?: string) =>
  '<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/>' +
  (fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${fill}"/>` : '') +
  `</w:tcPr><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
const table = (bidi = false) =>
  `<w:tbl><w:tblPr>${bidi ? '<w:bidiVisual/>' : ''}</w:tblPr>` +
  '<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
  `<w:tr>${tc('H1')}${tc('H2')}${tc('H3')}</w:tr>` +
  `<w:tr>${tc('one', FILLS[0])}${tc('two', FILLS[1])}${tc('three', FILLS[2])}</w:tr>` +
  `<w:tr>${tc('x1')}${tc('x2')}${tc('x3')}</w:tr></w:tbl>`;
const TABBED =
  '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Red</w:t></w:r>' +
  '<w:r><w:tab/><w:t>Green</w:t><w:tab/></w:r><w:r><w:rPr><w:i/></w:rPr><w:t>Blue</w:t></w:r></w:p>';
const GRID =
  '<w:p><w:r><w:t>a</w:t><w:tab/><w:t>b</w:t></w:r></w:p>' +
  '<w:p><w:r><w:t>c</w:t><w:tab/><w:t>d</w:t></w:r></w:p>';

function mount(source: string, bidi = false) {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: docx(source + '<w:p/>' + table(bidi) + '<w:p/>'),
  });
  opened.push(() => {
    editor.destroy();
    container.remove();
  });
  const surface = editor.surface!;
  const pages = container.querySelector('.docx-pages')!;
  return { editor, surface, pages };
}

type Mounted = ReturnType<typeof mount>;

/** The text of each cell, row by row, in document order. */
function rows({ surface }: Mounted): string[][] {
  const xml = serializeOoxmlPart(surface.session.part());
  const body = xml.slice(xml.indexOf('<w:tbl>'), xml.indexOf('</w:tbl>'));
  return [...body.matchAll(/<w:tr>([\s\S]*?)<\/w:tr>/g)].map((row) =>
    [...row[1]!.matchAll(/<w:tc>([\s\S]*?)<\/w:tc>/g)].map((cell) =>
      [...cell[1]!.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>|<w:tab\/>/g)]
        .map((part) => part[1] ?? '\t')
        .join('')
    )
  );
}

/** The `w:tc` markup of the second table row. */
function rowCells({ surface }: Mounted): string[] {
  const xml = serializeOoxmlPart(surface.session.part());
  const row = [...xml.matchAll(/<w:tr>([\s\S]*?)<\/w:tr>/g)][1]![1]!;
  return [...row.matchAll(/<w:tc>([\s\S]*?)<\/w:tc>/g)].map((cell) => cell[1]!);
}

/** Copy the source paragraphs as a triple click selects them: up to the next paragraph. */
function copySource(mounted: Mounted, count = 1): DataTransfer {
  const ids = mounted.surface.session.paragraphIds();
  mounted.surface.setSelection({
    anchor: { paragraphId: ids[0]!, offset: 0 },
    head: { paragraphId: ids[count]!, offset: 0 },
  });
  const clipboardData = new DataTransfer();
  mounted.pages.dispatchEvent(
    new ClipboardEvent('copy', { clipboardData, bubbles: true, cancelable: true })
  );
  return clipboardData;
}

function paste(mounted: Mounted, clipboardData: DataTransfer, plain: boolean): void {
  if (plain) {
    mounted.pages.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'V',
        code: 'KeyV',
        metaKey: true,
        ctrlKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      })
    );
  }
  mounted.pages.dispatchEvent(
    new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true })
  );
  expect(mounted.surface.state().lastRejection).toBeNull();
}

const ORIGINAL = [
  ['H1', 'H2', 'H3'],
  ['one', 'two', 'three'],
  ['x1', 'x2', 'x3'],
];

describe('a copied tab-separated paragraph pasted over a table row', () => {
  test('the copy writes tabs in its plain text, and the paragraph break it selects', () => {
    const mounted = mount(TABBED);
    expect(copySource(mounted).getData('text/plain')).toBe('Red\tGreen\tBlue\n');
  });

  for (const plain of [false, true]) {
    const lane = plain ? 'without formatting' : 'with formatting';
    test(`pasted ${lane}, it fills one part per cell, and one undo restores the row`, () => {
      const mounted = mount(TABBED);
      const copied = copySource(mounted);
      selectCellRectangle(mounted.surface, { row: 1, column: 0 }, { row: 1, column: 2 });
      paste(mounted, copied, plain);
      expect(rows(mounted)).toEqual([ORIGINAL[0], ['Red', 'Green', 'Blue'], ORIGINAL[2]]);
      // Each cell keeps its own fill and holds one paragraph.
      rowCells(mounted).forEach((cell, index) => {
        expect(cell).toContain(`w:fill="${FILLS[index]}"`);
        expect(cell.match(/<w:p[ >]/g)?.length).toBe(1);
      });
      mounted.editor.exec({ type: 'undo' });
      expect(rows(mounted)).toEqual(ORIGINAL);
    });
  }

  test('pasted with formatting, each part keeps its run formatting', () => {
    const mounted = mount(TABBED);
    const copied = copySource(mounted);
    selectCellRectangle(mounted.surface, { row: 1, column: 0 }, { row: 1, column: 2 });
    paste(mounted, copied, false);
    const [red, green, blue] = rowCells(mounted);
    expect(red).toContain('<w:b/>');
    expect(green).not.toContain('<w:b/>');
    expect(green).not.toContain('<w:i/>');
    expect(blue).toContain('<w:i/>');
  });

  test('a row selected with Select row takes the same parts', () => {
    const mounted = mount(TABBED);
    const copied = copySource(mounted);
    const one = mounted.surface.session
      .paragraphIds()
      .find((id) => paragraphTextOf(mounted.surface.session.part(), id) === 'two')!;
    mounted.surface.setSelection({
      anchor: { paragraphId: one, offset: 1 },
      head: { paragraphId: one, offset: 1 },
    });
    expect(mounted.editor.exec({ type: 'selectTableRegion', region: 'row' })).toMatchObject({
      ok: true,
    });
    expect(mounted.surface.state().cellSelection?.cellIds.length).toBe(3);
    paste(mounted, copied, false);
    expect(rows(mounted)[1]).toEqual(['Red', 'Green', 'Blue']);
  });

  for (const plain of [false, true]) {
    test(`pasted ${plain ? 'without' : 'with'} formatting over two rows, it fills both rows`, () => {
      const mounted = mount(TABBED);
      const copied = copySource(mounted);
      selectCellRectangle(mounted.surface, { row: 1, column: 0 }, { row: 2, column: 2 });
      paste(mounted, copied, plain);
      expect(rows(mounted)).toEqual([
        ORIGINAL[0],
        ['Red', 'Green', 'Blue'],
        ['Red', 'Green', 'Blue'],
      ]);
    });
  }

  test('Paste without formatting from the menu fills one part per cell', () => {
    const mounted = mount(TABBED);
    selectCellRectangle(mounted.surface, { row: 1, column: 0 }, { row: 1, column: 2 });
    mounted.editor.exec({ type: 'pasteWithoutFormatting', text: 'Red\tGreen\tBlue\n' });
    expect(rows(mounted)[1]).toEqual(['Red', 'Green', 'Blue']);
  });

  test('a field after a tab lands whole in its own cell', () => {
    const field =
      '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r>' +
      '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r>' +
      '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
    const mounted = mount(`<w:p><w:r><w:t>Page</w:t><w:tab/></w:r>${field}</w:p>`);
    const copied = copySource(mounted);
    selectCellRectangle(mounted.surface, { row: 1, column: 0 }, { row: 1, column: 1 });
    paste(mounted, copied, false);
    expect(rows(mounted)[1]).toEqual(['Page', '1', 'three']);
    const [, second] = rowCells(mounted);
    expect(second).toContain('w:fldCharType="begin"');
    expect(second).toContain('w:fldCharType="end"');
  });

  test('a line with no tab still fills every selected cell', () => {
    const mounted = mount('<w:p><w:r><w:t>Same</w:t></w:r></w:p>');
    const copied = copySource(mounted);
    selectCellRectangle(mounted.surface, { row: 1, column: 0 }, { row: 1, column: 2 });
    paste(mounted, copied, false);
    expect(rows(mounted)[1]).toEqual(['Same', 'Same', 'Same']);
  });
});

describe('a copied tab-separated grid pasted over a cell block', () => {
  for (const plain of [false, true]) {
    const lane = plain ? 'without formatting' : 'with formatting';
    test(`pasted ${lane}, two lines of two parts fill a 2 x 2 block`, () => {
      const mounted = mount(GRID);
      const copied = copySource(mounted, 2);
      expect(copied.getData('text/plain')).toBe('a\tb\nc\td\n');
      selectCellRectangle(mounted.surface, { row: 1, column: 0 }, { row: 2, column: 1 });
      paste(mounted, copied, plain);
      expect(rows(mounted)).toEqual([ORIGINAL[0], ['a', 'b', 'three'], ['c', 'd', 'x3']]);
    });

    test(`pasted ${lane}, two lines over three rows repeat from the first line`, () => {
      const mounted = mount(GRID);
      const copied = copySource(mounted, 2);
      selectCellRectangle(mounted.surface, { row: 0, column: 0 }, { row: 2, column: 1 });
      paste(mounted, copied, plain);
      expect(rows(mounted)).toEqual([
        ['a', 'b', 'H3'],
        ['c', 'd', 'three'],
        ['a', 'b', 'x3'],
      ]);
    });

    test(`pasted ${lane}, fewer parts than cells repeat, as plain text does`, () => {
      const mounted = mount('<w:p><w:r><w:t>a</w:t><w:tab/><w:t>b</w:t></w:r></w:p>');
      const copied = copySource(mounted);
      selectCellRectangle(mounted.surface, { row: 1, column: 0 }, { row: 1, column: 2 });
      paste(mounted, copied, plain);
      expect(rows(mounted)[1]).toEqual(['a', 'b', 'a']);
    });

    test(`pasted ${lane}, more parts than cells are cut off at the selection`, () => {
      const mounted = mount(TABBED);
      const copied = copySource(mounted);
      selectCellRectangle(mounted.surface, { row: 1, column: 0 }, { row: 1, column: 1 });
      paste(mounted, copied, plain);
      expect(rows(mounted)[1]).toEqual(['Red', 'Green', 'three']);
    });

    test(`pasted ${lane} over a right-to-left table, the first part goes into the first cell`, () => {
      const mounted = mount(TABBED, true);
      const copied = copySource(mounted);
      selectCellRectangle(mounted.surface, { row: 1, column: 0 }, { row: 1, column: 2 });
      paste(mounted, copied, plain);
      // The first `w:tc` of a `w:bidiVisual` row is its rightmost cell (§17.4.1).
      expect(rows(mounted)[1]).toEqual(['Red', 'Green', 'Blue']);
    });
  }
});

describe('external HTML with tabs pasted over a table row', () => {
  /** A paste event that carries both flavours, as another application writes them. */
  function pasteExternal(mounted: Mounted, text: string, html: string): void {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', text);
    clipboardData.setData('text/html', html);
    paste(mounted, clipboardData, false);
  }

  // Selected as a row, as the row grip and Select row do.
  const selectRow = (mounted: Mounted) =>
    selectCellRectangle(
      mounted.surface,
      { row: 1, column: 0 },
      { row: 1, column: 2 },
      { asRows: true }
    );

  test('tab spans fill one part per cell and keep their run formatting', () => {
    const mounted = mount('<w:p/>');
    selectRow(mounted);
    const tab = '<span style="white-space:pre;mso-tab-count:1">\t</span>';
    pasteExternal(mounted, 'Red\tGreen\tBlue', `<p><b>Red</b>${tab}Green${tab}<i>Blue</i></p>`);
    expect(rows(mounted)[1]).toEqual(['Red', 'Green', 'Blue']);
    const [red, , blue] = rowCells(mounted);
    expect(red).toContain('<w:b/>');
    expect(blue).toContain('<w:i/>');
    rowCells(mounted).forEach((cell, index) => expect(cell).toContain(FILLS[index]!));
  });

  test('literal tabs in preformatted text fill one part per cell', () => {
    const mounted = mount('<w:p/>');
    selectRow(mounted);
    pasteExternal(mounted, 'Red\tGreen\tBlue', '<pre>Red\tGreen\tBlue</pre>');
    expect(rows(mounted)[1]).toEqual(['Red', 'Green', 'Blue']);
  });

  test('tabs that the HTML collapses to spaces fill the cells from the plain text', () => {
    const mounted = mount('<w:p/>');
    selectRow(mounted);
    pasteExternal(mounted, 'Red\tGreen\tBlue', '<p><b>Red\tGreen\tBlue</b></p>');
    expect(rows(mounted)[1]).toEqual(['Red', 'Green', 'Blue']);
    rowCells(mounted).forEach((cell, index) => expect(cell).toContain(FILLS[index]!));
  });

  test('HTML with no tab still fills every cell with its formatting', () => {
    const mounted = mount('<w:p/>');
    selectRow(mounted);
    pasteExternal(mounted, 'Same', '<p><b>Same</b></p>');
    expect(rows(mounted)[1]).toEqual(['Same', 'Same', 'Same']);
    for (const cell of rowCells(mounted)) expect(cell).toContain('<w:b/>');
  });

  const TABLE_HTML = '<table><tr><td><b>S1</b></td><td>S2</td><td><i>S3</i></td></tr></table>';

  test('a copied HTML table over part of a row still fills cell by cell', () => {
    const mounted = mount('<w:p/>');
    selectCellRectangle(mounted.surface, { row: 1, column: 0 }, { row: 1, column: 1 });
    pasteExternal(mounted, 'S1\tS2\tS3', TABLE_HTML);
    expect(rows(mounted)[1]).toEqual(['S1', 'S2', 'three']);
    const [first, second] = rowCells(mounted);
    expect(first).toContain('<w:b/>');
    expect(second).not.toContain('<w:b/>');
    rowCells(mounted).forEach((cell, index) => expect(cell).toContain(FILLS[index]!));
    // The rectangle stays selected after a table paste.
    expect(mounted.surface.state().cellSelection?.cellIds.length).toBe(2);
  });

  test('a copied HTML table over a whole row still lands as rows above it', () => {
    const mounted = mount('<w:p/>');
    selectRow(mounted);
    pasteExternal(mounted, 'S1\tS2\tS3', TABLE_HTML);
    expect(rows(mounted)).toEqual([ORIGINAL[0], ['S1', 'S2', 'S3'], ...ORIGINAL.slice(1)]);
  });
});
