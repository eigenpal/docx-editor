// A position is a base and an offset on each axis (CT_PosH and CT_PosV, ECMA-376 Part 1,
// 20.4.2.10 and 20.4.2.11). A command that gives a picture the position it already has is not
// an edit: it adds no undo step and keeps the paragraph that holds the anchor.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import type { EditorCommand } from '../../contracts/editor.ts';
import type { DocxEditorInstance } from '../docx-editor.ts';
import { EMU, saved } from './shape-selection-fixture.ts';
import {
  PICTURE,
  VML_BOX,
  body,
  editors,
  open,
  selectFirstDrawing,
} from './drawing-paste-fixture.ts';

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.replaceChildren();
});

const MC = 'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"';
const alternate = (run: string) =>
  run.replace(
    /<w:drawing>.*<\/w:drawing>/,
    (drawing) =>
      `<mc:AlternateContent ${MC}><mc:Choice Requires="wps">${drawing}</mc:Choice>` +
      `<mc:Fallback>${drawing}</mc:Fallback></mc:AlternateContent>`
  );
const axes = (h: string, v: string) =>
  PICTURE.replace(
    /<wp:positionH.*<\/wp:positionV>/,
    `<wp:positionH relativeFrom="column">${h}</wp:positionH>` +
      `<wp:positionV relativeFrom="paragraph">${v}</wp:positionV>`
  );
const offset = (points: number) => `<wp:posOffset>${points * EMU}</wp:posOffset>`;
const PLACED = axes(offset(20), offset(-15));
const SIMPLE = PLACED.replace(/simplePos="0"/, 'simplePos="true"').replace(
  /<wp:simplePos [^>]*\/>/,
  `<wp:simplePos y="${40 * EMU}" x="${30 * EMU}"/>`
);
const LEAD = '<w:p><w:r><w:t>Text above the anchor paragraph.</w:t></w:r></w:p>'.repeat(3);

type Position = Omit<Extract<EditorCommand, { type: 'setImagePosition' }>, 'type'>;
const move = (editor: DocxEditorInstance, position: Position) =>
  editor.exec({ type: 'setImagePosition', ...position });

const drawingOf = (editor: DocxEditorInstance) =>
  editor.surface!.layout().pages[0]!.anchoredDrawings![0]!;
const reselect = (editor: DocxEditorInstance) =>
  selectFirstDrawing(editor, drawingOf(editor).drawingNodeId);

async function select(drawing: string): Promise<DocxEditorInstance> {
  const { editor } = await open(LEAD + body(drawing));
  reselect(editor);
  return editor;
}

/** The position that the snapshot gives, as the values of a command. */
function placed(editor: DocxEditorInstance): Position {
  const { mode: _, ...position } = editor.snapshot().image!.position!;
  return position;
}

const DRAWINGS = {
  // The top of the picture is over the text of an earlier paragraph.
  'a floating picture': PLACED,
  'a picture whose offsets have leading zeros': PLACED.replace(
    /<wp:posOffset>(-?)/g,
    '<wp:posOffset>$100'
  ),
  'a picture in alternate content': alternate(PLACED),
  'a picture with page coordinates': SIMPLE,
  'a picture with page coordinates and spaces in the flag': SIMPLE.replace(
    'simplePos="true"',
    'simplePos=" 1 "'
  ),
  'a legacy text box': VML_BOX.replace(/margin-left:.*?margin-top:.*?;/, 'left:20.0pt;top:10pt;'),
};

for (const [name, drawing] of Object.entries(DRAWINGS)) {
  describe(name, () => {
    test('keeps the undo history and the file when the position stays the same', async () => {
      const editor = await select(drawing);
      const before = await saved(editor);
      const same = placed(editor);
      expect(same.horizontalEmu).toBeDefined();
      expect(same.verticalEmu).toBeDefined();
      for (const position of [
        same,
        { horizontalEmu: same.horizontalEmu },
        { verticalEmu: same.verticalEmu },
      ]) {
        expect(move(editor, position)).toEqual({ ok: true, changed: false });
        expect(editor.can({ type: 'undo' }).ok).toBe(false);
      }
      expect(await saved(editor)).toBe(before);
    });

    test('takes a real move as one undo step', async () => {
      const editor = await select(drawing);
      const before = await saved(editor);
      const horizontalEmu = placed(editor).horizontalEmu! + 5 * EMU;
      expect(move(editor, { horizontalEmu })).toEqual({ ok: true, changed: true });
      expect(move(editor, { horizontalEmu })).toEqual({ ok: true, changed: false });
      reselect(editor);
      expect(placed(editor).horizontalEmu).toBe(horizontalEmu);
      expect(editor.exec({ type: 'undo' })).toMatchObject({ ok: true, changed: true });
      expect(await saved(editor)).toBe(before);
      expect(editor.can({ type: 'undo' }).ok).toBe(false);
    });
  });
}

test('an offset for an aligned picture is an edit', async () => {
  const editor = await select(axes('<wp:align>left</wp:align>', offset(0)));
  expect(move(editor, { horizontalEmu: 0 })).toEqual({ ok: true, changed: true });
  const xml = await saved(editor);
  expect(xml).not.toContain('<wp:align>');
  expect(move(editor, { horizontalEmu: 0 })).toEqual({ ok: true, changed: false });
});

test('a new base with the same offset is an edit', async () => {
  const editor = await select(PLACED);
  const position = { relativeToH: 'page', horizontalEmu: 20 * EMU } as const;
  expect(move(editor, position)).toEqual({ ok: true, changed: true });
  expect(await saved(editor)).toContain(
    `<wp:positionH relativeFrom="page">${offset(20)}</wp:positionH>`
  );
  expect(move(editor, position)).toEqual({ ok: true, changed: false });
});
