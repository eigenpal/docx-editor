// A context-menu paste at the caret after a page break lands after the break.
//
// A page break at the end of a section's last paragraph puts `w:br w:type="page"` (CT_Br,
// ECMA-376 Part 1 §17.3.3.1; ST_BrType `page`, §17.18.4) in a paragraph of its own. The caret
// goes to the empty paragraph that keeps the section's `w:sectPr` (CT_SectPr, §17.6.18). That
// empty mark stays on the sheet the break closed, so the caret paints there. A right-click on
// that caret must keep it in the mark. It used to resolve to the start of the break paragraph,
// so the menu's Paste put the pasted table before the break, and the table split across the
// sheets. The keyboard paste, which does not move the caret, put it after the break.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { docx } from './paginated-surface-fixtures.ts';
import {
  BROKEN,
  PAGE_BREAK_PASTE_BODY,
  PASTED,
  breakAfterLastLine,
  contextPaste,
  copyForm,
  outline,
  pagesLayerOf,
  paragraphWithText,
  rightClickAtCaret,
} from './page-break-paste-harness.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function open(bytes: Uint8Array): { editor: DocxEditorInstance; pages: HTMLElement } {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({ container, document: bytes });
  cleanups.push(() => {
    editor.destroy();
    container.remove();
  });
  return { editor, pages: pagesLayerOf(container) };
}

/** The sheets that paint the page break, and the sheets that paint a table. */
function sheetsOf(editor: DocxEditorInstance): { breaks: number[]; tables: number[] } {
  const pages = editor.surface!.layout().pages;
  const where = (match: (page: (typeof pages)[number]) => boolean) =>
    pages.flatMap((page, index) => (match(page) ? [index] : []));
  return {
    breaks: where((page) =>
      page.fragments.some(
        (fragment) =>
          fragment.kind === 'paragraph' &&
          fragment.lines.some((line) => line.spans.some((span) => span.text.includes('\f')))
      )
    ),
    tables: where((page) => page.fragments.some((fragment) => fragment.kind === 'table')),
  };
}

describe('a context-menu paste at the caret after a page break', () => {
  test('a right-click on the caret keeps it in the empty mark after the break', () => {
    const { editor, pages } = open(docx(PAGE_BREAK_PASTE_BODY));
    breakAfterLastLine(editor);
    expect(outline(editor)).toEqual(BROKEN);
    const caret = editor.surface!.state().selection.head;
    // The press moves the caret: first away, then back onto the painted caret.
    const intro = { paragraphId: paragraphWithText(editor, 'Intro'), offset: 2 };
    rightClickAtCaret(editor, pages, intro);
    expect(editor.surface!.state().selection.head).toEqual(intro);
    rightClickAtCaret(editor, pages, caret);
    expect(editor.surface!.state().selection.head).toEqual(caret);
  });

  test('pastes the table after the break in one undo step, and the file keeps it', async () => {
    const { editor, pages } = open(docx(PAGE_BREAK_PASTE_BODY));
    const copied = copyForm(editor);
    breakAfterLastLine(editor);
    contextPaste(editor, pages, copied);
    expect(outline(editor)).toEqual(PASTED);
    // The source form is on the first sheet with the break; the pasted form is on the next.
    expect(sheetsOf(editor)).toEqual({ breaks: [0], tables: [0, 1] });

    expect(editor.exec({ type: 'undo' })).toMatchObject({ ok: true, changed: true });
    expect(outline(editor)).toEqual(BROKEN);
    expect(editor.exec({ type: 'redo' })).toMatchObject({ ok: true, changed: true });
    expect(outline(editor)).toEqual(PASTED);

    const reopened = open(new Uint8Array(await editor.save())).editor;
    expect(outline(reopened)).toEqual(PASTED);
    expect(sheetsOf(reopened)).toEqual({ breaks: [0], tables: [0, 1] });
  });

  test('a right-click on the break line still moves the caret into the break paragraph', () => {
    const { editor, pages } = open(docx(PAGE_BREAK_PASTE_BODY));
    breakAfterLastLine(editor);
    const onBreak = { paragraphId: paragraphWithText(editor, '\f'), offset: 0 };
    rightClickAtCaret(editor, pages, onBreak);
    expect(editor.surface!.state().selection.head).toEqual(onBreak);
  });
});
