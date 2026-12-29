// Balanced columns (`w:cols`, CT_Columns, ECMA-376 Part 1, 17.6.4) of plain paragraphs before a
// continuous section (`w:sectPr`, CT_SectPr, 17.6.18; `w:type`, CT_SectType, 17.6.22). The
// standard does not say how to fill the columns. Layout starts at whole multiples of the smallest
// line and adds 12pt per trial, so the first column can hold more than an even share. The
// line heights and breaks below are measurements in compatibility mode 15, in twips, unless
// a test says otherwise. Mode 13 has no rules and keeps the same steps for small lines.
// `column-balance-legacy.test.ts` covers the older modes.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlPart } from '@docx-editor.dev/core/store';
import {
  createFixedMeasurer,
  createLayoutSession,
  layoutSemanticDocument,
  type SemanticLayout,
} from '../semantic-layout.ts';
import { buildStyleCascadeTable } from '../style-cascade.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const measurer = createFixedMeasurer(6, 14);

function read(xml: string, name = '/word/document.xml'): OoxmlPart {
  const result = readOoxmlPart(xml, { name, contentType: 'application/xml' });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}
const section = (columns = 1, extra = '') =>
  '<w:sectPr><w:type w:val="continuous"/><w:pgSz w:w="6000" w:h="5400"/>' +
  '<w:pgMar w:top="200" w:bottom="200" w:left="200" w:right="200" w:header="0" w:footer="0"/>' +
  `<w:cols w:num="${columns}" w:space="200"/>${extra}</w:sectPr>`;
/** One paragraph with exact line spacing, in twips. */
const paragraph = (runs: string, height: number, sectPr = '') =>
  '<w:p><w:pPr><w:widowControl w:val="0"/>' +
  `<w:spacing w:before="0" w:after="0" w:line="${height}" w:lineRule="exact"/>${sectPr}</w:pPr>` +
  `${runs ? `<w:r>${runs}</w:r>` : ''}</w:p>`;
const text = (value: string) => `<w:t>${value}</w:t>`;
const lines = (heights: readonly number[]) =>
  heights.map((height, index) => paragraph(text(`L${index}`), height)).join('');

interface Options {
  readonly columns?: number;
  /** Height of a line above the section on the same page. */
  readonly host?: number;
  /** Extra `w:sectPr` children of the balanced section. */
  readonly extra?: string;
}
const build = (body: string, { columns = 2, host, extra }: Options = {}) =>
  read(
    `<w:document xmlns:w="${W}"><w:body>` +
      (host ? paragraph(text('HOST'), host, section()) : '') +
      body +
      paragraph('', 20, section(columns, extra)) +
      paragraph(text('FOLLOW'), 280) +
      `${section()}</w:body></w:document>`
  );
const lay = (part: OoxmlPart, mode?: number) =>
  layoutSemanticDocument(part, 1, { measurer, compatibilityMode: mode });

/** The placed `L` lines of one page by column, in source order, and the tops in twips. */
function placed(layout: SemanticLayout, page = layout.pages.length - 1) {
  const columns = new Map<number, string[]>();
  const tops = new Map<string, number>();
  for (const fragment of layout.pages[page]!.fragments) {
    if (fragment.kind !== 'paragraph') continue;
    for (const line of fragment.lines) {
      const value = line.spans
        .map((span) => span.text)
        .join('')
        .trim();
      tops.set(value, line.box.y * 20);
      if (/^L\d+$/.test(value))
        columns.set(line.box.x, [...(columns.get(line.box.x) ?? []), value]);
    }
  }
  return {
    counts: [...columns.values()].map((column) => column.length),
    order: [...columns.values()].flat(),
    lefts: [...columns.keys()],
    follow: tops.get('FOLLOW')!,
  };
}

const repeat = (count: number, height: number) => Array.from({ length: count }, () => height);
const SEVENTEEN = [...repeat(10, 207), 184, 184, ...repeat(5, 207)];

