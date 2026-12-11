// A mode change while the preview decodes (issue 2249). The replacement reads the editing mode
// and the attribution before the decode await. If the mode changes before the write, the write
// is refused as stale: an in-place write never lands in suggesting mode, and a proposed
// deletion and insertion (`w:del`, `w:ins`, ECMA-376 Part 1, 17.13.5.14 and 17.13.5.18) never
// lands in editing mode.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { strFromU8 } from 'fflate';
import { createT, en, localizeDisabledReason } from '@docx-editor.dev/i18n';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { validateRasterHeader } from '../../store/package/image-resources.ts';
import { stubReviewModule } from './review-test-module.ts';
import { MODE_CHANGED_REASON } from '../image-byte-command-gates.ts';
import { STALE_INSERT_TARGET_REASON } from '../editor-point-target.ts';
import {
  PNG_B,
  docx,
  drawingsOf,
  firstId,
  open,
  picture,
  replacement,
  saved,
  vmlObject,
} from './embedded-object-fixtures.ts';

const body = async (editor: DocxEditorInstance) =>
  strFromU8((await saved(editor))['word/document.xml']!);

const cases = [
  ['editing', 'suggesting'],
  ['suggesting', 'editing'],
] as const;

describe('a mode change during the decode refuses the object replacement', () => {
  for (const [from, to] of cases)
    test(`${from} to ${to}`, async () => {
      const editor = open(docx([vmlObject()]));
      try {
        expect(editor.exec({ type: 'setEditingMode', mode: from }).ok).toBe(true);
        const before = await body(editor);
        const command = replacement({ drawingNodeId: firstId(editor) });
        expect(editor.canExecuteImageCommand(command).ok).toBe(true);
        const pending = editor.executeImageCommand(command);
        expect(editor.exec({ type: 'setEditingMode', mode: to }).ok).toBe(true);
        expect(await pending).toEqual({ ok: false, code: 'notFound', reason: MODE_CHANGED_REASON });
        expect(await body(editor)).toBe(before);
        // Without the change, the same command writes.
        expect(editor.exec({ type: 'setEditingMode', mode: from }).ok).toBe(true);
        const again = replacement({ drawingNodeId: firstId(editor) });
        expect(await editor.executeImageCommand(again)).toMatchObject({ ok: true });
        const xml = await body(editor);
        expect(xml.includes('<w:ins ')).toBe(from === 'suggesting');
      } finally {
        editor.destroy();
      }
    });
});

describe('a mode change during the decode refuses the tracked picture replacement', () => {
  test('suggesting to editing', async () => {
    const editor = open(docx([picture]));
    try {
      expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
      const target = drawingsOf(editor)[0]!;
      expect(editor.surface!.selectDrawing(target.id, target.paragraphId)).toBe(true);
      const before = await body(editor);
      const command = { type: 'replaceImage', data: PNG_B, mime: 'image/png' } as const;
      expect(editor.canExecuteImageCommand(command).ok).toBe(true);
      const pending = editor.executeImageCommand(command);
      expect(editor.exec({ type: 'setEditingMode', mode: 'editing' }).ok).toBe(true);
      expect(await pending).toEqual({ ok: false, code: 'notFound', reason: MODE_CHANGED_REASON });
      expect(await body(editor)).toBe(before);
    } finally {
      editor.destroy();
    }
  });
});

test('the mode-change reason is translatable', () => {
  const localized = localizeDisabledReason(MODE_CHANGED_REASON, createT(en));
  expect(localized).toBe(en.disabledReason.editingModeChanged);
});

