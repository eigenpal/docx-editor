// A second press on a group whose text box member fits its text (`a:spAutoFit`,
// CT_TextShapeAutofit, ECMA-376 Part 1, 21.1.2.1.4) picks the member as it is laid out: the
// fitted text box takes the press only inside its fitted box, and its frame has that height.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import { anchor, drawingNamed, mount, p, SCALE, text, WPG } from './shape-selection-fixture.ts';
import { selectedDrawingOverlayTargetOf } from '../drawing-overlay-target.ts';
import type { DocxEditorInstance } from '../docx-editor.ts';
import type { AnchoredDrawingRecord } from '../../layout/drawing-layout.ts';

const PT = 12_700;

const shape = (x: number, cx: number, cy: number, inner: string) =>
  '<wps:wsp><wps:cNvSpPr/><wps:spPr>' +
  `<a:xfrm><a:off x="${x * PT}" y="0"/><a:ext cx="${cx * PT}" cy="${cy * PT}"/></a:xfrm>` +
  '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>' +
  '<a:solidFill><a:srgbClr val="9DC3E6"/></a:solidFill></wps:spPr>' +
  inner +
  '</wps:wsp>';

/** A block 100pt wide and 80pt tall, and beside it a 100pt text box that fits one line. */
const GROUP = anchor({
  id: 7,
  name: 'Fitted group',
  x: 0,
  y: 300 * PT,
  cx: 300 * PT,
  cy: 100 * PT,
  uri: WPG,
  graphic:
    `<wpg:wgp><wpg:cNvGrpSpPr/><wpg:grpSpPr><a:xfrm><a:off x="0" y="0"/>` +
    `<a:ext cx="${300 * PT}" cy="${100 * PT}"/><a:chOff x="0" y="0"/>` +
    `<a:chExt cx="${300 * PT}" cy="${100 * PT}"/></a:xfrm></wpg:grpSpPr>` +
    shape(0, 100, 80, '<wps:bodyPr/>') +
    shape(
      100,
      200,
      100,
      '<wps:txbx><w:txbxContent><w:p><w:r><w:t>Boxed</w:t></w:r></w:p></w:txbxContent></wps:txbx>' +
        '<wps:bodyPr wrap="square"><a:spAutoFit/></wps:bodyPr>'
    ) +
    '</wpg:wgp>',
});

/** A press on the painted group at points `(x, y)` from its top-left corner. */
function pressGroupAt(
  container: HTMLElement,
  editor: DocxEditorInstance,
  group: AnchoredDrawingRecord,
  x: number,
  y: number
) {
  const painted = container.querySelector<HTMLElement>(
    `[data-drawing-node-id="${CSS.escape(group.drawingNodeId)}"]`
  )!;
  const page = editor.surface!.layout().pages[0]!;
  const paint = group.paintBounds;
  painted.getBoundingClientRect = () =>
    ({
      left: (page.contentBox.x + paint.x) * SCALE,
      top: (page.contentBox.y + paint.y) * SCALE,
      width: paint.width * SCALE,
      height: paint.height * SCALE,
    }) as DOMRect;
  painted.dispatchEvent(
    new PointerEvent('pointerdown', {
      bubbles: true,
      cancelable: true,
      button: 0,
      pointerId: 1,
      clientX: (page.contentBox.x + group.x + x) * SCALE,
      clientY: (page.contentBox.y + group.y + y) * SCALE,
    })
  );
}

test('a fitted text box member takes a press only inside its fitted box', async () => {
  const { editor, container } = await mount(p(GROUP + text('Anchor')) + p(text('Next')));
  try {
    const group = drawingNamed(editor, 7);
    const member = group.groupTextboxStories![0]!;
    // The group lays out at the block's 80pt; the text box fits its one line.
    expect(group.height).toBeCloseTo(80, 2);
    expect(member.box.height).toBeLessThan(40);

    // The first press, on the block, selects the group.
    pressGroupAt(container, editor, group, 50, 40);
    expect(editor.snapshot().image?.id).toBeString();
    // The selected group reports the height it displays at.
    expect(editor.snapshot().image?.heightEmu).toBe(Math.round(group.height * PT));
    // Below the fitted text box, inside its saved box: no member takes the press.
    pressGroupAt(container, editor, drawingNamed(editor, 7), 200, 60);
    expect(editor.snapshot().image?.memberId).toBeUndefined();

    // Inside the fitted text box: the member, with a frame of its fitted height.
    pressGroupAt(container, editor, drawingNamed(editor, 7), 50, 40);
    pressGroupAt(container, editor, drawingNamed(editor, 7), 200, member.box.height / 2);
    expect(editor.snapshot().image?.memberId).toBeString();
    const frame = selectedDrawingOverlayTargetOf(editor.surface)!;
    expect(frame.height).toBeCloseTo(member.box.height, 2);
    expect(frame.width).toBeCloseTo(200, 2);
  } finally {
    editor.destroy();
    container.remove();
  }
});
