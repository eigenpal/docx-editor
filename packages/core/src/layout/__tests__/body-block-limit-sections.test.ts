// A layout of the first blocks shows them on the pages of the whole document. The section the
// limit cuts keeps its own w:sectPr, which comes after the cut (CT_PPr, ECMA-376 Part 1
// §17.6.18). The w:sectPr at the end of the body (§17.6.17) belongs to the last section.

import { describe, expect, test } from 'bun:test';
import { WML_NAMESPACE_URI, readOoxmlPart, type OoxmlPart } from '@docx-editor.dev/core/store';
import { createFixedMeasurer } from '../fixed-measurer.ts';
import { createLayoutSession } from '../layout-session.ts';
import { layoutSemanticDocument } from '../semantic-layout.ts';

const measurer = createFixedMeasurer(6, 14);
const size = (width: number, height: number) =>
  `<w:sectPr><w:pgSz w:w="${width}" w:h="${height}"/>` +
  '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>';
const paragraphs = (count: number) =>
  Array.from({ length: count }, (_, i) => `<w:p><w:r><w:t>Line ${i}</w:t></w:r></w:p>`).join('');
const sectionEnd = (section: string) => `<w:p><w:pPr>${section}</w:pPr></w:p>`;

function load(body: string): OoxmlPart {
  const result = readOoxmlPart(
    `<w:document xmlns:w="${WML_NAMESPACE_URI}"><w:body>${body}</w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

// Blocks 0-119 are portrait and 120-239 are landscape. The last section has small pages.
const part = load(
  paragraphs(119) +
    sectionEnd(size(12240, 15840)) +
    paragraphs(119) +
    sectionEnd(size(15840, 12240)) +
    paragraphs(40) +
    size(8000, 9000)
);
const sizes = (limit?: number, session = createLayoutSession()) =>
  layoutSemanticDocument(part, 1, { measurer, session, bodyBlockLimit: limit }).pages.map(
    (page) => `${page.box.width}x${page.box.height}`
  );

describe('the first blocks of a document with more than one section', () => {
  const whole = sizes();

  for (const [name, limit] of [
    ['inside the first section', 60],
    ['at the end of the first section', 120],
    ['inside the second section', 180],
    ['at the end of the second section', 240],
    ['inside the last section', 260],
  ] as const)
    test(`a cut ${name} keeps the page sizes`, () => {
      const cut = sizes(limit);
      expect(cut.length).toBeGreaterThan(0);
      expect(cut).toEqual(whole.slice(0, cut.length));
    });

  test('a growing limit ends in the layout of the whole document', () => {
    const session = createLayoutSession();
    for (const limit of [60, 120, 180, 260]) sizes(limit, session);
    expect(sizes(undefined, session)).toEqual(whole);
  });
});
