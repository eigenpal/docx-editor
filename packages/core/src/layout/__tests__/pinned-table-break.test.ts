// A page- or margin-positioned table that reaches below the bottom margin breaks across pages
// in the body flow (`table-pinned-break.ts`). Letter page, 1in margins: the content box is
// 648pt tall and the bottom page edge sits at 720pt in content coordinates. Every line is an
// exact 12pt line, and cells have no margins or borders, so positions are whole lines. Layout
// runs in mode 15 unless a test says otherwise.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart } from '../../store/package/ooxml-tree.ts';
import { floatingTableBand } from '../table-float-exclusion.ts';
import { carryTableAutofitScope } from '../table-autofit-context.ts';
import { registerTableWidthReuseScope } from '../table-width-reuse-scope.ts';
import { leadingPartHeight, openingHeight, probeTable } from '../table-pinned-break.ts';
import { squareWrapZone } from './float-over-table-harness.ts';
import { readTableStructure } from '../semantic-table.ts';
import { createLayoutSession } from '../layout-session.ts';
import { createParagraphLayoutCache } from '../layout-cache.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { buildStyleCascadeTable } from '../style-cascade.ts';
import type {
  ParagraphFragmentRecord,
  SemanticLayout,
  TableFragmentRecord,
} from '../semantic-records.ts';
import { isOutOfFlowTableFragment } from '../table-float-position.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const SECT =
  '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>';
const EXACT =
  '<w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="exact"/></w:pPr>';

