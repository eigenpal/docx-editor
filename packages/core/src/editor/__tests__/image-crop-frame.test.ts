// A crop sizes the picture's frame to the part that `a:srcRect` shows (CT_RelativeRect, ECMA-376
// Part 1, 20.1.8.55), so the picture keeps its scale. The frame is `wp:extent`
// (CT_PositiveSize2D, 20.4.2.7), and a floating picture keeps the visible part in place.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import type { EditorCommand } from '../../contracts/editor.ts';
import type { DocxEditorInstance } from '../docx-editor.ts';
import { EMU, saved } from './shape-selection-fixture.ts';
import {
  INLINE_PICTURE,
  PIC,
  PICTURE,
  body,
  editors,
  open,
  selectFirstDrawing,
} from './drawing-paste-fixture.ts';

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.replaceChildren();
});

type Properties = Omit<Extract<EditorCommand, { type: 'setImageProperties' }>, 'type'>;
const NONE = { left: 0, top: 0, right: 0, bottom: 0 };
const set = (properties: Properties): EditorCommand => ({
  type: 'setImageProperties',
  ...properties,
});
const crop = (edges: Partial<typeof NONE>) => set({ crop: { ...NONE, ...edges } });

async function select(drawing: string) {
  const { editor } = await open(body(drawing));
  selectFirstDrawing(editor);
  return editor;
}

/** Runs `command`, which `can()` must allow, and selects the picture again. */
function run(editor: DocxEditorInstance, command: EditorCommand) {
  expect(editor.can(command)).toEqual({ ok: true });
  expect(editor.exec(command)).toEqual({ ok: true, changed: true });
  selectFirstDrawing(editor);
}

/** The frame of the selected picture in points: its size, and its offset when it floats. */
function frame(editor: DocxEditorInstance) {
  const { widthEmu, heightEmu, position } = editor.snapshot().image!;
  const size = [widthEmu / EMU, heightEmu / EMU];
  return position ? [...size, position.horizontalEmu! / EMU, position.verticalEmu! / EMU] : size;
}

const turned = (drawing: string, attributes: string) => {
  const next = drawing.replace('<a:xfrm>', `<a:xfrm ${attributes}>`);
  expect(next).not.toBe(drawing);
  return next;
};
/** The size in the picture's own `a:xfrm/a:ext` (CT_Transform2D, 20.1.7.6), in points. */
const ownSize = (xml: string) => {
  const [, cx, cy] = /<a:ext cx="(\d+)" cy="(\d+)"/.exec(xml)!;
  return [Number(cx) / EMU, Number(cy) / EMU];
};

