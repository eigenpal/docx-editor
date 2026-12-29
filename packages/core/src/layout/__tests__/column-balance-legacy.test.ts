// Balanced columns (`w:cols`, CT_Columns, ECMA-376 Part 1, 17.6.4; `w:col`, CT_Column, 17.6.3)
// of plain paragraphs before a continuous section (`w:type`, CT_SectType, 17.6.22), in
// compatibility modes before 15. The standard does not say how to fill the columns. Layout starts
// at the first column's share of the text width, in whole twips, and adds the average height of
// the lines (`w:spacing`, CT_Spacing, 17.3.1.33) that fit. The first table holds
// measurements, in twips. The other cases apply the same rule.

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
const LEGACY_MODES = [undefined, 11, 12, 14];

function read(xml: string): OoxmlPart {
  const result = readOoxmlPart(xml, { name: '/word/document.xml', contentType: 'application/xml' });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}
/** A column count, or the widths of unequal columns with 720 twips between them. */
type Columns = number | readonly number[];
const section = (columns: Columns = 1) =>
  '<w:sectPr><w:type w:val="continuous"/><w:pgSz w:w="12240" w:h="15840"/>' +
  '<w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440" w:header="0" w:footer="0"/>' +
  (typeof columns === 'number'
    ? `<w:cols w:num="${columns}" w:space="720"/>`
    : `<w:cols w:num="${columns.length}" w:equalWidth="0">` +
      `${columns.map((width) => `<w:col w:w="${width}" w:space="720"/>`).join('')}</w:cols>`) +
  '</w:sectPr>';
const paragraph = (value: string, spacing: string, sectPr = '') =>
  `<w:p><w:pPr><w:widowControl w:val="0"/><w:spacing w:before="0" w:after="0" ${spacing}/>` +
  `${sectPr}</w:pPr>${value ? `<w:r><w:t>${value}</w:t></w:r>` : ''}</w:p>`;
const exact = (height: number) => `w:line="${height}" w:lineRule="exact"`;
const lines = (heights: readonly number[]) =>
  heights.map((height, index) => paragraph(`L${index}`, exact(height))).join('');
const build = (body: string, columns: Columns, host?: number) =>
  read(
    `<w:document xmlns:w="${W}"><w:body>${host ? paragraph('HOST', exact(host), section()) : ''}` +
      `${body}${paragraph('', exact(20), section(columns))}${paragraph('FOLLOW', exact(280))}` +
      `${section()}</w:body></w:document>`
  );
const lay = (part: OoxmlPart, mode: number | undefined) =>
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

interface Case {
  readonly heights: readonly number[];
  readonly columns: Columns;
  readonly counts: readonly number[];
  readonly bottom: number;
  /** Lines per column in mode 15, as the mode 15 rule places them. */
  readonly modern: readonly number[];
}
const MEASURED: readonly Case[] = [
  // 388 twips hold three lines, whose average height is 186: 574 twips hold them all.
  { heights: [147, 222, 190, 217], columns: 2, counts: [3, 1], bottom: 559, modern: [2, 2] },
  { heights: [205, 194, 187, 161, 206], columns: 2, counts: [3, 2], bottom: 586, modern: [2, 3] },
  // 188 twips cannot hold the first line, so the height grows by 240.
  { heights: [204, 219, 143], columns: 3, counts: [2, 1], bottom: 423, modern: [1, 2] },
  { heights: [203, 253, 237], columns: 3, counts: [1, 1, 1], bottom: 253, modern: [1, 1, 1] },
];
const COMPUTED: readonly Case[] = [
  // The share of the first column, and not an even share, sets the first height.
  {
    heights: [204, 180, 148, 209],
    columns: [3600, 5040],
    counts: [2, 2],
    bottom: 384,
    modern: [3, 1],
  },
  {
    heights: [174, 173, 277, 175, 160],
    columns: [2448, 2160, 3312],
    counts: [2, 2, 1],
    bottom: 452,
    modern: [2, 1, 2],
  },
  // A first height that fits is final, also when a shorter one would fit.
  {
    heights: [147, 205, 297, 289],
    columns: [6000, 2640],
    counts: [3, 1],
    bottom: 649,
    modern: [2, 2],
  },
  // Lines above 12pt take the same steps.
  { heights: [251, 251, 251, 492], columns: 2, counts: [3, 1], bottom: 753, modern: [3, 1] },
  // A third of the content is a whole number of twips and holds three lines exactly.
  { heights: repeat(9, 207), columns: 3, counts: [3, 3, 3], bottom: 621, modern: [3, 3, 3] },
];

