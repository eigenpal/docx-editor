// A page-positioned table (w:tblpPr, CT_TblPPr, ECMA-376 Part 1 §17.4.57, with
// w:vertAnchor="page", ST_VAnchor, §17.18.100) whose merged text (w:vMerge, CT_VMerge,
// §17.4.84) fits the rows it covers. The table keeps its authored place when those rows end
// above the bottom margin. Letter page, 1in margins: the content box is 648pt tall and starts
// 72pt down the sheet. Rows hold one exact 24pt line, and merged text has exact 20pt lines.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart } from '../../store/package/ooxml-tree.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { readTableStructure } from '../semantic-table.ts';
import type { ParagraphFragmentRecord, TableFragmentRecord } from '../semantic-records.ts';
import { isOutOfFlowTableFragment } from '../table-float-position.ts';
import { pinnedTableBreak, probeTable } from '../table-pinned-break.ts';
import { squareWrapZone } from './float-over-table-harness.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const SECT =
  '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>';

function part(xml: string) {
  const result = readOoxmlPart(xml, { name: '/word/document.xml', contentType: 'app/xml' });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

const line = (text: string, points: number) =>
  `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="${points * 20}" w:lineRule="exact"/></w:pPr>` +
  (text ? `<w:r><w:t>${text}</w:t></w:r>` : '') +
  '</w:p>';

interface Merge {
  readonly column: number;
  readonly from: number;
  readonly rows: number;
  /** Exact 20pt lines of merged text. */
  readonly lines: number;
}

interface Shape {
  /** Points from the page top. */
  readonly y: number;
  readonly rows?: number;
  readonly merges?: readonly Merge[];
  readonly columns?: readonly number[];
  readonly layout?: 'fixed' | 'autofit';
  readonly headers?: number;
}

const HEAD: Merge = { column: 0, from: 0, rows: 8, lines: 8 };

function table({
  y,
  rows = 22,
  merges = [HEAD],
  columns = [120, 330],
  layout = 'fixed',
  headers = 0,
}: Shape): string {
  const cell = (row: number, column: number) => {
    const merge = merges.find((m) => m.column === column && row >= m.from && row < m.from + m.rows);
    const starts = merge?.from === row;
    const content = !merge
      ? line(`r${row}c${column}`, 24)
      : starts
        ? Array.from({ length: merge.lines }, (_, i) => line(`m${row}c${column}-${i}`, 20)).join('')
        : line('', 24);
    return (
      `<w:tc><w:tcPr><w:tcW w:type="dxa" w:w="${columns[column]! * 20}"/>` +
      (merge ? (starts ? '<w:vMerge w:val="restart"/>' : '<w:vMerge/>') : '') +
      `</w:tcPr>${content}</w:tc>`
    );
  };
  const width = columns.reduce((sum, column) => sum + column, 0) * 20;
  return (
    `<w:tbl><w:tblPr><w:tblpPr w:vertAnchor="page" w:horzAnchor="margin" w:tblpXSpec="center" w:tblpY="${y * 20}"/>` +
    `<w:tblW w:type="dxa" w:w="${width}"/><w:tblLayout w:type="${layout}"/>` +
    '<w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="0" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar></w:tblPr>' +
    `<w:tblGrid>${columns.map((column) => `<w:gridCol w:w="${column * 20}"/>`).join('')}</w:tblGrid>` +
    Array.from(
      { length: rows },
      (_, row) =>
        `<w:tr>${row < headers ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}` +
        `${columns.map((_, column) => cell(row, column)).join('')}</w:tr>`
    ).join('') +
    '</w:tbl>'
  );
}

function place(shape: Shape, mode = 15) {
  const layout = layoutSemanticDocument(
    part(
      `<w:document xmlns:w="${W}"><w:body>${table(shape)}${line('tail', 16)}${SECT}</w:body></w:document>`
    ),
    0,
    { measurer: createFixedMeasurer(), compatibilityMode: mode }
  );
  const fragments = layout.pages.flatMap((page, pageIndex) =>
    page.fragments.map((fragment) => ({ pageIndex, fragment }))
  );
  const tables = fragments.filter(
    (item): item is { pageIndex: number; fragment: TableFragmentRecord } =>
      item.fragment.kind === 'table'
  );
  const tail = fragments.find(
    (item): item is { pageIndex: number; fragment: ParagraphFragmentRecord } =>
      item.fragment.kind === 'paragraph' &&
      item.fragment.lines.some((l) => l.spans.some((span) => span.text === 'tail'))
  )!;
  return { tables, tail };
}

function expectWhole(shape: Shape, height: number, mode = 15) {
  const { tables, tail } = place(shape, mode);
  expect(tables).toHaveLength(1);
  const { pageIndex, fragment } = tables[0]!;
  expect(pageIndex).toBe(0);
  expect(isOutOfFlowTableFragment(fragment)).toBe(true);
  // w:tblpY keeps one twip of storage bias.
  expect(Math.abs(fragment.box.y - (shape.y - 72))).toBeLessThan(0.051);
  expect(fragment.box.height).toBeCloseTo(height, 5);
  expect(tail.pageIndex).toBe(0);
  expect(tail.fragment.box.y).toBeCloseTo(0, 5);
}

/** The table takes the row flow of a breaking table, with the text below it. */
function expectInFlow(shape: Shape) {
  const { tables, tail } = place(shape);
  for (const { fragment } of tables) expect(isOutOfFlowTableFragment(fragment)).toBe(false);
  const last = tables.at(-1)!;
  expect(tail.pageIndex).toBe(last.pageIndex);
  expect(tail.fragment.box.y).toBeCloseTo(last.fragment.box.y + last.fragment.box.height, 5);
}

describe('a page-positioned table whose merged text fits its rows', () => {
  for (const mode of [14, 15]) {
    for (const layout of ['fixed', 'autofit'] as const) {
      test(`keeps its authored top in mode ${mode}, ${layout}`, () => {
        expectWhole({ y: 174, layout }, 528, mode);
        expectWhole({ y: 188, layout, merges: [{ ...HEAD, lines: 9 }] }, 528, mode);
        expectWhole({ y: 158, layout, rows: 23 }, 552, mode);
      });
    }
  }

  test('matches the same table with one line of merged text', () => {
    expectWhole({ y: 174, merges: [{ ...HEAD, lines: 1 }] }, 528);
  });

  test('counts several merges, also when they overlap', () => {
    const merges = [
      { column: 0, from: 0, rows: 6, lines: 7 },
      { column: 0, from: 6, rows: 10, lines: 11 },
      { column: 1, from: 3, rows: 8, lines: 9 },
      { column: 0, from: 18, rows: 4, lines: 4 },
    ];
    expectWhole({ y: 174, merges, columns: [120, 130, 200] }, 528);
  });

  test('grows the last merged row for longer text before judging the fit', () => {
    // 9 lines need 180pt over 7 rows of 24pt: 12pt more, so 540pt in all.
    const merges = [{ ...HEAD, rows: 7, lines: 9 }];
    expectWhole({ y: 178, merges }, 540);
    expectInFlow({ y: 182, merges });
  });

  test('keeps its place with a merge below or inside the header rows', () => {
    expectWhole({ y: 174, headers: 2, merges: [{ ...HEAD, from: 2 }] }, 528);
    expectWhole(
      {
        y: 174,
        headers: 2,
        merges: [
          { ...HEAD, rows: 2, lines: 2 },
          { ...HEAD, from: 2 },
        ],
      },
      528
    );
  });
});

describe('a page-positioned table with merges that does not fit', () => {
  test('stays in the body flow when its rows end below the bottom margin', () => {
    expectInFlow({ y: 200 });
  });

  test('breaks across pages and repeats its header rows', () => {
    const { tables } = place({ y: 174, rows: 60, headers: 1, merges: [{ ...HEAD, from: 1 }] });
    expect(tables.length).toBeGreaterThan(1);
    for (const { fragment } of tables.slice(1)) expect(fragment.rows[0]!.isHeaderRepeat).toBe(true);
  });
});

function direct(shape: Shape, extra: object = {}) {
  const node = part(table(shape).replace('<w:tbl>', `<w:tbl xmlns:w="${W}">`)).root;
  const structure = readTableStructure(node, 468, 0)!;
  const base = createFixedMeasurer();
  const count = { measures: 0 };
  const deps = {
    measurer: {
      ...base,
      measure(...args: Parameters<typeof base.measure>) {
        count.measures++;
        return base.measure(...args);
      },
      lineMetrics(...args: Parameters<typeof base.lineMetrics>) {
        count.measures++;
        return base.lineMetrics(...args);
      },
    },
    producer: 'merged-rows',
    compatibilityMode: 15,
    nextLineId: () => 'unused',
    tocLinkStyleRanges: undefined,
    ...extra,
  };
  const column = { left: 0, width: 468 };
  const placed = () =>
    pinnedTableBreak(node, structure, deps, {
      top: 0,
      bottom: 648,
      width: 468,
      frames: { text: column, margin: column, page: { left: -72, width: 612 } },
      verticalFrames: {
        text: { top: 0, height: 648 },
        margin: { top: 0, height: 648 },
        page: { top: -72, height: 792 },
      },
    });
  probeTable(node, structure, 468, deps, { room: 648 });
  count.measures = 0;
  return { placed, count };
}

test('rows that cannot fit are not measured again', () => {
  const { placed, count } = direct({ y: 174, rows: 200 });
  expect(placed()).toBeDefined();
  expect(count.measures).toBe(0);
});

test('a long table with merges on every page stops at the first row past the page', () => {
  const merges = (rows: number) =>
    Array.from({ length: rows / 4 }, (_, i) => ({ column: 0, from: i * 4, rows: 4, lines: 4 }));
  const short = direct({ y: 174, rows: 80, merges: merges(80) });
  const long = direct({ y: 174, rows: 400, merges: merges(400) });
  expect(short.placed()).toBeDefined();
  expect(long.placed()).toBeDefined();
  expect(long.count.measures).toBe(short.count.measures);
});

test('the fit check publishes nothing and spends no line identifiers', () => {
  let spent = 0;
  const spend = () => {
    spent++;
  };
  const { placed } = direct(
    { y: 174 },
    {
      nextLineId: () => {
        spent++;
        return 'live';
      },
      collectAnchoredDrawings: spend,
      publishAnchoredDrawings: spend,
      deferAnchoredDrawings: spend,
      onCellBreakKey: spend,
    }
  );
  expect(placed()).toBeUndefined();
  expect(spent).toBe(0);
});

test('a wrapping picture on the page, or a merge out of the header rows, keeps the break', () => {
  const zone = squareWrapZone({
    anchorParagraphId: 'earlier',
    top: 0,
    left: 0,
    height: 50,
    width: 100,
    contentWidth: 468,
  });
  expect(direct({ y: 174 }, { pageExclusionZones: () => [zone] }).placed()).toBeDefined();
  // The header merge covers row 1, so a merge that starts there belongs to neither row plan.
  const merges = [
    { column: 0, from: 0, rows: 2, lines: 2 },
    { column: 1, from: 1, rows: 8, lines: 9 },
  ];
  expect(direct({ y: 174, headers: 1, merges }).placed()).toBeDefined();
  expect(direct({ y: 174, merges }).placed()).toBeUndefined();
});
