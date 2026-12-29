import { describe, expect, test } from 'bun:test';
import { readOoxmlPart } from '../../store/package/ooxml-tree.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import type { TableFragmentRecord } from '../semantic-records.ts';

// A trailing w:ind (CT_Ind, ECMA-376 Part 1 §17.3.1.12) in the text minimum of an AutoFit column
// (ST_TblLayoutType, §17.18.87) against the cell's w:tcW preference (CT_TblWidth, §17.4.71).
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

const LEGACY = [undefined, 11, 14] as const;
// The rule applies to no unlisted mode, so 13 keeps the same floor as 15.
const CLAMPED = [13, 15] as const;
const ALL = [...LEGACY, ...CLAMPED];

// 11 characters of 6 pt each at 11 pt, plus two cell margins of 5.4 pt.
const WORD = 'WWWWWWWWWWW';
const MARGINS_PT = 10.8;
const UNINDENTED_PT = 66 + MARGINS_PT;

interface TableInput {
  readonly pPr?: string;
  readonly text?: string;
  readonly preferredTwips?: number;
  readonly mode?: number;
  readonly fixed?: boolean;
}

function firstCellOf(
  widths: string,
  cells: readonly string[],
  mode: number | undefined,
  charWidth: number
) {
  const xml =
    `<w:document xmlns:w="${W}"><w:body><w:tbl><w:tblPr>${widths}` +
    '<w:tblCellMar><w:left w:w="108" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar>' +
    `</w:tblPr>${cells.join('')}</w:tbl></w:body></w:document>`;
  const read = readOoxmlPart(xml, { name: '/word/document.xml', contentType: 'app/xml' });
  if (!read.ok) throw new Error(read.reason);
  const result = layoutSemanticDocument(read.part, 1, {
    measurer: createFixedMeasurer(charWidth, 12),
    ...(mode === undefined ? {} : { compatibilityMode: mode }),
    geometry: { width: 450, height: 600, margin: { top: 0, bottom: 0, left: 0, right: 0 } },
  });
  const table = result.pages[0]!.fragments.find(
    (fragment): fragment is TableFragmentRecord => fragment.kind === 'table'
  )!;
  const cell = table.rows[0]!.cells[0]!;
  return {
    width: cell.box.width,
    lines: cell.blocks.flatMap((block) => (block.kind === 'paragraph' ? block.lines : [])),
  };
}

const cellXml = (width: string, text: string, pPr = '') =>
  `<w:tc><w:tcPr><w:tcW ${width}/></w:tcPr><w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}` +
  `<w:r><w:rPr><w:sz w:val="22"/></w:rPr><w:t>${text}</w:t></w:r></w:p></w:tc>`;

/** The first cell of a 300 pt table with two columns. */
function firstCell({
  pPr = '',
  text = WORD,
  preferredTwips = 1340,
  mode,
  fixed = false,
}: TableInput) {
  const rest = 6000 - preferredTwips;
  return firstCellOf(
    `<w:tblW w:w="6000" w:type="dxa"/>${fixed ? '<w:tblLayout w:type="fixed"/>' : ''}`,
    [
      `<w:tblGrid><w:gridCol w:w="${preferredTwips}"/><w:gridCol w:w="${rest}"/></w:tblGrid><w:tr>`,
      cellXml(`w:w="${preferredTwips}" w:type="dxa"`, text, pPr),
      cellXml(`w:w="${rest}" w:type="dxa"`, 'x'),
      '</w:tr>',
    ],
    mode,
    6
  );
}

const right = (twips: number) => `<w:ind w:right="${twips}"/>`;

// 18, 6, 0, -0.5, -5.4, -12, and -30 pt.
const SWEEP = [360, 120, 0, -10, -108, -240, -600];

