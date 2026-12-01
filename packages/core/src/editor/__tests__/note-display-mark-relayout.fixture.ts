// A footnote whose displayed mark moves with font metrics alone; see
// `note-display-mark-relayout.test.ts`. Shared with the React and Vue banner tests.

import { strToU8, zipSync } from 'fflate';
import { createFixedMeasurer } from '@docx-editor.dev/core/layout';
import type { DocxEditorInstance } from '../docx-editor.ts';
import { updateSurfaceMeasurement } from '../surface-measurement.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const WML = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

const line = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const cite = (text: string, id: number) =>
  `<w:p><w:r><w:t>${text}</w:t></w:r><w:r><w:footnoteReference w:id="${id}"/></w:r></w:p>`;
const footnote = (id: number) =>
  `<w:footnote w:id="${id}"><w:p><w:r><w:footnoteRef/><w:t>Note ${id}.</w:t></w:r></w:p></w:footnote>`;

/**
 * Footnote 1 opens page 1. Footnote 2 follows wide filler, so it sits on page 1 when the text
 * measures narrow and on page 2 when it measures wide. One-line paragraphs after it keep two
 * pages either way.
 */
export function eachPageNoteSource(): Uint8Array {
  const filler = Array.from({ length: 4 }, (_, i) => line(`${i} ${'w'.repeat(150)}`)).join('');
  const tail = Array.from({ length: 6 }, (_, i) => line(`Tail ${i}`)).join('');
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Override PartName="/word/document.xml" ContentType="${WML}.document.main+xml"/>` +
        `<Override PartName="/word/footnotes.xml" ContentType="${WML}.footnotes+xml"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rIdFn" Type="${R}/footnotes" Target="footnotes.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>` +
        cite('First', 1) +
        filler +
        cite('Second', 2) +
        tail +
        `<w:sectPr><w:footnotePr><w:numRestart w:val="eachPage"/></w:footnotePr>` +
        `<w:pgSz w:w="12240" w:h="7200"/>` +
        `<w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720"/></w:sectPr>` +
        `</w:body></w:document>`
    ),
    'word/footnotes.xml': strToU8(
      `<w:footnotes xmlns:w="${W}">` +
        `<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>` +
        footnote(1) +
        footnote(2) +
        `</w:footnotes>`
    ),
  });
}

/** The scope id of the footnote that moves between pages. */
export const MOVING_NOTE = 'footnote:2';

/**
 * Lay the document out again with fixed metrics, as a font that finishes loading does: no
 * revision moves. A width of 3 points puts {@link MOVING_NOTE} on page 1 (mark `2`), and a width
 * of 6 points puts it on page 2 (mark `1`). Both give two pages.
 */
export function measureWith(editor: DocxEditorInstance, charWidth: number): void {
  updateSurfaceMeasurement(editor.surface!, {
    measurer: createFixedMeasurer(charWidth),
    producer: `fixed-${charWidth}`,
    fontAlias: undefined,
    defaultFontFamily: undefined,
  });
}
