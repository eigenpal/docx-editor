// A collapsed interior edge insets the text on its two sides differently (`w:tcBorders`,
// CT_TcBorders, ECMA-376 Part 1 §17.4.66). The cell on the left clears the winning rule. The
// cell on the right clears only its own left rule: its `w:left`, or the table's `w:insideV`
// (CT_Border, §17.4.22) when it omits one. The left cell's right rule does not move the text
// beside it.

import { expect, test } from 'bun:test';
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import type { TableFragmentRecord } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const rule = (side: string, eighths: number) =>
  eighths === 0
    ? `<w:${side} w:val="nil"/>`
    : `<w:${side} w:val="single" w:sz="${eighths}" w:color="000000"/>`;

interface Edge {
  /** The left cell's `w:right`, in eighths of a point; 0 is `nil`. */
  readonly a?: number;
  /** The right cell's `w:left`, in eighths of a point; 0 is `nil`. */
  readonly b?: number;
  /** The table's `w:insideV`, in eighths of a point. */
  readonly insideV?: number;
  readonly compatibilityMode?: number;
  readonly rtl?: boolean;
  /** The row's `w:tblPrEx` inside rule, in eighths of a point. */
  readonly rowInsideV?: number;
}

/** Text edges beside the edge between the first two cells: A's right and B's left. */
function edgeText(edge: Edge = {}): { readonly a: number; readonly b: number } {
  const cell = (text: string, borders: string, jc: string) =>
    `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/><w:tcBorders>${borders}</w:tcBorders></w:tcPr>` +
    `<w:p><w:pPr><w:jc w:val="${jc}"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
  const result = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body><w:tbl><w:tblPr>` +
      (edge.rtl ? '<w:bidiVisual/>' : '') +
      `<w:tblW w:w="9000" w:type="dxa"/><w:tblLayout w:type="fixed"/>` +
      (edge.insideV === undefined
        ? ''
        : `<w:tblBorders>${rule('insideV', edge.insideV)}</w:tblBorders>`) +
      `<w:tblCellMar><w:left w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/>` +
      `</w:tblCellMar></w:tblPr><w:tblGrid>` +
      '<w:gridCol w:w="3000"/>'.repeat(3) +
      `</w:tblGrid><w:tr>` +
      (edge.rowInsideV === undefined
        ? ''
        : `<w:tblPrEx><w:tblBorders>${rule('insideV', edge.rowInsideV)}</w:tblBorders></w:tblPrEx>`) +
      cell('A', edge.a === undefined ? '' : rule('right', edge.a), 'right') +
      cell('B', edge.b === undefined ? '' : rule('left', edge.b), 'left') +
      cell('C', '', 'left') +
      `</w:tr></w:tbl><w:p/></w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!result.ok) throw new Error(result.reason);
  const layout = layoutSemanticDocument(result.part, 0, {
    measurer: createFixedMeasurer(6, 12),
    geometry: { width: 900, height: 400, margin: { top: 0, right: 0, bottom: 0, left: 0 } },
    ...(edge.compatibilityMode === undefined ? {} : { compatibilityMode: edge.compatibilityMode }),
  });
  const table = layout.pages[0]!.fragments.find(
    (fragment): fragment is TableFragmentRecord => fragment.kind === 'table'
  )!;
  // Physical order: a right-to-left row paints its first cell on the right.
  const [a, b] = table.rows[0]!.cells;
  const aBox = a!.blocks[0]!.box;
  const bBox = b!.blocks[0]!.box;
  return edge.rtl
    ? { a: aBox.x - a!.box.x, b: b!.box.x + b!.box.width - bBox.x - bBox.width }
    : { a: aBox.x + aBox.width, b: bBox.x };
}

for (const compatibilityMode of [undefined, 15]) {
  const mode = compatibilityMode ?? 'legacy';
  const plain = edgeText({ compatibilityMode });

  test(`the left cell's right rule insets only its own text (${mode})`, () => {
    const ruled = edgeText({ a: 24, compatibilityMode });
    expect(ruled.a).toBeLessThan(plain.a - 1);
    expect(ruled.b).toBeCloseTo(plain.b, 6);
  });

  test(`the right cell's left rule insets the text on both sides (${mode})`, () => {
    const ruled = edgeText({ b: 24, compatibilityMode });
    expect(ruled.a).toBeLessThan(plain.a - 1);
    expect(ruled.b).toBeGreaterThan(plain.b + 1);
  });

  test(`a wider rule on the left keeps the right cell at its own narrower rule (${mode})`, () => {
    const own = edgeText({ b: 4, compatibilityMode });
    const both = edgeText({ a: 24, b: 4, compatibilityMode });
    expect(both.a).toBeLessThan(plain.a - 1);
    expect(both.b).toBeCloseTo(own.b, 6);
  });

  test(`an omitted left rule takes the table's inside rule, and nil takes none (${mode})`, () => {
    expect(edgeText({ insideV: 24, compatibilityMode }).b).toBeGreaterThan(plain.b + 1);
    expect(edgeText({ insideV: 24, b: 0, compatibilityMode }).b).toBeCloseTo(plain.b, 6);
  });
}