for (const preferredTwips of [1340, 980]) {
  const preferred = preferredTwips / 20;
  describe(`a cell that prefers ${preferred} pt`, () => {
    for (const mode of LEGACY) {
      test(`adds a signed trailing indent to the word in mode ${mode ?? 'absent'}`, () => {
        for (const twips of SWEEP) {
          const cell = firstCell({ pPr: right(twips), preferredTwips, mode });
          expect(cell.width).toBeCloseTo(Math.max(preferred, UNINDENTED_PT + twips / 20), 6);
          expect(cell.lines).toHaveLength(1);
        }
      });
    }

    for (const mode of CLAMPED) {
      test(`adds only a positive trailing indent to the word in mode ${mode}`, () => {
        for (const twips of SWEEP) {
          const cell = firstCell({ pPr: right(twips), preferredTwips, mode });
          expect(cell.width).toBeCloseTo(UNINDENTED_PT + Math.max(0, twips / 20), 6);
          expect(cell.lines).toHaveLength(1);
        }
      });
    }
  });
}

test('both signed indents lower a legacy minimum; only the leading one lowers a modern one', () => {
  const pPr = '<w:ind w:left="-100" w:right="-100"/>';
  for (const mode of LEGACY)
    expect(firstCell({ pPr, preferredTwips: 980, mode }).width).toBeCloseTo(UNINDENTED_PT - 10, 6);
  expect(firstCell({ pPr, preferredTwips: 980, mode: 15 }).width).toBeCloseTo(UNINDENTED_PT - 5, 6);
});

test('a right-to-left paragraph uses its end side as the trailing side', () => {
  const trailing = '<w:bidi/><w:ind w:end="-100"/>';
  const leading = '<w:bidi/><w:ind w:start="-100"/>';
  const width = (pPr: string, mode?: number) => firstCell({ pPr, preferredTwips: 980, mode }).width;
  for (const mode of LEGACY) expect(width(trailing, mode)).toBeCloseTo(UNINDENTED_PT - 5, 6);
  expect(width(trailing, 15)).toBeCloseTo(UNINDENTED_PT, 6);
  for (const mode of ALL) expect(width(leading, mode)).toBeCloseTo(UNINDENTED_PT - 5, 6);
});

test('a hanging first line keeps its shift beside a negative trailing indent', () => {
  // The hanging indent takes the first word back to the cell's content edge.
  const pPr = '<w:ind w:left="200" w:right="-100" w:hanging="200"/>';
  for (const mode of LEGACY)
    expect(firstCell({ pPr, preferredTwips: 980, mode }).width).toBeCloseTo(UNINDENTED_PT - 5, 6);
  expect(firstCell({ pPr, preferredTwips: 980, mode: 15 }).width).toBeCloseTo(UNINDENTED_PT, 6);
});

test('a trailing indent longer than the word leaves a zero text minimum', () => {
  for (const mode of LEGACY) {
    const cell = firstCell({ pPr: right(-600), text: 'ab', preferredTwips: 100, mode });
    expect(cell.width).toBeCloseTo(MARGINS_PT, 6);
  }
});

test('a fixed table keeps its column for every trailing indent', () => {
  for (const mode of ALL)
    for (const twips of SWEEP)
      expect(
        firstCell({ pPr: right(twips), preferredTwips: 980, mode, fixed: true }).width
      ).toBeCloseTo(49, 6);
});

test('a percentage table without a mode keeps its column when the indent makes room', () => {
  // 12 characters take 69.09 pt, so the word and its margins pass the stated width by 2 to 4 pt.
  const width = (text: string, pPr = '', mode?: number) =>
    firstCellOf(
      '<w:tblW w:w="5583" w:type="pct"/>',
      [
        '<w:tblGrid><w:gridCol w:w="1553"/><w:gridCol w:w="8737"/></w:tblGrid><w:tr>',
        cellXml('w:w="757" w:type="pct"', text, pPr),
        cellXml('w:w="4243" w:type="pct"', 'x'),
        '</w:tr>',
      ],
      mode,
      69.09 / 12
    ).width;
  const word = 'WWWWWWWWWWWW';
  const stated = width('x');
  expect(stated).toBeLessThan(69.09 + MARGINS_PT);
  expect(width(word)).toBeGreaterThan(stated + 1);
  expect(width(word, right(-879))).toBeCloseTo(stated, 6);
  // Mode 15 ignores the indent.
  expect(width(word, right(-879), 15)).toBeCloseTo(width(word, '', 15), 6);
});