describe('columns before a continuous section in modes before 15', () => {
  test.each([...MEASURED, ...COMPUTED])(
    '$heights in $columns split $counts',
    ({ heights, columns, counts, bottom, modern }) => {
      // At the page top, and below a line whose height adds rounding to every sum.
      for (const host of [undefined, 207]) {
        const part = build(lines(heights), columns, host);
        for (const mode of LEGACY_MODES) {
          const result = placed(lay(part, mode));
          expect(result.counts).toEqual([...counts]);
          expect(result.follow).toBeCloseTo((host ?? 0) + bottom, 6);
        }
        expect(placed(lay(part, 15)).counts).toEqual([...modern]);
      }
    }
  );

  test('the space below an automatic first line may cross the column height', () => {
    // Not a measurement: the balance must accept each line that pagination accepts. The first
    // height is about half of the first line, but it holds the text of that line. A taller
    // column would hold both lines.
    const body = paragraph('L0', 'w:line="600" w:lineRule="auto"') + paragraph('L1', exact(40));
    const layout = lay(build(body, 2), 14);
    const first = layout.pages[0]!.fragments[0]!;
    if (first.kind !== 'paragraph') throw new Error('Expected a paragraph');
    const line = first.lines[0]!;
    expect(line.trailingSpacing).toBeGreaterThan(line.box.height / 2);
    expect(placed(layout).counts).toEqual([1, 1]);
  });

  test('an edited layout agrees with a fresh one', () => {
    const session = createLayoutSession();
    let revision = 0;
    const warm = (part: OoxmlPart, compatibilityMode: number) =>
      layoutSemanticDocument(part, (revision += 1), { measurer, session, compatibilityMode });
    const cases = [...MEASURED, ...COMPUTED];
    for (const { heights, columns } of [...cases, ...cases.toReversed()]) {
      const part = build(lines(heights), columns, 207);
      const layout = warm(part, 14);
      expect(layout.pages).toEqual(lay(part, 14).pages);
      expect(warm(part, 14).pages).toEqual(layout.pages);
      expect(session.stats.placed).toBe(0);
    }
    // A mode change moves the columns of an unchanged document.
    const part = build(lines(MEASURED[0]!.heights), 2, 207);
    for (const mode of [14, 15, 14]) expect(warm(part, mode).pages).toEqual(lay(part, mode).pages);
  });
});

describe('the column heights that a mode 14 balance tries', () => {
  /** Lay lines of `heights` twips out in columns, and record the height each pass allowed. */
  function balance(heights: readonly number[], widths: readonly number[], refuse = false) {
    const limits: (number | undefined)[] = [];
    const sectionColumns: SectionColumns = {
      count: widths.length,
      gapTwips: 720,
      equalWidth: false,
      definitions: widths.map((widthTwips) => ({ widthTwips, gapTwips: 720 })),
    };
    const options: BlockLayoutOptions = {
      geometry: { width: 612, height: 792, margin: { top: 36, right: 72, bottom: 36, left: 72 } },
      sectionColumns,
      balanceColumns: true,
      compatibilityMode: 14,
    };
    const lefts = widths.map((_, index) =>
      widths.slice(0, index).reduce((left, width) => left + (width + 720) / 20, 0)
    );
    layoutBlocksWithColumnBalance([], 1, options, (_bodies, _revision, pass) => {
      const limit = pass.columnRegionBottom;
      limits.push(limit);
      if (refuse && limit !== undefined) throw new Error('refused');
      let column = 0;
      let y = 0;
      const fragments: unknown[] = [];
      for (const twips of heights) {
        const height = twips / 20;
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
  /** Limits in twips, without the 0.01pt of room for rounding. */
  const twips = (limits: readonly (number | undefined)[]) =>
    limits.map((limit) =>
      limit === undefined ? limit : Math.round((limit - 0.01) * 20 * 1e6) / 1e6
    );

  test('the height grows by the average height of the placed lines', () => {
    // Natural layout, two trials, final layout. The average is less than 240 twips.
    expect(twips(balance([147, 222, 190, 217], [4320, 4320]))).toEqual([undefined, 388, 574, 574]);
  });

  test('a first line that does not fit adds 240 twips', () => {
    expect(twips(balance([204, 219, 143], [2640, 2640, 2640]))).toEqual([undefined, 188, 428, 428]);
  });

  test('a wide first column that fits at once takes one trial', () => {
    expect(twips(balance(repeat(20, 200), [6000, 2640]))).toEqual([undefined, 2777, 2777]);
  });

  test('a section that refuses every trial stays unbalanced after a bounded search', () => {
    const limits = balance(repeat(60, 200), [6000, 2640], true);
    expect(limits.at(-1)).toBeUndefined();
    expect(limits.length).toBeLessThanOrEqual(43);
  });

  test('lines shorter than one twip still end the search', () => {
    const limits = balance(repeat(40, 0.5), [2160, 6480]);
    expect(limits.length).toBeLessThanOrEqual(43);
    expect(limits.at(-1)).toBeDefined();
  });
});
