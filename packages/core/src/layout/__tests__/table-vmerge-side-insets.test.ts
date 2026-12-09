// A vertically merged cell (`w:vMerge`, CT_VMerge, ECMA-376 Part 1 §17.4.84) takes its side
// content insets from its first row. A later member's own side border (`w:tcBorders`,
// CT_TcBorders, §17.4.66) paints beside its row and does not move the merged cell's text. A
// border that the neighbor declares beside a later row still does.

import { expect, test } from 'bun:test';
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import type { TableFragmentRecord } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const thick = (side: string) => `<w:${side} w:val="single" w:sz="24" w:color="000000"/>`;

const cell = (text: string, borders = '', merge?: 'restart' | 'continue') =>
  `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/>` +
  (merge ? `<w:vMerge${merge === 'restart' ? ' w:val="restart"' : ''}/>` : '') +
  `<w:tcBorders>${borders}</w:tcBorders></w:tcPr>` +
  `<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;

interface Borders {
  /** The merged cell's own borders in its first row. */
  readonly head?: string;
  /** The merged cell's own borders in its second row. */
  readonly member?: string;
  /** The left neighbor's borders in the second row. */
  readonly leftNeighbor?: string;
  /** The right neighbor's borders in the second row. */
  readonly rightNeighbor?: string;
}

/** The merged cell's content box: left and right edges of its first paragraph. */
function content(borders: Borders = {}): { readonly left: number; readonly right: number } {
  const row = (r: number) =>
    `<w:tr>${cell(`L${r}`, r === 1 ? (borders.leftNeighbor ?? '') : '')}` +
    cell(
      r === 0 ? 'HEAD' : '',
      r === 0 ? (borders.head ?? '') : r === 1 ? (borders.member ?? '') : '',
      r === 0 ? 'restart' : 'continue'
    ) +
    `${cell(`R${r}`, r === 1 ? (borders.rightNeighbor ?? '') : '')}</w:tr>`;
  const result = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body><w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/>` +
      `<w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="0" w:type="dxa"/>` +
      `<w:right w:w="0" w:type="dxa"/></w:tblCellMar></w:tblPr>` +
      `<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>` +
      `${row(0)}${row(1)}${row(2)}</w:tbl><w:p/></w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!result.ok) throw new Error(result.reason);
  const layout = layoutSemanticDocument(result.part, 0, {
    measurer: createFixedMeasurer(6, 12),
    geometry: { width: 500, height: 400, margin: { top: 0, right: 0, bottom: 0, left: 0 } },
    compatibilityMode: 15,
  });
  const table = layout.pages[0]!.fragments.find(
    (fragment): fragment is TableFragmentRecord => fragment.kind === 'table'
  )!;
  const box = table.rows[0]!.cells[1]!.blocks[0]!.box;
  return { left: box.x, right: box.x + box.width };
}

test("a later member's own side borders do not move the merged cell's text", () => {
  const plain = content();
  const withMember = content({ member: thick('left') + thick('right') });
  expect(withMember.left).toBeCloseTo(plain.left, 6);
  expect(withMember.right).toBeCloseTo(plain.right, 6);
});

test('a border the right neighbor declares beside a later row still moves it', () => {
  expect(content({ rightNeighbor: thick('left') }).right).toBeLessThan(content().right - 1);
});

test("the head row's own left border still insets the merged cell's text", () => {
  expect(content({ head: thick('left') }).left).toBeGreaterThan(content().left + 1);
});
