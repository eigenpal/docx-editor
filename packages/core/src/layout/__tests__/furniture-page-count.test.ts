// A NUMPAGES field in a footer shows the document's page count. When the count found has more
// digits than the saved result, the footer can wrap onto another line, and the content box of
// every page leaves room for that taller footer.

import { expect, test } from 'bun:test';
import { readOoxmlPart, WML_NAMESPACE_URI } from '../../store/package/ooxml-tree.ts';
import { createFixedMeasurer } from '../fixed-measurer.ts';
import { layoutHeaderFooterStory } from '../hf-layout.ts';
import { createLayoutSession } from '../layout-session.ts';
import { layoutSemanticDocument } from '../semantic-layout.ts';

const W = WML_NAMESPACE_URI;
/** 6 pt per character and 14 pt per line at 11 pt; the default 10 pt text scales both. */
const measurer = createFixedMeasurer(6, 14);
const PAGE_HEIGHT = 200;
const MARGIN = 36;
const FOOTER_DISTANCE = 18;
const LINE = (14 * 10) / 11;

function read(xml: string, name: string) {
  const result = readOoxmlPart(xml, { name, contentType: 'application/xml' });
  if (!result.ok) throw Error(result.reason);
  return result.part;
}

/** 72 characters and a one-digit count fit the 400 pt line; two digits wrap. */
const footer = read(
  `<w:ftr xmlns:w="${W}"><w:p><w:r><w:t>${'A'.repeat(72)}</w:t></w:r>` +
    '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> NUMPAGES </w:instrText></w:r>' +
    '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>2</w:t></w:r>' +
    '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p></w:ftr>',
  '/word/footer1.xml'
);

function layoutDocument(paragraphs: number, session = createLayoutSession()) {
  const body = Array.from(
    { length: paragraphs },
    (_, index) => `<w:p><w:r><w:t>Line ${index}</w:t></w:r></w:p>`
  ).join('');
  const document = read(
    `<w:document xmlns:w="${W}"><w:body>${body}<w:sectPr><w:pgSz w:w="9600" w:h="${PAGE_HEIGHT * 20}"/>` +
      `<w:pgMar w:top="${MARGIN * 20}" w:bottom="${MARGIN * 20}" w:left="720" w:right="720" w:footer="${FOOTER_DISTANCE * 20}"/>` +
      '</w:sectPr></w:body></w:document>',
    '/word/document.xml'
  );
  const story = layoutHeaderFooterStory(footer, 400, measurer, 'page-count');
  return layoutSemanticDocument(document, 0, {
    measurer,
    session,
    furniture: {
      titlePage: false,
      evenAndOddHeaders: false,
      headers: new Map(),
      footers: new Map([['default', story]]),
    },
  });
}

const bottomInset = (layout: ReturnType<typeof layoutDocument>, index: number) => {
  const page = layout.pages[index]!;
  return page.box.y + PAGE_HEIGHT - page.contentBox.y - page.contentBox.height;
};

test('a two-digit page count wraps the footer and every content box leaves room for it', () => {
  const layout = layoutDocument(120);
  expect(layout.pages.length).toBeGreaterThanOrEqual(10);
  for (let index = 0; index < layout.pages.length; index += 1)
    expect(bottomInset(layout, index)).toBeCloseTo(FOOTER_DISTANCE + 2 * LINE, 6);
});

test('a one-digit page count keeps the saved one-line footer inside the margin', () => {
  const layout = layoutDocument(20);
  expect(layout.pages.length).toBeLessThan(10);
  expect(bottomInset(layout, 0)).toBeCloseTo(MARGIN, 6);
});

test('a warm session lays the counted footer out the same way again', () => {
  const session = createLayoutSession();
  const cold = layoutDocument(120, session);
  const warm = layoutDocument(120, session);
  expect(warm.pages.length).toBe(cold.pages.length);
  expect(bottomInset(warm, 0)).toBeCloseTo(bottomInset(cold, 0), 6);
});
