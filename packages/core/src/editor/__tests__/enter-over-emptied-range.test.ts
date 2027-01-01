// Enter over a selection whose removal also removes a comment or a note.
//
// Deleting all the text a comment covers (`w:commentRangeStart`, CT_MarkupRange, ECMA-376 Part 1,
// §17.13.4.4) or a note reference (`w:footnoteReference`, CT_FtnEdnRef, §17.11.14) changes another
// part of the package. The caret still goes to the paragraph that Enter makes.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { createDocxEditor } from '../docx-editor.ts';
import type { PaginatedSurface } from '../paginated-surface.ts';
import { stubReviewModule } from './review-test-module.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006';
const TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const commented = (content: string) =>
  `<w:commentRangeStart w:id="1"/>${content}<w:commentRangeEnd w:id="1"/>` +
  '<w:r><w:commentReference w:id="1"/></w:r>';
const control = (content: string) =>
  `<w:sdt><w:sdtPr><w:text/></w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
const PLACEHOLDER =
  '<w:sdt><w:sdtPr><w:showingPlcHdr/><w:text/></w:sdtPr>' +
  `<w:sdtContent>${run('Hint')}</w:sdtContent></w:sdt>`;
const NOTE = '<w:r><w:footnoteReference w:id="1"/></w:r>';

function file(paragraph: string): Uint8Array {
  const parts = ['comments', 'footnotes'];
  const separators = ['separator', 'continuationSeparator'].map(
    (kind, index) =>
      `<w:footnote w:type="${kind}" w:id="${index - 1}"><w:p><w:r><w:${kind}/></w:r></w:p></w:footnote>`
  );
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Override PartName="/word/document.xml" ContentType="${TYPE}.document.main+xml"/>` +
        parts
          .map(
            (part) => `<Override PartName="/word/${part}.xml" ContentType="${TYPE}.${part}+xml"/>`
          )
          .join('') +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${PACKAGE}/relationships">` +
        parts
          .map((part) => `<Relationship Id="${part}" Type="${R}/${part}" Target="${part}.xml"/>`)
          .join('') +
        '</Relationships>'
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body><w:p>${paragraph}</w:p><w:p>${run('end')}</w:p></w:body></w:document>`
    ),
    'word/comments.xml': strToU8(
      `<w:comments xmlns:w="${W}"><w:comment w:id="1" w:author="Ada"><w:p>${run('Note')}</w:p></w:comment></w:comments>`
    ),
    'word/footnotes.xml': strToU8(
      `<w:footnotes xmlns:w="${W}">${separators.join('')}<w:footnote w:id="1"><w:p>${run('Note')}</w:p></w:footnote></w:footnotes>`
    ),
  });
}

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));

function open(content: string): PaginatedSurface {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: file(content),
    fonts: [],
    author: 'Ada',
    modules: [stubReviewModule()],
  });
  cleanups.push(() => {
    editor.destroy();
    container.remove();
  });
  return editor.surface!;
}

const ENTER = (surface: PaginatedSurface) => surface.splitParagraph();
const PAGE = (surface: PaginatedSurface) => surface.insertPageBreak();

/** Each row: the paragraph, and the end of a selection that starts after `a`. */
const ROWS = [
  ['commented text', run('ab') + commented(run('cd')) + run('ef'), 4],
  ['a commented control', run('ab') + commented(control(run('cd'))) + run('ef'), 4],
  ['a commented placeholder', run('ab') + commented(PLACEHOLDER) + run('ef'), 6],
  ['a note reference', run('abc') + NOTE + run('ef'), 4],
] as const;

test.each(ROWS)('Enter over %s puts the caret in the next paragraph', (_, content, end) => {
  for (const [insert, added, between] of [
    [ENTER, 1, '\n'],
    [PAGE, 2, '\n\f\n'],
  ] as const) {
    const surface = open(content);
    const { session } = surface;
    const before = session.bodyText();
    const paragraphId = session.paragraphIds()[0]!;
    surface.setSelection({
      anchor: { paragraphId, offset: 1 },
      head: { paragraphId, offset: end },
    });
    insert(surface);
    expect(surface.state().selection!.head).toEqual({
      paragraphId: session.paragraphIds()[added]!,
      offset: 0,
    });
    surface.type('Y');
    expect(surface.state().lastRejection).toBeFalsy();
    expect(session.bodyText()).toBe(`a${between}Yef\nend`);
    while (surface.state().canUndo) surface.undo();
    expect(session.bodyText()).toBe(before);
  }
});
