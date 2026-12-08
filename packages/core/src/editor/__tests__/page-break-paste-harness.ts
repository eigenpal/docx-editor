// Shared document, press, and outline helpers for the paste-after-page-break tests.
//
// The fixture ends a section with `Last line`, which carries the paragraph-level `w:sectPr`
// (CT_SectPr, ECMA-376 Part 1 §17.6.18). A page break there (`w:br w:type="page"`, CT_Br,
// §17.3.3.1) leaves the caret in the empty section mark after the break.

import { expect } from 'bun:test';
import { caretAt } from '@docx-editor.dev/core/layout';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import type { createDocxEditor } from '../docx-editor.ts';
import type { SemanticPosition } from '../../layout/semantic-interaction.ts';
import { selectCellRectangle } from './paginated-surface-fixtures.ts';
import { stubRect } from './surface-pointer-harness.ts';

type DocxEditorInstance = ReturnType<typeof createDocxEditor>;
type Copied = ReturnType<NonNullable<DocxEditorInstance['surface']>['copyFlavours']>;

const SECT =
  '<w:sectPr><w:type w:val="nextPage"/><w:pgSz w:w="12240" w:h="15840"/>' +
  '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" ' +
  'w:header="708" w:footer="567" w:gutter="0"/></w:sectPr>';
const p = (text: string, pPr = '') =>
  `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}<w:r><w:t>${text}</w:t></w:r></w:p>`;
const cell = (text: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${p(text)}</w:tc>`;
const FORM =
  '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>' +
  '<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
  `<w:tr>${cell('Label 1')}${cell('')}</w:tr><w:tr>${cell('Label 2')}${cell('')}</w:tr></w:tbl>`;

/** A two-row form, a section that ends with `Last line`, and a last section. */
export const PAGE_BREAK_PASTE_BODY =
  FORM + p('Intro') + p('Last line', SECT) + p('Back page') + SECT;

/** The outline after the page break: the break, then the empty section mark. */
export const BROKEN = ['TABLE:2', 'Intro', 'Last line', 'BREAK', 'MARK:', 'Back page'];
/** The outline after the paste: the form on the sheet after the break, before the mark. */
export const PASTED = [
  'TABLE:2',
  'Intro',
  'Last line',
  'BREAK',
  '',
  'TABLE:2',
  'MARK:',
  'Back page',
];

/** The body's top-level blocks: `TABLE:<rows>`, `BREAK`, `MARK:<text>`, or the text. */
export function outline(editor: DocxEditorInstance): string[] {
  const xml = serializeOoxmlPart(editor.surface!.session.part());
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const body = doc.getElementsByTagName('w:body')[0]!;
  return [...body.children]
    .filter((child) => child.localName !== 'sectPr')
    .map((child) => {
      if (child.localName === 'tbl') return `TABLE:${child.getElementsByTagName('w:tr').length}`;
      if (child.getElementsByTagName('w:br').length > 0) return 'BREAK';
      const text = child.textContent ?? '';
      return child.getElementsByTagName('w:sectPr').length > 0 ? `MARK:${text}` : text;
    });
}

/** The pages layer of a mounted editor, with a non-zero origin on screen (happy-dom has none). */
export function pagesLayerOf(container: HTMLElement): HTMLElement {
  const pages = container.querySelector<HTMLElement>('.docx-pages')!;
  stubRect(pages, { left: 100, top: 50 });
  return pages;
}

/** A right-click at a position's painted caret, as a user aims at the caret they see. */
export function rightClickAtCaret(
  editor: DocxEditorInstance,
  pages: HTMLElement,
  at: SemanticPosition
): void {
  const layout = editor.surface!.layout();
  const caret = caretAt(layout, at)!;
  const page = layout.pages[caret.pageIndex]!;
  // The editor paints points at its zoom scale: the painted sheet width over the layout's.
  const sheet = pages.querySelector<HTMLElement>('.docx-page')!;
  const scale = Number.parseFloat(sheet.style.width) / page.box.width;
  pages.dispatchEvent(
    new PointerEvent('pointerdown', {
      bubbles: true,
      cancelable: true,
      button: 2,
      pointerId: 1,
      pointerType: 'mouse',
      clientX: 100 + (page.contentBox.x + caret.x + 0.5) * scale,
      clientY: 50 + (page.contentBox.y + caret.y + caret.height / 2) * scale,
    })
  );
  document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 2 }));
}

/** The id of the body paragraph whose text is `text`. */
export function paragraphWithText(editor: DocxEditorInstance, text: string): string {
  const { session } = editor.surface!;
  const texts = session.bodyText().split('\n');
  const ids = session.paragraphIds();
  expect(texts).toHaveLength(ids.length);
  return ids[texts.indexOf(text)]!;
}

/** Copy the whole form. Returns the flavours the copy writes to the clipboard. */
export function copyForm(editor: DocxEditorInstance): Copied {
  selectCellRectangle(editor.surface!, { row: 0, column: 0 }, { row: 1, column: 1 });
  return editor.surface!.copyFlavours();
}

/** Put a page break at the end of `Last line`. */
export function breakAfterLastLine(editor: DocxEditorInstance): void {
  const last = paragraphWithText(editor, 'Last line');
  editor.surface!.setSelection({
    anchor: { paragraphId: last, offset: 9 },
    head: { paragraphId: last, offset: 9 },
  });
  expect(editor.exec({ type: 'insertBreak', kind: 'page' })).toMatchObject({
    ok: true,
    changed: true,
  });
}

/** A context-menu paste: a right-click at the caret, then the menu's `paste` command. */
export function contextPaste(editor: DocxEditorInstance, pages: HTMLElement, copied: Copied): void {
  rightClickAtCaret(editor, pages, editor.surface!.state().selection.head);
  expect(
    editor.exec({ type: 'paste', text: copied.text, ...(copied.html ? { html: copied.html } : {}) })
  ).toMatchObject({
    ok: true,
    changed: true,
  });
}
