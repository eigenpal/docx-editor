// A selected DrawingML shape, line or group resizes as a text box does: the overlay offers its
// handles and Image properties takes a size. The resize writes `wp:extent` (ECMA-376 Part 1,
// 20.4.2.7) and the shape's own `a:xfrm/a:ext` (20.1.7.6, 20.1.7.5), and its VML fallback copy
// (Part 3, 7.7) when it has one. Text flows round the new size, and undo brings the old size
// back. A turned shape keeps refusing: its frame follows its turned box.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import { selectedDrawingOverlayTargetOf } from '../drawing-overlay-target.ts';
import { computeImageResizeResult } from '../surface-overlay-coordinates.ts';
import type { DocxEditorInstance } from '../docx-editor.ts';
import { strFromU8, unzipSync } from 'fflate';
import { headerFooterAnchoredDrawingOrigin } from '../../layout/header-footer-drawing-origin.ts';
import {
  EMU,
  GROUP_URI,
  MC,
  SHAPE_URI,
  SOLID,
  anchor,
  drawingNamed,
  mount,
  p,
  pressAt,
  pressOn,
  saved,
  text,
  wsp,
} from './shape-selection-fixture.ts';

const V = 'urn:schemas-microsoft-com:vml';
const LONG = 'Words flow beside the shape on each line of this paragraph. '.repeat(12);

/** A square-wrapped anchor: `anchor` writes `wrapNone`, which no text flows round. */
const square = (markup: string) =>
  markup.replace('<wp:wrapNone/>', '<wp:wrapSquare wrapText="bothSides"/>');

const RECT = square(
  anchor({
    id: 11,
    name: 'Box',
    x: 0,
    y: 0,
    cx: 100 * EMU,
    cy: 60 * EMU,
    graphic: wsp(100 * EMU, 60 * EMU, 'rect', SOLID('4472C4')),
    uri: SHAPE_URI,
  })
);

/** The same rectangle in `mc:AlternateContent`, with a VML copy in `mc:Fallback`. */
const RECT_WITH_FALLBACK = RECT.replace('<w:r><w:drawing>', '<w:drawing>')
  .replace('</w:drawing></w:r>', '</w:drawing>')
  .replace(
    /^(.*)$/s,
    `<w:r><mc:AlternateContent xmlns:mc="${MC}" xmlns:v="${V}"><mc:Choice Requires="wps">$1` +
      '</mc:Choice><mc:Fallback><w:pict><v:rect style="position:absolute;width:100pt;' +
      'height:60pt;z-index:1" fillcolor="#4472c4"/></w:pict></mc:Fallback>' +
      '</mc:AlternateContent></w:r>'
  );

const LINE = anchor({
  id: 12,
  name: 'Rule',
  x: 0,
  y: 300 * EMU,
  cx: 200 * EMU,
  cy: 0,
  graphic: wsp(200 * EMU, 0, 'line', ''),
  uri: SHAPE_URI,
});

const GROUP = anchor({
  id: 13,
  name: 'Pair',
  x: 0,
  y: 360 * EMU,
  cx: 200 * EMU,
  cy: 40 * EMU,
  graphic:
    '<wpg:wgp><wpg:cNvGrpSpPr/><wpg:grpSpPr><a:xfrm><a:off x="0" y="0"/>' +
    `<a:ext cx="${200 * EMU}" cy="${40 * EMU}"/><a:chOff x="0" y="0"/>` +
    `<a:chExt cx="${200 * EMU}" cy="${40 * EMU}"/></a:xfrm></wpg:grpSpPr>` +
    wsp(100 * EMU, 40 * EMU, 'ellipse', SOLID('ED7D31')) +
    wsp(100 * EMU, 40 * EMU, 'rect', SOLID('70AD47')).replace(
      '<a:off x="0" y="0"/>',
      `<a:off x="${100 * EMU}" y="0"/>`
    ) +
    '</wpg:wgp>',
  uri: GROUP_URI,
});

const TURNED = anchor({
  id: 14,
  name: 'Turned',
  x: 0,
  y: 440 * EMU,
  cx: 80 * EMU,
  cy: 40 * EMU,
  graphic: wsp(80 * EMU, 40 * EMU, 'rect', SOLID('FF0000')).replace(
    '<a:xfrm>',
    '<a:xfrm rot="1800000">'
  ),
  uri: SHAPE_URI,
});

async function withEditor(
  body: string,
  run: (editor: DocxEditorInstance, container: HTMLElement) => Promise<void> | void
) {
  const { editor, container } = await mount(body);
  try {
    await run(editor, container);
  } finally {
    editor.destroy();
    container.remove();
  }
}

