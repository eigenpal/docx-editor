// Balanced columns (`w:cols`, CT_Columns, ECMA-376 Part 1, 17.6.4; `w:col`, CT_Column, 17.6.3)
// of plain paragraphs before a continuous section (`w:type`, CT_SectType, 17.6.22), in
// compatibility mode 15. The standard does not say how to fill the columns. Layout starts at the
// first column's share of the text width and changes the height in line steps. The first table
// holds measurements, in twips. The other cases apply the same rule.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlPart } from '@docx-editor.dev/core/store';
import {
  layoutBlocksWithColumnBalance,
  type BlockLayoutOptions,
  type BlockLayoutResult,
} from '../column-balance-layout.ts';
import type { SectionColumns } from '../section-properties.ts';
import {
  createFixedMeasurer,
  createLayoutSession,
  layoutSemanticDocument,
  type PageRecord,
  type SemanticLayout,
} from '../semantic-layout.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const measurer = createFixedMeasurer(6, 14);

function read(xml: string): OoxmlPart {
  const result = readOoxmlPart(xml, { name: '/word/document.xml', contentType: 'application/xml' });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}
/** A column count, or the widths of unequal columns with 720 twips between them. */
type Columns = number | readonly number[];
const section = (columns: Columns = 1) =>
  '<w:sectPr><w:type w:val="continuous"/><w:pgSz w:w="12240" w:h="12240"/>' +
  '<w:pgMar w:top="720" w:bottom="720" w:left="1440" w:right="1440" w:header="0" w:footer="0"/>' +
  (typeof columns === 'number'
    ? `<w:cols w:num="${columns}" w:space="720"/>`
    : `<w:cols w:num="${columns.length}" w:equalWidth="0">` +
      `${columns.map((width) => `<w:col w:w="${width}" w:space="720"/>`).join('')}</w:cols>`) +
  '</w:sectPr>';
const paragraph = (value: string, height: number, sectPr = '') =>
  '<w:p><w:pPr><w:widowControl w:val="0"/>' +
  `<w:spacing w:before="0" w:after="0" w:line="${height}" w:lineRule="exact"/>${sectPr}</w:pPr>` +
  `${value ? `<w:r><w:t>${value}</w:t></w:r>` : ''}</w:p>`;
const lines = (heights: readonly number[]) =>
  heights.map((height, index) => paragraph(`L${index}`, height)).join('');
const build = (body: string, columns: Columns, host?: number) =>
  read(
    `<w:document xmlns:w="${W}"><w:body>${host ? paragraph('HOST', host, section()) : ''}${body}` +
      `${paragraph('', 20, section(columns))}${paragraph('FOLLOW', 280)}${section()}` +
      '</w:body></w:document>'
  );
const lay = (part: OoxmlPart, mode = 15) =>
  layoutSemanticDocument(part, 1, { measurer, compatibilityMode: mode });

/** How many `L` lines each column holds, and where the next section starts, in twips. */
function placed(layout: SemanticLayout) {
  const columns = new Map<number, number>();
  let follow = NaN;
  for (const fragment of layout.pages.at(-1)!.fragments) {
    if (fragment.kind !== 'paragraph') continue;
    for (const line of fragment.lines) {
      const value = line.spans.map((span) => span.text).join('');
      if (value.startsWith('FOLLOW')) follow = line.box.y * 20;
      if (/^L\d+$/.test(value)) columns.set(line.box.x, (columns.get(line.box.x) ?? 0) + 1);
    }
  }
  return { counts: [...columns.values()], follow };
}
const repeat = (count: number, height: number) => Array.from({ length: count }, () => height);
const MIXED = [200, 200, 200, 200, 120, 200, 200, 200];

const MEASURED: {
  heights: readonly number[];
  columns: Columns;
  counts: readonly number[];
  bottom: number;
}[] = [
  { heights: [246, 241, 241], columns: 2, counts: [2, 1], bottom: 487 },
  { heights: [246, 241, 241, 241, 241], columns: 2, counts: [2, 3], bottom: 723 },
  // The trial that overflows never reaches the 282 lines, so it grows by 292.
  { heights: [292, 292, 292, 282, 282], columns: 2, counts: [2, 3], bottom: 856 },
  { heights: MIXED, columns: 2, counts: [5, 3], bottom: 920 },
  { heights: MIXED, columns: [3600, 5040], counts: [4, 4], bottom: 800 },
  {
    heights: [342, 328, 332, 354, 270, 302, 271],
    columns: [2448, 2160, 3312],
    counts: [2, 2, 3],
    bottom: 843,
  },
];

