// A NUMPAGES field in a footer shows the document's page count. When the count found has more
// digits than the saved result, the footer can wrap onto another line, and the content box of
// every page leaves room for that taller footer.

import { expect, test } from 'bun:test';
import { readOoxmlPart, WML_NAMESPACE_URI } from '../../store/package/ooxml-tree.ts';
import {
  characterHeaderPageToken,
  registerCharacterHeaderPages,
} from '../character-header-pages.ts';
import { createFixedMeasurer } from '../fixed-measurer.ts';
import { withFurniturePageCount } from '../furniture-page-count.ts';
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

function layoutDocument(paragraphs: number, session = createLayoutSession(), revision = 0) {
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
  return layoutSemanticDocument(document, revision, {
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

test('a warm pass under an unchanged page count keeps the previous pages', () => {
  const session = createLayoutSession();
  const cold = layoutDocument(120, session);
  const warm = layoutDocument(120, session, 1);
  expect(warm.pages[0]).toBe(cold.pages[0]);
  expect(warm.pages.at(-1)).toBe(cold.pages.at(-1));
});

test('a warm pass under a shorter page count gives the footer its one line again', () => {
  const session = createLayoutSession();
  layoutDocument(120, session);
  const shorter = layoutDocument(20, session, 1);
  expect(shorter.pages.length).toBeLessThan(10);
  expect(bottomInset(shorter, 0)).toBeCloseTo(MARGIN, 6);
});

test('counted furniture keeps the page-specific header stories of its source', () => {
  const source = {
    titlePage: false,
    evenAndOddHeaders: false,
    headers: new Map(),
    footers: new Map(),
  };
  registerCharacterHeaderPages(source, {
    token: 'styleref',
    reserveHeight: () => 0,
    resolve: () => undefined,
  });
  const counted = withFurniturePageCount(source, 12);
  expect(counted).not.toBe(source);
  expect(characterHeaderPageToken(counted!)).toBe('styleref');
});

test('deleting lines at a digit boundary yields the same footer and page count as reopening', () => {
  const session = createLayoutSession();
  layoutDocument(120, session);
  const edited = layoutDocument(86, session, 1);
  const reopened = layoutDocument(86);
  expect(reopened.pages.length).toBe(9);
  expect(edited.pages.length).toBe(reopened.pages.length);
  expect(bottomInset(edited, 0)).toBeCloseTo(bottomInset(reopened, 0), 6);
  const restored = layoutDocument(120, session, 2);
  expect(restored.pages.length).toBe(layoutDocument(120).pages.length);
  expect(bottomInset(restored, 0)).toBeCloseTo(FOOTER_DISTANCE + 2 * LINE, 6);
  expect(layoutDocument(120, session, 3).pages[0]).toBe(restored.pages[0]);
});