/** Where the first line of the paragraph after the shape starts, in page-content points. */
function firstLineStart(editor: DocxEditorInstance): number {
  const fragment = editor.surface!.layout().pages[0]!.fragments[0]! as {
    readonly lines: readonly { readonly spans: readonly { readonly box: { x: number } }[] }[];
  };
  return fragment.lines[0]!.spans[0]!.box.x;
}

test('a selected shape offers resize handles, takes a size, and text flows round it', async () => {
  await withEditor(p(RECT + text(LONG)), async (editor, container) => {
    const before = firstLineStart(editor);
    expect(before).toBeGreaterThanOrEqual(100);
    pressOn(container, editor, drawingNamed(editor, 11));
    expect(editor.getSelectedImage!()).toMatchObject({ canResize: true, canChangeWrap: true });
    expect(selectedDrawingOverlayTargetOf(editor.surface)).toMatchObject({ canResize: true });
    expect(editor.can({ type: 'setImageProperties', widthEmu: 200 * EMU })).toEqual({ ok: true });
    expect(
      editor.exec({ type: 'setImageProperties', widthEmu: 200 * EMU, heightEmu: 90 * EMU })
    ).toMatchObject({ ok: true, changed: true });
    const record = drawingNamed(editor, 11);
    expect(record.width).toBeCloseTo(200, 1);
    expect(record.height).toBeCloseTo(90, 1);
    expect(firstLineStart(editor)).toBeGreaterThanOrEqual(200);
    const xml = await saved(editor);
    expect(xml).toContain(`<wp:extent cx="${200 * EMU}" cy="${90 * EMU}"/>`);
    expect(xml).toContain(`<a:ext cx="${200 * EMU}" cy="${90 * EMU}"/>`);
    // Undo brings the old size back, in the page and in the saved geometry.
    expect(editor.exec({ type: 'undo' })).toMatchObject({ ok: true, changed: true });
    expect(drawingNamed(editor, 11).width).toBeCloseTo(100, 1);
    expect(firstLineStart(editor)).toBeCloseTo(before, 1);
    expect(await saved(editor)).toContain(`<a:ext cx="${100 * EMU}" cy="${60 * EMU}"/>`);
  });
});

test('a shape resize writes its VML fallback copy in the same edit', async () => {
  await withEditor(p(RECT_WITH_FALLBACK + text(LONG)), async (editor, container) => {
    pressOn(container, editor, drawingNamed(editor, 11));
    expect(
      editor.exec({ type: 'setImageProperties', widthEmu: 150 * EMU, heightEmu: 75 * EMU })
    ).toMatchObject({ ok: true, changed: true });
    const xml = await saved(editor);
    expect(xml).toContain(`<a:ext cx="${150 * EMU}" cy="${75 * EMU}"/>`);
    expect(xml).toContain('style="position:absolute;width:150pt;height:75pt;z-index:1"');
    expect(drawingNamed(editor, 11).width).toBeCloseTo(150, 1);
  });
});

test('a group resizes whole: its members scale with its extent', async () => {
  await withEditor(p(GROUP + text('Anchor')), async (editor, container) => {
    pressOn(container, editor, drawingNamed(editor, 13));
    expect(editor.getSelectedImage!()).toMatchObject({ canResize: true });
    expect(editor.exec({ type: 'setImageProperties', widthEmu: 400 * EMU })).toMatchObject({
      ok: true,
      changed: true,
    });
    expect(drawingNamed(editor, 13).width).toBeCloseTo(400, 1);
    const xml = await saved(editor);
    expect(xml).toContain(`<a:ext cx="${400 * EMU}" cy="${40 * EMU}"/><a:chOff x="0" y="0"/>`);
    expect(xml).toContain(`<a:chExt cx="${200 * EMU}" cy="${40 * EMU}"/>`);
  });
});

test('a straight line lengthens and keeps its flat axis', async () => {
  await withEditor(p(LINE + text('Anchor')), async (editor, container) => {
    pressOn(container, editor, drawingNamed(editor, 12));
    const image = editor.getSelectedImage!()!;
    expect(image).toMatchObject({ canResize: true, heightEmu: 0 });
    const target = selectedDrawingOverlayTargetOf(editor.surface)!;
    // The overlay's own math keeps the flat axis at 0 and the line in place, whichever handle
    // moves: a top handle neither grows nor moves the line across its flat axis.
    for (const handle of ['se', 'n', 'ne', 'nw', 'w'] as const) {
      const result = computeImageResizeResult({
        handle,
        startWidthEmu: target.widthEmu,
        startHeightEmu: target.heightEmu,
        startBounds: { x: target.x, y: target.y, width: target.width, height: target.height },
        startPosition: target.position,
        anchorFrameOrigin: target.anchorFrameOrigin,
        deltaXPt: handle.includes('w') ? -50 : 50,
        deltaYPt: handle.includes('n') ? -20 : 20,
        transform: target.transform,
        preserveAspect: true,
        kind: 'anchored',
      });
      expect(result.heightEmu).toBe(0);
      expect(result.previewBounds.y).toBe(target.y);
      expect(result.previewBounds.height).toBe(target.height);
      if (result.position?.mode === 'frame' && result.position.verticalEmu !== undefined)
        expect(result.position.verticalEmu).toBe(300 * EMU);
      expect(result.widthEmu).toBe(handle === 'n' ? 200 * EMU : 250 * EMU);
    }
    expect(
      editor.exec({ type: 'setImageProperties', widthEmu: 250 * EMU, heightEmu: 0 })
    ).toMatchObject({ ok: true, changed: true });
    expect(await saved(editor)).toContain(`<a:ext cx="${250 * EMU}" cy="0"/>`);
    // Only a flat axis takes 0, and a flat axis takes nothing else.
    expect(editor.can({ type: 'setImageProperties', widthEmu: 0 })).toMatchObject({ ok: false });
    expect(editor.can({ type: 'setImageProperties', heightEmu: 20 * EMU })).toEqual({
      ok: false,
      code: 'invalidArgs',
      reason: 'heightEmu stays 0 on a straight line',
    });
  });
});

