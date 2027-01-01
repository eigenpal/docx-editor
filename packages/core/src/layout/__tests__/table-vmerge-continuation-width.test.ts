import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlPart } from '@docx-editor.dev/core/store';
import { createFixedMeasurer, layoutSemanticDocument, type RevisionDisplayMode } from '../index.ts';
import type { TableFragmentRecord } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
const RESTART = '<w:vMerge w:val="restart"/>';
const CONTINUE = '<w:vMerge/>';
const REVISION = 'w:id="1" w:author="A" w:date="2026-01-01T00:00:00Z"';

const tc = (twips: number | null, text = 'A', merge = '', span = 1) =>
  `<w:tc><w:tcPr>${twips === null ? '' : `<w:tcW w:w="${twips}" w:type="dxa"/>`}` +
  `${span > 1 ? `<w:gridSpan w:val="${span}"/>` : ''}${merge}</w:tcPr>` +
  `<w:p>${text ? `<w:r><w:t>${text}</w:t></w:r>` : ''}</w:p></w:tc>`;
const tr = (cells: readonly string[], trPr = '') =>
  `<w:tr>${trPr ? `<w:trPr>${trPr}</w:trPr>` : ''}${cells.join('')}</w:tr>`;
const sdt = (content: string) => `<w:sdt><w:sdtPr/><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
const customXml = (content: string) => `<w:customXml w:element="x">${content}</w:customXml>`;
const gridCol = (twips: number | null) =>
  twips === null ? '<w:gridCol/>' : `<w:gridCol w:w="${twips}"/>`;
const table = (rows: readonly string[], fixed: boolean, grid: (number | null)[] = [2000, 2000]) =>
  `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/>` +
  `${fixed ? '<w:tblLayout w:type="fixed"/>' : ''}</w:tblPr>` +
  `<w:tblGrid>${grid.map(gridCol).join('')}</w:tblGrid>` +
  `${rows.join('')}</w:tbl>`;

const plain = (twips = 2000) => tr([tc(twips), tc(2000, 'B')]);
const head = (trPr = '', headPr = '') => tr([tc(2000, 'A', RESTART + headPr), tc(2000, 'B')], trPr);
const continuation = (twips: number, trPr = '', merge = CONTINUE) =>
  tr([tc(twips, '', merge), tc(2000, 'C')], trPr);
const hiddenMark = (twips: number, merge = '') =>
  `<w:tc><w:tcPr><w:tcW w:w="${twips}" w:type="dxa"/>${merge}</w:tcPr>` +
  '<w:p><w:pPr><w:rPr><w:vanish/></w:rPr></w:pPr></w:p></w:tc>';
const threeColumns = [2000, 2000, 2000];
const lastOfThree = tr([tc(2000), tc(2000), tc(2000)]);
const WORD_REFERENCE_PAGE =
  '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1080" w:right="1080" ' +
  'w:bottom="1080" w:left="1080" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr>';
const SKIP_ONE = '<w:gridBefore w:val="1"/><w:wBefore w:w="2000" w:type="dxa"/>';
const PAST_GRID_END = 5000;
const percentHead =
  `<w:tc><w:tcPr><w:tcW w:w="1250" w:type="pct"/>${RESTART}</w:tcPr>` +
  '<w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc>';
const hiddenRow = tr([hiddenMark(2000), hiddenMark(2000)], '<w:hidden/>');

function tableFragment(bodyXml: string, displayMode?: RevisionDisplayMode): TableFragmentRecord {
  const result = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body>${bodyXml}${WORD_REFERENCE_PAGE}</w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!result.ok) throw new Error(result.reason);
  const part: OoxmlPart = result.part;
  const layout = layoutSemanticDocument(part, 0, {
    measurer: createFixedMeasurer(),
    ...(displayMode ? { displayMode } : {}),
  });
  const fragment = layout.pages
    .flatMap((page) => page.fragments)
    .find((item): item is TableFragmentRecord => item.kind === 'table');
  if (!fragment) throw new Error('no table');
  return fragment;
}

const unmergedLastRowWidths = (fragment: TableFragmentRecord) =>
  fragment.rows.at(-1)!.cells.map((cell) => cell.box.width);
const widths = (rows: readonly string[], fixed: boolean, grid?: (number | null)[]) =>
  unmergedLastRowWidths(tableFragment(table(rows, fixed, grid)));

describe.each([
  ['an AutoFit', false],
  ['a fixed', true],
] as const)('%s table', (_layout, fixed) => {
  test.each<[string, readonly string[], number[] | undefined, number[]]>([
    ['a wider continuation', [head(), continuation(4000), plain()], undefined, [100, 100]],
    [
      'a continuation after w:gridBefore',
      [
        tr([tc(2000, 'x'), tc(2000, 'A', RESTART), tc(2000, 'B')]),
        tr([tc(4000, '', CONTINUE), tc(2000, 'C')], SKIP_ONE),
        lastOfThree,
      ],
      threeColumns,
      [100, 100, 100],
    ],
    [
      'a merge with w:gridBefore on every row',
      [
        tr([tc(2000, 'A', RESTART), tc(2000, 'B')], SKIP_ONE),
        tr([tc(4000, '', CONTINUE), tc(2000, 'C')], SKIP_ONE),
        tr([tc(2000), tc(2000, 'B')], SKIP_ONE),
      ],
      threeColumns,
      [100, 100],
    ],
    [
      'a continuation row in a content control',
      [head(), sdt(continuation(4000)), plain()],
      undefined,
      [100, 100],
    ],
    [
      'a continuation cell in a content control',
      [head(), tr([sdt(tc(4000, '', CONTINUE)), tc(2000, 'C')]), plain()],
      undefined,
      [100, 100],
    ],
    [
      'a continuation below a custom XML row',
      [head(), customXml(continuation(2000)), continuation(4000), plain()],
      undefined,
      [100, 100],
    ],
    [
      'a continuation in a row with a custom XML cell',
      [head(), tr([tc(4000, '', CONTINUE), customXml(tc(2000, 'C'))]), plain()],
      undefined,
      [100, 100],
    ],
    [
      'a continuation cell inside a content control and custom XML',
      [
        head(),
        customXml(sdt(tr([sdt(customXml(tc(4000, '', CONTINUE))), tc(2000, 'C')]))),
        plain(),
      ],
      undefined,
      [100, 100],
    ],
    [
      'a continuation below a row with w:hidden off',
      [
        head(),
        tr([hiddenMark(2000, CONTINUE), hiddenMark(2000)], '<w:hidden w:val="0"/>'),
        continuation(4000),
        plain(),
      ],
      undefined,
      [100, 100],
    ],
    [
      'a continuation as wide as the whole table',
      [
        tr([tc(3085, 'A', RESTART), tc(819, 'B'), tc(6006, 'C')]),
        tr([tc(9910, '', CONTINUE), tc(819, 'D'), tc(6006, 'E')]),
        tr([tc(3085), tc(819), tc(6006)]),
      ],
      [3085, 819, 6006],
      [154.25, 40.95, 300.3],
    ],
    [
      'a continuation of a spanning cell when the grid gives each column a width',
      [
        tr([tc(4000, 'A', RESTART, 2), tc(2000, 'B')]),
        tr([tc(8000, '', CONTINUE, 2), tc(2000, 'C')]),
        lastOfThree,
      ],
      threeColumns,
      [100, 100, 100],
    ],
  ])('ignores the width of %s', (_case, rows, grid, expected) => {
    expect(widths(rows, fixed, grid)).toEqual(expected);
  });

  test.each<[string, readonly string[], (number | null)[] | undefined, number[]]>([
    [
      'a cell that does not continue a merge',
      [plain(), plain(4000), plain()],
      undefined,
      [200, 100],
    ],
    [
      'a continuation in the first row',
      [continuation(4000), plain(), plain()],
      undefined,
      [200, 100],
    ],
    [
      'a continuation that spans fewer columns than the cell above',
      [
        tr([tc(4000, 'A', RESTART, 2), tc(2000, 'B')]),
        tr([tc(4000, '', CONTINUE), tc(2000, 'x'), tc(2000, 'C')]),
        lastOfThree,
      ],
      threeColumns,
      [200, 100, 100],
    ],
    [
      'two continuations that span more columns than the cell above',
      [
        tr([tc(2000, 'A', RESTART), tc(2000, 'x'), tc(2000, 'B')]),
        tr([tc(5000, '', CONTINUE, 2), tc(2000, 'C')]),
        tr([tc(6000, '', CONTINUE, 2), tc(2000, 'D')]),
        lastOfThree,
      ],
      threeColumns,
      [100, 200, 100],
    ],
    [
      'a continuation below a hidden row',
      [
        head(),
        tr([hiddenMark(2000, CONTINUE), hiddenMark(2000)], '<w:hidden/>'),
        continuation(4000),
        plain(),
      ],
      undefined,
      [200, 100],
    ],
    [
      'a continuation in a table with a hidden row in a custom XML content control',
      [head(), continuation(4000), plain(), customXml(sdt(hiddenRow))],
      undefined,
      [200, 100],
    ],
    [
      'a continuation that spans a column with no width',
      [
        tr([tc(2000, 'A', RESTART, 2), tc(2000, 'B')]),
        tr([tc(6000, '', CONTINUE, 2), tc(2000, 'C')]),
        lastOfThree,
      ],
      [2000, null, 2000],
      [100, 200, 100],
    ],
    [
      'a continuation with an unknown w:vMerge value',
      [head(), continuation(4000, '', '<w:vMerge w:val="bogus"/>'), plain()],
      undefined,
      [200, 100],
    ],
    [
      'a continuation in a row that w:gridSpan clamps to the grid end',
      [
        tr([tc(2000, 'A', RESTART), tc(2000, 'B', '', PAST_GRID_END)]),
        tr([tc(4000, '', CONTINUE), tc(2000, 'C', '', PAST_GRID_END)]),
        tr([tc(2000), tc(2000, 'B', '', PAST_GRID_END)]),
      ],
      undefined,
      [200, 100],
    ],
    [
      'a continuation in a row that w:gridBefore clamps to the grid end',
      [
        tr([tc(2000, 'A', RESTART)], `<w:gridBefore w:val="${PAST_GRID_END}"/>`),
        tr([tc(4000, '', CONTINUE)], `<w:gridBefore w:val="${PAST_GRID_END}"/>`),
        tr([tc(2000)], `<w:gridBefore w:val="${PAST_GRID_END}"/>`),
      ],
      undefined,
      [200],
    ],
    [
      'a continuation in a row that w:gridAfter clamps to the grid end',
      [
        tr([tc(2000, 'A', RESTART), tc(2000, 'B')], `<w:gridAfter w:val="${PAST_GRID_END}"/>`),
        tr([tc(4000, '', CONTINUE), tc(2000, 'C')], `<w:gridAfter w:val="${PAST_GRID_END}"/>`),
        tr([tc(2000), tc(2000, 'B')], `<w:gridAfter w:val="${PAST_GRID_END}"/>`),
      ],
      undefined,
      [200, 100],
    ],
  ])('keeps the width of %s', (_case, rows, grid, expected) => {
    expect(widths(rows, fixed, grid)).toEqual(expected);
  });

  test.each<[string, string, string]>([
    ['w:cellMerge', '', `<w:cellMerge ${REVISION} w:vMerge="cont"/>`],
    ['w:cellIns', '', `<w:cellIns ${REVISION}/>`],
    ['w:cellDel', '', `<w:cellDel ${REVISION}/>`],
  ])('keeps the width of a continuation in a table with %s', (_markup, trPr, tcPr) => {
    expect(widths([head(trPr, tcPr), continuation(4000), plain()], fixed)).toEqual([200, 100]);
  });

  const beforeRows = (markup: string) => (xml: string) => xml.replace('<w:tr>', `${markup}<w:tr>`);
  const aroundC = (kind: string) => (xml: string) =>
    xml.replace(/<w:r><w:t>C<\/w:t><\/w:r>/, (run) => `<w:${kind} ${REVISION}>${run}</w:${kind}>`);
  test.each<[string, (xml: string) => string]>([
    [
      'w:tblGridChange',
      (xml) =>
        xml.replace(
          '</w:tblGrid>',
          '<w:tblGridChange w:id="1"><w:tblGrid/></w:tblGridChange></w:tblGrid>'
        ),
    ],
    ['w:moveFromRangeStart', beforeRows(`<w:moveFromRangeStart ${REVISION} w:name="m"/>`)],
    ['w:moveToRangeEnd', beforeRows('<w:moveToRangeEnd w:id="1"/>')],
    ['w:customXmlInsRangeStart', beforeRows(`<w:customXmlInsRangeStart ${REVISION}/>`)],
  ])('keeps the width of a continuation in a table with %s', (_markup, mark) => {
    const xml = mark(table([head(), continuation(4000), plain()], fixed));
    expect(unmergedLastRowWidths(tableFragment(xml))).toEqual([200, 100]);
  });

  // A property revision record keeps an earlier state. The table lays out its current properties.
  test.each<[string, string, string, string]>([
    [
      'w:tcPrChange on the first cell',
      '',
      `<w:tcPrChange ${REVISION}><w:tcPr/></w:tcPrChange>`,
      '',
    ],
    [
      'w:tcPrChange on the continuation',
      '',
      '',
      `<w:tcPrChange ${REVISION}><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr></w:tcPrChange>`,
    ],
    ['w:trPrChange', `<w:trPrChange ${REVISION}><w:trPr/></w:trPrChange>`, '', ''],
  ])('ignores the width of a continuation in a table with %s', (_markup, trPr, headPr, contPr) => {
    const rows = [head(trPr, headPr), continuation(4000, '', CONTINUE + contPr), plain()];
    expect(widths(rows, fixed)).toEqual([100, 100]);
  });

  // An inserted or deleted row is shown whole, so the merge runs through it.
  test.each<[string, string, string]>([
    ['an inserted first row', `<w:ins ${REVISION}/>`, ''],
    ['a deleted first row', `<w:del ${REVISION}/>`, ''],
    ['an inserted continuation row', '', `<w:ins ${REVISION}/>`],
    ['a deleted continuation row', '', `<w:del ${REVISION}/>`],
  ])('ignores the width of a continuation in a table with %s', (_case, headTrPr, contTrPr) => {
    expect(widths([head(headTrPr), continuation(4000, contTrPr), plain()], fixed)).toEqual([
      100, 100,
    ]);
  });

  // A row left out in the display mode ends the merge. The next continuation starts the table.
  test.each<[string, RevisionDisplayMode, string, number[]]>([
    ['a deleted first row in the proposed view', 'proposed', 'del', [200, 100]],
    ['an inserted first row in the original view', 'original', 'ins', [200, 100]],
  ])('keeps the width of a continuation after %s', (_case, mode, kind, expected) => {
    const rows = [head(`<w:${kind} ${REVISION}/>`), continuation(4000), plain()];
    expect(unmergedLastRowWidths(tableFragment(table(rows, fixed), mode))).toEqual(expected);
  });

  // Table property records, and revisions and ranges in paragraph content, leave the rows and
  // cells of the merge as they are.
  test.each<[string, (xml: string) => string]>([
    [
      'w:tblPrChange',
      (xml) =>
        xml.replace(
          '</w:tblPr>',
          `<w:tblPrChange ${REVISION}><w:tblPr/></w:tblPrChange></w:tblPr>`
        ),
    ],
    [
      'w:tblPrExChange',
      (xml) =>
        xml.replace(
          '<w:tr>',
          `<w:tr><w:tblPrEx><w:tblPrExChange ${REVISION}><w:tblPrEx/></w:tblPrExChange></w:tblPrEx>`
        ),
    ],
    ['w:moveTo in a paragraph', aroundC('moveTo')],
    ['w:ins in a paragraph', aroundC('ins')],
    ['w:del in a paragraph', aroundC('del')],
    [
      'w:rPrChange in a paragraph',
      (xml) =>
        xml.replace(
          /<w:r><w:t>C<\/w:t><\/w:r>/,
          `<w:r><w:rPr><w:b/><w:rPrChange ${REVISION}><w:rPr/></w:rPrChange></w:rPr><w:t>C</w:t></w:r>`
        ),
    ],
    [
      'w14:conflictIns in a paragraph',
      (xml) =>
        xml.replace(
          /<w:r><w:t>C<\/w:t><\/w:r>/,
          (run) => `<w14:conflictIns xmlns:w14="${W14}" ${REVISION}>${run}</w14:conflictIns>`
        ),
    ],
    [
      'a bookmark between the rows of the merge',
      (xml) =>
        xml.replace(
          '</w:tr><w:tr>',
          '</w:tr><w:bookmarkStart w:id="0" w:name="b"/><w:bookmarkEnd w:id="0"/><w:tr>'
        ),
    ],
  ])('ignores the width of a continuation in a table with %s', (_markup, mark) => {
    const xml = mark(table([head(), continuation(4000), plain()], fixed));
    expect(unmergedLastRowWidths(tableFragment(xml))).toEqual([100, 100]);
  });

  test('ignores the width in a nested table', () => {
    const inner = table([head(), continuation(4000), plain()], fixed);
    const outer = table(
      [tr([`<w:tc><w:tcPr><w:tcW w:w="7000" w:type="dxa"/></w:tcPr>${inner}<w:p/></w:tc>`])],
      fixed,
      [7000]
    );
    const nested = tableFragment(outer).rows[0]!.cells[0]!.blocks.find(
      (block): block is TableFragmentRecord => block.kind === 'table'
    );
    expect(nested && unmergedLastRowWidths(nested)).toEqual([100, 100]);
  });
});

describe('a fixed merge with no grid width', () => {
  const rows = [tr([percentHead, tc(2000, 'B')]), continuation(910), tr([tc(null), tc(2000, 'B')])];

  test('keeps the width of the continuation when the first cell has a percentage width', () => {
    expect(widths(rows, true, [])).toEqual([45.5, 100]);
  });

  test('ignores the width of the continuation when the first cell has an absolute width', () => {
    const absoluteHead = [head(), continuation(4000), tr([tc(null), tc(2000, 'B')])];
    expect(widths(absoluteHead, true, [])).toEqual([100, 100]);
  });
});

describe('a fixed table where the first cell of a merge has no width', () => {
  const noWidth = (merge = '') => tr([tc(null, 'A', merge), tc(2000, 'B')]);
  const rows = [noWidth(RESTART), continuation(910), noWidth()];

  test('ignores the width of the continuation when the grid column has a width', () => {
    expect(widths(rows, true)).toEqual([100, 100]);
  });

  test('keeps the width of the continuation when the grid column has none', () => {
    expect(widths(rows, true, [])).toEqual([45.5, 100]);
  });
});
