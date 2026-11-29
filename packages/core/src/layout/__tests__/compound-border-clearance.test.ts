import { expect, test } from 'bun:test';
import { contentInsets } from '../table-cell-geometry.ts';
import { readOoxmlPart, serializeOoxmlPart } from '../../store/package/ooxml-tree.ts';
import {
  createFixedMeasurer,
  createLayoutSession,
  layoutSemanticDocument,
} from '../semantic-layout.ts';

test.each(['double', 'triple'] as const)(
  '%s borders do not overlap text in cells with zero padding',
  (style) => {
    const rule = ['top', 'bottom', 'left', 'right']
      .map((side) => `<w:${side} w:val="${style}" w:sz="24"/>`)
      .join('');
    const xml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
      <w:tbl><w:tblPr><w:tblCellMar>
      ${['top', 'bottom', 'left', 'right'].map((side) => `<w:${side} w:w="0" w:type="dxa"/>`).join('')}
      </w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>
      <w:tr><w:tc><w:tcPr><w:tcBorders>${rule}</w:tcBorders></w:tcPr>
      <w:p><w:r><w:t>Content</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>`;
    const read = readOoxmlPart(xml, { name: '/word/document.xml', contentType: 'app/xml' });
    if (!read.ok) throw new Error(read.reason);
    const before = serializeOoxmlPart(read.part);
    const options = { measurer: createFixedMeasurer(5, 12) };
    const session = createLayoutSession();
    const result = layoutSemanticDocument(read.part, 0, { ...options, session });
    const table = result.pages[0]!.fragments.find((fragment) => fragment.kind === 'table')!;
    const cell = table.rows[0]!.cells[0]!;
    const text = cell.blocks[0]!.box;
    expect(cell.borders?.strokes?.length).toBe(style === 'double' ? 8 : 12);
    // Strokes are in cell-local points and the text box in page points.
    for (const local of cell.borders!.strokes!) {
      const stroke = { ...local, x: cell.box.x + local.x, y: cell.box.y + local.y };
      const overlaps =
        stroke.x < text.x + text.width - 1e-8 &&
        stroke.x + stroke.width > text.x + 1e-8 &&
        stroke.y < text.y + text.height - 1e-8 &&
        stroke.y + stroke.height > text.y + 1e-8;
      expect(overlaps).toBe(false);
    }
    const warm = layoutSemanticDocument(read.part, 0, { ...options, session });
    expect(warm.pages).toEqual(result.pages);
    expect(serializeOoxmlPart(read.part)).toBe(before);
  }
);

// A `double` rule (ST_Border, ECMA-376 §17.18.2) paints a band three times its `w:sz`
// (CT_Border, §17.3.4) wide and a `triple` rule one five times as wide. The cell content
// clears that band as it clears a single rule of the same width.
test.each([
  ['double', 3],
  ['triple', 5],
] as const)('a %s rule reserves what a single rule as wide as its band does', (line, bands) => {
  const single = { state: 'edge' as const, style: 'single' as const, color: null };
  const compound = { ...single, widthPt: 0.5 * bands, line, sizePt: 0.5 };
  const twin = { ...single, widthPt: 0.5 * bands };
  const margins = { top: 4, right: 6, bottom: 4, left: 6 };
  const box = (edge: typeof twin) => ({ top: edge, right: edge, bottom: edge, left: edge });
  const insets = contentInsets(margins, box(compound));
  expect(insets).toEqual(contentInsets(margins, box(twin)));
  // The padding starts at the middle of the band: half of 1.5pt, or of 2.5pt.
  expect(insets.left).toBe(6 + (0.5 * bands) / 2);
  expect(insets.right).toBe(6 + (0.5 * bands) / 2);
});
