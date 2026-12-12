import { expect, test } from 'bun:test';
import type { SemanticLayout } from '../semantic-records.ts';
import { layoutUnderFloat, squareWrapZone } from './float-over-table-harness.ts';
import { lay, load, para } from './table-row-keep-fixtures.ts';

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
