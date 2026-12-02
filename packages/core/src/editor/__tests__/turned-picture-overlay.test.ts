// A floating picture turned a quarter turn (`a:xfrm/@rot`, CT_Transform2D, ECMA-376 Part 1,
// 20.1.7.6) shows its turned box as its frame. A move or a resize from that frame stores the
// position of the extent (`wp:posOffset`, 20.4.2.12, of `wp:extent`, 20.4.2.7), which turns about
// its centre, so the committed picture lands where the preview showed it.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import type { ImageInteractionSession } from '../docx-editor-images.ts';
import { selectedDrawingOverlayTargetOf } from '../drawing-overlay-target.ts';
import {
  computeImageResizeResult,
  finalizeImageOverlayInteraction,
} from '../surface-overlay-coordinates.ts';
import { align, turnedFloatDocx } from '../../layout/__tests__/turned-float-fixture.ts';
import { EMU, pressOn } from './shape-selection-fixture.ts';

/** A 108 by 360 pt picture turned 90 degrees, its turned box aligned to the right margin. */
async function mountTurnedPicture(): Promise<{
  editor: DocxEditorInstance;
  container: HTMLElement;
}> {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: turnedFloatDocx({
      mode: 15,
      float: {
        kind: 'picture',
        wrap: '<wp:wrapNone/>',
        horizontal: align('H', 'margin', 'right'),
        vertical:
          '<wp:positionV relativeFrom="margin"><wp:posOffset>2540000</wp:posOffset></wp:positionV>',
      },
    }),
  });
  for (let attempt = 0; attempt < 20; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    editor.surface?.layout();
  }
  return { editor, container };
}

async function withSelectedPicture(
  run: (
    target: NonNullable<ReturnType<typeof selectedDrawingOverlayTargetOf>>,
    extent: {
      x: number;
      y: number;
    }
  ) => void
) {
  const { editor, container } = await mountTurnedPicture();
  try {
    const drawing = editor.surface!.layout().pages[0]!.anchoredDrawings![0]!;
    pressOn(container, editor, drawing);
    const target = selectedDrawingOverlayTargetOf(editor.surface!)!;
    expect(target.kind).toBe('anchored');
    // The frame is the turned box: 360 pt wide and 108 pt tall.
    expect(target.width).toBeCloseTo(360, 3);
    expect(target.height).toBeCloseTo(108, 3);
    run(target, { x: drawing.x, y: drawing.y });
  } finally {
    editor.destroy();
    container.remove();
  }
}

const sessionOf = (
  target: NonNullable<ReturnType<typeof selectedDrawingOverlayTargetOf>>,
  mode: 'move' | 'resize',
  handle: 'e' | null
) =>
  ({
    startBounds: { x: target.x, y: target.y, width: target.width, height: target.height },
    startWidthEmu: target.widthEmu,
    startHeightEmu: target.heightEmu,
    startPosition: target.position,
    transform: target.transform,
    kind: target.kind,
    mode,
    handle,
  }) as unknown as ImageInteractionSession;

test('a move of a turned picture stores its extent, which keeps the turned box under the drag', async () => {
  await withSelectedPicture((target, extent) => {
    const moved = finalizeImageOverlayInteraction({
      session: sessionOf(target, 'move', null),
      deltaXPt: -20,
      deltaYPt: 10,
      accumulatedScrollPt: 0,
      aspectLocked: true,
      shiftKey: false,
      anchorFrameOrigin: target.anchorFrameOrigin,
    }).position as { horizontalEmu: number; verticalEmu: number };
    // The aligned axis becomes an offset: the extent's left, 126 pt right of the turned box's.
    expect(moved.horizontalEmu / EMU).toBeCloseTo(extent.x - 20, 3);
    expect(moved.verticalEmu / EMU).toBeCloseTo(extent.y + 10, 3);
  });
});

test('a resize of a turned picture grows the extent axis its turned frame shows', async () => {
  await withSelectedPicture((target, extent) => {
    const result = computeImageResizeResult({
      handle: 'e',
      startWidthEmu: target.widthEmu,
      startHeightEmu: target.heightEmu,
      startBounds: { x: target.x, y: target.y, width: target.width, height: target.height },
      startPosition: target.position,
      anchorFrameOrigin: target.anchorFrameOrigin,
      deltaXPt: 10,
      deltaYPt: 0,
      transform: target.transform,
      preserveAspect: false,
      kind: 'anchored',
    });
    // The right handle of the turned frame is the extent's height.
    expect(result.widthEmu / EMU).toBeCloseTo(108, 3);
    expect(result.heightEmu / EMU).toBeCloseTo(370, 3);
    expect(result.previewBounds.x).toBeCloseTo(target.x, 6);
    expect(result.previewBounds.width).toBeCloseTo(370, 3);
    expect(result.previewBounds.height).toBeCloseTo(108, 3);
    // The extent keeps the preview's centre: 5 pt right, and 5 pt up as it grows 10 pt.
    const position = result.position as { horizontalEmu: number; verticalEmu: number };
    expect(position.horizontalEmu / EMU).toBeCloseTo(extent.x + 5, 3);
    expect(position.verticalEmu / EMU).toBeCloseTo(extent.y - 5, 3);
  });
});

test('a drag starts from where a wrapping float shows, not from an offset past the page edge', () => {
  // The stored offset (`wp:posOffset`, 20.4.2.12) is 60 pt left of the page, but the float shows
  // 50 pt left, at the page edge. A 10 pt drag to the right moves the float 10 pt from there.
  const session = {
    startBounds: { x: -50, y: 0, width: 80, height: 80 },
    startWidthEmu: 80 * EMU,
    startHeightEmu: 80 * EMU,
    startPosition: {
      mode: 'frame',
      horizontalEmu: -60 * EMU,
      verticalEmu: 0,
      relativeToH: 'page',
      relativeToV: 'page',
    },
    transform: { rotationDegrees: 0, flipHorizontal: false, flipVertical: false },
    kind: 'anchored',
    mode: 'move',
    handle: null,
  } as unknown as ImageInteractionSession;
  const finish = (startX: number) =>
    finalizeImageOverlayInteraction({
      session: { ...session, startBounds: { ...session.startBounds, x: startX } },
      deltaXPt: 10,
      deltaYPt: 0,
      accumulatedScrollPt: 0,
      aspectLocked: true,
      shiftKey: false,
      anchorFrameOrigin: { x: 0, y: 0 },
    }).position as { horizontalEmu: number };
  expect(finish(-50).horizontalEmu / EMU).toBeCloseTo(-40, 6);
  // A float that shows at its stored offset keeps that offset as the drag start.
  expect(finish(-60).horizontalEmu / EMU).toBeCloseTo(-50, 6);
});