describe('an inline picture', () => {
  test('takes the size of the visible part, in one undo step, and saves it', async () => {
    const editor = await select(INLINE_PICTURE);
    const before = await saved(editor);
    run(editor, crop({ left: 25, bottom: 50 }));
    expect(frame(editor)).toEqual([75, 30]);
    const xml = await saved(editor);
    expect(xml).toContain(`<wp:extent cx="${75 * EMU}" cy="${30 * EMU}"`);
    expect(ownSize(xml)).toEqual([75, 30]);

    const { editor: again } = await open(body(''));
    await again.load(new Uint8Array(await editor.save()));
    selectFirstDrawing(again);
    expect(frame(again)).toEqual([75, 30]);
    expect(again.snapshot().image!.crop).toEqual({ ...NONE, left: 25, bottom: 50 });

    expect(editor.exec({ type: 'undo' })).toMatchObject({ ok: true, changed: true });
    expect(await saved(editor)).toBe(before);
    expect(editor.can({ type: 'undo' }).ok).toBe(false);
  });

  test('keeps its scale through a second crop, and a removed crop restores its size', async () => {
    const editor = await select(INLINE_PICTURE);
    run(editor, crop({ left: 50 }));
    run(editor, crop({ left: 50, right: 25 }));
    expect(frame(editor)).toEqual([25, 60]);
    run(editor, crop({}));
    expect(frame(editor)).toEqual([100, 60]);
  });

  test('keeps a scale that the user chose after a crop', async () => {
    const editor = await select(INLINE_PICTURE);
    run(editor, crop({ left: 50 }));
    run(editor, set({ widthEmu: 100 * EMU, heightEmu: 120 * EMU }));
    expect(ownSize(await saved(editor))).toEqual([100, 120]);
    run(editor, crop({}));
    expect(frame(editor)).toEqual([200, 120]);
  });

  test('takes a size in the same command as it is', async () => {
    const editor = await select(INLINE_PICTURE);
    run(editor, set({ crop: { ...NONE, left: 50 }, widthEmu: 80 * EMU }));
    expect(frame(editor)).toEqual([80, 60]);
  });

  test('takes the natural size of the visible part', async () => {
    const editor = await select(INLINE_PICTURE);
    // One pixel at 96 dpi is 9525 EMU.
    run(editor, set({ crop: { ...NONE, left: 20 }, resetToNaturalSize: true }));
    expect(editor.snapshot().image).toMatchObject({ widthEmu: 7620, heightEmu: 9525 });
  });

  test('takes a typed side over the natural size', async () => {
    const editor = await select(INLINE_PICTURE);
    run(editor, set({ widthEmu: 80 * EMU, resetToNaturalSize: true }));
    expect(editor.snapshot().image).toMatchObject({ widthEmu: 80 * EMU, heightEmu: 9525 });
  });

  test('crops along its own sides when it is turned', async () => {
    const editor = await select(turned(INLINE_PICTURE, 'rot="5400000"'));
    run(editor, crop({ left: 25 }));
    expect(frame(editor)).toEqual([75, 60]);
  });

  test('keeps its size when a negative edge goes, which the page shows as no crop', async () => {
    const padded = INLINE_PICTURE.replace(
      PIC,
      PIC.replace('<a:stretch>', '<a:srcRect l="-100000"/><a:stretch>')
    );
    const editor = await select(padded);
    expect(editor.snapshot().image!.crop).toEqual(NONE);
    run(editor, crop({}));
    expect(frame(editor)).toEqual([100, 60]);
  });

  test('refuses to remove a crop when the whole picture is too large for the file', async () => {
    const wide = INLINE_PICTURE.replace(
      PIC,
      PIC.replace('<a:stretch>', '<a:srcRect l="99999"/><a:stretch>')
    ).replace(/<wp:extent cx="\d+"/, '<wp:extent cx="27273042316900"');
    const editor = await select(wide);
    const before = await saved(editor);
    const refusal = {
      ok: false,
      code: 'invalidArgs',
      reason: 'the picture is too large without its crop',
    } as const;
    expect(editor.can(crop({}))).toEqual(refusal);
    expect(editor.exec(crop({}))).toEqual(refusal);
    expect(await saved(editor)).toBe(before);
  });
});

