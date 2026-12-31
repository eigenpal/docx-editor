// A turned group that holds only a picture. Its frame rings the turned extent, as the frame of a
// group with shapes does, and a press on the turned picture past the extent selects the group.
// `wpg:grpSpPr/a:xfrm/@rot` is CT_GroupTransform2D (ECMA-376 Part 1, 20.1.7.5).

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import { createDocxEditor } from '../docx-editor.ts';
import { selectedDrawingOverlayTargetOf } from '../drawing-overlay-target.ts';
import {
  floatRun,
  offset,
  text,
  turnedFloatDocx,
  type FloatKind,
} from '../../layout/__tests__/turned-float-fixture.ts';
import { decodePort } from './image-decode-harness.ts';
import { drawingNamed, pressAt } from './shape-selection-fixture.ts';

/** A 120 pt by 80 pt group, 100 pt from the margins, turned 90 degrees. */
const group = (kind: FloatKind) =>
  floatRun({
    kind,
    rot: 5_400_000,
    size: { width: 120, height: 80 },
    horizontal: offset('H', 'margin', 100),
    vertical: offset('V', 'margin', 100),
    wrap: '<wp:wrapNone/>',
  });

async function selectedFrame(kind: FloatKind) {
  const container = document.createElement('div');
  document.body.append(container);
  const filler = `<w:p>${text('Filler')}</w:p>`.repeat(30);
  const editor = createDocxEditor({
    container,
    imageDecodePort: decodePort(),
    document: turnedFloatDocx({
      float: {},
      mode: 15,
      blocks: `<w:p>${group(kind)}${text('Anchor')}</w:p>${filler}`,
    }),
  });
  try {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      editor.surface?.layout();
    }
    const record = drawingNamed(editor, 1);
    const box = record.geometry.contentBounds;
    // Above the unturned box, inside the turned one.
    const painted = container.querySelector<HTMLElement>('[data-drawing-node-id]')!;
    pressAt(container, editor, box.x + box.width / 2, box.y - 10, painted);
    const frame = selectedDrawingOverlayTargetOf(editor.surface!);
    return {
      turn: frame?.turn,
      box: frame && { width: frame.width, height: frame.height },
    };
  } finally {
    editor.destroy();
    container.remove();
  }
}

test('a turned group with only a picture has the frame of a turned group with a shape', async () => {
  const picture = await selectedFrame('picture-group');
  expect(picture).toEqual(await selectedFrame('group'));
  expect(picture.turn).toEqual({ rotationDegrees: 90, width: 120, height: 80 });
});
