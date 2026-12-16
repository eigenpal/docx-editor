/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A long document with one comment on its last paragraph, and an unused part large enough that
// the editor lays its pages out over several tasks. `commentRangeStart` (CT_MarkupRange;
// ECMA-376 Part 1, 17.13.4.4) and `comment` (CT_Comment; 17.13.4.2).

import { strToU8, zipSync } from 'fflate';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const COMMENTS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments';

export function lateCommentDocx({ split = false, extra = 0, count = 400 } = {}): Uint8Array {
  // A range can start on a continuation page of the same paragraph (p, CT_P,
  // ECMA-376 Part 1, 17.3.1.22). Its end and reference share the comment ID
  // (commentRangeEnd, CT_MarkupRange, 17.13.4.3 and commentReference, CT_Markup, 17.13.4.5).
  const prefix = split ? '<w:r><w:t>' + 'word '.repeat(1800) + '</w:t></w:r>' : '';
  const paragraphs: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const text = `<w:r><w:t>Paragraph ${index} with some words</w:t></w:r>`;
    paragraphs.push(
      index === count - 1
        ? `<w:p>${prefix}<w:commentRangeStart w:id="1"/>${text}<w:commentRangeEnd w:id="1"/>` +
            '<w:r><w:commentReference w:id="1"/></w:r></w:p>'
        : `<w:p>${text}</w:p>`
    );
  }
  const comments = ['Late note.'];
  for (let id = 2; id <= extra + 1; id++) {
    paragraphs.push(
      `<w:p><w:commentRangeStart w:id="${id}"/><w:r><w:t>Target ${id}</w:t></w:r>` +
        `<w:commentRangeEnd w:id="${id}"/><w:r><w:commentReference w:id="${id}"/></w:r></w:p>`
    );
    comments.push(`Note ${id}. ${'Long reply. '.repeat(id)}`);
  }
  return reviewDocument(paragraphs.join(''), comments);
}

export function reviewDocument(body: string, comments: string[] = []): Uint8Array {
  const filler: string[] = [];
  for (let line = 1, total = 0; comments.length && total < 700 * 1024; line += 1) {
    const text = `<l>filler line ${line} carrying a little ordinary sentence text.</l>`;
    filler.push(text);
    total += text.length;
  }
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>' +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId2" Type="${COMMENTS_REL}" Target="comments.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}<w:sectPr/></w:body></w:document>`
    ),
    'word/comments.xml': strToU8(
      `<w:comments xmlns:w="${W}">` +
        comments
          .map(
            (text, index) =>
              `<w:comment w:id="${index + 1}" w:author="Reviewer"><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:comment>`
          )
          .join('') +
        '</w:comments>'
    ),
    ...(filler.length
      ? { 'customXml/item1.xml': strToU8(`<filler>${filler.join('')}</filler>`) }
      : {}),
  });
}

/** The comment card's anchor in the editor's own placements, as a string a test can compare. */
export function freshAnchor(editor: {
  getReviewItems(): readonly { kind: string; anchorY: number | null; pageIndex: number | null }[];
}): string {
  const card = editor.getReviewItems().find((item) => item.kind === 'comment');
  return `${card?.pageIndex ?? 'none'}:${card?.anchorY ?? 'none'}`;
}
