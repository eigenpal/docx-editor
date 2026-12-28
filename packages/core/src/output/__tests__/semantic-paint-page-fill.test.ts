// The page colour paint puts on the pages (`w:background`, CT_Background, ECMA-376 Part 1
// §17.2.1), and automatic text on it (§17.3.2.6 color, CT_Color).
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import type { InlineDrawingLayoutContext } from '../../layout/drawing-layout.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../../layout/semantic-layout.ts';
import {
  DEFAULT_DRAWING_PROJECTION_LIMITS,
  indexInlineDrawingProjectionsInPart,
  projectDrawing,
} from '../../store/package/drawing-projection.ts';
import { paintSemanticLayout } from '../semantic-paint.ts';
import { darkThemePageFill, pageTextCss, paintedPageFill } from '../semantic-paint-page-fill.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const EMU = 12_700;

function box(text: string, fill: string): string {
  const size = `cx="${200 * EMU}" cy="${40 * EMU}"`;
  return (
    '<w:drawing xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
    'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
    'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">' +
    '<wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="1" ' +
    'behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/>' +
    '<wp:positionH relativeFrom="column"><wp:posOffset>0</wp:posOffset></wp:positionH>' +
    '<wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV>' +
    `<wp:extent ${size}/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapNone/>` +
    `<wp:docPr id="5" name="${text}"/><a:graphic>` +
    '<a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">' +
    `<wps:wsp><wps:cNvSpPr txBox="1"/><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext ${size}/>` +
    `</a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${fill}<a:ln><a:noFill/></a:ln>` +
    `</wps:spPr><wps:txbx><w:txbxContent><w:p><w:r><w:t>${text}</w:t></w:r></w:p>` +
    '</w:txbxContent></wps:txbx><wps:bodyPr/></wps:wsp></a:graphicData></a:graphic>' +
    '</wp:anchor></w:drawing>'
  );
}
const cell = (fill: string, text: string) =>
  '<w:tbl><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid><w:tr><w:tc><w:tcPr>' +
  `<w:tcW w:w="3000" w:type="dxa"/>${fill && `<w:shd w:val="clear" w:color="auto" w:fill="${fill}"/>`}` +
  `</w:tcPr><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`;
const BODY =
  '<w:p><w:r><w:t>plain</w:t></w:r></w:p>' +
  '<w:p><w:pPr><w:shd w:val="clear" w:color="auto" w:fill="FFFF99"/></w:pPr><w:r><w:t>shaded</w:t></w:r></w:p>' +
  '<w:p><w:r><w:rPr><w:color w:val="C00000"/></w:rPr><w:t>red</w:t></w:r></w:p>' +
  `${cell('FFFF99', 'lightcell')}<w:p/>${cell('000080', 'darkcell')}<w:p/>${cell('', 'opencell')}` +
  `<w:p><w:r>${box('openbox', '<a:noFill/>')}</w:r></w:p>` +
  `<w:p><w:r>${box('whitebox', '<a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill>')}</w:r></w:p>`;

function layoutOf(body: string) {
  const parsed = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'app/xml',
  });
  if (!parsed.ok) throw new Error(parsed.reason);
  const part = parsed.part;
  const atoms = indexInlineDrawingProjectionsInPart(part);
  const limits = DEFAULT_DRAWING_PROJECTION_LIMITS;
  const inlineDrawingLayout: InlineDrawingLayoutContext = {
    ownerPartName: part.name,
    projectionForAtom: (atomId) => atoms.get(atomId) ?? null,
    project: (node) =>
      atoms.get(node.id) ?? projectDrawing(node, { ownerPartName: part.name, limits }),
    resourceOf: () => ({
      kind: 'unrenderable',
      partName: null,
      mime: 'unknown',
      reason: 'unsupported-format',
    }),
  };
  return layoutSemanticDocument(part, 1, {
    measurer: createFixedMeasurer(6, 14),
    producer: 'test',
    inlineDrawingLayout,
  });
}

/** The colour `text` paints in: the nearest inline colour, or the page token's. */
function colorOf(container: HTMLElement, text: string): string {
  const span = [...container.querySelectorAll<HTMLElement>('span')].find(
    (item) => item.children.length === 0 && item.textContent === text
  );
  expect(span).toBeDefined();
  for (let at: HTMLElement | null = span!; at; at = at.parentElement) {
    if (at.style.color) return at.style.color.toUpperCase();
  }
  return 'PAGE';
}

test('white and malformed colours leave the paper of the theme', () => {
  expect(paintedPageFill('1f3864')).toBe('1F3864');
  for (const hex of ['FFFFFF', 'ffffff', '', 'auto', '#1F3864', '1F3864;', null, undefined]) {
    expect(paintedPageFill(hex)).toBeNull();
  }
});

test('the dark theme inverts the colour as it inverts the ink', () => {
  expect(darkThemePageFill('FFFFFF')).toBe('333333');
  expect(darkThemePageFill('000000')).toBe('FFFFFF');
  for (const hex of ['1F3864', 'FFC000', '00FF00']) {
    expect(darkThemePageFill(hex)).toMatch(/^[0-9A-F]{6}$/);
  }
});

test('automatic text on a dark page follows the nearest background', () => {
  const container = document.createElement('div');
  paintSemanticLayout(container, layoutOf(BODY), { scale: 1, pageColor: '1F3864' });
  expect(container.dataset.docxPageFill).toBe('dark');
  expect(colorOf(container, 'plain')).toBe('PAGE');
  expect(colorOf(container, 'opencell')).toBe('PAGE');
  expect(colorOf(container, 'shaded')).toBe('#000000');
  expect(colorOf(container, 'lightcell')).toBe('#000000');
  expect(colorOf(container, 'whitebox')).toBe('#000000');
  // Print puts the page text back to black, so a dark cell states its own white.
  expect(colorOf(container, 'darkcell')).toBe('#FFFFFF');
  // A text box takes its colour from its own fill, never from the page behind it.
  expect(colorOf(container, 'openbox')).toBe('#000000');
  expect(colorOf(container, 'red')).toBe('#C00000');
});

test('a light page keeps black text', () => {
  const container = document.createElement('div');
  paintSemanticLayout(container, layoutOf(BODY), { scale: 1, pageColor: 'FFF2CC' });
  expect(container.dataset.docxPageFill).toBe('light');
  expect(colorOf(container, 'plain')).toBe('PAGE');
  expect(pageTextCss({})).toBe('#000000');
});

test('a new page colour repaints the pages', () => {
  const container = document.createElement('div');
  const layout = layoutOf(BODY);
  paintSemanticLayout(container, layout, { scale: 1, pageColor: '1F3864' });
  paintSemanticLayout(container, layout, { scale: 1, pageColor: 'FFF2CC' });
  expect(container.style.getPropertyValue('--docx-page-fill')).toBe('#FFF2CC');
  expect(container.dataset.docxPageFill).toBe('light');
  paintSemanticLayout(container, layout, { scale: 1 });
  expect(container.dataset.docxPageFill).toBeUndefined();
  expect(container.style.getPropertyValue('--docx-page-fill')).toBe('');
  expect(container.style.getPropertyValue('--docx-page-fill-dark')).toBe('');
});
