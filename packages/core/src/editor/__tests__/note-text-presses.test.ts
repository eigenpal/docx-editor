// Presses on the text of a footnote that is not open (`w:footnote`, CT_FtnEdn, ECMA-376 Part
// 1, 17.11.10).
//
// - A double click from the body opens the note and selects the word under the pointer. The
//   first press opens the note; the second press continues the same click run.
// - A right-click on a REF field result in note text (`w:fldSimple`, CT_SimpleField,
//   17.16.19; REF, 17.16.5.51) opens the note with the caret at the field, so the document
//   menu answers it with Update field. A right-click on plain note text keeps the note menu.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import { NOTE_FIELD_PRESS_ATTRIBUTE, noteMenuScopeOf } from '../note-context-menu.ts';
import type { ParagraphFragmentRecord, StyleSpanRecord } from '@docx-editor.dev/core/layout';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';

function noteDoc(): Uint8Array {
  const body =
    `<w:p><w:bookmarkStart w:id="1" w:name="Target"/><w:r><w:t>New name</w:t></w:r>` +
    `<w:bookmarkEnd w:id="1"/><w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr>` +
    `<w:footnoteReference w:id="1"/></w:r></w:p>`;
  const footnotes =
    `<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>` +
    `<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>` +
    `<w:footnote w:id="1"><w:p><w:r><w:footnoteRef/><w:t xml:space="preserve"> Noted word: </w:t></w:r>` +
    `<w:fldSimple w:instr=" REF Target "><w:r><w:t>OLD NAME</w:t></w:r></w:fldSimple></w:p></w:footnote>`;
  const type = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        `<Override PartName="/word/document.xml" ContentType="${type}.document.main+xml"/>` +
        `<Override PartName="/word/footnotes.xml" ContentType="${type}.footnotes+xml"/>` +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rIdFn" Type="${R}/footnotes" Target="footnotes.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${body}<w:sectPr/></w:body></w:document>`
    ),
    'word/footnotes.xml': strToU8(`<w:footnotes xmlns:w="${W}">${footnotes}</w:footnotes>`),
  });
}

const mounted: PaginatedSurface[] = [];
afterEach(() => {
  for (const surface of mounted.splice(0)) surface.destroy();
  document.body.replaceChildren();
});

function mount(): { surface: PaginatedSurface; pages: HTMLElement } {
  const container = document.createElement('div');
  document.body.append(container);
  const result = mountPaginatedSurface(container, noteDoc(), { scale: 1 });
  if (!result.ok) throw new Error(`${result.reason}: ${result.detail ?? ''}`);
  mounted.push(result.surface);
  const pages = container.querySelector<HTMLElement>('.docx-pages')!;
  // happy-dom has no layout: with the pages layer at the client origin and scale 1, a client
  // point is a sheet point.
  Object.defineProperty(pages, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({ left: 0, top: 0, right: 2000, bottom: 4000, width: 2000, height: 4000 }),
  });
  pages.focus();
  return { surface: result.surface, pages };
}

function note(surface: PaginatedSurface) {
  for (const page of surface.layout().pages) {
    const found = page.footnotes?.notes.find((entry) => entry.scopeId === 'footnote:1');
    if (found) return found;
  }
  throw new Error('footnote 1 is not painted');
}

function noteParagraph(surface: PaginatedSurface): ParagraphFragmentRecord {
  return note(surface).fragments.find(
    (block): block is ParagraphFragmentRecord => block.kind === 'paragraph'
  )!;
}

/** The sheet point in the middle of the first span of the note that `pick` chooses. */
function spanPoint(surface: PaginatedSurface, pick: (span: StyleSpanRecord) => boolean) {
  const line = noteParagraph(surface).lines[0]!;
  const span = line.spans.find(pick);
  if (!span) throw new Error('no such span in the note');
  const { box } = note(surface);
  return {
    x: box.x + span.box.x + span.box.width / 2,
    y: box.y + line.box.y + line.box.height / 2,
    span,
  };
}

const pointer = (type: string, point: { x: number; y: number }, button = 0) =>
  new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    button,
    buttons: type === 'pointerup' ? 0 : button === 2 ? 2 : 1,
    pointerId: 1,
    pointerType: 'mouse',
    clientX: point.x,
    clientY: point.y,
  });

function click(target: HTMLElement, point: { x: number; y: number }): void {
  target.dispatchEvent(pointer('pointerdown', point));
  target.dispatchEvent(pointer('pointerup', point));
}

/** A right-click: the press, then the `contextmenu` the browser sends for it. */
function rightClick(target: HTMLElement, point: { x: number; y: number }): MouseEvent {
  target.dispatchEvent(pointer('pointerdown', point, 2));
  const menu = new MouseEvent('contextmenu', {
    bubbles: true,
    cancelable: true,
    button: 2,
    clientX: point.x,
    clientY: point.y,
  });
  // The note menu reads the press as the adapters do, in the capture phase of the scroller.
  const scope = noteMenuScopeOf(target, { kind: 'body' });
  target.dispatchEvent(menu);
  target.dispatchEvent(pointer('pointerup', point, 2));
  return Object.assign(menu, { noteMenuScope: scope });
}

/** The painted text of the note, the target of a press on it. */
const noteElement = (pages: HTMLElement): HTMLElement =>
  pages.querySelector<HTMLElement>(
    '[data-docx-note-scope="footnote:1"]:not([data-docx-note-ref])'
  )!;

const plainText = (span: StyleSpanRecord) =>
  !span.projected && !span.fieldAtom && span.text.includes('Noted');

describe('presses on the text of a note that is not open', () => {
  test('a double click from the body opens the note and selects the word', () => {
    const { surface, pages } = mount();
    const point = spanPoint(surface, plainText);
    // A point inside "Noted": the span starts with a space after the note mark.
    const at = { x: point.x - point.span.box.width / 4, y: point.y };
    click(noteElement(pages), at);
    expect(surface.activeScope()).toEqual({ kind: 'note', id: 'footnote:1' });
    click(noteElement(pages), at);
    const { anchor, head } = surface.state().selection;
    const paragraphId = noteParagraph(surface).paragraphId;
    expect(anchor.paragraphId).toBe(paragraphId);
    expect(head.paragraphId).toBe(paragraphId);
    const text = surface.session.storyText({ kind: 'notesPart', noteKind: 'footnote' });
    const from = Math.min(anchor.offset, head.offset);
    const to = Math.max(anchor.offset, head.offset);
    expect(to).toBeGreaterThan(from);
    expect(text).toContain('Noted');
    // The selected word, read from the painted paragraph's own source ranges.
    const words = noteParagraph(surface)
      .lines[0]!.spans.filter((span) => !span.projected)
      .map((span) => ({ ...span.range, text: span.text }));
    const selected = words
      .map((span) =>
        span.text.slice(
          Math.max(0, from - span.start),
          Math.max(0, Math.min(span.text.length, to - span.start))
        )
      )
      .join('');
    expect(selected).toBe('Noted');
  });

  test('a right-click on a field in the note opens the note at the field', () => {
    const { surface, pages } = mount();
    const field = spanPoint(surface, (span) => !!span.fieldAtom);
    const menu = rightClick(noteElement(pages), field);
    // The note menu leaves the press alone; the document menu answers it.
    expect((menu as MouseEvent & { noteMenuScope: string | null }).noteMenuScope).toBeNull();
    expect(menu.defaultPrevented).toBe(false);
    expect(surface.activeScope()).toEqual({ kind: 'note', id: 'footnote:1' });
    expect(surface.fieldUpdateState().atSelection).toBe(true);
    expect(pages.hasAttribute(NOTE_FIELD_PRESS_ATTRIBUTE)).toBe(false);
  });

  test('a right-click on plain note text keeps the note menu', () => {
    const { surface, pages } = mount();
    const menu = rightClick(noteElement(pages), spanPoint(surface, plainText));
    expect((menu as MouseEvent & { noteMenuScope: string | null }).noteMenuScope).toBe(
      'footnote:1'
    );
    expect(surface.activeScope()).toEqual({ kind: 'body' });
  });

  test('a right-click in viewing mode opens no note', () => {
    const { surface, pages } = mount();
    surface.setEditingMode('view');
    const menu = rightClick(
      noteElement(pages),
      spanPoint(surface, (span) => !!span.fieldAtom)
    );
    expect((menu as MouseEvent & { noteMenuScope: string | null }).noteMenuScope).toBe(
      'footnote:1'
    );
    expect(surface.activeScope()).toEqual({ kind: 'body' });
  });
});
