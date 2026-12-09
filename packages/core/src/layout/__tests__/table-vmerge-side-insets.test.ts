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
const thin = (side: string) => `<w:${side} w:val="single" w:sz="4" w:color="000000"/>`;

const cell = (text: string, borders = '', merge?: 'restart' | 'continue', span = 1) =>
  `<w:tc><w:tcPr><w:tcW w:w="${3000 * span}" w:type="dxa"/>` +
  (span > 1 ? `<w:gridSpan w:val="${span}"/>` : '') +
  (merge ? `<w:vMerge${merge === 'restart' ? ' w:val="restart"' : ''}/>` : '') +
  `<w:tcBorders>${borders}</w:tcBorders></w:tcPr>` +
  `<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;

interface Layout {
  /** Rows the merge covers, from 2. */
  readonly rows?: number;
  /** Grid columns the merged cell spans. */
  readonly span?: number;
  readonly rtl?: boolean;
  /** The table's `w:insideV`, as a border element. */
  readonly insideV?: string;
  /** The merged cell's own borders in its first row. */
  readonly head?: string;
  /** The merged cell's own borders in each later row, by row index. */
  readonly member?: Readonly<Record<number, string>>;
  /** The left and right neighbors' borders, by row index. */
  readonly left?: Readonly<Record<number, string>>;
  readonly right?: Readonly<Record<number, string>>;
}

/** The merged cell's content box: left and right edges of its first paragraph. */
function content(options: Layout = {}): { readonly left: number; readonly right: number } {
  const count = options.rows ?? 3;
  const span = options.span ?? 1;
  const row = (r: number) =>
    `<w:tr>${cell(`L${r}`, options.left?.[r] ?? '')}` +
    cell(
      r === 0 ? 'HEAD' : '',
      r === 0 ? (options.head ?? '') : (options.member?.[r] ?? ''),
      r === 0 ? 'restart' : 'continue',
      span
    ) +
    `${cell(`R${r}`, options.right?.[r] ?? '')}</w:tr>`;
  const grid = Array.from({ length: span + 2 }, () => '<w:gridCol w:w="3000"/>').join('');
  const result = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body><w:tbl><w:tblPr>` +
      (options.rtl ? '<w:bidiVisual/>' : '') +
      `<w:tblW w:w="${3000 * (span + 2)}" w:type="dxa"/><w:tblLayout w:type="fixed"/>` +
      (options.insideV ? `<w:tblBorders>${options.insideV}</w:tblBorders>` : '') +
      `<w:tblCellMar><w:left w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/>` +
      `</w:tblCellMar></w:tblPr><w:tblGrid>${grid}</w:tblGrid>` +
      `${Array.from({ length: count }, (_, r) => row(r)).join('')}</w:tbl><w:p/></w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!result.ok) throw new Error(result.reason);
  const layout = layoutSemanticDocument(result.part, 0, {
    measurer: createFixedMeasurer(6, 12),
    geometry: { width: 900, height: 400, margin: { top: 0, right: 0, bottom: 0, left: 0 } },
    compatibilityMode: 15,
  });
  const table = layout.pages[0]!.fragments.find(
    (fragment): fragment is TableFragmentRecord => fragment.kind === 'table'
  )!;
  const merged = table.rows[0]!.cells.find((candidate) => (candidate.rowSpan ?? 1) > 1)!;
  const box = merged.blocks[0]!.box;
  return { left: box.x, right: box.x + box.width };
}

const expectSame = (a: ReturnType<typeof content>, b: ReturnType<typeof content>) => {
  expect(a.left).toBeCloseTo(b.left, 6);
  expect(a.right).toBeCloseTo(b.right, 6);
};

test("a later member's own side borders do not move the merged cell's text", () => {
  expectSame(content({ member: { 1: thick('left') + thick('right') } }), content());
});

test('a border the right neighbor declares beside a later row still moves it', () => {
  expect(content({ right: { 1: thick('left') } }).right).toBeLessThan(content().right - 1);
});

test('a right border the left neighbor declares beside any row does not move it', () => {
  expectSame(content({ left: { 0: thick('right'), 1: thick('right') } }), content());
});

test("a merged cell clears the table's inside rule when it omits its own left rule", () => {
  expect(content({ insideV: thick('insideV') }).left).toBeGreaterThan(content().left + 1);
});

test("the head row's own left border still insets the merged cell's text", () => {
  expect(content({ head: thick('left') }).left).toBeGreaterThan(content().left + 1);
});

test('every later row of a joined side interval is checked for a neighbor border', () => {
  // The member's own thick right rule wins beside rows 1 and 2, so one interval covers both.
  // Only the neighbor in row 2 declares a facing border.
  const options: Layout = {
    rows: 4,
    member: { 1: thick('right'), 2: thick('right') },
    right: { 1: thin('left'), 2: thick('left') },
  };
  const thinOnly: Layout = { ...options, right: { 1: thin('left') } };
  // The thick neighbor border beside row 2 clears 1.5 pt; the thin one beside row 1 less.
  expect(content(options).right).toBeCloseTo(content().right - 1.5, 6);
  expect(content(thinOnly).right).toBeGreaterThan(content(options).right + 0.5);
});

test('the rule holds for a merged cell that spans two grid columns', () => {
  expectSame(
    content({ span: 2, member: { 1: thick('left') + thick('right') } }),
    content({ span: 2 })
  );
  expect(content({ span: 2, right: { 1: thick('left') } }).right).toBeLessThan(
    content({ span: 2 }).right - 1
  );
});

test('the rule holds in a right-to-left table', () => {
  expectSame(
    content({ rtl: true, member: { 1: thick('left') + thick('right') } }),
    content({ rtl: true })
  );
});