describe('a floating picture keeps the visible part in place', () => {
  // The frame is 100 by 60 pt at (250, 150), so its centre is at (300, 180).
  for (const [name, attributes, edges, expected] of [
    ['upright', '', { left: 25, bottom: 50 }, [75, 30, 275, 150]],
    ['flipped', 'flipH="1"', { left: 25 }, [75, 60, 250, 150]],
    ['flipped down', 'flipV="1"', { top: 50 }, [100, 30, 250, 150]],
    ['turned by 180 degrees', 'rot="10800000"', { left: 25 }, [75, 60, 250, 150]],
    // The left side is at the top, so the centre moves down by 12.5 pt.
    ['turned by 90 degrees', 'rot="5400000"', { left: 25 }, [75, 60, 262.5, 162.5]],
  ] as const) {
    test(name, async () => {
      const editor = await select(attributes ? turned(PICTURE, attributes) : PICTURE);
      const before = await saved(editor);
      run(editor, crop(edges));
      expect(frame(editor)).toEqual([...expected]);
      run(editor, crop({}));
      expect(frame(editor)).toEqual([100, 60, 250, 150]);
      editor.exec({ type: 'undo' });
      editor.exec({ type: 'undo' });
      expect(await saved(editor)).toBe(before);
    });
  }

  // One command gives the same frame as the crop alone and then the other fields.
  for (const [name, fields, expected] of [
    ['a horizontal offset', { horizontalEmu: 10 * EMU }, [75, 30, 10, 180]],
    ['a vertical offset', { verticalEmu: 10 * EMU }, [75, 30, 275, 10]],
    ['both offsets', { horizontalEmu: 0, verticalEmu: 0 }, [75, 30, 0, 0]],
    ['a base', { relativeToH: 'column' }, [75, 30, 275, 180]],
    ['a size', { widthEmu: 150 * EMU, heightEmu: 60 * EMU }, [150, 60, 275, 180]],
    ['one side', { widthEmu: 150 * EMU }, [150, 30, 275, 180]],
    ['the natural size', { resetToNaturalSize: true }, [0.5625, 0.375, 275, 180]],
  ] as const) {
    test(`with ${name} in the same command`, async () => {
      const edges = { ...NONE, left: 25, top: 50 };
      const editor = await select(PICTURE);
      run(editor, set({ crop: edges, ...fields }));
      const [cx, cy, x, y] = expected;
      const [width, height, ...offsets] = frame(editor);
      expect(offsets).toEqual([x, y]);
      expect(width).toBeCloseTo(cx, 3);
      expect(height).toBeCloseTo(cy, 3);

      const steps = await select(PICTURE);
      run(steps, set({ crop: edges }));
      run(steps, set(fields));
      expect(await saved(steps)).toBe(await saved(editor));
    });
  }

  test('and the other axis keeps its alignment when one axis gets an offset', async () => {
    const aligned = PICTURE.replace(
      /<wp:posOffset>\d+<\/wp:posOffset>/,
      '<wp:align>center</wp:align>'
    );
    const editor = await select(aligned);
    run(editor, set({ crop: { ...NONE, left: 25 }, verticalEmu: 10 * EMU }));
    const xml = await saved(editor);
    expect(xml).toContain('<wp:align>center</wp:align>');
    expect(xml).toContain(`<wp:posOffset>${10 * EMU}</wp:posOffset>`);
  });

  test('and a wrong offset in the same command gets its own reason', async () => {
    const editor = await select(PICTURE);
    const refused = editor.can(set({ crop: { ...NONE, left: 25 }, horizontalEmu: 0.5 }));
    expect(refused).toMatchObject({ ok: false, code: 'invalidArgs' });
    expect((refused as { reason: string }).reason).not.toContain('crop');
  });

  test('and an aligned axis stays aligned', async () => {
    const aligned = PICTURE.replace(
      /<wp:posOffset>\d+<\/wp:posOffset>/,
      '<wp:align>center</wp:align>'
    );
    const editor = await select(aligned);
    run(editor, crop({ left: 25, top: 50 }));
    const xml = await saved(editor);
    expect(xml).toContain('<wp:align>center</wp:align>');
    expect(xml).toContain(`<wp:posOffset>${180 * EMU}</wp:posOffset>`);
  });

  test('and a move lock keeps its position', async () => {
    const lock = '<wp:cNvGraphicFramePr><a:graphicFrameLocks noMove="1"/></wp:cNvGraphicFramePr>';
    const locked = PICTURE.replace('<wp:cNvGraphicFramePr/>', lock);
    expect(locked).toContain('noMove');
    const editor = await select(locked);
    run(editor, crop({ left: 25 }));
    expect(frame(editor)).toEqual([75, 60, 250, 150]);
  });

  test('and a wrap to inline in the same command works', async () => {
    const editor = await select(PICTURE);
    run(editor, set({ crop: { ...NONE, left: 25 }, wrap: 'inline' }));
    expect(editor.snapshot().image).toMatchObject({ kind: 'inline', widthEmu: 75 * EMU });
  });

  test('and an offset is refused with the inline wrap', async () => {
    const editor = await select(PICTURE);
    const before = await saved(editor);
    const command = set({ wrap: 'inline', horizontalEmu: EMU });
    const refusal = {
      ok: false,
      code: 'invalidArgs',
      reason: 'an inline picture has no position',
    } as const;
    expect(editor.can(command)).toEqual(refusal);
    expect(editor.exec(command)).toEqual(refusal);
    expect(await saved(editor)).toBe(before);
  });
});

