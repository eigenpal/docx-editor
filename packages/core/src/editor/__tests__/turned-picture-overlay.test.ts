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
  nudgedImagePosition,
  shownImagePosition,
} from '../surface-overlay-coordinates.ts';
import {
  align,
  layOutTurnedFloat,
  turnedFloatDocx,
} from '../../layout/__tests__/turned-float-fixture.ts';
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
    expect(target.turnedFrame).toBe(true);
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
    ...(target.turnedFrame ? { turnedFrame: true } : {}),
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
      turnedFrame: target.turnedFrame === true,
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

test('a keyboard nudge starts from where a wrapping float shows', () => {
  // Stored 78.7 pt left of the page, shown at the page edge: one 1 pt nudge moves it 1 pt from
  // the edge, as the adapters' arrow keys apply it.
  const stored = {
    mode: 'frame',
    horizontalEmu: Math.round(-78.7 * EMU),
    verticalEmu: 0,
    relativeToH: 'page',
    relativeToV: 'page',
  } as const;
  const origin = { x: -50, y: 0 };
  const nudged = nudgedImagePosition(
    { x: -50, y: 0, position: stored, anchorFrameOrigin: origin },
    1,
    0
  )!;
  expect(nudged.horizontalEmu! / EMU).toBeCloseTo(1, 6);
  expect(nudged.verticalEmu).toBe(0);
  expect(nudged.relativeToH).toBe('page');
  // A float shown at its stored offset, an aligned one, and a simple one keep their position.
  expect(shownImagePosition(stored, -128.7, origin)).toBe(stored);
  const aligned = { mode: 'frame', relativeToH: 'margin' } as const;
  expect(shownImagePosition(aligned, 10, origin)).toBe(aligned);
  const simple = { mode: 'simple', horizontalEmu: 0, verticalEmu: 0 } as const;
  expect(shownImagePosition(simple, 10, origin)).toBe(simple);
  expect(shownImagePosition(stored, -50, null)).toBe(stored);
});

test('a keyboard nudge changes an alignment to an offset only on the axis it moves', () => {
  const position = { mode: 'frame', relativeToH: 'margin', relativeToV: 'margin' } as const;
  const target = { x: 160, y: 90, position, anchorFrameOrigin: { x: 10, y: 20 } };
  expect(nudgedImagePosition(target, 1, 0)).toEqual({ ...position, horizontalEmu: 151 * EMU });
  expect(nudgedImagePosition(target, 0, -10)).toEqual({ ...position, verticalEmu: 60 * EMU });
  // One stored offset and one alignment: the offset moves, the alignment stays.
  const mixed = { ...target, position: { ...position, verticalEmu: 70 * EMU } };
  expect(nudgedImagePosition(mixed, 0, 1)).toEqual({ ...position, verticalEmu: 71 * EMU });
  expect(nudgedImagePosition(mixed, 1, 0)).toEqual({
    ...position,
    horizontalEmu: 151 * EMU,
    verticalEmu: 70 * EMU,
  });
  const simple = { mode: 'simple', horizontalEmu: EMU, verticalEmu: 0 } as const;
  expect(nudgedImagePosition({ ...target, position: simple }, 1, 0)?.horizontalEmu).toBe(2 * EMU);
  expect(nudgedImagePosition({ ...target, position: null }, 1, 0)).toBeNull();
});

test('a resize of a picture turned 30 degrees keeps the extent centre under the preview', () => {
  // A 100 by 40 pt extent turned 30 degrees covers a box about 106.6 by 84.6 pt, centred on
  // the extent. A 10 pt drag of the left handle moves the preview centre 5 pt left, and the
  // stored extent left is that centre less half the new extent width.
  const radians = Math.PI / 6;
  const box = {
    width: 100 * Math.cos(radians) + 40 * Math.sin(radians),
    height: 100 * Math.sin(radians) + 40 * Math.cos(radians),
  };
  const extentLeft = 0;
  const startBounds = { x: extentLeft + 50 - box.width / 2, y: 0, ...box };
  const result = computeImageResizeResult({
    handle: 'w',
    startWidthEmu: 100 * EMU,
    startHeightEmu: 40 * EMU,
    startBounds,
    startPosition: { mode: 'frame', horizontalEmu: 0, verticalEmu: 0 },
    anchorFrameOrigin: { x: startBounds.x, y: 20 - box.height / 2 },
    deltaXPt: -10,
    deltaYPt: 0,
    transform: { rotationDegrees: 30, flipHorizontal: false, flipVertical: false },
    preserveAspect: false,
    kind: 'anchored',
    turnedFrame: true,
  });
  const preview = result.previewBounds;
  const centre = preview.x + preview.width / 2;
  const position = result.position as { horizontalEmu: number };
  expect(position.horizontalEmu / EMU).toBeCloseTo(centre - result.widthEmu / EMU / 2, 4);
});

// The overlay reads `turnedFrame` from the laid-out geometry (`turnedPaintBox`), so every story
// that publishes a floating picture must carry it: the body, a header, and a table cell.
for (const story of ['body', 'header', 'cell'] as const) {
  test(`a turned picture in the ${story} lays out with its turned paint box`, async () => {
    const turned = await layOutTurnedFloat({ mode: 15, story, float: { kind: 'picture' } });
    expect(turned.drawing.geometry.turnedPaintBox).toBe(true);
    const upright = await layOutTurnedFloat({
      mode: 15,
      story,
      float: { kind: 'picture', rot: 0 },
    });
    expect(upright.drawing.geometry.turnedPaintBox).toBeUndefined();
  });
}
