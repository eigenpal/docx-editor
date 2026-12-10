// A vertical merge that continues on a later page takes its edges there from its members.
//
// Each row beside a `w:vMerge` group (ECMA-376 Part 1 §17.4.84) takes its side borders from
// that row's own `w:tcBorders` (§17.4.66). On a later page, the first member placed there
// also gives the merged cell its top edge: its own top border or the table's, never the
// restart cell's.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart } from '../../store/package/ooxml-tree.ts';
import { layoutSemanticDocument } from '../semantic-layout.ts';
import type { SemanticLayout, TableFragmentRecord } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const geometry = { width: 612, height: 400, margin: { top: 40, bottom: 40, left: 40, right: 40 } };
const measurer = {
  measure: (text: string) => [...text].length * 5,
  lineMetrics: () => ({ height: 12, baseline: 10 }),
};

const ROWS = 30;
const thin =
  '<w:top w:val="single" w:sz="12" w:space="0" w:color="0000FF"/>' +
  '<w:right w:val="single" w:sz="4" w:space="0" w:color="000000"/>';
const thick = '<w:right w:val="single" w:sz="24" w:space="0" w:color="FF0000"/>';

function cell(vMerge: string, borders: string, text: string): string {
  return (
    `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/>${vMerge}<w:tcBorders>${borders}</w:tcBorders></w:tcPr>` +
    `<w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`
  );
}

function layout(tableBorders = ''): SemanticLayout {
  const rows = Array.from({ length: ROWS }, (_, index) => {
    const head = index === 0;
    return (
      '<w:tr><w:trPr><w:trHeight w:val="400" w:hRule="exact"/></w:trPr>' +
      cell(
        head ? '<w:vMerge w:val="restart"/>' : '<w:vMerge/>',
        head ? thin : thick,
        head ? 'M' : ''
      ) +
      `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>R${index}</w:t></w:r></w:p></w:tc>` +
      '</w:tr>'
    );
  }).join('');
  const xml =
    `<w:document xmlns:w="${W}"><w:body><w:tbl>` +
    `<w:tblPr><w:tblW w:w="6000" w:type="dxa"/>${tableBorders}<w:tblLayout w:type="fixed"/></w:tblPr>` +
    '<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
    rows +
    '</w:tbl><w:sectPr/></w:body></w:document>';
  const loaded = readOoxmlPart(xml, { name: '/word/document.xml', contentType: 'application/xml' });
  if (!loaded.ok) throw new Error(loaded.reason);
  return layoutSemanticDocument(loaded.part, 0, { geometry, measurer });
}

function tables(source: SemanticLayout): TableFragmentRecord[] {
  return source.pages
    .map((page) =>
      page.fragments.find((fragment): fragment is TableFragmentRecord => fragment.kind === 'table')
    )
    .filter((table): table is TableFragmentRecord => table !== undefined);
}

function mergedCell(table: TableFragmentRecord) {
  return table.rows
    .flatMap((row) => row.cells)
    .find((candidate) => candidate.gridColumn === 0 && !candidate.paintInert);
}

/** The colours of one side of the merged cell, one per grid row or column it covers. */
function sideColors(table: TableFragmentRecord, side: 'top' | 'right'): string[] {
  const borders = mergedCell(table)?.borders;
  const segments = (borders?.edgeSegments ?? []).filter((segment) => segment.side === side);
  if (segments.length === 0 && borders?.[side]) return [String(borders[side]!.color)];
  return segments.flatMap((segment) =>
    Array.from({ length: segment.gridEnd - segment.gridStart }, () => String(segment.edge.color))
  );
}

describe('vertical merge continued on a later page', () => {
  test('every row on the later page takes its own member’s side border', () => {
    const fragments = tables(layout());
    expect(fragments.length).toBeGreaterThan(1);
    // Page 1: the restart row keeps its thin black edge, the continuation rows draw red.
    const first = sideColors(fragments[0]!, 'right');
    expect(first[0]).toBe('000000');
    expect(first.slice(1).every((color) => color === 'FF0000')).toBe(true);
    // Later pages: every row, including the carried first row, draws its own red edge.
    for (const table of fragments.slice(1)) {
      const colors = sideColors(table, 'right');
      expect(colors.length).toBe(table.rows.length);
      expect(colors.every((color) => color === 'FF0000')).toBe(true);
    }
  });

  test('the restart cell’s top border draws on the first page only', () => {
    const fragments = tables(layout());
    expect(sideColors(fragments[0]!, 'top')).toEqual(['0000FF']);
    for (const table of fragments.slice(1)) expect(sideColors(table, 'top')).toEqual([]);
  });

  test('a later page takes the table’s top border when the member has none', () => {
    const tableTop =
      '<w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="00AAAA"/></w:tblBorders>';
    const fragments = tables(layout(tableTop));
    for (const table of fragments.slice(1)) expect(sideColors(table, 'top')).toEqual(['00AAAA']);
  });
});
