// A turn in the editor (`a:xfrm/@rot`, CT_Transform2D, ECMA-376 Part 1, 20.1.7.6) of a picture.
// Compatibility mode 12 and a document without a mode (`w:compatSetting`, 17.15.3.4) lay the
// picture out by its extent, so the turn keeps the room of the turned picture in
// `wp:effectExtent` (CT_EffectExtent, 20.4.2.6). Its line does not cut it, and wrapped text does
// not cover it. Other modes use its turned box, so the element holds only the room past that box.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strToU8, unzipSync, zipSync } from 'fflate';
import type { EditorCommand } from '../../contracts/editor.ts';
import type { DocxEditorInstance } from '../docx-editor.ts';
import { EMU, saved } from './shape-selection-fixture.ts';
import {
  INLINE_PICTURE,
  PICTURE,
  body,
  bytesOf,
  editors,
  open,
  selectFirstDrawing,
} from './drawing-paste-fixture.ts';

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.replaceChildren();
});

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const RELS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

/** The probe document with a settings part that states the compatibility `mode`. */
function withMode(markup: string, mode: number): Uint8Array {
  const files = unzipSync(bytesOf(markup));
  const edit = (path: string, from: string, to: string) => {
    const source = new TextDecoder().decode(files[path]!);
    expect(source).toContain(from);
    files[path] = strToU8(source.replace(from, to + from));
  };
  files['word/settings.xml'] = strToU8(
    `<w:settings xmlns:w="${W}"><w:compat><w:compatSetting w:name="compatibilityMode" ` +
      `w:uri="http://schemas.microsoft.com/office/word" w:val="${mode}"/></w:compat></w:settings>`
  );
  edit(
    'word/_rels/document.xml.rels',
    '</Relationships>',
    `<Relationship Id="rIdMode" Type="${RELS}/settings" Target="settings.xml"/>`
  );
  edit(
    '[Content_Types].xml',
    '</Types>',
    '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>'
  );
  return zipSync(files);
}

async function select(drawing: string, mode?: number) {
  const { editor } = await open(body(drawing));
  if (mode !== undefined) await editor.load(withMode(body(drawing), mode));
  selectFirstDrawing(editor);
  return editor;
}

function run(editor: DocxEditorInstance, command: EditorCommand) {
  expect(editor.can(command)).toEqual({ ok: true });
  expect(editor.exec(command)).toEqual({ ok: true, changed: true });
  selectFirstDrawing(editor);
}
const turn = (
  editor: DocxEditorInstance,
  action: 'rotateCW' | 'rotateCCW' | 'flipH' = 'rotateCW'
) => run(editor, { type: 'transformImage', action });

/** The sides of the first `wp:effectExtent` in points, or null without one. */
async function effect(editor: DocxEditorInstance) {
  const element = /<wp:effectExtent [^>]*>/.exec(await saved(editor))?.[0];
  if (!element) return null;
  const side = (name: string) => Number(new RegExp(` ${name}="(-?\\d+)"`).exec(element)![1]) / EMU;
  return { l: side('l'), t: side('t'), r: side('r'), b: side('b') };
}
/** 100 by 60 pt after a quarter turn: 20 pt past the top and the bottom. */
const QUARTER = { l: 0, t: 20, r: 0, b: 20 };
const NONE = { l: 0, t: 0, r: 0, b: 0 };
const withEffect = (sides: string) =>
  INLINE_PICTURE.replace(/(<wp:extent [^>]*>)/, `$1<wp:effectExtent ${sides}/>`);

/** How far a `cx` by `cy` picture that turns reaches past its extent, at most a quarter turn. */
const overhang = (cx: number, cy: number, degrees: number) => {
  const cos = Math.cos((degrees * Math.PI) / 180);
  const sin = Math.sin((degrees * Math.PI) / 180);
  return { x: (cx * cos + cy * sin - cx) / 2, y: (cx * sin + cy * cos - cy) / 2 };
};

const line = (editor: DocxEditorInstance) => {
  const block = editor.surface!.layout().pages[0]!.fragments[0]!;
  if (!('lines' in block)) throw new Error('no line');
  return block.lines.find((candidate) => candidate.drawings?.length)!;
};
/** The height of the picture that shows, in points. */
const shown = (editor: DocxEditorInstance) => line(editor).drawings![0]!.paintBounds.height;

