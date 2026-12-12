import { expect, test } from 'bun:test';
import { readTableStructure } from '../semantic-table.ts';
import { flowsAcrossPages } from '../table-vmerge-carry-content.ts';
import { tableNode } from './table-exact-terminal-fixtures.ts';
import { anchoredDrawingsOf, type SemanticLayout } from '../semantic-records.ts';
import { layoutUnderFloat, squareWrapZone } from './float-over-table-harness.ts';
import {
  layoutContext,
  load as loadDrawing,
  squareAnchorAtLeft,
} from './anchored-drawing-test-fixtures.ts';
import { lay, load, para, SECT } from './table-row-keep-fixtures.ts';

// Each row holds at least 24 pt. The first merge covers all seven rows,
// and the second starts in row three and ends one row before the first.
const start = '<w:vMerge w:val="restart"/>';
const continuation = '<w:vMerge/>';
const cell = (content: string, merge = '') =>
  `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/>${merge}</w:tcPr>${content}</w:tc>`;
const labels = (name: string, count: number) =>
  Array.from({ length: count }, (_, i) => para(name + i)).join('');

function form(outer = 6, keep = true, rule = 'atLeast', border = 0) {
  const top = (size: number) => `<w:top w:val="single" w:sz="${size}"/>`;
  const tableBorders = border ? `<w:tblBorders>${top(border)}</w:tblBorders>` : '';
  const headBorders = border ? `<w:tcBorders>${top(12)}</w:tcBorders>` : '';
  const props = `<w:trPr>${keep ? '<w:cantSplit/>' : ''}<w:trHeight w:hRule="${rule}" w:val="480"/></w:trPr>`;
  const rows = Array.from({ length: 7 }, (_, i) => {
    const first =
      i === 0 ? cell(labels('A', outer), start + headBorders) : cell('<w:p/>', continuation);
    const second =
      i === 2
        ? cell(labels('B', 4), start)
        : i > 2 && i < 6
          ? cell('<w:p/>', continuation)
          : cell(para('C' + i));
    return `<w:tr>${props}${first}${second}${cell(para('R' + i))}</w:tr>`;
  });
  return load(
    para('P', 6) +
      `<w:tbl><w:tblPr>${tableBorders}<w:tblLayout w:type="fixed"/></w:tblPr>` +
      '<w:tblGrid>' +
      '<w:gridCol w:w="2000"/>'.repeat(3) +
      '</w:tblGrid>' +
      rows.join('') +
      '</w:tbl>' +
      para('After')
  );
}

function tablePages(layout: SemanticLayout) {
  return layout.pages.map((page) => {
    const rows = page.fragments.flatMap((f) => (f.kind === 'table' ? f.rows : []));
    const text = rows.flatMap((row) =>
      row.cells.flatMap((c) =>
        c.blocks.flatMap((b) =>
          b.kind === 'paragraph' ? b.lines.flatMap((l) => l.spans.map((s) => s.text)) : []
        )
      )
    );
    return { heights: rows.map((r) => r.box.height).filter((h) => h > 0), text };
  });
}

function checkSplit(layout: SemanticLayout) {
  const pages = tablePages(layout);
  expect(pages.map((p) => p.heights)).toEqual([
    [24, 24, 24],
    [24, 24, 24, 24],
  ]);
  expect(pages.map((p) => p.text.filter((t) => /^[AB]/.test(t)))).toEqual([
    ['A01', 'A11', 'A21', 'A31', 'A41', 'B01'],
    ['A51', 'B11', 'B21', 'B31'],
  ]);
  expect(pages.flatMap((p) => p.text.filter((t) => t.startsWith('R')))).toEqual([
    'R01',
    'R11',
    'R21',
    'R31',
    'R41',
    'R51',
    'R61',
  ]);
}

test('overlapping merges continue at a shared row boundary without moving or repeating lines', () => {
  checkSplit(lay(form()));
});

function layoutWithBand(top: number) {
  const part = form();
  const lead = lay(part).pages[0]!.fragments[0]!;
  if (lead.kind !== 'paragraph') throw new Error('Missing anchor paragraph');
  const zone = squareWrapZone({
    anchorParagraphId: lead.paragraphId,
    top,
    left: 180,
    width: 98,
    height: 12,
    contentWidth: 310,
  });
  return layoutUnderFloat(part, new Map([[0, [zone]]]), {
    width: 350,
    height: 210,
    margin: { left: 20, top: 20, bottom: 20, right: 20 },
  });
}

test('an earlier wrap band leaves the same space for the merged rows', () => {
  checkSplit(layoutWithBand(10));
});

test('a wrap band that reaches the table still displaces its rows', () => {
  const pages = tablePages(layoutWithBand(94));
  expect(pages[0]!.heights).toEqual([]);
  expect(pages[1]!.heights).toEqual([24, 24, 24, 24, 24, 24, 24]);
});

test('a merge taller than its rows keeps every line when its last row must grow', () => {
  const pages = tablePages(lay(form(13)));
  expect(pages.flatMap((p) => p.text.filter((t) => t.startsWith('A')))).toEqual(
    Array.from({ length: 13 }, (_, i) => `A${i}1`)
  );
});