test('a vertical line keeps its flat width', async () => {
  const vertical = anchor({
    id: 15,
    name: 'Upright',
    x: 100 * EMU,
    y: 300 * EMU,
    cx: 0,
    cy: 120 * EMU,
    graphic: wsp(0, 120 * EMU, 'line', ''),
    uri: SHAPE_URI,
  });
  await withEditor(p(vertical + text('Anchor')), async (editor, container) => {
    pressOn(container, editor, drawingNamed(editor, 15));
    expect(editor.getSelectedImage!()).toMatchObject({ canResize: true, widthEmu: 0 });
    expect(editor.exec({ type: 'setImageProperties', heightEmu: 200 * EMU })).toMatchObject({
      ok: true,
      changed: true,
    });
    expect(await saved(editor)).toContain(`<a:ext cx="0" cy="${200 * EMU}"/>`);
    expect(editor.can({ type: 'setImageProperties', widthEmu: 10 * EMU })).toMatchObject({
      ok: false,
      code: 'invalidArgs',
    });
  });
});

test('a turned shape offers no resize, and the command says why', async () => {
  await withEditor(p(TURNED + text('Anchor')), async (editor, container) => {
    pressOn(container, editor, drawingNamed(editor, 14));
    expect(editor.getSelectedImage!()).toMatchObject({ canResize: false, canMove: true });
    expect(selectedDrawingOverlayTargetOf(editor.surface)).toMatchObject({ canResize: false });
    expect(editor.can({ type: 'setImageProperties', widthEmu: 160 * EMU })).toEqual({
      ok: false,
      code: 'unsupported',
      reason: 'a turned shape cannot be resized',
    });
  });
});

test('a shape offers no resize handles in viewing mode', async () => {
  await withEditor(p(RECT + text(LONG)), async (editor, container) => {
    pressOn(container, editor, drawingNamed(editor, 11));
    editor.surface!.setEditingMode('view');
    expect(selectedDrawingOverlayTargetOf(editor.surface)).toMatchObject({ canResize: false });
  });
});

test('a shape in a header resizes while the header is open', async () => {
  const fillers = Array.from({ length: 5 }, (_, i) => p(text(`Filler ${i}`))).join('');
  const header = `<w:p>${RECT}<w:r><w:t>Header</w:t></w:r></w:p>`;
  const { editor, container } = await mount(p(text('Body')) + fillers, header);
  try {
    const surface = editor.surface!;
    expect(surface.enterHeaderFooter({ rId: 'rIdH' })).toBe(true);
    const page = surface.layout().pages[0]!;
    const record = page.header!.anchoredDrawings!.find((d) => d.relativeHeight === 11)!;
    const painted = container.querySelector<HTMLElement>(
      `[data-drawing-node-id="${CSS.escape(record.drawingNodeId)}"]`
    )!;
    // The header's own story places the shape; the press lands on what it paints.
    const at = headerFooterAnchoredDrawingOrigin(record, page.header!.box, page.box);
    pressAt(
      container,
      editor,
      at.x + record.width / 2 - page.contentBox.x,
      at.y + record.height / 2 - page.contentBox.y,
      painted
    );
    expect(editor.getSelectedImage!()).toMatchObject({
      id: record.drawingNodeId,
      canResize: true,
    });
    expect(editor.exec({ type: 'setImageProperties', widthEmu: 160 * EMU })).toMatchObject({
      ok: true,
      changed: true,
    });
    const files = unzipSync(new Uint8Array(await editor.save()));
    const xml = strFromU8(files['word/header1.xml']!);
    expect(xml).toContain(`<a:ext cx="${160 * EMU}" cy="${60 * EMU}"/>`);
  } finally {
    editor.destroy();
    container.remove();
  }
});
