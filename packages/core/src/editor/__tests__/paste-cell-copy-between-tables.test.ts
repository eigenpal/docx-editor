// Cells copied from one table (`w:tbl`, CT_Tbl, ECMA-376 Part 1 §17.4.37) and pasted over the
// selected cells of another (`w:tc`, CT_Tc, §17.4.65). Each target cell keeps its own cell
// properties, such as its shading (`w:shd`, §17.4.32) and width (`w:tcW`, §17.4.71). A rich
// paste keeps the run formatting of each source cell (`w:rPr`, §17.3.2.28); a paste without
// formatting brings only the text. Cells that are not whole rows overwrite the selection and
// repeat over a larger one, even when the selection is whole rows.
//
// Whole rows (`w:tr`, CT_Row, §17.4.78) are inserted above the target only when the copy holds
// rows with their row ends AND the target was selected as rows (row grip, Select row, Select
// table). Cells dragged across a row are not rows: pasted over a row, they replace its cells.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { createDocxEditor } from '../docx-editor.ts';
import { cellSelectionBetween } from '../../layout/semantic-cell-selection.ts';
import { serializeOoxmlPart } from '../../store/package/ooxml-serialize.ts';
import { docx } from './paginated-surface-fixtures.ts';

const opened: (() => void)[] = [];
afterEach(() => opened.splice(0).forEach((close) => close()));

const FILLS = ['FFC7CE', 'C6EFCE', 'BDD7EE'];
const run = (text: string, rPr = '') =>
  `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ''}<w:t>${text}</w:t></w:r>`;
const tc = (content: string, width: number, fill?: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>` +
  (fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${fill}"/>` : '') +
  `</w:tcPr><w:p>${content}</w:p></w:tc>`;
const grid = (widths: number[]) =>
  `<w:tblGrid>${widths.map((width) => `<w:gridCol w:w="${width}"/>`).join('')}</w:tblGrid>`;
// The source: two rows, its own fill and widths, and formatted runs.
const SOURCE =
  `<w:tbl>${grid([1500, 2500, 1800])}` +
  `<w:tr>${tc(run('S11', '<w:b/>'), 1500, 'D9D9D9')}${tc(run('S12', '<w:color w:val="FF0000"/>'), 2500, 'D9D9D9')}${tc(run('S13', '<w:i/>'), 1800, 'D9D9D9')}</w:tr>` +
  `<w:tr>${tc(run('S21'), 1500)}${tc(run('S22', '<w:b/>'), 2500)}${tc(run('S23'), 1800)}</w:tr></w:tbl>`;
// The target: a header row and three rows filled per column.
const TARGET =
  `<w:tbl>${grid([2000, 2000, 2000])}` +
  `<w:tr>${['H1', 'H2', 'H3'].map((text) => tc(run(text), 2000)).join('')}</w:tr>` +
  [1, 2, 3]
    .map(
      (row) =>
        `<w:tr>${[1, 2, 3].map((column) => tc(run(`t${row}${column}`), 2000, FILLS[column - 1])).join('')}</w:tr>`
    )
    .join('') +
  '</w:tbl>';

function mount(source = SOURCE) {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: docx(`${source}<w:p/>${TARGET}<w:p/>`),
  });
  opened.push(() => {
    editor.destroy();
    container.remove();
  });
  return { editor, surface: editor.surface!, pages: container.querySelector('.docx-pages')! };
}

type Mounted = ReturnType<typeof mount>;

/** Select cells of table `index` by row and cell ordinal, from 0. */
function select(
  mounted: Mounted,
  index: number,
  from: [number, number],
  to: [number, number],
  asRows = false
) {
  const seen = new Set<string>();
  const table = mounted.surface
    .layout()
    .pages.flatMap((page) => page.fragments)
    .filter((fragment) => fragment.kind === 'table')
    .filter((fragment) => !seen.has(fragment.tableId) && seen.add(fragment.tableId))[index];
  if (!table || table.kind !== 'table') throw new Error('no table');
  const address = ([row, column]: [number, number]) => {
    const record = table.rows[row]!;
    const cell = record.cells[column]!;
    return {
      tableId: table.tableId,
      rowId: record.id,
      cellId: cell.id,
      rowIndex: row,
      gridColumn: cell.gridColumn,
      gridSpan: cell.gridSpan,
    };
  };
  const rectangle = cellSelectionBetween(mounted.surface.layout(), address(from), address(to));
  if (!rectangle) throw new Error('no rectangle');
  // `asRows`: selected as rows, as the row grip and Select row do; otherwise as a drag does.
  mounted.surface.setCellSelection(asRows ? { ...rectangle, selectedAsRows: true } : rectangle);
}