test("a row's inside rule (`w:tblPrEx`) replaces the table's for the right cell", () => {
  const plain = edgeText();
  expect(edgeText({ rowInsideV: 24 }).b).toBeGreaterThan(plain.b + 1);
  expect(edgeText({ insideV: 24, rowInsideV: 0 }).b).toBeCloseTo(plain.b, 6);
});

// In a right-to-left table the cell on the right of the edge (the first cell) clears no rule
// there, whichever cell declares it. The cell on the left clears the winning rule.
for (const [name, edge] of [
  ['its own end rule', { a: 24 }],
  ['the next cell start rule', { b: 24 }],
  ['the inside rule', { insideV: 24 }],
] as const)
  test(`a right-to-left first cell keeps its text in place beside ${name}`, () => {
    const plain = edgeText({ rtl: true });
    const ruled = edgeText({ rtl: true, ...edge });
    expect(ruled.a).toBeCloseTo(plain.a, 6);
    expect(ruled.b).toBeGreaterThan(plain.b + 1);
  });

/** Text inset of the single cell in row 2, whose row starts one grid column in. */
function partialRowInset(rtl: boolean, compatibilityMode?: number): number {
  const result = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body><w:tbl><w:tblPr>` +
      (rtl ? '<w:bidiVisual/>' : '') +
      `<w:tblW w:w="6000" w:type="dxa"/><w:tblLayout w:type="fixed"/>` +
      `<w:tblBorders>${rule('left', 48)}${rule('right', 48)}</w:tblBorders>` +
      `<w:tblCellMar><w:left w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/>` +
      `</w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>` +
      `<w:tr><w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc>` +
      `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>B</w:t></w:r></w:p></w:tc></w:tr>` +
      `<w:tr><w:trPr>${rtl ? '<w:gridAfter w:val="1"/>' : '<w:gridBefore w:val="1"/>'}</w:trPr>` +
      `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr><w:p><w:pPr><w:jc w:val="${rtl ? 'right' : 'left'}"/></w:pPr><w:r><w:t>C</w:t></w:r></w:p></w:tc></w:tr>` +
      `</w:tbl><w:p/></w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!result.ok) throw new Error(result.reason);
  const layout = layoutSemanticDocument(result.part, 0, {
    measurer: createFixedMeasurer(6, 12),
    geometry: { width: 900, height: 400, margin: { top: 0, right: 0, bottom: 0, left: 0 } },
    ...(compatibilityMode === undefined ? {} : { compatibilityMode }),
  });
  const table = layout.pages[0]!.fragments.find(
    (fragment): fragment is TableFragmentRecord => fragment.kind === 'table'
  )!;
  const cell = table.rows[1]!.cells[0]!;
  const box = cell.blocks[0]!.box;
  return box.x - cell.box.x;
}

for (const compatibilityMode of [undefined, 15])
  test(`a row that starts after a grid gap keeps the outer rule inset (${compatibilityMode ?? 'legacy'})`, () => {
    // Left-to-right `w:gridBefore`, and right-to-left `w:gridAfter`, which mirrors to the left.
    expect(partialRowInset(false, compatibilityMode)).toBeGreaterThan(2);
    expect(partialRowInset(true, compatibilityMode)).toBeGreaterThan(2);
  });
