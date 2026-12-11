// The painted extent of an `m:oMath` (ISO/IEC 29500-1 22.1.2.77, `CT_OMath`): chrome is drawn
// from it, so it must hold every part that paint draws, not only the line extent.
import { expect, test } from 'bun:test';
import {
  OFFICE_MATH_NAMESPACE_URI,
  WML_NAMESPACE_URI,
  projectOmmlEquation,
  readOoxmlPart,
  type OoxmlGenericElementNode,
} from '@docx-editor.dev/core/store';
import {
  layoutEquation,
  type EquationGeometry,
  type EquationSpanRecord,
} from '../equation-layout.ts';
import { equationChildren, equationRules } from '../equation-ink.ts';
import { equationHostPaintBox, equationPaintField } from '../equation-paint-box.ts';
import { createFixedMeasurer } from '../fixed-measurer.ts';
import { resolveRunStyle } from '../run-style.ts';
import { layoutSemanticDocument, linesOf } from '../index.ts';
import type { LayoutBox, TextMeasurer } from '../semantic-records.ts';
import { contentControlMenuAnchor } from '../../editor/content-control-widget-anchor.ts';

const fixed = createFixedMeasurer(6, 14);
/** Glyph ink that reaches past the advance on both sides, as an italic letter's does. */
const overhang = (sizePt: number) => sizePt * 0.1;
const inked: TextMeasurer = {
  ...fixed,
  textOutline: (text, style) => ({
    path: null,
    ink: {
      left: /f/u.test(text.normalize('NFKD')) ? -overhang(style.fontSizePt) : 0,
      top: -style.fontSizePt * 0.7,
      right:
        fixed.measure(text, style) +
        (/f/u.test(text.normalize('NFKD')) ? overhang(style.fontSizePt) : 0),
      bottom: style.fontSizePt * 0.2,
    },
  }),
};

const run = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
const sub = (base: string, script: string) =>
  `<m:sSub><m:e>${run(base)}</m:e><m:sub>${run(script)}</m:sub></m:sSub>`;

