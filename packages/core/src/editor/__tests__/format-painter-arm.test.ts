// `copyFormatting` with `arm: true`: the copy that the context menu row runs.
//
// It captures and arms the painter for ONE application, the state a single toolbar press
// leaves, so the next pointer selection receives the formatting. The keyboard chord keeps
// copying without arming, Escape disarms and keeps the capture for `pasteFormatting`, and a
// document that refuses formatting edits gets the copy without the arming.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import { zipSync, strToU8 } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { runToolbarCommand } from '../toolbar-commands.ts';
import { createKeyDownHandler } from '../surface-input.ts';
import type { OoxmlNode } from '@docx-editor.dev/core/store';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

function docx(body: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}` +
        '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/>' +
        '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>' +
        '</w:body></w:document>'
    ),
  });
}

const BOLD = '<w:p><w:r><w:rPr><w:b/><w:sz w:val="48"/></w:rPr><w:t>bold</w:t></w:r></w:p>';
const PLAIN = '<w:p><w:r><w:t>plain</w:t></w:r></w:p>';

function withEditor(run: (editor: DocxEditorInstance) => void): void {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({ container, document: docx(BOLD + PLAIN) });
  if (!editor.surface) throw new Error('surface failed to mount');
  try {
    run(editor);
  } finally {
    editor.destroy();
    container.remove();
  }
}

function select(editor: DocxEditorInstance, paragraph: number, from: number, to: number) {
  const paragraphId = editor.surface!.session.paragraphIds()[paragraph]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: from },
    head: { paragraphId, offset: to },
  });
}

function paragraphsOf(root: OoxmlNode): OoxmlNode[] {
  const paragraphs: OoxmlNode[] = [];
  const walk = (node: OoxmlNode) => {
    if (node.kind === 'paragraph') paragraphs.push(node);
    else if ('children' in node) for (const child of node.children) walk(child as OoxmlNode);
  };
  walk(root);
  return paragraphs;
}

function secondParagraphIsBold(editor: DocxEditorInstance): boolean {
  const second = paragraphsOf(editor.surface!.session.part().root)[1];
  return JSON.stringify(second).includes('"localName":"b"');
}

const mode = (editor: DocxEditorInstance) => editor.surface!.formatPainter.state().mode;

test('an armed copy arms the painter for one application', () => {
  withEditor((editor) => {
    select(editor, 0, 0, 3);
    expect(editor.exec({ type: 'copyFormatting', arm: true })).toEqual({
      ok: true,
      changed: false,
    });
    expect(editor.surface!.formatPainter.state()).toEqual({ mode: 'once', level: 'run' });
    expect(editor.snapshot().formatPainter?.mode).toBe('once');
  });
});

test('Escape disarms an armed copy and keeps the capture for pasteFormatting', () => {
  withEditor((editor) => {
    const onKeyDown = createKeyDownHandler(editor.surface!);
    select(editor, 0, 0, 3);
    editor.exec({ type: 'copyFormatting', arm: true });
    const escape = new KeyboardEvent('keydown', {
      key: 'Escape',
      code: 'Escape',
      cancelable: true,
    });
    onKeyDown(escape);
    expect(escape.defaultPrevented).toBe(true);
    expect(mode(editor)).toBe('off');

    select(editor, 1, 0, 5);
    expect(editor.exec({ type: 'pasteFormatting' })).toMatchObject({ ok: true, changed: true });
    expect(secondParagraphIsBold(editor)).toBe(true);
  });
});

test('the keyboard chord and a plain copy capture without arming', () => {
  withEditor((editor) => {
    const onKeyDown = createKeyDownHandler(editor.surface!);
    select(editor, 0, 0, 3);
    onKeyDown(
      new KeyboardEvent('keydown', {
        key: 'c',
        code: 'KeyC',
        ctrlKey: true,
        altKey: true,
        cancelable: true,
      })
    );
    expect(editor.surface!.formatPainter.state()).toEqual({ mode: 'off', level: 'run' });
    expect(editor.exec({ type: 'copyFormatting' })).toMatchObject({ ok: true });
    expect(mode(editor)).toBe('off');
  });
});

test('a document open for viewing copies without arming', () => {
  withEditor((editor) => {
    select(editor, 0, 0, 3);
    editor.exec({ type: 'setEditingMode', mode: 'viewing' });
    expect(editor.exec({ type: 'copyFormatting', arm: true })).toMatchObject({ ok: true });
    expect(editor.surface!.formatPainter.state()).toEqual({ mode: 'off', level: 'run' });
  });
});

test('a locked painter stays locked and takes the new capture', () => {
  withEditor((editor) => {
    select(editor, 1, 0, 5);
    runToolbarCommand(editor, 'format.painter');
    runToolbarCommand(editor, 'format.painter');
    expect(mode(editor)).toBe('locked');
    select(editor, 0, 0, 3);
    expect(editor.exec({ type: 'copyFormatting', arm: true })).toMatchObject({ ok: true });
    expect(mode(editor)).toBe('locked');
  });
});

test('a toolbar press right after an armed copy stands the painter down', () => {
  withEditor((editor) => {
    select(editor, 0, 0, 3);
    editor.exec({ type: 'copyFormatting', arm: true });
    // The copy opened no double-press window, so this press is not the second half of one.
    runToolbarCommand(editor, 'format.painter');
    expect(mode(editor)).toBe('off');
  });
});

test('an arm that is not a boolean is refused', () => {
  withEditor((editor) => {
    select(editor, 0, 0, 3);
    const command = { type: 'copyFormatting', arm: 'yes' } as unknown as { type: 'copyFormatting' };
    expect(editor.exec(command)).toMatchObject({ ok: false, code: 'invalidArgs' });
    expect(mode(editor)).toBe('off');
  });
});
