import { expect, test } from 'bun:test';
import { readTableStructure } from '../semantic-table.ts';
import { readOoxmlPart, serializeOoxmlPart } from '../../store/package/ooxml-tree.ts';
import {
  createFixedMeasurer,
  createLayoutSession,
  layoutSemanticDocument,
} from '../semantic-layout.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
function document(cellBorders = '', spacing = 0) {
  const borders = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
    .map((side) => `<w:${side} w:val="single" w:sz="4"/>`)
    .join('');
  const margins = ['top', 'left', 'bottom', 'right']
    .map((side) => `<w:${side} w:w="0" w:type="dxa"/>`)
    .join('');
  const cell = `<w:tc><w:tcPr>${cellBorders}</w:tcPr><w:p><w:pPr><w:spacing w:after="0" w:line="240"/></w:pPr><w:r><w:rPr><w:sz w:val="22"/></w:rPr><w:t>Text</w:t></w:r></w:p></w:tc>`;
  const result = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body><w:tbl><w:tblPr>
    <w:tblBorders>${borders}</w:tblBorders><w:tblCellMar>${margins}</w:tblCellMar>
    <w:tblCellSpacing w:w="${spacing}" w:type="dxa"/>
    </w:tblPr><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>
    <w:tr>${cell}</w:tr><w:tr>${cell}</w:tr></w:tbl></w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

test.each([0, 40])(
  'table-level borders reserve cell space before layout (spacing=%s)',
  (spacing) => {
    const part = document('', spacing);
    const xml = serializeOoxmlPart(part);
    const options = { measurer: createFixedMeasurer(5, 12), session: createLayoutSession() };
    const layout = layoutSemanticDocument(part, 0, options);
    const table = layout.pages[0]!.fragments.find((fragment) => fragment.kind === 'table')!;
    const [first, second] = table.rows;
    // Collapsed: each row carries its own top rule and the last row also the outer bottom,
    // so the two rows split 25.5 as 12.5 + 13 rather than 12.75 twice. Spaced, each row also
    // holds the twice-the-spacing gap above its cells, and the first row the frame below the
    // outer top rule: twice that rule less the cell's own (`table-spacing-frame.ts`).
    const gap = (2 * spacing) / 20;
    expect(first!.box.height).toBeCloseTo(spacing === 0 ? 12.5 : 13 + gap + 0.5, 6);
    expect(second!.box.height).toBeCloseTo(13 + gap, 6);
    // Collapsed, the legacy content-aligned table starts content at the side rule's inner half;
    // a spaced cell clears its whole rule.
    expect(first!.cells[0]!.blocks[0]!.box.x - first!.cells[0]!.box.x).toBeCloseTo(
      spacing === 0 ? 0.25 : 0.5,
      6
    );
    expect(first!.cells[0]!.blocks[0]!.box.y - first!.cells[0]!.box.y).toBeCloseTo(0.5, 6);
    expect(layoutSemanticDocument(part, 0, options).pages).toEqual(layout.pages);
    expect(serializeOoxmlPart(part)).toBe(xml);
  }
);

test('explicit cell suppression reserves no inherited border space', () => {
  const none = ['top', 'left', 'bottom', 'right']
    .map((side) => `<w:${side} w:val="none"/>`)
    .join('');
  const part = document(`<w:tcBorders>${none}</w:tcBorders>`);
  const layout = layoutSemanticDocument(part, 0, { measurer: createFixedMeasurer(5, 12) });
  const table = layout.pages[0]!.fragments.find((fragment) => fragment.kind === 'table')!;
  for (const row of table.rows) {
    expect(row.box.height).toBeCloseTo(12, 6);
    expect(row.cells[0]!.borders?.strokes ?? []).toHaveLength(0);
  }
});

test.each([false, true])('merged side retains the opposing inherited border (RTL=%s)', (rtl) => {
  const sharedSide = rtl ? 'left' : 'right';
  for (const suppressedRows of [1, 2]) {
    const cell = (row: number, merged: boolean) =>
      `<w:tc><w:tcPr>${
        merged
          ? `<w:vMerge${row === 0 ? ' w:val="restart"' : ''}/>`
          : row < suppressedRows
            ? '<w:tcBorders><w:left w:val="none"/></w:tcBorders>'
            : ''
      }</w:tcPr><w:p/></w:tc>`;
    const read = readOoxmlPart(
      `<w:document xmlns:w="${W}"><w:body><w:tbl><w:tblPr>
      ${rtl ? '<w:bidiVisual/>' : ''}
      <w:tblBorders><w:insideV w:val="single" w:sz="16"/></w:tblBorders>
      </w:tblPr><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>
      ${[0, 1].map((row) => `<w:tr>${cell(row, true)}${cell(row, false)}</w:tr>`).join('')}
      </w:tbl></w:body></w:document>`,
      { name: '/word/document.xml', contentType: 'app/xml' }
    );
    if (!read.ok) throw new Error(read.reason);
    const body = read.part.root.children.find(
      (node) => node.kind !== 'textValue' && node.localName === 'body'
    );
    const table = body?.children.find((node) => node.kind === 'table');
    const structure = readTableStructure(table!, 240, 0)!;
    const head = structure.rows[0]!.cells[0]!;
    expect(head.borders[sharedSide].state).toBe('omitted');
    expect((head.contentBorders ?? head.borders)[sharedSide].state).toBe('edge');
    const laid = layoutSemanticDocument(read.part, 0, { measurer: createFixedMeasurer(5, 12) });
    const fragment = laid.pages[0]!.fragments.find((item) => item.kind === 'table')!;
    const painted = fragment.rows.flatMap((row) =>
      row.cells.flatMap((cell) => cell.borders?.edgeSegments ?? [])
    );
    expect(painted.length > 0).toBe(true);
  }
});

test.each(['nil', 'none'])('a cell %s border preserves its neighbor inherited edge', (value) => {
  for (const horizontal of [false, true]) {
    for (const both of [false, true]) {
      const side = horizontal ? 'bottom' : 'right';
      const opposite = horizontal ? 'top' : 'left';
      const cell = (edge: string) => `<w:tc><w:tcPr>${edge}</w:tcPr><w:p/></w:tc>`;
      const suppressed = (edge: string) =>
        `<w:tcBorders><w:${edge} w:val="${value}"/></w:tcBorders>`;
      const first = cell(both ? suppressed(side) : '');
      const second = cell(suppressed(opposite));
      const rows = horizontal
        ? `<w:tr>${first}</w:tr><w:tr>${second}</w:tr>`
        : `<w:tr>${first}${second}</w:tr>`;
      const read = readOoxmlPart(
        `<w:document xmlns:w="${W}"><w:body><w:tbl><w:tblPr><w:tblBorders>
        <w:insideH w:val="single" w:sz="4"/><w:insideV w:val="single" w:sz="4"/>
        </w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="1800"/>${horizontal ? '' : '<w:gridCol w:w="1800"/>'}</w:tblGrid>
        ${rows}</w:tbl></w:body></w:document>`,
        { name: '/word/document.xml', contentType: 'app/xml' }
      );
      if (!read.ok) throw new Error(read.reason);
      const layout = layoutSemanticDocument(read.part, 0, { measurer: createFixedMeasurer(5, 12) });
      const table = layout.pages[0]!.fragments.find((fragment) => fragment.kind === 'table')!;
      expect(table.rows[0]!.cells[0]!.borders?.[side] !== undefined).toBe(!both);
      expect(serializeOoxmlPart(read.part)).toContain(`w:val="${value}"`);
    }
  }
});

test('zero-size cell edges can clear overrides without removing the table grid', () => {
  const box = (sides: string[], attributes: string) =>
    '<w:tcBorders>' + sides.map((side) => `<w:${side} ${attributes}/>`).join('') + '</w:tcBorders>';
  const grid = (borders: string) => {
    const part = document(borders);
    const xml = serializeOoxmlPart(part);
    const layout = layoutSemanticDocument(part, 0, {
      measurer: createFixedMeasurer(5, 12),
      compatibilityMode: 15,
    });
    const table = layout.pages[0]!.fragments.find((fragment) => fragment.kind === 'table')!;
    expect(serializeOoxmlPart(part)).toBe(xml);
    return table.rows.map((row) => row.cells[0]!.borders?.strokes ?? []);
  };
  const neutral = 'w:val="none" w:sz="0" w:color="auto"';
  const sides = ['top', 'left', 'bottom', 'right'];
  const inherited = grid('');
  expect(inherited[0]!.length).toBeGreaterThan(0);
  expect(grid(box(sides, neutral))).toEqual(inherited);
  expect(grid(box(['top', 'start', 'bottom', 'end'], neutral))).toEqual(inherited);
  expect(grid(box(sides.slice(0, 3), neutral))).not.toEqual(inherited);
  for (const other of [
    neutral.replace('none', 'nil'),
    neutral.replace('auto', 'FFFFFF'),
    neutral.replace('"0"', '"4"'),
    neutral + ' w:themeColor="accent1"',
  ]) {
    expect(grid(box(sides, other)).flat()).toHaveLength(0);
  }
});

test.each([
  { layout: 'aligned', inherit: true, gap: 1.5 },
  { layout: 'split', inherit: false, gap: 1.5 },
  { layout: 'join', inherit: false, gap: 1.5 },
  { layout: 'gap', inherit: false, gap: 0.5 },
  { layout: 'aligned', inherit: false, gap: 0.5 },
])(
  'a merged cell shares clearance without a visible seam (%o)',
  ({ layout: shape, inherit, gap }) => {
    const cell = (properties: string) =>
      `<w:tc><w:tcPr>${properties}</w:tcPr><w:p><w:r><w:t>Text</w:t></w:r></w:p></w:tc>`;
    const start = cell(
      '<w:vMerge w:val="restart"/><w:tcBorders><w:bottom w:val="single" w:sz="12"/></w:tcBorders>'
    );
    const end = cell('<w:vMerge/>');
    const top = inherit ? '' : '<w:tcBorders><w:top w:val="single" w:sz="4"/></w:tcBorders>';
    const grid = '<w:gridCol w:w="1700"/>';
    const wide = '<w:gridSpan w:val="2"/>';
    const before =
      shape === 'split' ? cell(wide) : shape === 'join' ? cell('') + cell('') : cell('');
    const after =
      shape === 'join' ? cell(wide + top) : shape === 'aligned' ? cell(top) : cell(top) + cell(top);
    const read = readOoxmlPart(
      `<w:document xmlns:w="${W}"><w:body><w:tbl><w:tblPr>
    <w:tblBorders><w:insideH w:val="single" w:sz="4"/></w:tblBorders>
    </w:tblPr><w:tblGrid>${grid}${grid}${shape === 'aligned' ? '' : grid}</w:tblGrid>
    <w:tr>${start}${before}</w:tr>
    <w:tr>${end}${after}</w:tr>
    </w:tbl></w:body></w:document>`,
      { name: '/word/document.xml', contentType: 'app/xml' }
    );
    if (!read.ok) throw new Error(read.reason);
    const layout = layoutSemanticDocument(read.part, 0, { measurer: createFixedMeasurer(5, 12) });
    const table = layout.pages[0]!.fragments.find((item) => item.kind === 'table')!;
    const [first, second] = table.rows;
    const merged = first!.cells[0]!;
    expect(merged.rowSpan).toBe(2);
    expect(merged.borders?.strokes?.filter((s) => s.side === 'bottom') ?? []).toHaveLength(0);
    for (const neighbor of second!.cells.slice(1))
      expect(neighbor.blocks[0]!.box.y - second!.box.y).toBeCloseTo(gap, 6);
    expect(second!.box.height).toBeCloseTo(first!.box.height + gap, 6);
  }
);