test('a splittable or automatic row keeps the ordinary head height', () => {
  for (const part of [form(6, false), form(6, true, 'auto')]) {
    expect(tablePages(lay(part))[0]!.heights).toEqual([84]);
  }
});

test.each([4, 18])('continued text clears the opening border of %i eighth points', (border) => {
  const layout = lay(form(6, true, 'atLeast', border));
  const table = layout.pages[1]!.fragments.find((f) => f.kind === 'table')!;
  const content = table.rows.flatMap((r) => r.cells.flatMap((c) => c.blocks));
  for (const text of ['A51', 'B11', 'R31']) {
    const item = content.find(
      (b) => b.kind === 'paragraph' && b.lines.some((l) => l.spans.some((s) => s.text === text))
    );
    if (item?.kind !== 'paragraph') throw new Error('Missing ' + text);
    expect(item.lines[0]!.box.y - table.box.y).toBeCloseTo(border / 8, 3);
  }
});

// The first merge starts on a fixed row. Both merges end at the same
// minimum-height row, so only that row needs to grow for the longer text.
function mixedRows(outer: number, inner: number, picture = '') {
  const text = labels('B', inner).replace('<w:t>B31', picture + '<w:t>B31');
  const rows = Array.from({ length: 7 }, (_, i) => {
    const first = i === 0 ? cell(labels('A', outer), start) : cell('<w:p/>', continuation);
    const second =
      i === 2 ? cell(text, start) : i > 2 ? cell('<w:p/>', continuation) : cell(para('C' + i));
    const height =
      i === 0
        ? '<w:trHeight w:hRule="exact" w:val="480"/>'
        : '<w:cantSplit/><w:trHeight w:hRule="atLeast" w:val="480"/>';
    return `<w:tr><w:trPr>${height}</w:trPr>${first}${second}${cell(para('R' + i))}</w:tr>`;
  });
  return (
    para('P', 6) +
    '<w:tbl><w:tblPr><w:tblLayout w:type="fixed"/></w:tblPr>' +
    '<w:tblGrid>' +
    '<w:gridCol w:w="2000"/>'.repeat(3) +
    '</w:tblGrid>' +
    rows.join('') +
    '</w:tbl>' +
    para('After')
  );
}

test('overlapping merges with mixed row heights keep their physical rows', () => {
  checkSplit(lay(load(mixedRows(6, 4))));
});

test('merges that end at the same last row can grow that row only once', () => {
  const pages = tablePages(lay(load(mixedRows(13, 9))));
  expect(pages.map((p) => p.heights)).toEqual([
    [24, 24, 24],
    [24, 24, 24, 40],
  ]);
  for (const [prefix, count] of [
    ['A', 13],
    ['B', 9],
  ] as const) {
    expect(pages.flatMap((p) => p.text.filter((t) => t.startsWith(prefix)))).toEqual(
      Array.from({ length: count }, (_, i) => prefix + i + '1')
    );
  }
});

function picturePart(wrap = '<wp:wrapNone/>', vertical = 'paragraph') {
  const source = squareAnchorAtLeft({ text: '' })
    .replace(/<wp:wrapSquare[^>]*\/>/u, wrap)
    .replace('relativeFrom="paragraph"', `relativeFrom="${vertical}"`)
    .replaceAll('1828800', '152400')
    .replaceAll('914400', '152400');
  const atom = source.slice(
    source.indexOf('<w:drawing>'),
    source.indexOf('</w:drawing>') + '</w:drawing>'.length
  );
  return loadDrawing(
    source.slice(0, source.indexOf('<w:body>')) +
      '<w:body>' +
      mixedRows(6, 4, atom) +
      SECT +
      '</w:body></w:document>'
  );
}

test('a picture with no text wrapping follows its paragraph inside a continued cell', () => {
  const part = picturePart();
  const layout = lay(part, 15, { inlineDrawingLayout: layoutContext(part) });
  checkSplit(layout);
  expect(layout.pages.map((page) => anchoredDrawingsOf(page).length)).toEqual([0, 1]);
});

test('a picture that wraps text or uses page coordinates keeps ordinary merge layout', () => {
  const eligible = (part: ReturnType<typeof picturePart>) => {
    const table = readTableStructure(tableNode(part.root), 310, 0);
    if (!table) throw Error('Missing table');
    return flowsAcrossPages(
      table.rows[2]!.cells[1]!,
      { remaining: 1000 },
      false,
      layoutContext(part)
    );
  };
  expect(eligible(picturePart())).toBe(true);
  expect(eligible(picturePart('<wp:wrapSquare wrapText="bothSides"/>'))).toBe(false);
  expect(eligible(picturePart('<wp:wrapNone/>', 'page'))).toBe(false);
});

test('a common last row taller than a page keeps every line once', () => {
  const pages = tablePages(lay(load(mixedRows(37, 29))));
  for (const [prefix, count] of [
    ['A', 37],
    ['B', 29],
  ] as const) {
    expect(pages.flatMap((p) => p.text.filter((t) => t.startsWith(prefix)))).toEqual(
      Array.from({ length: count }, (_, i) => prefix + i + '1')
    );
  }
});
