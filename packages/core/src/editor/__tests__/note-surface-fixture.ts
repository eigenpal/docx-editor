// A document with footnotes on a mounted paginated surface, and real pointer presses on it.

import { strToU8, zipSync } from 'fflate';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import type { PaginatedSurfaceOptions } from '../paginated-surface-options.ts';

export const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
export const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
export const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
export const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';

export function noteDoc(noteText = 'Note text', noteCount = 1): Uint8Array {
  const ids = Array.from({ length: noteCount }, (_, index) => index + 1);
  const body =
    `<w:p><w:r><w:t>Body</w:t></w:r>` +
    ids
      .map(
        (id) =>
          `<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr>` +
          `<w:footnoteReference w:id="${id}"/></w:r>`
      )
      .join('') +
    `</w:p>`;
  const footnotes =
    `<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>` +
    `<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>` +
    ids
      .map(
        (id) =>
          `<w:footnote w:id="${id}"><w:p><w:r><w:footnoteRef/><w:t xml:space="preserve">${noteText}</w:t></w:r></w:p></w:footnote>`
      )
      .join('');
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>' +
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

export function mount(
  bytes: Uint8Array,
  options: PaginatedSurfaceOptions = {}
): { surface: PaginatedSurface; container: HTMLElement } {
  const container = document.createElement('div');
  document.body.append(container);
  const result = mountPaginatedSurface(container, bytes, { scale: 1, ...options });
  if (!result.ok) throw new Error(`${result.reason}: ${result.detail ?? ''}`);
  return { surface: result.surface, container };
}

export function mockPagesRect(container: HTMLElement): HTMLElement {
  const pages = container.querySelector<HTMLElement>('.docx-pages')!;
  Object.defineProperty(pages, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      left: 0,
      top: 0,
      right: 1000,
      bottom: 2000,
      width: 1000,
      height: 2000,
      x: 0,
      y: 0,
    }),
  });
  pages.focus();
  return pages;
}

// A point inside the body text area, so a press that is not swallowed can leave a note.
export const BODY_POINT = { clientX: 120, clientY: 100 };

export function press(target: HTMLElement, init: PointerEventInit = {}): PointerEvent {
  const pointer = {
    bubbles: true,
    cancelable: true,
    button: 0,
    pointerId: 1,
    pointerType: 'mouse',
    ...BODY_POINT,
    ...init,
  };
  const event = new PointerEvent('pointerdown', pointer);
  target.dispatchEvent(event);
  target.dispatchEvent(new PointerEvent('pointerup', pointer));
  return event;
}

export const noteRef = (container: HTMLElement, scope = 'footnote:1'): HTMLElement =>
  container.querySelector<HTMLElement>(`[data-docx-note-ref][data-docx-note-scope="${scope}"]`)!;