// `wp:effectExtent` (CT_EffectExtent, ECMA-376 Part 1, 20.4.2.6) holds the room that a turned
// picture takes past its `wp:extent`. The box of 100 by 60 pt turned by 90 degrees is 60 by
// 100 pt, so it reaches 20 pt past the top and the bottom.
describe('a turned picture keeps the room it needs', () => {
  // The editor saves attributes in alphabetical order.
  const effect = (t: number, b = t, l = 0, r = l) =>
    `<wp:effectExtent b="${b * EMU}" l="${l * EMU}" r="${r * EMU}" t="${t * EMU}"/>`;
  const withEffect = (drawing: string, extent: string) => {
    const next = turned(drawing, 'rot="5400000"')
      .replace(/<wp:effectExtent [^>]*>/, '')
      .replace(/(<wp:extent [^>]*>)/, `$1${extent}`);
    expect(next).toContain(extent);
    return next;
  };
  const lineHeight = (editor: DocxEditorInstance) => {
    const block = editor.surface!.layout().pages[0]!.fragments[0]!;
    return 'lines' in block ? block.lines[0]!.box.height : NaN;
  };

  test('on its line', async () => {
    const editor = await select(withEffect(INLINE_PICTURE, effect(20)));
    run(editor, crop({ left: 40 }));
    expect(await saved(editor)).toContain(effect(0));
    // The same picture as another application writes it.
    const square = INLINE_PICTURE.replaceAll(`cx="${100 * EMU}"`, `cx="${60 * EMU}"`);
    const authored = await select(
      withEffect(square, effect(0)).replace('<a:stretch>', '<a:srcRect l="40000"/><a:stretch>')
    );
    expect(lineHeight(editor)).toBeGreaterThan(60);
    expect(lineHeight(editor)).toBeCloseTo(lineHeight(authored), 6);
  });

  test('through a crop and back', async () => {
    const editor = await select(withEffect(INLINE_PICTURE, effect(20)));
    const height = lineHeight(editor);
    run(editor, crop({ left: 20 }));
    expect(await saved(editor)).toContain(effect(10));
    run(editor, crop({}));
    expect(await saved(editor)).toContain(effect(20));
    expect(lineHeight(editor)).toBe(height);
  });

  test('when the file holds sides that are up to 2 pt too small', async () => {
    const editor = await select(withEffect(INLINE_PICTURE, effect(18)));
    run(editor, crop({ left: 20 }));
    expect(await saved(editor)).toContain(effect(8));
    run(editor, crop({}));
    expect(await saved(editor)).toContain(effect(18));
  });

  // A square has the same frame with and without the turn, so its sides do not show that they
  // hold the turn. This document has no compatibility mode, so they always do.
  test('through an exact square and back, and through undo', async () => {
    const editor = await select(withEffect(INLINE_PICTURE, effect(20)));
    run(editor, crop({ left: 40 }));
    expect(await saved(editor)).toContain(effect(0));
    run(editor, crop({}));
    expect(await saved(editor)).toContain(effect(20));
    run(editor, { type: 'undo' });
    run(editor, { type: 'undo' });
    expect(await saved(editor)).toContain(effect(20));
  });

  // The turn adds the room to the sides, and a new size keeps it right.
  for (const [name, left, room] of [
    ['to a square', 40, effect(0)],
    ['to a tall part', 60, effect(0, 0, 10)],
    ['to a wide part', 20, effect(10)],
  ] as const) {
    test(`after a turn in the editor and a crop ${name}`, async () => {
      const drawing = INLINE_PICTURE.replace(/(<wp:extent [^>]*>)/, `$1${effect(0)}`);
      const editor = await select(drawing);
      run(editor, { type: 'transformImage', action: 'rotateCW' });
      const height = lineHeight(editor);
      expect(await saved(editor)).toContain(effect(20));
      run(editor, crop({ left }));
      expect(await saved(editor)).toContain(room);
      run(editor, crop({}));
      expect(await saved(editor)).toContain(effect(20));
      expect(lineHeight(editor)).toBe(height);
      run(editor, set({ widthEmu: 200 * EMU, heightEmu: 120 * EMU }));
      expect(lineHeight(editor)).toBeCloseTo(height + 100, 6);
    });
  }

  test('and the room of an effect on top of the turn', async () => {
    const editor = await select(withEffect(INLINE_PICTURE, effect(24, 23, 2)));
    run(editor, crop({ left: 20 }));
    expect(await saved(editor)).toContain(effect(14, 13, 2));
  });

  test('and never goes below zero when the file rounds the sides', async () => {
    const editor = await select(withEffect(INLINE_PICTURE, effect(20, 19)));
    run(editor, crop({ left: 40 }));
    expect(await saved(editor)).toContain(effect(0));
  });

  test('in the wrap of a floating picture too', async () => {
    const wrap = `<wp:wrapSquare wrapText="bothSides">${effect(20)}</wp:wrapSquare>`;
    const drawing = withEffect(PICTURE, effect(20)).replace(/<wp:wrap[^>]*\/>/, wrap);
    expect(drawing).toContain(wrap);
    const editor = await select(drawing);
    run(editor, crop({ left: 20 }));
    expect((await saved(editor)).split(effect(10)).length).toBe(3);
  });

  test('but an upright picture keeps the room of its effect', async () => {
    const drawing = INLINE_PICTURE.replace(/(<wp:extent [^>]*>)/, `$1${effect(5)}`);
    const editor = await select(drawing);
    run(editor, crop({ left: 40 }));
    expect(await saved(editor)).toContain(effect(5));
  });
});
