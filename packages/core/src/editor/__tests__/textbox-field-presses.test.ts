// Right-clicks on fields in a body text box (`w:txbxContent`, CT_TxbxContent, ECMA-376 Part 1,
// 20.4.2.38) and in a footnote (`w:footnote`, CT_FtnEdn, 17.11.10), across story changes.
//
// - A right-click on a REF field result (17.16.5.51; `w:fldSimple`, CT_SimpleField, 17.16.19)
//   in a box that is not being edited enters the box with the caret at the field, so the
//   document menu answers it with Update field. It does so from the body and from an open
//   footer (CT_HdrFtr, 17.10.3).
// - A right-click on plain box text keeps the selection, so the menu acts on it.
// - A right-click on a field in a note while a box is being edited leaves the box and opens
//   the note at the field.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import { noteMenuScopeOf } from '../note-context-menu.ts';
import { textboxDrawingOnPage } from '../../layout/textbox-drawing-records.ts';
import type { ParagraphFragmentRecord, StyleSpanRecord } from '@docx-editor.dev/core/layout';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const WPS = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
const WML = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const p = (inner: string) => `<w:p>${inner}</w:p>`;
const ref = (cached: string) => `<w:fldSimple w:instr=" REF Target ">${run(cached)}</w:fldSimple>`;

const box =
  `<w:r><w:drawing xmlns:wp="${WP}" xmlns:a="${A}" xmlns:wps="${WPS}">` +
  '<wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="4114800" cy="457200"/>' +
  '<wp:docPr id="504" name="Text Box 504"/>' +
  `<a:graphic><a:graphicData uri="${WPS}"><wps:wsp><wps:cNvSpPr txBox="1"/>` +
  '<wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="4114800" cy="457200"/></a:xfrm>' +
  '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></wps:spPr>' +
  `<wps:txbx><w:txbxContent>${p(run('Box field: ') + ref('OLD BOX'))}</w:txbxContent></wps:txbx>` +
  '<wps:bodyPr/></wps:wsp></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';

function docx(): Uint8Array {
  const body =
    p(
      `<w:bookmarkStart w:id="1" w:name="Target"/>${run('New name')}<w:bookmarkEnd w:id="1"/>` +
        `<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="1"/></w:r>`
    ) +
    p(box) +
    p(run('After the box.'));
  const footnotes =
    `<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>` +
    `<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>` +
    `<w:footnote w:id="1"><w:p><w:r><w:footnoteRef/><w:t xml:space="preserve"> Noted word: </w:t></w:r>` +
    `${ref('OLD NOTE')}</w:p></w:footnote>`;
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        `<Override PartName="/word/document.xml" ContentType="${WML}.document.main+xml"/>` +
        `<Override PartName="/word/footnotes.xml" ContentType="${WML}.footnotes+xml"/>` +
        `<Override PartName="/word/footer1.xml" ContentType="${WML}.footer+xml"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}">` +
        `<Relationship Id="rIdFn" Type="${R}/footnotes" Target="footnotes.xml"/>` +
        `<Relationship Id="rIdF" Type="${R}/footer" Target="footer1.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${body}<w:sectPr>` +
        '<w:footerReference w:type="default" r:id="rIdF"/></w:sectPr></w:body></w:document>'
    ),
    'word/footnotes.xml': strToU8(`<w:footnotes xmlns:w="${W}">${footnotes}</w:footnotes>`),
    'word/footer1.xml': strToU8(`<w:ftr xmlns:w="${W}">${p(run('Footer text'))}</w:ftr>`),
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
  const result = mountPaginatedSurface(container, docx(), { scale: 1 });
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

/** The sheet point in the middle of the first span of the box story that `pick` chooses. */
function boxPoint(surface: PaginatedSurface, pick: (span: StyleSpanRecord) => boolean) {
  const page = surface.layout().pages[0]!;
  const drawing = textboxDrawingOnPage(page, boxId())!;
  const story = drawing.textboxStory;
  const paragraph = story.fragments.find(
    (block): block is ParagraphFragmentRecord => block.kind === 'paragraph'
  )!;
  const line = paragraph.lines[0]!;
  const span = line.spans.find(pick)!;
  const x = page.contentBox.x + drawing.x + story.contentOffset.x;
  const y = page.contentBox.y + drawing.y + story.contentOffset.y;
  return {
    x: x + span.box.x + span.box.width / 2,
    y: y + line.box.y + line.box.height / 2,
    span,
  };
}

/** The sheet point in the middle of the REF field of footnote 1. */
function noteFieldPoint(surface: PaginatedSurface) {
  for (const page of surface.layout().pages) {
    const note = page.footnotes?.notes.find((entry) => entry.scopeId === 'footnote:1');
    if (!note) continue;
    const paragraph = note.fragments.find(
      (block): block is ParagraphFragmentRecord => block.kind === 'paragraph'
    )!;
    const line = paragraph.lines[0]!;
    const span = line.spans.find((entry) => !!entry.fieldAtom)!;
    return {
      x: note.box.x + span.box.x + span.box.width / 2,
      y: note.box.y + line.box.y + line.box.height / 2,
    };
  }
  throw new Error('footnote 1 is not painted');
}