for (const mode of [12, undefined]) {
  describe(`in ${mode ? `mode ${mode}` : 'a document without a mode'}, a quarter turn`, () => {
    test('keeps the room of the picture, and the line shows all of it', async () => {
      const editor = await select(INLINE_PICTURE, mode);
      turn(editor);
      expect(await effect(editor)).toEqual(QUARTER);
      expect(shown(editor)).toBeCloseTo(100, 4);
      expect(line(editor).box.height).toBeGreaterThanOrEqual(100);
      // `wp:effectExtent` follows `wp:extent` in `wp:inline` (CT_Inline, 20.4.2.8).
      expect(await saved(editor)).toMatch(/<wp:extent [^>]*><wp:effectExtent /);
    });

    test('is one undo step, and survives save and reopen', async () => {
      const editor = await select(INLINE_PICTURE, mode);
      const before = await saved(editor);
      turn(editor);
      const height = line(editor).box.height;
      const again = await select(INLINE_PICTURE, mode);
      await again.load(new Uint8Array(await editor.save()));
      expect(line(again).box.height).toBe(height);
      expect(editor.exec({ type: 'undo' })).toMatchObject({ ok: true, changed: true });
      expect(await saved(editor)).toBe(before);
      expect(editor.can({ type: 'undo' }).ok).toBe(false);
      expect(editor.exec({ type: 'redo' })).toMatchObject({ ok: true, changed: true });
      expect(await effect(editor)).toEqual(QUARTER);
    });

    test('and the next one, and a flip between them, leave no room behind', async () => {
      const editor = await select(INLINE_PICTURE, mode);
      const height = line(editor).box.height;
      turn(editor);
      turn(editor, 'flipH');
      expect(await effect(editor)).toEqual(QUARTER);
      turn(editor);
      expect(await effect(editor)).toEqual(NONE);
      expect(line(editor).box.height).toBe(height);
      turn(editor, 'rotateCCW');
      expect(await effect(editor)).toEqual(QUARTER);
    });

    test('adds to the room of an effect', async () => {
      const side = 3 * EMU;
      const editor = await select(
        withEffect(`l="${side}" t="${side}" r="${side}" b="${side}"`),
        mode
      );
      turn(editor);
      expect(await effect(editor)).toEqual({ l: 3, t: 23, r: 3, b: 23 });
      turn(editor);
      expect(await effect(editor)).toEqual({ l: 3, t: 3, r: 3, b: 3 });
    });

    test('keeps its room through an exact square and back', async () => {
      const editor = await select(INLINE_PICTURE, mode);
      turn(editor);
      const crop = { left: 40, top: 0, right: 0, bottom: 0 };
      run(editor, { type: 'setImageProperties', crop });
      expect(await effect(editor)).toEqual(NONE);
      run(editor, { type: 'setImageProperties', crop: { ...crop, left: 0 } });
      expect(await effect(editor)).toEqual(QUARTER);
      expect(shown(editor)).toBeCloseTo(100, 4);
    });

    test('of a square keeps the room of a later size', async () => {
      const square = INLINE_PICTURE.replaceAll(`cx="${100 * EMU}"`, `cx="${60 * EMU}"`);
      const editor = await select(square, mode);
      turn(editor);
      expect(await effect(editor)).toEqual(NONE);
      run(editor, { type: 'setImageProperties', widthEmu: 100 * EMU, heightEmu: 60 * EMU });
      expect(await effect(editor)).toEqual(QUARTER);
      expect(shown(editor)).toBeCloseTo(100, 4);
    });

    test('of a floating picture keeps its room, also in line', async () => {
      const editor = await select(PICTURE, mode);
      turn(editor);
      expect(await effect(editor)).toEqual(QUARTER);
      const floating = await saved(editor);
      run(editor, { type: 'setImageWrapType', target: 'inline' });
      expect(await effect(editor)).toEqual(QUARTER);
      expect(shown(editor)).toBeCloseTo(100, 4);
      editor.exec({ type: 'undo' });
      expect(await saved(editor)).toBe(floating);
    });

    test('of a picture that then floats keeps text off it, and leaves no room behind', async () => {
      const editor = await select(INLINE_PICTURE, mode);
      turn(editor);
      run(editor, { type: 'setImageProperties', wrap: 'square' });
      expect(await effect(editor)).toEqual(QUARTER);
      run(editor, { type: 'setImageWrapType', target: 'topAndBottom' });
      expect(await effect(editor)).toEqual(QUARTER);
      // The picture is 100 pt high from the top of the page, and the text starts below it.
      const text = editor.surface!.layout().pages[0]!.fragments[0]!;
      expect('lines' in text && text.lines[0]!.box.y).toBeCloseTo(100, 4);
      turn(editor);
      expect(await effect(editor)).toEqual(NONE);
      run(editor, { type: 'setImageProperties', wrap: 'inline' });
      expect(await effect(editor)).toEqual(NONE);
      turn(editor);
      expect(await effect(editor)).toEqual(QUARTER);
    });

    test('changes the copy of the effect in the wrap element too', async () => {
      const sides = `l="0" t="${3 * EMU}" r="0" b="${3 * EMU}"`;
      const copy = `<wp:wrapTopAndBottom><wp:effectExtent ${sides}/></wp:wrapTopAndBottom>`;
      const drawing = PICTURE.replace(/(<wp:extent [^>]*>)/, `$1<wp:effectExtent ${sides}/>`)
        .replace(/(<wp:effectExtent [^>]*>)(<wp:effectExtent [^>]*>)/, '$1')
        .replace(/<wp:wrap\w+[^>]*\/>/, copy);
      expect(drawing).toContain(copy);
      const editor = await select(drawing, mode);
      turn(editor);
      const found = (await saved(editor)).match(/<wp:effectExtent [^>]*>/g)!;
      expect(found).toHaveLength(2);
      for (const element of found) expect(element).toContain(` t="${23 * EMU}"`);
    });

    test('keeps its room through a wrap change and a size in one edit', async () => {
      const editor = await select(PICTURE, mode);
      turn(editor);
      const size = { widthEmu: 120 * EMU, heightEmu: 60 * EMU };
      run(editor, { type: 'setImageProperties', wrap: 'inline', ...size });
      expect(await effect(editor)).toEqual({ l: 0, t: 30, r: 0, b: 30 });
      expect(shown(editor)).toBeCloseTo(120, 4);
    });
  });
}

