// A table anchored to text (w:tblpPr, CT_TblPPr, ECMA-376 Part 1 §17.4.57, with
// w:vertAnchor="text", ST_VAnchor, §17.18.100) whose merged text (w:vMerge, CT_VMerge,
// §17.4.84) fits the rows it covers. The first row alone would hold all of that text and pass
// the page edge. The rows share it, so the table fits, floats, and text fills the gap above it.
// The body is 468pt x 260pt. Nine rows of at least 20pt make a 180pt table.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart } from '../../store/package/ooxml-tree.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { readTableStructure } from '../semantic-table.ts';
import { isOutOfFlowTableFragment } from '../table-float-position.ts';
import { probeTableHeight } from '../table-unpaginated-layout.ts';
import { squareWrapZone } from './float-over-table-harness.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

function part(xml: string) {
  const result = readOoxmlPart(xml, { name: '/word/document.xml', contentType: 'app/xml' });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

const line = (text: string, points: number) =>
  `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="${points * 20}" w:lineRule="exact"/></w:pPr>` +
  (text ? `<w:r><w:t>${text}</w:t></w:r>` : '') +
  '</w:p>';

interface Shape {
  /** `w:tblpY` in twips. */
  readonly y?: number;
  readonly rows?: number;
  /** Exact 16pt lines of merged text in the first column. */
  readonly lines?: number;
  /** Rows of each merge. Without it, one merge covers every row. */
  readonly span?: number;
  readonly merged?: boolean;
  readonly headers?: number;
  readonly from?: number;
  /** `w:tblCellSpacing` in twips. */
  readonly spacing?: number;
  readonly overlap?: boolean;
}

function table({
  y = 500,
  rows = 9,
  lines = 7,
  merged = true,
  from = 0,
  span = rows - from,
  headers = 0,
  spacing = 0,
  overlap = true,
}: Shape = {}): string {
  const head = (row: number) => {
    const inMerge = merged && row >= from;
    if (!inMerge) return `<w:tc><w:tcPr/>${line(`h${row}`, 12)}</w:tc>`;
    const starts = (row - from) % span === 0;
    const text = Array.from({ length: lines }, (_, i) => line(`m${row}-${i}`, 16)).join('');
    return (
      `<w:tc><w:tcPr>${starts ? '<w:vMerge w:val="restart"/>' : '<w:vMerge/>'}</w:tcPr>` +
      `${starts ? text : line('', 12)}</w:tc>`
    );
  };
  return (
    '<w:tbl><w:tblPr><w:tblpPr w:leftFromText="180" w:rightFromText="180" w:vertAnchor="text" ' +
    `w:horzAnchor="margin" w:tblpY="${y}"/>${overlap ? '' : '<w:tblOverlap w:val="never"/>'}` +
    '<w:tblW w:w="9300" w:type="dxa"/>' +
    (spacing ? `<w:tblCellSpacing w:w="${spacing}" w:type="dxa"/>` : '') +
    '<w:tblLayout w:type="fixed"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="4650"/><w:gridCol w:w="4650"/></w:tblGrid>' +
    Array.from(
      { length: rows },
      (_, row) =>
        '<w:tr><w:trPr><w:trHeight w:val="400" w:hRule="atLeast"/>' +
        `${row < headers ? '<w:tblHeader/>' : ''}</w:trPr>${head(row)}` +
        `<w:tc><w:tcPr/>${line(`r${row}`, 12)}</w:tc></w:tr>`
    ).join('') +
    '</w:tbl>'
  );
}

function place(shape: Shape = {}, mode = 15) {
  const layout = layoutSemanticDocument(
    part(
      `<w:document xmlns:w="${W}"><w:body>${line('lead', 12)}${table(shape)}` +
        `${line('S0', 12)}${line('S1', 18)}${line('S2', 12)}` +
        '<w:sectPr><w:pgSz w:w="12240" w:h="8080"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>' +
        '</w:body></w:document>'
    ),
    0,
    { measurer: createFixedMeasurer(), compatibilityMode: mode }
  );
  const blocks = layout.pages.flatMap((page, pageIndex) =>
    page.fragments.map((fragment) => ({ pageIndex, fragment }))
  );
  const tables = blocks.flatMap(({ pageIndex, fragment }) =>
    fragment.kind === 'table' ? [{ pageIndex, fragment }] : []
  );
  const at = (text: string) => {
    for (const { pageIndex, fragment } of blocks) {
      if (fragment.kind !== 'paragraph') continue;
      const found = fragment.lines.find((l) => l.spans.some((span) => span.text === text));
      if (found) return { pageIndex, y: found.box.y };
    }
    throw new Error(`Missing ${text}`);
  };
  return { tables, at };
}

/** One whole floating table; returns its box and the tops of the text around it. */
function whole(shape: Shape = {}, mode = 15) {
  const { tables, at } = place(shape, mode);
  expect(tables).toHaveLength(1);
  const { pageIndex, fragment } = tables[0]!;
  expect(pageIndex).toBe(0);
  expect(isOutOfFlowTableFragment(fragment)).toBe(true);
  return { box: fragment.box, s0: at('S0'), s1: at('S1'), s2: at('S2') };
}

describe('a text-anchored table whose merged text fits its rows', () => {
  for (const mode of [14, 15]) {
    test(`lets text fill the gap above it in mode ${mode}`, () => {
      const { box, s0, s1, s2 } = whole({}, mode);
      expect(box.y).toBeCloseTo(37, 5);
      expect(box.height).toBeCloseTo(180, 5);
      expect(s0).toEqual({ pageIndex: 0, y: 12 });
      expect(s1.y).toBeCloseTo(217, 5);
      expect(s2.y).toBeCloseTo(235, 5);
    });

    test(`places text as beside the same table without a merge in mode ${mode}`, () => {
      for (const y of [160, 240, 500, 760])
        expect(whole({ y }, mode)).toEqual(whole({ y, merged: false }, mode));
    });
  }

  test('fills the gap with the lines that fit', () => {
    // An 8pt gap holds no line, a 12pt gap holds one, and a 38pt gap holds two.
    const tight = whole({ y: 160 });
    expect(tight.s0.y).toBeCloseTo(tight.box.y + tight.box.height, 5);
    const exact = whole({ y: 240 });
    expect(exact.s0.y).toBeCloseTo(12, 5);
    expect(exact.s1.y).toBeCloseTo(exact.box.y + exact.box.height, 5);
    const wide = whole({ y: 760 });
    expect([wide.s0.y, wide.s1.y]).toEqual([12, 24]);
    expect(wide.s2.y).toBeCloseTo(wide.box.y + wide.box.height, 5);
  });

  test('keeps the gap with cell spacing and with overlap refused', () => {
    for (const shape of [{ spacing: 7 }, { overlap: false }, { spacing: 7, overlap: false }]) {
      const { box, s0, s1 } = whole(shape);
      expect(s0.y).toBeCloseTo(12, 5);
      expect(s1.y).toBeCloseTo(box.y + box.height, 5);
    }
  });

  test('grows the last merged row for longer text before judging the fit', () => {
    // 13 lines need 208pt, so the last row grows by 28pt. 14 lines need 224pt and pass the page.
    const { box, s0 } = whole({ lines: 13 });
    expect(box.height).toBeCloseTo(208, 5);
    expect(s0.y).toBeCloseTo(12, 5);
    expect(place({ lines: 14 }).tables.length).toBeGreaterThan(1);
  });

  test('counts several merges and merges below header rows', () => {
    expect(whole({ span: 3, lines: 3 }).box.height).toBeCloseTo(180, 5);
    expect(whole({ headers: 1, from: 1 }).box.height).toBeCloseTo(180, 5);
    expect(whole({ headers: 1 }).box.height).toBeCloseTo(180, 5);
  });
});

test('a table with merges that passes the page still breaks, with text below it', () => {
  const { tables, at } = place({ rows: 14 });
  expect(tables.length).toBeGreaterThan(1);
  const last = tables.at(-1)!;
  expect(at('S0').pageIndex).toBe(last.pageIndex);
  expect(at('S0').y).toBeCloseTo(last.fragment.box.y + last.fragment.box.height, 5);
});

const probe = (shape: Shape, room = 223, extra: object = {}) => probeXml(table(shape), room, extra);

function probeXml(xml: string, room: number, extra: object = {}) {
  const node = part(xml.replace('<w:tbl>', `<w:tbl xmlns:w="${W}">`)).root;
  const structure = readTableStructure(node, 468, 0)!;
  const base = createFixedMeasurer();
  let measures = 0;
  const deps = {
    measurer: {
      ...base,
      measure(...args: Parameters<typeof base.measure>) {
        measures++;
        return base.measure(...args);
      },
      lineMetrics(...args: Parameters<typeof base.lineMetrics>) {
        measures++;
        return base.lineMetrics(...args);
      },
    },
    producer: 'text-anchored-merged',
    compatibilityMode: 15,
    nextLineId: () => 'unused',
    tocLinkStyleRanges: undefined,
    ...extra,
  };
  return { height: probeTableHeight(node, structure, deps, room), measures };
}

test('a long table stops at the first row past the page', () => {
  for (const span of [undefined, 4]) {
    const short = probe({ rows: 80, lines: 4, span });
    const long = probe({ rows: 400, lines: 4, span });
    expect([short.height, long.height]).toEqual([Infinity, Infinity]);
    expect(short.measures).toBeGreaterThan(0);
    expect(long.measures).toBe(short.measures);
  }
});

test('the height check publishes nothing and spends no line identifiers', () => {
  let spent = 0;
  const spend = () => {
    spent++;
  };
  const { height } = probe({}, 223, {
    nextLineId: () => {
      spent++;
      return 'live';
    },
    collectAnchoredDrawings: spend,
    publishAnchoredDrawings: spend,
    deferAnchoredDrawings: spend,
    onCellBreakKey: spend,
  });
  expect(height).toBeCloseTo(180, 5);
  expect(spent).toBe(0);
});

test('a wrapping picture on the page keeps the larger height', () => {
  const zone = squareWrapZone({
    anchorParagraphId: 'earlier',
    top: 400,
    left: 0,
    height: 50,
    width: 100,
    contentWidth: 468,
  });
  const beside = { compatibilityMode: 12, pageExclusionZones: () => [zone] };
  // The first row holds all seven lines: 112pt and eight 20pt rows.
  expect(probe({}, 500, beside).height).toBeCloseTo(272, 5);
  expect(probe({}, 500).height).toBeCloseTo(180, 5);
});

test('a merge that leaves the header rows keeps the larger height', () => {
  // The header merge covers row 1, so a merge that starts there belongs to neither row plan.
  const cell = (merge: string, content: string) =>
    `<w:tc><w:tcPr>${merge}</w:tcPr>${content}</w:tc>`;
  const head = '<w:vMerge w:val="restart"/>';
  const tail = '<w:vMerge/>';
  const text = Array.from({ length: 7 }, (_, i) => line(`m${i}`, 16)).join('');
  const row = (cells: string, header = '') =>
    `<w:tr><w:trPr><w:trHeight w:val="400" w:hRule="atLeast"/>${header}</w:trPr>${cells}</w:tr>`;
  const rows =
    row(cell(head, line('h', 12)) + cell('', line('r', 12)), '<w:tblHeader/>') +
    row(cell(tail, line('', 12)) + cell(head, text)) +
    row(cell('', line('r', 12)) + cell(tail, line('', 12))).repeat(7);
  const xml = table().replace(/<w:tr>.*<\/w:tr>/s, rows);
  expect(probeXml(xml, 500).height).toBeCloseTo(272, 5);
  expect(probeXml(xml.replace('<w:tblHeader/>', ''), 500).height).toBeCloseTo(180, 5);
});