const boxElement = (pages: HTMLElement): HTMLElement =>
  pages.querySelector<HTMLElement>('.docx-drawing-textbox')!;
const boxId = (): string =>
  document.querySelector<HTMLElement>('.docx-drawing-textbox')!.dataset.drawingNodeId!;
const noteElement = (pages: HTMLElement): HTMLElement =>
  pages.querySelector<HTMLElement>(
    '[data-docx-note-scope="footnote:1"]:not([data-docx-note-ref])'
  )!;
const plainText = (span: StyleSpanRecord) => !span.fieldAtom && span.text.includes('Box');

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

/** A right-click: the press, then the `contextmenu` the browser sends for it. */
function rightClick(target: HTMLElement, point: { x: number; y: number }) {
  target.dispatchEvent(pointer('pointerdown', point, 2));
  const menu = new MouseEvent('contextmenu', {
    bubbles: true,
    cancelable: true,
    button: 2,
    clientX: point.x,
    clientY: point.y,
  });
  // The note menu reads the press as the adapters do, before the engine sees the event.
  const noteMenuScope = noteMenuScopeOf(target, null);
  target.dispatchEvent(menu);
  target.dispatchEvent(pointer('pointerup', point, 2));
  return { menu, noteMenuScope };
}

describe('a right-click on a field in a text box that is not being edited', () => {
  test('enters the box with the caret at the field, from the body', () => {
    const { surface, pages } = mount();
    expect(surface.activeScope()).toEqual({ kind: 'body' });
    const point = boxPoint(surface, (span) => !!span.fieldAtom);
    const { menu } = rightClick(boxElement(pages), point);
    expect(menu.defaultPrevented).toBe(false);
    expect(surface.activeScope()).toMatchObject({ kind: 'frame', drawingNodeId: boxId() });
    const { anchor, head } = surface.state().selection;
    expect(anchor).toEqual(head);
    expect(anchor.offset).toBeGreaterThanOrEqual(point.span.range.start);
    expect(anchor.offset).toBeLessThanOrEqual(point.span.range.end);
    expect(surface.fieldUpdateState().atSelection).toBe(true);
  });

  test('enters the box from an open footer, and the footer closes', () => {
    const { surface, pages } = mount();
    expect(surface.enterHeaderFooter({ rId: 'rIdF', pageIndex: 0 })).toBe(true);
    // The body takes no pointer events while the footer is open: the page takes the press.
    const sheet = pages.querySelector<HTMLElement>('.docx-page[data-page-index="0"]')!;
    rightClick(
      sheet,
      boxPoint(surface, (span) => !!span.fieldAtom)
    );
    expect(surface.activeScope()).toMatchObject({ kind: 'frame', drawingNodeId: boxId() });
    expect(surface.fieldUpdateState().atSelection).toBe(true);
  });

  test('enters the box from an open note, with the body caret at the box', () => {
    const { surface, pages } = mount();
    expect(surface.enterNote('footnote:1')).toBe(true);
    const sheet = pages.querySelector<HTMLElement>('.docx-page[data-page-index="0"]')!;
    rightClick(
      sheet,
      boxPoint(surface, (span) => !!span.fieldAtom)
    );
    expect(surface.activeScope()).toMatchObject({ kind: 'frame', drawingNodeId: boxId() });
    expect(surface.fieldUpdateState().atSelection).toBe(true);
    // Leaving the box goes back to the body beside the box, not to the note.
    surface.setActiveScope({ kind: 'body' });
    const hostParagraph = surface.session.paragraphIds()[1];
    expect(surface.state().selection.head.paragraphId).toBe(hostParagraph);
  });

  test('keeps the selection on plain box text', () => {
    const { surface, pages } = mount();
    const before = surface.state().selection;
    rightClick(boxElement(pages), boxPoint(surface, plainText));
    expect(surface.activeScope()).toEqual({ kind: 'body' });
    expect(surface.state().selection).toEqual(before);
  });

  test('enters no box in viewing mode', () => {
    const { surface, pages } = mount();
    surface.setEditingMode('view');
    rightClick(
      boxElement(pages),
      boxPoint(surface, (span) => !!span.fieldAtom)
    );
    expect(surface.activeScope()).toEqual({ kind: 'body' });
  });
});

describe('a right-click on a note field while a text box is being edited', () => {
  test('leaves the box and opens the note at the field', () => {
    const { surface, pages } = mount();
    rightClick(
      boxElement(pages),
      boxPoint(surface, (span) => !!span.fieldAtom)
    );
    expect(surface.activeScope()).toMatchObject({ kind: 'frame' });
    const { noteMenuScope } = rightClick(noteElement(pages), noteFieldPoint(surface));
    // The note menu leaves the press alone; the document menu answers it.
    expect(noteMenuScope).toBeNull();
    expect(surface.activeScope()).toEqual({ kind: 'note', id: 'footnote:1' });
    expect(surface.fieldUpdateState().atSelection).toBe(true);
    // Escape from the note goes to the body, not into the box that was left.
    surface.exitNote?.();
    expect(surface.activeScope()).toEqual({ kind: 'body' });
  });
});