const AS_ROWS = true;

function copy(mounted: Mounted): DataTransfer {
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

/** Select the source table and the paragraph after it as text, which copies the table. */
function copyTableAsText(mounted: Mounted): void {
  const ids = mounted.surface.session.paragraphIds();
  // From the first source cell to the start of the paragraph after the table.
  mounted.surface.setSelection({
    anchor: { paragraphId: ids[0]!, offset: 0 },
    head: { paragraphId: ids[6]!, offset: 0 },
  });
}

/** Each `w:tc` of the target table as text, fill, width, and run marks. */
function target(mounted: Mounted): string[][] {
  const xml = serializeOoxmlPart(mounted.surface.session.part());
  const tables = [...xml.matchAll(/<w:tbl>([\s\S]*?)<\/w:tbl>/g)].map((match) => match[1]!);
  const last = tables[tables.length - 1]!;
  return [...last.matchAll(/<w:tr>([\s\S]*?)<\/w:tr>/g)].map((row) =>
    [...row[1]!.matchAll(/<w:tc>([\s\S]*?)<\/w:tc>/g)].map((cell) => {
      const body = cell[1]!;
      const text = [...body.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1]).join('');
      const fill = body.match(/w:fill="([^"]+)"/)?.[1] ?? '-';
      const width = body.match(/<w:tcW [^>]*w:w="(\d+)"/)?.[1] ?? '-';
      const marks = ['<w:b/>', '<w:i/>', 'w:color w:val="FF0000"']
        .filter((mark) => body.includes(mark))
        .map((mark) => mark.replace(/[<>/]|w:val=|"/g, '').trim())
        .join('+');
      return `${text} #${fill} ${width}${marks ? ` ${marks}` : ''}`;
    })
  );
}

const untouched = (row: number) => [1, 2, 3].map((c) => `t${row}${c} #${FILLS[c - 1]} 2000`);

describe('cells copied from another table', () => {
  test('a 2 x 2 block pasted over a 2 x 2 block keeps target fills and source run formatting', () => {
    const mounted = mount();
    select(mounted, 0, [0, 0], [1, 1]);
    const copied = copy(mounted);
    select(mounted, 1, [1, 0], [2, 1]);
    paste(mounted, copied, false);
    expect(target(mounted).slice(1)).toEqual([
      ['S11 #FFC7CE 2000 w:b', 'S12 #C6EFCE 2000 w:color FF0000', 't13 #BDD7EE 2000'],
      ['S21 #FFC7CE 2000', 'S22 #C6EFCE 2000 w:b', 't23 #BDD7EE 2000'],
      untouched(3),
    ]);
  });

  test('the same block pasted without formatting brings only the text', () => {
    const mounted = mount();
    select(mounted, 0, [0, 0], [1, 1]);
    const copied = copy(mounted);
    select(mounted, 1, [1, 0], [2, 1]);
    paste(mounted, copied, true);
    expect(target(mounted).slice(1)).toEqual([
      ['S11 #FFC7CE 2000', 'S12 #C6EFCE 2000', 't13 #BDD7EE 2000'],
      ['S21 #FFC7CE 2000', 'S22 #C6EFCE 2000', 't23 #BDD7EE 2000'],
      untouched(3),
    ]);
  });

  test('part of a row pasted over two whole rows overwrites and repeats, adding no row', () => {
    const mounted = mount();
    select(mounted, 0, [0, 0], [0, 1]);
    const copied = copy(mounted);
    select(mounted, 1, [1, 0], [2, 2]);
    paste(mounted, copied, false);
    const repeated = [
      'S11 #FFC7CE 2000 w:b',
      'S12 #C6EFCE 2000 w:color FF0000',
      'S11 #BDD7EE 2000 w:b',
    ];
    expect(target(mounted)).toEqual([
      ['H1 #- 2000', 'H2 #- 2000', 'H3 #- 2000'],
      repeated,
      repeated,
      untouched(3),
    ]);
  });

  test('a table copied with the text around it, pasted over rows selected as rows, goes above them', () => {
    const mounted = mount();
    copyTableAsText(mounted);
    const copied = copy(mounted);
    select(mounted, 1, [1, 0], [2, 2], AS_ROWS);
    paste(mounted, copied, false);
    const rows = target(mounted);
    expect(rows).toHaveLength(6);
    expect(rows[3]).toEqual(untouched(1));
  });

  test('cells with a bookmark, pasted over whole rows, overwrite them as text', () => {
    // A bookmark (`w:bookmarkStart`, §17.13.6.2) cannot repeat, so the cells paste as text.
    const marked = SOURCE.replace(
      '<w:p><w:r><w:rPr><w:b/>',
      '<w:p><w:bookmarkStart w:id="1" w:name="mark"/><w:bookmarkEnd w:id="1"/><w:r><w:rPr><w:b/>'
    );
    const mounted = mount(marked);
    select(mounted, 0, [0, 0], [0, 1]);
    const copied = copy(mounted);
    select(mounted, 1, [1, 0], [1, 2]);
    paste(mounted, copied, false);
    const rows = target(mounted);
    expect(rows).toHaveLength(4);
    expect(rows[1]!.map((cell) => cell.split(' ')[0])).toEqual(['S11', 'S12', 'S11']);
  });

  test('C3b: rows copied as rows, pasted over rows selected as rows, go above them', () => {
    const mounted = mount();
    select(mounted, 0, [0, 0], [1, 2], AS_ROWS);
    const copied = copy(mounted);
    select(mounted, 1, [1, 0], [2, 2], AS_ROWS);
    paste(mounted, copied, false);
    const rows = target(mounted);
    expect(rows).toHaveLength(6);
    expect(rows[1]![0]).toStartWith('S11 #D9D9D9 1500');
    expect(rows[3]).toEqual(untouched(1));
  });
});

// The cases of issue #2751: a row's cells copied by a drag, or rows copied as rows, pasted over
// a row selected by a drag or as a row. Each target cell keeps its fill and width.
describe('cells pasted over selected rows (#2751)', () => {
  const OVERWRITTEN = [
    'S11 #FFC7CE 2000 w:b',
    'S12 #C6EFCE 2000 w:color FF0000',
    'S13 #BDD7EE 2000 w:i',
  ];
  const OVERWRITTEN_SECOND = ['S21 #FFC7CE 2000', 'S22 #C6EFCE 2000 w:b', 'S23 #BDD7EE 2000'];
  const HEADER = ['H1 #- 2000', 'H2 #- 2000', 'H3 #- 2000'];

  test('C1: a row dragged across, pasted over a row dragged across, replaces its cells', () => {
    const mounted = mount();
    select(mounted, 0, [0, 0], [0, 2]);
    const copied = copy(mounted);
    select(mounted, 1, [1, 0], [1, 2]);
    paste(mounted, copied, false);
    expect(target(mounted)).toEqual([HEADER, OVERWRITTEN, untouched(2), untouched(3)]);
  });

  test('C1 without formatting: the cells take only the text', () => {
    const mounted = mount();
    select(mounted, 0, [0, 0], [0, 2]);
    const copied = copy(mounted);
    select(mounted, 1, [1, 0], [1, 2]);
    paste(mounted, copied, true);
    expect(target(mounted)[1]).toEqual([
      'S11 #FFC7CE 2000',
      'S12 #C6EFCE 2000',
      'S13 #BDD7EE 2000',
    ]);
    expect(target(mounted)).toHaveLength(4);
  });

  test('C3: a row dragged across, pasted over a row selected as a row, replaces its cells', () => {
    const mounted = mount();
    select(mounted, 0, [0, 0], [0, 2]);
    const copied = copy(mounted);
    select(mounted, 1, [1, 0], [1, 2], AS_ROWS);
    paste(mounted, copied, false);
    expect(target(mounted)).toEqual([HEADER, OVERWRITTEN, untouched(2), untouched(3)]);
  });

  test('C3 without formatting: the cells take only the text', () => {
    const mounted = mount();
    select(mounted, 0, [0, 0], [0, 2]);
    const copied = copy(mounted);
    select(mounted, 1, [1, 0], [1, 2], AS_ROWS);
    paste(mounted, copied, true);
    expect(target(mounted)[1]).toEqual([
      'S11 #FFC7CE 2000',
      'S12 #C6EFCE 2000',
      'S13 #BDD7EE 2000',
    ]);
    expect(target(mounted)).toHaveLength(4);
  });

  test('C3b: a row copied as a row, pasted over a row selected as a row, goes above it', () => {
    const mounted = mount();
    select(mounted, 0, [0, 0], [0, 2], AS_ROWS);
    const copied = copy(mounted);
    select(mounted, 1, [1, 0], [1, 2], AS_ROWS);
    paste(mounted, copied, false);
    const rows = target(mounted);
    expect(rows).toHaveLength(5);
    expect(rows[1]).toEqual([
      'S11 #D9D9D9 1500 w:b',
      'S12 #D9D9D9 2500 w:color FF0000',
      'S13 #D9D9D9 1800 w:i',
    ]);
    expect(rows.slice(2)).toEqual([untouched(1), untouched(2), untouched(3)]);
  });

  test('C3c: a row copied as a row, pasted over a row dragged across, replaces its cells', () => {
    const mounted = mount();
    select(mounted, 0, [0, 0], [0, 2], AS_ROWS);
    const copied = copy(mounted);
    select(mounted, 1, [1, 0], [1, 2]);
    paste(mounted, copied, false);
    expect(target(mounted)).toEqual([HEADER, OVERWRITTEN, untouched(2), untouched(3)]);
  });

  test('D2: a whole table, pasted over rows dragged across, replaces their cells', () => {
    const mounted = mount();
    copyTableAsText(mounted);
    const copied = copy(mounted);
    select(mounted, 1, [1, 0], [2, 2]);
    paste(mounted, copied, false);
    expect(target(mounted)).toEqual([HEADER, OVERWRITTEN, OVERWRITTEN_SECOND, untouched(3)]);
  });

  test('D2: a table selected with Select table, pasted over rows dragged across, replaces their cells', () => {
    const mounted = mount();
    select(mounted, 0, [0, 0], [0, 0]);
    expect(mounted.editor.exec({ type: 'selectTableRegion', region: 'table' })).toMatchObject({
      ok: true,
    });
    const copied = copy(mounted);
    select(mounted, 1, [1, 0], [2, 2]);
    paste(mounted, copied, false);
    expect(target(mounted)).toEqual([HEADER, OVERWRITTEN, OVERWRITTEN_SECOND, untouched(3)]);
  });

  test('D2b: a whole table, pasted over rows selected as rows, goes above them', () => {
    const mounted = mount();
    select(mounted, 0, [0, 0], [0, 0]);
    expect(mounted.editor.exec({ type: 'selectTableRegion', region: 'table' })).toMatchObject({
      ok: true,
    });
    const copied = copy(mounted);
    select(mounted, 1, [1, 0], [2, 2], AS_ROWS);
    paste(mounted, copied, false);
    const rows = target(mounted);
    expect(rows).toHaveLength(6);
    expect(rows[1]![0]).toStartWith('S11 #D9D9D9 1500');
    expect(rows.slice(3)).toEqual([untouched(1), untouched(2), untouched(3)]);
  });

  test('F1: part of a row, pasted over rows selected as rows, overwrites and repeats', () => {
    const mounted = mount();
    select(mounted, 0, [0, 0], [0, 1]);
    const copied = copy(mounted);
    select(mounted, 1, [1, 0], [2, 2], AS_ROWS);
    paste(mounted, copied, false);
    const repeated = [
      'S11 #FFC7CE 2000 w:b',
      'S12 #C6EFCE 2000 w:color FF0000',
      'S11 #BDD7EE 2000 w:b',
    ];
    expect(target(mounted)).toEqual([HEADER, repeated, repeated, untouched(3)]);
  });

  test('one undo step restores the replaced cells, and redo replaces them again', () => {
    const mounted = mount();
    select(mounted, 0, [0, 0], [0, 2]);
    const copied = copy(mounted);
    select(mounted, 1, [1, 0], [1, 2]);
    const before = target(mounted);
    paste(mounted, copied, false);
    const after = target(mounted);
    expect(mounted.editor.exec({ type: 'undo' })).toMatchObject({ ok: true });
    expect(target(mounted)).toEqual(before);
    expect(mounted.editor.exec({ type: 'redo' })).toMatchObject({ ok: true });
    expect(target(mounted)).toEqual(after);
  });

  test('Select row and Select table select as rows; a drag, Select column, and Select cell do not', () => {
    const mounted = mount();
    const region = (name: 'row' | 'column' | 'cell' | 'table') => {
      expect(mounted.editor.exec({ type: 'selectTableRegion', region: name })).toMatchObject({
        ok: true,
      });
      return mounted.surface.state().cellSelection?.selectedAsRows;
    };
    select(mounted, 1, [1, 0], [1, 2]);
    expect(mounted.surface.state().cellSelection?.selectedAsRows).toBeUndefined();
    expect(region('row')).toBe(true);
    expect(region('cell')).toBeUndefined();
    expect(region('column')).toBeUndefined();
    expect(region('table')).toBe(true);
  });
});