for (const mode of [11, 14, 15]) {
  test(`in mode ${mode}, a quarter turn takes its turned box and leaves the effect`, async () => {
    const editor = await select(INLINE_PICTURE, mode);
    turn(editor);
    expect(await effect(editor)).toBeNull();
    expect(shown(editor)).toBeCloseTo(100, 4);
    expect(line(editor).box.height).toBeGreaterThanOrEqual(100);
  });

  test(`in mode ${mode}, a turned picture that enters the line keeps its effect`, async () => {
    const editor = await select(PICTURE, mode);
    const before = await effect(editor);
    turn(editor);
    run(editor, { type: 'setImageWrapType', target: 'inline' });
    expect(await effect(editor)).toEqual(before);
    expect(shown(editor)).toBeCloseTo(100, 4);
  });

  // A quarter turn puts the picture exactly in its turned box, so the sides hold other room.
  test(`in mode ${mode}, a crop to an exact square and back keeps the room of the file`, async () => {
    const side = 20 * EMU;
    const drawing = withEffect(`l="0" t="${side}" r="0" b="${side}"`);
    const editor = await select(drawing.replace('<a:xfrm>', '<a:xfrm rot="5400000">'), mode);
    const crop = { left: 40, top: 0, right: 0, bottom: 0 };
    run(editor, { type: 'setImageProperties', crop });
    expect(await effect(editor)).toEqual(QUARTER);
    run(editor, { type: 'setImageProperties', crop: { ...crop, left: 0 } });
    expect(await effect(editor)).toEqual(QUARTER);
  });

  describe(`in mode ${mode}, a picture with a tilt of 30 degrees`, () => {
    const tilted = (drawing: string) => drawing.replace('<a:xfrm>', '<a:xfrm rot="1800000">');
    /** The room of 100 by 60 pt at 30 degrees, past its extent. */
    const room = overhang(100, 60, 30);
    const sides = (extra = 0) => {
      const emu = (value: number) => Math.round((value + extra) * EMU);
      return `l="${emu(room.x)}" t="${emu(room.y)}" r="${emu(room.x)}" b="${emu(room.y)}"`;
    };
    const expectRoom = async (editor: DocxEditorInstance, x: number, y: number) => {
      const found = (await effect(editor))!;
      for (const side of [found.l, found.r]) expect(side).toBeCloseTo(x, 3);
      for (const side of [found.t, found.b]) expect(side).toBeCloseTo(y, 3);
    };

    test('swaps its room with a quarter turn, and gets it back with the next', async () => {
      const editor = await select(tilted(withEffect(sides())), mode);
      turn(editor);
      await expectRoom(editor, room.y, room.x);
      const { width } = line(editor).drawings![0]!.paintBounds;
      expect(width).toBeCloseTo(60 + 2 * room.y, 1);
      turn(editor);
      await expectRoom(editor, room.x, room.y);
      turn(editor, 'rotateCCW');
      await expectRoom(editor, room.y, room.x);
    });

    test('keeps the room of an effect on a turn', async () => {
      const editor = await select(tilted(withEffect(sides(3))), mode);
      turn(editor);
      await expectRoom(editor, room.y + 3, room.x + 3);
    });

    test('gets its room on a turn where the file has none', async () => {
      const editor = await select(tilted(INLINE_PICTURE), mode);
      turn(editor);
      await expectRoom(editor, room.y, room.x);
    });

    test('keeps its room through a crop after a turn', async () => {
      const editor = await select(tilted(withEffect(sides())), mode);
      turn(editor);
      const crop = { left: 40, top: 0, right: 0, bottom: 0 };
      run(editor, { type: 'setImageProperties', crop });
      const square = overhang(60, 60, 30);
      await expectRoom(editor, square.y, square.x);
      run(editor, { type: 'setImageProperties', crop: { ...crop, left: 0 } });
      await expectRoom(editor, room.y, room.x);
    });

    test('swaps its room as a floating picture too', async () => {
      const floating = tilted(
        PICTURE.replace(/<wp:effectExtent [^>]*>/, '').replace(
          /(<wp:extent [^>]*>)/,
          `$1<wp:effectExtent ${sides()}/>`
        )
      );
      const editor = await select(floating, mode);
      turn(editor);
      await expectRoom(editor, room.y, room.x);
    });
  });
}