function layout(body: string, measurer: TextMeasurer = inked): EquationSpanRecord {
  const read = readOoxmlPart(
    `<m:oMath xmlns:w="${WML_NAMESPACE_URI}" xmlns:m="${OFFICE_MATH_NAMESPACE_URI}">${body}</m:oMath>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!read.ok) throw new Error(read.reason);
  const projection = projectOmmlEquation(read.part.root as OoxmlGenericElementNode);
  if (!projection) throw new Error('missing projection');
  const style = Object.freeze({ ...resolveRunStyle([]), fontSizePt: 12 });
  return layoutEquation(projection, measurer, style);
}

/**
 * What paint draws, relative to the root box's top-left corner: rules, and each text part as
 * its advance and glyph ink (`inked` reports ink 0.7 em up and 0.2 em down), or its font box
 * when `fontBoxes` is set.
 */
function paintedBoxes(
  node: EquationGeometry,
  fontBoxes = false,
  x = -node.box.x,
  y = -node.box.y
): LayoutBox[] {
  const left = x + node.box.x;
  const top = y + node.box.y;
  if (node.kind === 'text' || node.kind === 'fallback') {
    if (fontBoxes) return [{ x: left, y: top, width: node.box.width, height: node.box.height }];
    const baseline = top + node.baseline;
    const size = node.fontSizePt;
    return [{ x: left, y: baseline - 0.7 * size, width: node.box.width, height: 0.9 * size }];
  }
  return [
    ...equationRules(node).map((rule) => ({ ...rule, x: left + rule.x, y: top + rule.y })),
    ...equationChildren(node).flatMap((child) => paintedBoxes(child, fontBoxes, left, top)),
  ];
}

function holds(outer: LayoutBox, inner: LayoutBox): boolean {
  const e = 1e-9;
  return (
    inner.x >= outer.x - e &&
    inner.y >= outer.y - e &&
    inner.x + inner.width <= outer.x + outer.width + e &&
    inner.y + inner.height <= outer.y + outer.height + e
  );
}

const FRACTION = `${run('η=')}<m:f><m:num>${sub('Q', 'out')}</m:num><m:den>${sub('Q', 'in')}</m:den></m:f>`;

test('the paint box of a fraction holds the font box and ink of every part and its rule', () => {
  const { geometry, paintBox } = layout(FRACTION);
  if (!paintBox) throw new Error('missing paint box');
  const root = { x: 0, y: 0, width: geometry.box.width, height: geometry.box.height };
  // The line extent keeps only ink and leading, so it cuts the parts' font boxes.
  expect(paintedBoxes(geometry, true).some((part) => !holds(root, part))).toBe(true);
  for (const part of [...paintedBoxes(geometry, true), ...paintedBoxes(geometry)])
    expect(holds(paintBox, part)).toBe(true);
  expect(holds(paintBox, root)).toBe(true);
});

test('the paint box holds glyph ink that overhangs the advance', () => {
  const { geometry, paintBox } = layout(run('f'));
  if (!paintBox) throw new Error('missing paint box');
  expect(paintBox.x).toBeCloseTo(-overhang(12), 9);
  expect(paintBox.x + paintBox.width).toBeCloseTo(geometry.box.width + overhang(12), 9);
});

test('a measurer without outlines gives the box of the parts', () => {
  const { geometry, paintBox } = layout(FRACTION, fixed);
  if (!paintBox) throw new Error('missing paint box');
  for (const part of paintedBoxes(geometry, true)) expect(holds(paintBox, part)).toBe(true);
});

test('a record without a paint box falls back to its line extent', () => {
  const record = layout(FRACTION);
  const { paintBox: _, ...bare } = record;
  expect(equationHostPaintBox(bare)).toEqual({
    x: 0,
    y: 0,
    width: record.geometry.box.width,
    height: record.geometry.box.height,
  });
  const hostile = { ...record, paintBox: { x: Number.NaN, y: 0, width: 1, height: 1 } };
  expect(equationHostPaintBox(hostile).width).toBe(record.geometry.box.width);
});

test('a span band gets a drawn box at the painted extent around its baseline', () => {
  const record = layout(run('f'));
  const paint = equationHostPaintBox(record);
  const band = {
    x: 100,
    y: 50,
    width: record.geometry.box.width,
    height: record.geometry.box.height,
  };
  // The band's baseline sits at the equation's baseline below the band top.
  const { paintBox } = equationPaintField(band, record, band.y + record.geometry.baseline);
  if (!paintBox) throw new Error('missing drawn box');
  expect(paintBox.x).toBeCloseTo(band.x + paint.x, 9);
  expect(paintBox.width).toBeCloseTo(paint.width, 9);
  expect(equationPaintField(band, undefined, 0)).toEqual({});
  // A plain equation that paints inside its band adds no drawn box.
  const plain = layout(FRACTION, fixed);
  const plainBand = { x: 0, y: 0, width: plain.geometry.box.width, height: 1000 };
  expect(equationPaintField(plainBand, plain, plain.geometry.baseline + 100)).toEqual({});
});

test('an inline content control around an equation outlines its painted extent', () => {
  const read = readOoxmlPart(
    `<w:document xmlns:w="${WML_NAMESPACE_URI}" xmlns:m="${OFFICE_MATH_NAMESPACE_URI}"><w:body>` +
      '<w:p><w:r><w:t>A</w:t></w:r><w:sdt><w:sdtPr><w:tag w:val="eq"/></w:sdtPr><w:sdtContent>' +
      `<m:oMath>${run('f')}</m:oMath></w:sdtContent></w:sdt><w:r><w:t>B</w:t></w:r></w:p>` +
      '</w:body></w:document>',
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!read.ok) throw new Error(read.reason);
  const layout = layoutSemanticDocument(read.part, 1, { measurer: inked });
  const line = linesOf(layout)[0]!;
  const span = line.spans.find((candidate) => candidate.equation)!;
  const paint = equationHostPaintBox(span.equation!);
  // The painted extent on the page: the equation's baseline sits on the line's baseline.
  const top = span.box.y + line.baseline - span.equation!.geometry.baseline + paint.y;
  const painted = { x: span.box.x + paint.x, y: top, width: paint.width, height: paint.height };
  // The italic overhang reaches past the line extent on both sides.
  expect(paint.x).toBeLessThan(0);
  const control = layout.contentControls!.find((candidate) => candidate.tag === 'eq')!;
  expect(control.fragments).toHaveLength(1);
  const fragment = control.fragments[0]!;
  // The boundary is drawn around the painted extent; hit tests keep the text band.
  expect(holds(fragment.paintBox!, painted)).toBe(true);
  expect(holds(fragment.box, painted)).toBe(false);
  expect(fragment.box.x).toBeCloseTo(span.box.x, 9);

  // Without a painted boundary element, the pop-up anchors under the drawn frame and its left.
  const page = layout.pages[fragment.pageIndex]!;
  const anchor = contentControlMenuAnchor(layout, 1, control.id, {
    querySelectorAll: () => [],
  } as unknown as HTMLElement)!;
  expect(anchor.left).toBeCloseTo(page.contentBox.x + fragment.paintBox!.x, 9);
  expect(anchor.top).toBeCloseTo(
    page.contentBox.y + fragment.paintBox!.y + fragment.paintBox!.height,
    9
  );
});

test('a block content control around an equation outlines its painted extent', () => {
  // `w:sdt` around a paragraph (17.5.2.29): the frame holds the equation's painted extent,
  // and hit tests keep the paragraph's content bounds. The italic "f" at the start of the
  // line reaches left of the text column.
  const read = readOoxmlPart(
    `<w:document xmlns:w="${WML_NAMESPACE_URI}" xmlns:m="${OFFICE_MATH_NAMESPACE_URI}"><w:body>` +
      '<w:sdt><w:sdtPr><w:tag w:val="block"/></w:sdtPr><w:sdtContent>' +
      `<w:p><m:oMath>${run('f')}${FRACTION}</m:oMath></w:p></w:sdtContent></w:sdt>` +
      '</w:body></w:document>',
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!read.ok) throw new Error(read.reason);
  const layout = layoutSemanticDocument(read.part, 1, { measurer: inked });
  const line = linesOf(layout)[0]!;
  const span = line.spans.find((candidate) => candidate.equation)!;
  const paint = equationHostPaintBox(span.equation!);
  const top = span.box.y + line.baseline - span.equation!.geometry.baseline + paint.y;
  const painted = { x: span.box.x + paint.x, y: top, width: paint.width, height: paint.height };
  const control = layout.contentControls!.find((candidate) => candidate.tag === 'block')!;
  expect(control.fragments).toHaveLength(1);
  const fragment = control.fragments[0]!;
  expect(fragment.paintBox).toBeDefined();
  expect(holds(fragment.paintBox!, painted)).toBe(true);
  expect(holds(fragment.paintBox!, fragment.box)).toBe(true);
  expect(holds(fragment.box, painted)).toBe(false);
});

test('a block content control without an equation draws its content bounds', () => {
  const read = readOoxmlPart(
    `<w:document xmlns:w="${WML_NAMESPACE_URI}"><w:body>` +
      '<w:sdt><w:sdtPr><w:tag w:val="block"/></w:sdtPr><w:sdtContent>' +
      '<w:p><w:r><w:t>Text</w:t></w:r></w:p></w:sdtContent></w:sdt></w:body></w:document>',
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!read.ok) throw new Error(read.reason);
  const layout = layoutSemanticDocument(read.part, 1, { measurer: inked });
  const control = layout.contentControls!.find((candidate) => candidate.tag === 'block')!;
  expect(control.fragments[0]!.paintBox).toBeUndefined();
});

/** A table of one cell with no cell margins, holding `content`, inside a block control. */
function tableControlLayout(content: string, rowProperties = '') {
  const zero = '<w:top w:w="0" w:type="dxa"/><w:left w:w="0" w:type="dxa"/>';
  const read = readOoxmlPart(
    `<w:document xmlns:w="${WML_NAMESPACE_URI}" xmlns:m="${OFFICE_MATH_NAMESPACE_URI}"><w:body>` +
      '<w:sdt><w:sdtPr><w:tag w:val="table"/></w:sdtPr><w:sdtContent>' +
      `<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/><w:tblCellMar>${zero}</w:tblCellMar></w:tblPr>` +
      '<w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>' +
      `<w:tr>${rowProperties}<w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>${content}</w:tc></w:tr></w:tbl>` +
      '</w:sdtContent></w:sdt><w:p/></w:body></w:document>',
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!read.ok) throw new Error(read.reason);
  const layout = layoutSemanticDocument(read.part, 1, { measurer: inked });
  const control = layout.contentControls!.find((candidate) => candidate.tag === 'table')!;
  return { layout, control };
}

test('a block content control around a table outlines the painted extent of a cell equation', () => {
  // `w:sdt` around a table (`CT_SdtBlock`, 17.5.2.29): an equation in a cell (`w:tc`, `CT_Tc`, 17.4.65) paints past
  // the table's box, here the italic "f" left of the cell edge and the fraction above the row.
  const { layout, control } = tableControlLayout(
    `<w:p><m:oMath>${run('f')}${FRACTION}</m:oMath></w:p>`
  );
  const line = linesOf(layout)[0]!;
  const span = line.spans.find((candidate) => candidate.equation)!;
  const paint = equationHostPaintBox(span.equation!);
  const top = span.box.y + line.baseline - span.equation!.geometry.baseline + paint.y;
  const painted = { x: span.box.x + paint.x, y: top, width: paint.width, height: paint.height };
  expect(control.fragments).toHaveLength(1);
  const fragment = control.fragments[0]!;
  expect(holds(fragment.box, painted)).toBe(false);
  expect(fragment.paintBox).toBeDefined();
  expect(holds(fragment.paintBox!, painted)).toBe(true);
  expect(holds(fragment.paintBox!, fragment.box)).toBe(true);
});

test('a block content control around a table without an equation draws the table box', () => {
  const { control } = tableControlLayout('<w:p><w:r><w:t>Text</w:t></w:r></w:p>');
  expect(control.fragments[0]!.paintBox).toBeUndefined();
});

test('a block content control around a table keeps the table box for a clipped cell equation', () => {
  // An exact row height (`w:trHeight`, `CT_Height`, `w:hRule="exact"`, 17.4.80) clips the cell's content,
  // so the equation shows nothing past the row and the frame stays on the table.
  const { layout, control } = tableControlLayout(
    `<w:p><m:oMath>${run('f')}${FRACTION}</m:oMath></w:p>`,
    '<w:trPr><w:trHeight w:val="240" w:hRule="exact"/></w:trPr>'
  );
  const table = layout.pages[0]!.fragments.find((candidate) => candidate.kind === 'table');
  if (table?.kind !== 'table') throw new Error('missing table');
  const cellParagraph = table.rows[0]!.cells[0]!.blocks[0]!;
  // The cell's paragraph clips, and its equation paints past the clip.
  expect(cellParagraph.kind === 'paragraph' && cellParagraph.clipToBox).toBe(true);
  expect(control.fragments[0]!.paintBox).toBeUndefined();
});

test('an inline content control around a clipped cell equation keeps its text band', () => {
  // `w:sdt` inside a paragraph (`CT_SdtRun`, 17.5.2.31) in a cell of an exact-height row.
  const { layout } = tableControlLayout(
    '<w:p><w:sdt><w:sdtPr><w:tag w:val="inline"/></w:sdtPr><w:sdtContent>' +
      `<m:oMath>${run('f')}${FRACTION}</m:oMath></w:sdtContent></w:sdt></w:p>`,
    '<w:trPr><w:trHeight w:val="240" w:hRule="exact"/></w:trPr>'
  );
  const control = layout.contentControls!.find((candidate) => candidate.tag === 'inline')!;
  expect(control.fragments.length).toBeGreaterThan(0);
  for (const fragment of control.fragments) expect(fragment.paintBox).toBeUndefined();
});
