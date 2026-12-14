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

const PARAGRAPHS = 400;

export function lateCommentDocx(): Uint8Array {
  const paragraphs: string[] = [];
  for (let index = 0; index < PARAGRAPHS; index += 1) {
    const text = `<w:r><w:t>Paragraph ${index} with some words</w:t></w:r>`;
    paragraphs.push(
      index === PARAGRAPHS - 1
        ? `<w:p><w:commentRangeStart w:id="1"/>${text}<w:commentRangeEnd w:id="1"/>` +
            '<w:r><w:commentReference w:id="1"/></w:r></w:p>'
        : `<w:p>${text}</w:p>`
    );
  }
  const filler: string[] = [];
  for (let line = 1, total = 0; total < 700 * 1024; line += 1) {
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
      `<w:document xmlns:w="${W}"><w:body>${paragraphs.join('')}<w:sectPr/></w:body></w:document>`
    ),
    'word/comments.xml': strToU8(
      `<w:comments xmlns:w="${W}"><w:comment w:id="1" w:author="Reviewer">` +
        '<w:p><w:r><w:t>Late note.</w:t></w:r></w:p></w:comment></w:comments>'
    ),
    'customXml/item1.xml': strToU8(`<filler>${filler.join('')}</filler>`),
  });
}

/** The comment card's anchor in the editor's own placements, as a string a test can compare. */
export function freshAnchor(editor: {
  getReviewItems(): readonly { kind: string; anchorY: number | null; pageIndex: number | null }[];
}): string {
  const card = editor.getReviewItems().find((item) => item.kind === 'comment');
  return `${card?.pageIndex ?? 'none'}:${card?.anchorY ?? 'none'}`;
}