describe('mode 15 columns before a continuous section', () => {
  test.each(MEASURED)(
    '$heights in $columns split $counts',
    ({ heights, columns, counts, bottom }) => {
      // At the page top, and below a line whose height adds rounding to every sum.
      for (const host of [undefined, 207]) {
        const result = placed(lay(build(lines(heights), columns, host)));
        expect(result.counts).toEqual([...counts]);
        expect(result.follow).toBeCloseTo((host ?? 0) + bottom, 6);
      }
    }
  );

  test('a short empty paragraph sets the grid of an unequal section', () => {
    const body = lines([280, 280, 280]) + paragraph('', 60) + lines([280, 280, 280]);
    const result = placed(lay(build(body, [3600, 5040])));
    expect(result.counts).toEqual([3, 3]);
    expect(result.follow).toBeCloseTo(900, 6);
  });

  test('a wide first column steps down to the shortest height that fits', () => {
    // The share of the first column is 2600 twips, which would hold 13 lines.
    const result = placed(lay(build(lines(repeat(20, 200)), [6000, 2640])));
    expect(result.counts).toEqual([10, 10]);
    expect(result.follow).toBeCloseTo(2000, 6);
  });

  test('later modern values follow mode 15, and mode 13 has its own columns', () => {
    const wide = build(lines(repeat(20, 200)), [6000, 2640]);
    const tall = build(lines([246, 241, 241, 241, 241]), 2);
    const narrow = build(lines(MIXED), [3600, 5040]);
    for (const part of [wide, tall, narrow]) expect(lay(part, 16).pages).toEqual(lay(part).pages);
    // Tall lines take the shortest height; small lines start at an even share.
    expect(placed(lay(build(lines([251, 251, 251, 492]), 2), 13)).follow).toBeCloseTo(743, 6);
    expect(placed(lay(narrow, 13)).counts).toEqual([5, 3]);
  });

  test('a table keeps the shortest column height', () => {
    const table =
      '<w:tbl><w:tblPr><w:tblW w:w="2000" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
      '<w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:trPr>' +
      '<w:trHeight w:val="184" w:hRule="exact"/></w:trPr><w:tc><w:tcPr>' +
      `<w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${paragraph('Cell', 184)}</w:tc></w:tr></w:tbl>`;
    const part = build(lines([195, 195]) + table + paragraph('L2', 195), [3600, 5040]);
    expect(placed(lay(part))).toEqual({ counts: [2, 1], follow: expect.closeTo(390, 6) });
  });

  test('an edited layout agrees with a fresh one', () => {
    const session = createLayoutSession();
    const warm = (part: OoxmlPart, revision: number) =>
      layoutSemanticDocument(part, revision, { measurer, session, compatibilityMode: 15 });
    let revision = 0;
    const cases = [...MEASURED, { heights: repeat(20, 200), columns: [6000, 2640] as const }];
    for (const { heights, columns } of [...cases, ...cases.toReversed()]) {
      const part = build(lines(heights), columns, 207);
      const layout = warm(part, (revision += 1));
      expect(layout.pages).toEqual(lay(part).pages);
      expect(warm(part, (revision += 1)).pages).toEqual(layout.pages);
      expect(session.stats.placed).toBe(0);
    }
    // A mode change moves the columns of an unchanged document.
    const part = build(lines(MIXED), [3600, 5040], 207);
    for (const mode of [15, 14, 15]) {
      const layout = layoutSemanticDocument(part, (revision += 1), {
        measurer,
        session,
        compatibilityMode: mode,
      });
      expect(layout.pages).toEqual(lay(part, mode).pages);
    }
  });
});

describe('the number of layout passes', () => {
  /** Lay lines of `heights` points out in columns, and record the height each pass allowed. */
  function balance(heights: readonly number[], sectionColumns: SectionColumns, refuse = false) {
    const limits: (number | undefined)[] = [];
    const options: BlockLayoutOptions = {
      geometry: { width: 612, height: 792, margin: { top: 36, right: 72, bottom: 36, left: 72 } },
      sectionColumns,
      balanceColumns: true,
      compatibilityMode: 15,
    };
    const lefts =
      sectionColumns.definitions?.reduce<number[]>(
        (all, _, index, list) =>
          index ? [...all, all[index - 1]! + (list[index - 1]!.widthTwips + 720) / 20] : [0],
        []
      ) ?? Array.from({ length: sectionColumns.count }, (_, i) => (i * (468 + 36)) / 2);
    layoutBlocksWithColumnBalance([], 1, options, (_bodies, _revision, pass) => {
      const limit = pass.columnRegionBottom;
      limits.push(limit);
      if (refuse && limit !== undefined) throw new Error('refused');
      let column = 0;
      let y = 0;
      const fragments: unknown[] = [];
      for (const height of heights) {
        if (y > 0 && y + height > (limit ?? 720)) {
          column += 1;
          y = 0;
        }
        if (column >= lefts.length) break;
        const box = { x: lefts[column]!, y, width: 100, height };
        fragments.push({ kind: 'paragraph', box, spacing: { before: 0 }, lines: [{ box }] });
        y += height;
      }
      const page = { fragments } as unknown as PageRecord;
      const pages = column < lefts.length ? [page] : [page, page];
      return { pages, endsOpenPage: true, endCursorY: y } as unknown as BlockLayoutResult;
    });
    return limits;
  }
  const equal: SectionColumns = { count: 2, gapTwips: 720 };
  const unequal = (...widths: number[]): SectionColumns => ({
    count: widths.length,
    gapTwips: 720,
    equalWidth: false,
    definitions: widths.map((widthTwips) => ({ widthTwips, gapTwips: 720 })),
  });

  test('equal columns that fit at once take one trial', () => {
    // Natural layout, one trial, final layout.
    expect(balance(repeat(4, 10), equal)).toEqual([undefined, 20.01, 20.01]);
  });

  test('a wide first column takes one trial per step, and none below an even share', () => {
    const limits = balance(repeat(20, 10), unequal(6000, 2640));
    expect(limits).toEqual(
      [undefined, 130.01, 118.01, 106.01, 106.01].map((v) =>
        v === undefined ? v : expect.closeTo(v, 6)
      )
    );
  });

  test('a section that refuses every trial stays unbalanced after a bounded search', () => {
    const limits = balance(repeat(60, 10), unequal(6000, 2640), true);
    expect(limits.at(-1)).toBeUndefined();
    expect(limits.length).toBeLessThanOrEqual(43);
  });
});