describe('a peer edit during the decode refuses a replacement that names a package revision', () => {
  for (const mode of ['editing', 'suggesting'] as const)
    test(mode, async () => {
      let peer: (() => void) | null = null;
      const editor = createDocxEditor({
        container: document.createElement('div'),
        document: docx([picture], { paragraphs: '<w:p><w:r><w:t>Other</w:t></w:r></w:p>' }),
        imageDecodePort: {
          async decode(bytes, mime) {
            peer?.();
            const header = validateRasterHeader(bytes, mime)!;
            return {
              pixelWidth: header.pixelWidth,
              pixelHeight: header.pixelHeight,
              dpiX: 96,
              dpiY: 96,
            };
          },
        },
        author: 'Reviewer',
        modules: [stubReviewModule()],
      });
      try {
        expect(editor.exec({ type: 'setEditingMode', mode }).ok).toBe(true);
        const target = drawingsOf(editor)[0]!;
        expect(editor.surface!.selectDrawing(target.id, target.paragraphId)).toBe(true);
        const session = editor.surface!.session;
        const revision = session.packageRevision();
        const other = session.paragraphIds().at(-1)!;
        // A peer edit in another paragraph: the selection stays, and the revision moves.
        peer = () => {
          peer = null;
          session.applyTreeOps([
            { op: 'insertText', paragraphId: other, offset: 0, text: 'Z' } as never,
          ]);
        };
        const result = await editor.executeImageCommand({
          type: 'replaceImage',
          data: PNG_B,
          mime: 'image/png',
          expectedPackageRevision: revision,
        });
        expect(result).toEqual({ ok: false, code: 'notFound', reason: 'stale package revision' });
        const xml = await body(editor);
        expect(xml.includes('<w:ins ') || xml.includes('<w:del ')).toBe(false);
      } finally {
        editor.destroy();
      }
    });
});

describe('a picture insert that goes stale during the decode', () => {
  const opened = (peer: { run: (() => void) | null }) =>
    createDocxEditor({
      container: document.createElement('div'),
      document: docx([], { paragraphs: '<w:p><w:r><w:t>Other</w:t></w:r></w:p>' }),
      imageDecodePort: {
        async decode(bytes, mime) {
          const run = peer.run;
          peer.run = null;
          run?.();
          const header = validateRasterHeader(bytes, mime)!;
          return {
            pixelWidth: header.pixelWidth,
            pixelHeight: header.pixelHeight,
            dpiX: 96,
            dpiY: 96,
          };
        },
      },
      author: 'Reviewer',
      modules: [stubReviewModule()],
    });
  const insert = {
    type: 'insertImage',
    data: PNG_B,
    mime: 'image/png',
    widthPoints: 10,
    heightPoints: 5,
  } as const;
  const stale = { ok: false, code: 'notFound', reason: STALE_INSERT_TARGET_REASON };

  test('a peer edit elsewhere reports a stale target, with a translated reason', async () => {
    const peer: { run: (() => void) | null } = { run: null };
    const editor = opened(peer);
    try {
      const session = editor.surface!.session;
      const [first, other] = [session.paragraphIds()[0]!, session.paragraphIds().at(-1)!];
      editor.surface!.setSelection({
        anchor: { paragraphId: first, offset: 2 },
        head: { paragraphId: first, offset: 2 },
      });
      peer.run = () =>
        session.applyTreeOps([
          { op: 'insertText', paragraphId: other, offset: 0, text: 'Z' } as never,
        ]);
      expect(await editor.executeImageCommand(insert)).toEqual(stale);
      expect(localizeDisabledReason(STALE_INSERT_TARGET_REASON, createT(en))).not.toBe(
        STALE_INSERT_TARGET_REASON
      );
    } finally {
      editor.destroy();
    }
  });

  test('a caret moved during the decode reports a stale target', async () => {
    const peer: { run: (() => void) | null } = { run: null };
    const editor = opened(peer);
    try {
      const session = editor.surface!.session;
      const [first, other] = [session.paragraphIds()[0]!, session.paragraphIds().at(-1)!];
      editor.surface!.setSelection({
        anchor: { paragraphId: first, offset: 2 },
        head: { paragraphId: first, offset: 2 },
      });
      peer.run = () =>
        editor.surface!.setSelection({
          anchor: { paragraphId: other, offset: 1 },
          head: { paragraphId: other, offset: 1 },
        });
      expect(await editor.executeImageCommand(insert)).toEqual(stale);
    } finally {
      editor.destroy();
    }
  });
});