describe.each([15, 13])('mode %d columns of small lines before a continuous section', (mode) => {
  // The last value is where the next section starts: the tallest column, not the trial height.
  test.each([
    { heights: [195, 195, 184, 195], counts: [3, 1], bottom: 574 },
    { heights: [201, 200, 200, 200], counts: [3, 1], bottom: 601 },
    { heights: [200, 200, 200, 200], counts: [2, 2], bottom: 400 },
    { heights: [240, 200, 200], counts: [2, 1], bottom: 440 },
    { heights: [241, 200, 200], counts: [1, 2], bottom: 400 },
    { heights: SEVENTEEN, counts: [9, 8], bottom: 1863 },
  ])('$heights split $counts', ({ heights, counts, bottom }) => {
    const names = heights.map((_, index) => `L${index}`);
    // At the page top, and below a line whose height adds rounding to every sum.
    for (const host of [undefined, 207]) {
      const layout = lay(build(lines(heights), { host }), mode);
      expect(layout.pages).toHaveLength(1);
      const result = placed(layout);
      expect(result.counts).toEqual(counts);
      expect(result.order).toEqual(names);
      expect(result.follow).toBeCloseTo((host ?? 0) + bottom, 6);
    }
  });

  test('the lines of one paragraph split as separate paragraphs do', () => {
    const inner = Array.from({ length: 5 }, (_, index) => text(`L${index}`)).join('<w:br/>');
    const one = placed(lay(build(paragraph(inner, 190)), mode));
    expect(one).toEqual(placed(lay(build(lines(repeat(5, 190))), mode)));
    expect(one.counts).toEqual([3, 2]);
  });

  test('three columns share seven equal lines', () => {
    const result = placed(lay(build(lines(repeat(7, 200)), { columns: 3 }), mode));
    expect(result.counts).toEqual([3, 3, 1]);
    expect(result.follow).toBeCloseTo(600, 6);
  });

  test('only the last page of a longer section balances', () => {
    // 25 lines of 200 twips fill each of the two columns on the first page.
    const layout = lay(build(lines([...repeat(50, 200), 195, 195, 184, 195])), mode);
    expect(layout.pages).toHaveLength(2);
    expect(placed(layout, 0).counts).toEqual([25, 25]);
    expect(placed(layout).counts).toEqual([3, 1]);
    expect(placed(layout).follow).toBeCloseTo(574, 6);
  });

  test('a right-to-left section starts in the right column', () => {
    const body = lines([195, 195, 184, 195]);
    const result = placed(lay(build(body, { extra: '<w:bidi/>' }), mode));
    expect(result.counts).toEqual([3, 1]);
    expect(result.lefts[0]!).toBeGreaterThan(result.lefts[1]!);
    expect(result.follow).toBeCloseTo(574, 6);
  });

  test('a first line taller than the trial height splits alike at any place on the page', () => {
    // Not a measurement: an empty page must not accept a line that the column cannot hold.
    const body = lines([240, 200]);
    expect(placed(lay(build(body), mode)).counts).toEqual(
      placed(lay(build(body, { host: 207 }), mode)).counts
    );
  });
});

describe('content that keeps the shortest column height', () => {
  test('lines taller than 12pt in mode 13', () => {
    // Line steps would end the first column after the third line, at 753 twips.
    const result = placed(lay(build(lines([251, 251, 251, 492])), 13));
    expect(result.counts).toEqual([2, 2]);
    expect(result.follow).toBeCloseTo(743, 6);
  });

  test('a table between small lines', () => {
    const table =
      '<w:tbl><w:tblPr><w:tblW w:w="2000" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
      '<w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:trPr>' +
      '<w:trHeight w:val="184" w:hRule="exact"/></w:trPr><w:tc><w:tcPr>' +
      `<w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${paragraph(text('Cell'), 184)}</w:tc></w:tr></w:tbl>`;
    const layout = lay(build(lines([195, 195]) + table + paragraph(text('L2'), 195)));
    expect(placed(layout).counts).toEqual([2, 1]);
    expect(placed(layout).follow).toBeCloseTo(390, 6);
  });

  test('an explicit column break', () => {
    const body =
      lines([195, 195, 184, 195]) + paragraph(`<w:br w:type="column"/>${text('L4')}`, 195);
    const result = placed(lay(build(body, { columns: 3 })));
    expect(result.counts).toEqual([4, 1]);
    expect(result.follow).toBeCloseTo(769, 6);
  });

  test('noColumnBalance fills the first column', () => {
    const settings = read(
      `<w:settings xmlns:w="${W}"><w:compat><w:noColumnBalance/></w:compat></w:settings>`,
      '/word/settings.xml'
    );
    const layout = layoutSemanticDocument(build(lines([195, 195, 184, 195])), 1, {
      measurer,
      styleCascade: buildStyleCascadeTable(null, undefined, settings.root),
    });
    expect(placed(layout).counts).toEqual([4]);
    expect(placed(layout).follow).toBeCloseTo(769, 6);
  });
});

test('a repeated layout reuses the pages, and an edited one agrees with a fresh layout', () => {
  const session = createLayoutSession();
  const warm = (part: OoxmlPart, revision: number) =>
    layoutSemanticDocument(part, revision, { measurer, session, compatibilityMode: 15 });
  const part = build(lines([195, 195, 184, 195]), { host: 207 });
  const first = warm(part, 1);
  const again = warm(part, 2);
  expect(again.pages).toEqual(first.pages);
  expect(session.stats.placed).toBe(0);

  const edits = [
    { heights: [195, 195, 195, 195], counts: [2, 2] },
    { heights: [195, 195, 184, 195], counts: [3, 1] },
    { heights: [241, 200, 200], counts: [1, 2] },
    { heights: SEVENTEEN, counts: [9, 8] },
    { heights: [195, 195, 184, 195], counts: [3, 1] },
  ];
  for (const [index, { heights, counts }] of edits.entries()) {
    const edited = build(lines(heights), { host: 207 });
    const layout = warm(edited, index + 3);
    expect(layout.pages).toEqual(lay(edited, 15).pages);
    expect(placed(layout).counts).toEqual(counts);
  }
});