function part(xml: string, name: string) {
  const result = readOoxmlPart(xml, { name, contentType: 'app/xml' });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

const documentOf = (body: string) =>
  part(
    `<w:document xmlns:w="${W}"><w:body>${body}${SECT}</w:body></w:document>`,
    '/word/document.xml'
  );

const paragraph = (text: string) => `<w:p>${EXACT}<w:r><w:t>${text}</w:t></w:r></w:p>`;
const paragraphs = (label: string, count: number) =>
  Array.from({ length: count }, (_, index) => paragraph(`${label} ${index}`)).join('');

interface TableShape {
  readonly tblpPr: string;
  readonly rows?: number;
  readonly lines?: number;
  readonly trPr?: string;
  readonly width?: number;
  /** Lines per row, by row index; rows past the list use `lines`. */
  readonly rowLines?: readonly number[];
}

function table({
  tblpPr,
  rows = 1,
  lines = 110,
  trPr = '',
  width = 9360,
  rowLines = [],
}: TableShape): string {
  const row = (index: number) =>
    `<w:tr>${trPr ? `<w:trPr>${trPr}</w:trPr>` : ''}<w:tc><w:tcPr><w:tcW w:type="dxa" w:w="${width}"/></w:tcPr>` +
    paragraphs(`row ${index} line`, rowLines[index] ?? lines) +
    '</w:tc></w:tr>';
  return (
    `<w:tbl><w:tblPr>${tblpPr}<w:tblW w:type="dxa" w:w="${width}"/>` +
    '<w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="0" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar>' +
    `</w:tblPr><w:tblGrid><w:gridCol w:w="${width}"/></w:tblGrid>` +
    Array.from({ length: rows }, (_, index) => row(index)).join('') +
    '</w:tbl>'
  );
}

/** `tblpY` 5957 twips (one twip of storage bias): 297.8pt from the page top, 225.8pt down the content box. */
const PAGE =
  '<w:tblpPr w:leftFromText="180" w:rightFromText="180" w:vertAnchor="page" w:horzAnchor="margin" w:tblpY="5957"/>';
const lead = paragraphs('lead', 2);
const tail = paragraph('tail');

function layoutOf(body: string, options: Parameters<typeof layoutSemanticDocument>[2] = {}) {
  return layoutSemanticDocument(documentOf(body), 0, {
    measurer: createFixedMeasurer(),
    compatibilityMode: 15,
    ...options,
  });
}

test('admission and pagination share a table probe only in the same drawing frame', () => {
  const node = part(
    `<w:tbl xmlns:w="${W}"><w:tr><w:tc>${paragraph('body')}</w:tc></w:tr></w:tbl>`,
    '/word/document.xml'
  ).root;
  const structure = readTableStructure(node, 468, 0)!;
  let frame = '0:0';
  const deps = {
    measurer: createFixedMeasurer(),
    producer: 'table-probe',
    nextLineId: () => 'unused',
    tocLinkStyleRanges: undefined,
    tableProbeFrame: () => frame,
    inlineDrawingLayout: {
      ownerPartName: '/word/document.xml',
      project: () => null,
      resourceOf: () => {
        throw new Error('No drawing in the test cell');
      },
    },
  };
  const probe = () => probeTable(node, structure, 468, deps);
  const first = probe();
  expect(first.rows).toHaveLength(1);
  expect(probe()).toBe(first);
  frame = '0:1';
  const next = probe();
  expect(next).not.toBe(first);
  expect(next).toEqual(first);
  frame = '1:0';
  expect(probe()).not.toBe(next);
  const unknown = { ...deps, tableProbeFrame: undefined };
  expect(probeTable(node, structure, 468, unknown)).not.toBe(
    probeTable(node, structure, 468, unknown)
  );
});

test('a text float stops measuring once it outgrows the page, without caching a partial height', () => {
  const node = part(
    table({
      tblpPr: '<w:tblpPr w:vertAnchor="text" w:tblpY="1"/><w:tblLayout w:type="fixed"/>',
      rows: 80,
      lines: 1,
    }).replace('<w:tbl>', `<w:tbl xmlns:w="${W}">`),
    '/word/document.xml'
  ).root;
  const base = createFixedMeasurer();
  let measures = 0;
  const deps = {
    measurer: {
      ...base,
      measure(...args: Parameters<typeof base.measure>) {
        measures++;
        return base.measure(...args);
      },
    },
    producer: 'text-float',
    nextLineId: () => 'unused',
    tocLinkStyleRanges: undefined,
  };
  expect(floatingTableBand(node, 468, deps, 120)).toBe(Infinity);
  const capped = measures;
  expect(capped).toBeGreaterThan(0);
  measures = 0;
  const full = floatingTableBand(node, 468, deps);
  // w:tblpY adds one twip to the band (w:tblpPr, CT_TblPPr, ECMA-376 Part 1 §17.4.57).
  expect(full).toBe(80 * 12 + 1 / 20);
  expect(measures).toBeGreaterThan(capped * 3);
  expect(floatingTableBand(node, 468, { ...deps }, full)).toBe(full);
});

test('a full floating band only serves its own drawing frame without other wrap zones', () => {
  const node = part(
    table({
      tblpPr: '<w:tblpPr w:vertAnchor="text"/><w:tblLayout w:type="fixed"/>',
      rows: 4,
      lines: 1,
    }).replace('<w:tbl>', `<w:tbl xmlns:w="${W}">`),
    '/word/document.xml'
  ).root;
  const base = createFixedMeasurer();
  let measures = 0;
  let frame = '0:0';
  let wraps = false;
  const band = squareWrapZone({
    anchorParagraphId: 'earlier',
    top: 0,
    left: 0,
    height: 50,
    width: 100,
    contentWidth: 468,
  });
  const deps = {
    measurer: {
      ...base,
      measure(...args: Parameters<typeof base.measure>) {
        measures++;
        return base.measure(...args);
      },
    },
    producer: 'float',
    nextLineId: () => 'unused',
    tocLinkStyleRanges: undefined,
    tableProbeFrame: () => frame,
    pageExclusionZones: () => (wraps ? [band] : []),
    inlineDrawingLayout: {
      ownerPartName: '/word/document.xml',
      project: () => null,
      resourceOf: () => {
        throw new Error('No drawing in this table');
      },
    },
  };
  const full = floatingTableBand(node, 468, deps);
  expect(measures).toBeGreaterThan(0);
  measures = 0;
  expect(floatingTableBand(node, 468, deps)).toBe(full);
  expect(measures).toBe(0);
  expect(floatingTableBand(node, 468, deps, 10)).toBe(Infinity);
  frame = '0:1';
  measures = 0;
  expect(floatingTableBand(node, 468, deps)).toBe(full);
  expect(measures).toBeGreaterThan(0);
  wraps = true;
  measures = 0;
  const wrapped = floatingTableBand(node, 468, deps);
  expect(measures).toBeGreaterThan(0);
  expect(wrapped).toBe(floatingTableBand(node, 468, { ...deps }));
  wraps = false;
  const unknown = { ...deps, tableProbeFrame: undefined };
  floatingTableBand(node, 468, unknown);
  measures = 0;
  expect(floatingTableBand(node, 468, unknown)).toBe(full);
  expect(measures).toBeGreaterThan(0);
});

test('a partial probe keeps headers and the first body row and never answers a whole-table request', () => {
  for (const merged of [false, true]) {
    const tr = (label: string, props: string, tcPr = '') =>
      `<w:tr><w:trPr>${props}</w:trPr><w:tc><w:tcPr>${tcPr}</w:tcPr>${paragraph(label)}</w:tc></w:tr>`;
    const node = part(
      `<w:tbl xmlns:w="${W}">` +
        tr('header', '<w:tblHeader/>') +
        tr('first', '', merged ? '<w:vMerge w:val="restart"/><w:vAlign w:val="bottom"/>' : '') +
        tr('second', '', merged ? '<w:vMerge/>' : '') +
        tr('last', '') +
        '</w:tbl>',
      '/word/document.xml'
    ).root;
    const structure = readTableStructure(node, 468, 0)!;
    const deps = {
      measurer: createFixedMeasurer(),
      producer: 'opening',
      nextLineId: () => 'unused',
      tocLinkStyleRanges: undefined,
    };
    const opening = probeTable(node, structure, 468, deps, 1);
    expect(opening.rows).toHaveLength(merged ? 4 : 2);
    const partial = probeTable(node, structure, 468, { ...deps }, { room: 1 });
    expect(partial.rows).toHaveLength(merged ? 3 : 2);
    const whole = probeTable(node, structure, 468, deps);
    expect(partial.rows).toEqual(whole.rows.slice(0, partial.rows.length));
    expect(partial.box).toEqual(whole.box);
    expect(openingHeight(partial)).toBe(openingHeight(whole));
    expect(whole.rows).toHaveLength(4);
    expect(openingHeight(opening)).toBe(openingHeight(whole));
    expect(opening.rows.slice(0, 2)).toEqual(whole.rows.slice(0, 2));
    expect(probeTable(node, structure, 468, deps, 1)).toBe(whole);
  }
});

test('a pinned table keeps the first split row and extends the probe for a larger page', () => {
  const node = part(
    table({ tblpPr: PAGE, rows: 24, lines: 2 }).replace('<w:tbl>', `<w:tbl xmlns:w="${W}">`),
    '/word/document.xml'
  ).root;
  const structure = readTableStructure(node, 468, 0)!;
  const deps = {
    measurer: createFixedMeasurer(),
    producer: 'pinned',
    nextLineId: () => 'unused',
    tocLinkStyleRanges: undefined,
  };
  const probe = (room?: number) =>
    probeTable(node, structure, 468, deps, room === undefined ? undefined : { room });
  const small = probe(61);
  expect(small.rows.length).toBeLessThan(24);
  expect(probe(45)).toBe(small);
  const larger = probe(171);
  expect(larger.rows.length).toBeGreaterThan(small.rows.length);
  const whole = probe();
  expect(whole.rows).toHaveLength(24);
  for (const [opening, room] of [
    [small, 61],
    [larger, 171],
  ] as const) {
    expect(opening.box).toEqual(whole.box);
    expect(opening.rows).toEqual(whole.rows.slice(0, opening.rows.length));
    expect(opening.tallest).toBe(12);
    expect(leadingPartHeight(opening, room)).toBe(leadingPartHeight(whole, room));
  }
});

test('later rows reuse heights under the same columns and section inputs', () => {
  const node = part(
    table({ tblpPr: PAGE, rows: 25, lines: 1 }).replace('<w:tbl>', `<w:tbl xmlns:w="${W}">`),
    '/word/document.xml'
  ).root;
  const structure = readTableStructure(node, 468, 0)!;
  const fixed = createFixedMeasurer();
  let reads = 0;
  const measurer = {
    ...fixed,
    lineMetrics(style: Parameters<typeof fixed.lineMetrics>[0]) {
      reads++;
      return fixed.lineMetrics(style);
    },
  };
  let previous: object | null = null;
  const measure = (value = structure, equal = true) => {
    const deps = {
      measurer,
      producer: 'pinned',
      nextLineId: () => 'unused',
      tocLinkStyleRanges: undefined,
    };
    const next = {};
    const shared = carryTableAutofitScope(previous, next, equal, deps);
    registerTableWidthReuseScope(deps, shared);
    previous = next;
    reads = 0;
    const probe = probeTable(node, value, 468, deps, { room: 25 });
    const count = reads;
    const whole = probeTable(node, value, 468, { ...deps });
    expect(probe.box).toEqual(whole.box);
    expect(probe.rows).toEqual(whole.rows.slice(0, probe.rows.length));
    return count;
  };
  // The first pass already seeds the rows. The second can read them.
  const all = measure();
  const reused = measure();
  expect(reused).toBeLessThan(all / 2);
  expect(measure()).toBe(reused);
  const narrow = { ...structure, columnWidthsPt: [48] };
  const reflow = measure(narrow);
  expect(reflow).toBeGreaterThan(reused);
  const taller = { ...narrow, rows: narrow.rows.slice() };
  taller.rows[0] = { ...taller.rows[0]!, height: { rule: 'atLeast', valuePt: 160 } };
  // The lower rows move. Replay their vertical additions at the new
  // origin, still comparing every answer to a full placement above.
  const shifted = measure(taller);
  expect(shifted).toBeLessThan(reflow / 2);
  expect(measure(taller)).toBeLessThanOrEqual(shifted);
  expect(measure(taller, false)).toBeGreaterThan(reflow / 2);

  // Exact w:trHeight rows (CT_Height, ECMA-376 Part 1 §17.4.80) have
  // no such proof. A moved row must measure again.
  const exact = {
    ...narrow,
    rows: narrow.rows.map((row) => ({ ...row, height: { rule: 'exact' as const, valuePt: 36 } })),
  };
  const exactReads = measure(exact);
  const repeated = measure(exact);
  expect(repeated).toBeLessThan(exactReads / 2);
  const moved = { ...exact, rows: exact.rows.slice() };
  moved.rows[0] = { ...moved.rows[0]!, height: { rule: 'exact', valuePt: 47 } };
  expect(measure(moved)).toBeGreaterThan(repeated);
});

function tableFragments(layout: SemanticLayout) {
  return layout.pages.flatMap((page, pageIndex) =>
    page.fragments
      .filter((fragment): fragment is TableFragmentRecord => fragment.kind === 'table')
      .map((fragment) => ({ pageIndex, fragment }))
  );
}

function paragraphAt(layout: SemanticLayout, text: string) {
  for (const [pageIndex, page] of layout.pages.entries()) {
    const fragment = page.fragments.find(
      (item): item is ParagraphFragmentRecord =>
        item.kind === 'paragraph' &&
        item.lines.some((line) => line.spans.some((span) => span.text === text))
    );
    if (fragment) return { pageIndex, y: fragment.box.y };
  }
  throw new Error(`no paragraph ${text}`);
}

const shape = (layout: SemanticLayout) =>
  tableFragments(layout).map(({ pageIndex, fragment }) => [
    pageIndex,
    Math.round(fragment.box.y * 100) / 100,
    Math.round(fragment.box.height * 100) / 100,
  ]);

describe('a page-positioned table taller than the room below it', () => {
  test('starts where its leading part ends at the page edge and continues on later pages', () => {
    // Room below the cursor: 648 - 24 = 624, all 52 lines of the one row's leading part.
    // Top: min(authored 225.8, 720 - 624) = 96. The first fragment ends at the bottom margin.
    const layout = layoutOf(lead + table({ tblpPr: PAGE }) + tail);
    expect(shape(layout)).toEqual([
      [0, 96, 552],
      [1, 0, 648],
      [2, 0, 120],
    ]);
    for (const { fragment } of tableFragments(layout))
      expect(isOutOfFlowTableFragment(fragment)).toBe(false);
    expect(paragraphAt(layout, 'tail')).toEqual({ pageIndex: 2, y: 120 });
  });

  test('a margin anchor and bottom alignment place the table the same way', () => {
    const expected = shape(layoutOf(lead + table({ tblpPr: PAGE }) + tail));
    const margin = '<w:tblpPr w:vertAnchor="margin" w:horzAnchor="margin" w:tblpY="4001"/>';
    const bottom = '<w:tblpPr w:vertAnchor="page" w:horzAnchor="margin" w:tblpYSpec="bottom"/>';
    expect(shape(layoutOf(lead + table({ tblpPr: margin }) + tail))).toEqual(expected);
    expect(shape(layoutOf(lead + table({ tblpPr: bottom }) + tail))).toEqual(expected);
  });

  test('keeps its authored top when its box ends above the page edge', () => {
    // 40 lines end at 225.8 + 480 = 705.8: below the margin, above the page edge.
    const layout = layoutOf(lead + table({ tblpPr: PAGE, lines: 40 }) + tail);
    expect(shape(layout)).toEqual([
      [0, 225.8, 420],
      [1, 0, 60],
    ]);
    expect(paragraphAt(layout, 'tail')).toEqual({ pageIndex: 1, y: 60 });
  });

  test('opens the next page when its start would cover earlier body text', () => {
    // Twenty lead lines reach 240, below the 225.8 authored top: the table starts page 2 at
    // min(225.8, 720 - 648) = 72, and the lead stays alone on page 1.
    const layout = layoutOf(paragraphs('lead', 20) + table({ tblpPr: PAGE }) + tail);
    expect(shape(layout)).toEqual([
      [1, 72, 576],
      [2, 0, 648],
      [3, 0, 96],
    ]);
    expect(paragraphAt(layout, 'tail')).toEqual({ pageIndex: 3, y: 96 });
  });

  test('splits rows that cannot split, adds the bottom wrap distance after the last row', () => {
    const tblpPr = PAGE.replace('w:vertAnchor', 'w:bottomFromText="720" w:vertAnchor');
    const layout = layoutOf(
      lead + table({ tblpPr, rows: 30, lines: 4, trPr: '<w:cantSplit/>' }) + tail
    );
    const fragments = tableFragments(layout);
    expect(fragments.length).toBeGreaterThan(1);
    expect(fragments[0]!.fragment.rows.at(-1)!.hasContinuation).toBe(true);
    const last = fragments.at(-1)!;
    const tailAt = paragraphAt(layout, 'tail');
    expect(tailAt.pageIndex).toBe(last.pageIndex);
    expect(tailAt.y).toBeCloseTo(last.fragment.box.y + last.fragment.box.height + 36, 6);
  });

  test('starts high enough for a tall header row to open on the anchor page', () => {
    // The 50-line header row cannot split. Placed by the leading part alone, it would start at
    // 720 - 600 = 120 and leave it 528 of band; the opening rule lifts the table to 648 - 612.
    const header = table({ tblpPr: PAGE, rows: 3, lines: 50 }).replace(
      '<w:tr><w:tc>',
      '<w:tr><w:trPr><w:tblHeader/></w:trPr><w:tc>'
    );
    const layout = layoutOf(lead + header + tail);
    const [first] = tableFragments(layout);
    expect(first!.pageIndex).toBe(0);
    expect(first!.fragment.box.y).toBeCloseTo(36, 6);
    expect(first!.fragment.rows[0]!.isHeaderRow).toBe(true);
    expect(first!.fragment.rows[1]!.hasContinuation).toBe(true);
  });

  test('a header row taller than the page band never lifts the table above the page', () => {
    const header = table({ tblpPr: PAGE, rows: 3, lines: 60 }).replace(
      '<w:tr><w:tc>',
      '<w:tr><w:trPr><w:tblHeader/></w:trPr><w:tc>'
    );
    const [first] = tableFragments(layoutOf(lead + header + tail));
    expect(first!.pageIndex).toBe(0);
    expect(first!.fragment.box.y).toBeGreaterThanOrEqual(24);
  });

  test('starts high enough for a nested table row, which moves whole, to open the table', () => {
    // A 600pt nested row opens the first cell. Its whole height bounds the start: 648 - 600.
    const nested = table({ tblpPr: '', lines: 50 });
    const outer = table({
      tblpPr: '<w:tblpPr w:vertAnchor="page" w:horzAnchor="margin" w:tblpY="9001"/>',
      rows: 2,
      lines: 60,
    }).replace('</w:tcPr>', `</w:tcPr>${nested}`);
    const [first] = shape(layoutOf(lead + outer + tail));
    expect(first).toEqual([0, 48, 600]);
  });

  test('moves a row whose minimum height does not fit to the next page', () => {
    // Four 150pt rows fit the room below the cursor, so the table starts at 720 - 600 = 120.
    // The first fragment ends at the bottom margin: the fourth row moves whole, 150pt kept.
    const atLeast = '<w:trHeight w:val="3000" w:hRule="atLeast"/>';
    const layout = layoutOf(
      lead + table({ tblpPr: PAGE, rows: 5, lines: 2, trPr: atLeast }) + tail
    );
    expect(shape(layout)).toEqual([
      [0, 120, 450],
      [1, 0, 300],
    ]);
    expect(paragraphAt(layout, 'tail')).toEqual({ pageIndex: 1, y: 300 });
  });

  test('a first row whose minimum ends below the margin opens the next page from mode 15', () => {
    // A 400pt first row is the leading part: the table starts at 720 - 400 = 320. Earlier
    // modes run the first fragment to the page edge and keep the row there; from mode 15 the
    // fragment ends at the margin, so the row moves to the next page.
    const atLeast = '<w:trHeight w:val="8000" w:hRule="atLeast"/>';
    const tblpPr = '<w:tblpPr w:vertAnchor="page" w:horzAnchor="margin" w:tblpY="9000"/>';
    const body = lead + table({ tblpPr, rows: 2, lines: 2, trPr: atLeast }) + tail;
    expect(shape(layoutOf(body, { compatibilityMode: 14 }))[0]).toEqual([0, 320, 400]);
    const modern = tableFragments(layoutOf(body)).filter(({ fragment }) => fragment.rows.length);
    expect(modern[0]!.pageIndex).toBe(1);
  });

  test('legacy modes run the first fragment to the page edge', () => {
    const layout = layoutOf(lead + table({ tblpPr: PAGE }) + tail, { compatibilityMode: 14 });
    expect(shape(layout)[0]).toEqual([0, 96, 624]);
  });

  test('the leading part counts the lines of the next row that fit below whole rows', () => {
    // 624pt of room below the cursor hold the 360pt first row and 22 lines of the second, so
    // the 624pt leading part ends at the page edge: the table starts at 720 - 624 = 96.
    const body = lead + table({ tblpPr: PAGE, rows: 2, rowLines: [30, 40] }) + tail;
    expect(shape(layoutOf(body, { compatibilityMode: 14 }))[0]).toEqual([0, 96, 624]);
    // From mode 15 the first part ends at the bottom margin: 552pt below the same top.
    expect(shape(layoutOf(body))[0]).toEqual([0, 96, 552]);
  });

  test('text after a narrow table wraps beside its last part', () => {
    const narrow = table({ tblpPr: PAGE, width: 4000 });
    const layout = layoutOf(lead + narrow + tail);
    const [last] = tableFragments(layout).slice(-1);
    expect(last!.fragment.floatingWrap).toBeDefined();
    expect(paragraphAt(layout, 'tail')).toEqual({ pageIndex: last!.pageIndex, y: 0 });
  });

  test('warm reuse matches a cold layout', () => {
    const document = documentOf(lead + table({ tblpPr: PAGE }) + tail);
    const options = { measurer: createFixedMeasurer(), compatibilityMode: 15 };
    const session = createLayoutSession();
    const cache = createParagraphLayoutCache();
    const cold = layoutSemanticDocument(document, 0, options);
    for (let pass = 0; pass < 2; pass++)
      expect(layoutSemanticDocument(document, 0, { ...options, session, cache }).pages).toEqual(
        cold.pages
      );
  });
});

const exactRow = (twips: number, text: string) =>
  `<w:tr><w:trPr><w:trHeight w:val="${twips}" w:hRule="exact"/></w:trPr><w:tc><w:tcPr><w:tcW w:type="dxa" w:w="9360"/></w:tcPr>${paragraph(text)}</w:tc></w:tr>`;

describe('a positioned table with exact-height rows', () => {
  test('breaks, and moves an exact-height row whole to the next page', () => {
    // A 20-line row, a 600pt exact row, then five 3-line rows. The exact row does not fit below
    // the first row on page 1, so it opens page 2; the rows after it continue there and on page 3.
    const rows = table({ tblpPr: PAGE, rows: 6, lines: 3, rowLines: [20] }).replace(
      /(<\/w:tr>)/,
      `$1${exactRow(12000, 'exact')}`
    );
    const layout = layoutOf(lead + rows + tail);
    const fragments = tableFragments(layout);
    expect(fragments.map(({ pageIndex }) => pageIndex)).toEqual([0, 1, 2]);
    expect(fragments[1]!.fragment.box.y).toBe(0);
    expect(fragments[0]!.fragment.rows).toHaveLength(1);
    expect(fragments[1]!.fragment.rows[0]!.box.height).toBeCloseTo(600, 6);
    expect(paragraphAt(layout, 'tail').pageIndex).toBe(2);
  });

  test('gives an exact-height row taller than the page band its own page', () => {
    // A 700pt exact row cannot fit any page band: it fills page 2, cut at the bottom margin, and
    // the ordinary row after it continues on page 3.
    const rows = table({ tblpPr: PAGE, lines: 5 }).replace(
      '<w:tr>',
      `${exactRow(14000, 'exact')}<w:tr>`
    );
    const layout = layoutOf(lead + rows + tail);
    const fragments = tableFragments(layout);
    expect(fragments.map(({ pageIndex }) => pageIndex)).toEqual([1, 2]);
    expect(fragments[0]!.fragment.rows).toHaveLength(1);
    expect(fragments[1]!.fragment.box.height).toBeCloseTo(60, 6);
    expect(paragraphAt(layout, 'tail')).toEqual({ pageIndex: 2, y: 60 });
  });
});

describe('positioned tables that keep their sheet position', () => {
  const pinned = (layout: SemanticLayout) => {
    const fragments = tableFragments(layout);
    expect(fragments).toHaveLength(1);
    expect(isOutOfFlowTableFragment(fragments[0]!.fragment)).toBe(true);
    return fragments[0]!;
  };

  test('a table that ends above the bottom margin stays out of the flow', () => {
    const layout = layoutOf(lead + table({ tblpPr: PAGE, lines: 30 }) + tail);
    expect(pinned(layout).fragment.box.y).toBeCloseTo(225.8, 6);
    expect(paragraphAt(layout, 'tail')).toEqual({ pageIndex: 0, y: 24 });
  });

  test('a text anchor and the no-break compatibility option are unchanged', () => {
    const settings = part(
      `<w:settings xmlns:w="${W}"><w:compat><w:doNotBreakWrappedTables/></w:compat></w:settings>`,
      '/word/settings.xml'
    );
    const styleCascade = buildStyleCascadeTable(null, undefined, settings.root);
    expect(styleCascade.doNotBreakWrappedTables).toBe(true);
    pinned(layoutOf(lead + table({ tblpPr: PAGE }) + tail, { styleCascade }));
    const text = '<w:tblpPr w:vertAnchor="text" w:horzAnchor="margin" w:tblpY="1"/>';
    const flowing = tableFragments(layoutOf(lead + table({ tblpPr: text }) + tail));
    expect(flowing[0]!.fragment.box.y).toBeCloseTo(24.05, 6);
  });

  test('an anchor that keeps whole-table placement still breaks a table taller than the page', () => {
    // The 1320pt table breaks as below a plain anchor, so none of its rows is cut off.
    const breaking = shape(layoutOf(lead + table({ tblpPr: PAGE }) + tail));
    const pageBreakBefore = `<w:p><w:pPr><w:pageBreakBefore/>${EXACT.slice(7, -8)}</w:pPr><w:r><w:t>tail</w:t></w:r></w:p>`;
    const breakRun = `<w:p>${EXACT}<w:r><w:br w:type="page"/></w:r></w:p>${tail}`;
    for (const anchor of [pageBreakBefore, breakRun]) {
      const layout = layoutOf(lead + table({ tblpPr: PAGE }) + anchor);
      expect(shape(layout)).toEqual(breaking);
      expect(paragraphAt(layout, 'tail')).toEqual({ pageIndex: 3, y: 0 });
    }
    // Another table that shares the anchor does not keep the tall table whole either: all of its
    // 1320pt continue on later pages. Where its first part starts is not checked here.
    const shared = shape(
      layoutOf(lead + table({ tblpPr: PAGE, lines: 1 }) + table({ tblpPr: PAGE }) + tail)
    ).slice(1);
    expect(shared.map(([pageIndex]) => pageIndex)).toEqual([0, 1, 2]);
    expect(shared.reduce((sum, [, , height]) => sum + height!, 0)).toBeCloseTo(1320, 6);
  });

  test('an anchor that keeps whole-table placement keeps a table that the page band holds', () => {
    // 40 lines from 225.8 end below the bottom margin, but the page band holds them.
    const anchor = `<w:p><w:pPr><w:pageBreakBefore/>${EXACT.slice(7, -8)}</w:pPr><w:r><w:t>tail</w:t></w:r></w:p>`;
    pinned(layoutOf(lead + table({ tblpPr: PAGE, lines: 40 }) + anchor));
  });

  test('legacy modes keep a table that ends above the page edge pinned', () => {
    // 40 lines end at 705.8: below the bottom margin, above the page edge.
    const layout = layoutOf(lead + table({ tblpPr: PAGE, lines: 40 }) + tail, {
      compatibilityMode: 14,
    });
    expect(pinned(layout).fragment.box.y).toBeCloseTo(225.8, 6);
    expect(paragraphAt(layout, 'tail')).toEqual({ pageIndex: 0, y: 24 });
  });

  test('content taller than the page band keeps the table pinned instead of failing', () => {
    const huge =
      '<w:p><w:pPr><w:spacing w:line="15000" w:lineRule="exact"/></w:pPr><w:r><w:t>huge</w:t></w:r></w:p>';
    const hugeLine = table({ tblpPr: PAGE, lines: 1 }).replace('</w:tc>', `${huge}</w:tc>`);
    pinned(layoutOf(lead + hugeLine + tail));
    const tallRow = '<w:trHeight w:val="14000" w:hRule="atLeast"/>';
    pinned(layoutOf(lead + table({ tblpPr: PAGE, lines: 1, trPr: tallRow }) + tail));
    const nested = table({ tblpPr: '', lines: 60, trPr: '<w:cantSplit/>' });
    const nestedRow = table({ tblpPr: PAGE, lines: 1 }).replace(
      '</w:tc>',
      `${nested}<w:p/></w:tc>`
    );
    pinned(layoutOf(lead + nestedRow + tail));

    // The opening fits before these rows. The later rows still decide whether the table can split.
    const many = table({ tblpPr: PAGE, rows: 65, lines: 1 });
    for (const addition of [huge, nested + '<w:p/>']) {
      pinned(
        layoutOf(
          lead +
            many.replace('</w:tbl>', '<w:tr><w:tc>' + addition + '</w:tc></w:tr></w:tbl>') +
            tail
        )
      );
    }
    pinned(
      layoutOf(
        lead +
          many.replace(
            '</w:tbl>',
            '<w:tr><w:trPr>' + tallRow + '</w:trPr><w:tc><w:p/></w:tc></w:tr></w:tbl>'
          ) +
          tail
      )
    );
  });

  test('a table entirely outside the text column keeps its sheet position', () => {
    const margin =
      '<w:tblpPr w:leftFromText="0" w:rightFromText="0" w:vertAnchor="page" w:horzAnchor="page" w:tblpX="100" w:tblpY="1000"/>';
    pinned(layoutOf(lead + table({ tblpPr: margin, width: 1000, lines: 70 }) + tail));
  });
});
