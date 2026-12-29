// A layout of only the first blocks of a story, when the cut is at the end of a section or in it.
//
// `w:contextualSpacing` (CT_OnOff, ECMA-376 Part 1 §17.3.1.9) drops the space after a paragraph
// when the next paragraph has the same style. A `w:sectPr` (CT_SectPr, §17.6.17 and §17.6.18)
// does not stop that comparison. The first paragraph of the next section decides the space, also
// when the pass leaves that paragraph out. Otherwise the end of the section moves when the
// document finishes opening.
//
// The body `w:sectPr` is optional (CT_Body, §17.2.2, has it with `minOccurs="0"`). Without it, a
// prefix that ends at the first section mark has only one section.

import { describe, expect, test } from 'bun:test';
import type { OoxmlPart } from '@docx-editor.dev/core/store';
import { WML_NAMESPACE_URI } from '../../store/package/ooxml-tree.ts';
import {
  createFixedMeasurer,
  createLayoutSession,
  layoutSemanticDocument,
  type SemanticLayoutOptions,
} from '../semantic-layout.ts';
import { paragraphFragmentsOf, type SemanticLayout } from '../semantic-records.ts';
import { anchor, drawings, filler, lineAt } from './anchor-page-fit-fixtures.ts';
import { layoutContext, load } from './anchored-drawing-test-fixtures.ts';

/** The content height of the page, and the parts of the paragraph that ends the section. */
const PAGE = 648;
const LINE = 14;
const PICTURE = 50;
const AFTER = 10;
/** The authored offset of the picture. It puts the picture past the bottom margin. */
const OFFSET = 60;
const SHEET =
  '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" ' +
  'w:bottom="1440" w:left="1440" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr>';

const text = (value: string, style?: string) =>
  `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}<w:r><w:t>${value}</w:t></w:r></w:p>`;

/** The blocks of the first section: a line, and the paragraph that holds the section mark. */
const FIRST_SECTION = 2;

/**
 * The first section ends with a square picture and a page break. The picture can move up to end
 * at the bottom margin only when the line and the space after it fit above the picture. The page
 * has room for the line, but not for the space after.
 */
const story = (nextStyle?: string, bodySection = SHEET) =>
  load(
    `<w:document xmlns:w="${WML_NAMESPACE_URI}"` +
      ' xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"' +
      ' xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"' +
      ' xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"' +
      ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>' +
      filler(PAGE - LINE - PICTURE - AFTER / 2) +
      `<w:p><w:pPr><w:spacing w:before="0" w:after="${AFTER * 20}"/><w:contextualSpacing/>${SHEET}</w:pPr>` +
      `${anchor({ y: OFFSET, height: PICTURE })}<w:r><w:br w:type="page"/></w:r></w:p>` +
      text('next', nextStyle) +
      text('end') +
      `${bodySection}</w:body></w:document>`
  );

let revision = 0;
const lay = (part: OoxmlPart, options: Partial<SemanticLayoutOptions> = {}) =>
  layoutSemanticDocument(part, ++revision, {
    compatibilityMode: 15,
    measurer: createFixedMeasurer(6, LINE),
    inlineDrawingLayout: layoutContext(part),
    ...options,
  });

/** The picture that ends the first section, and the page and box of both of its paragraphs. */
const firstSection = (layout: SemanticLayout) => ({
  picture: drawings(layout)[0],
  paragraphs: layout.pages
    .flatMap((page, index) => paragraphFragmentsOf(page).map(({ box }) => ({ page: index, box })))
    .slice(0, FIRST_SECTION),
});

const LIFTED = { page: 0, y: PAGE - PICTURE };
const MOVED = { page: 1, y: OFFSET };

describe('a layout of only the first section', () => {
  for (const [name, style, picture, bodySection] of [
    ['the same style keeps the picture on the first page', undefined, LIFTED, SHEET],
    ['another style moves the picture to the next page', 'Other', MOVED, SHEET],
    ['the same style, with no body section properties', undefined, LIFTED, ''],
    ['another style, with no body section properties', 'Other', MOVED, ''],
  ] as const) {
    test(`${name}, as in the full story`, () => {
      const part = story(style, bodySection);
      const full = lay(part);
      expect(firstSection(full).picture).toEqual(picture);
      // A document that opens in parts, and a round of the footnote search.
      for (const cut of ['bodyBlockLimit', 'noteRoundBlockLimit'] as const) {
        const prefix = lay(part, { [cut]: FIRST_SECTION });
        expect(lineAt(full, 'next')).not.toBeNull();
        expect(lineAt(prefix, 'next')).toBeNull();
        expect(firstSection(prefix)).toEqual(firstSection(full));
      }
    });

    test(`${name}, while the document opens`, () => {
      const part = story(style, bodySection);
      const full = lay(part);
      const session = createLayoutSession();
      for (const bodyBlockLimit of [FIRST_SECTION, FIRST_SECTION + 1]) {
        const prefix = lay(part, { session, bodyBlockLimit });
        expect(firstSection(prefix)).toEqual(firstSection(full));
      }
      const opened = lay(part, { session });
      expect(firstSection(opened)).toEqual(firstSection(full));
      expect(opened.pages).toHaveLength(full.pages.length);
      for (const value of ['next', 'end'])
        expect(lineAt(opened, value)).toEqual(lineAt(full, value));
    });
  }
});

/** The space before and after each paragraph of {@link plainStory}. */
const SPACE = 10;
/** Contextual paragraphs, one for each style. `marked` holds the first section mark. */
const plainStory = (styles: readonly string[], marked?: number) =>
  load(
    `<w:document xmlns:w="${WML_NAMESPACE_URI}"><w:body>` +
      styles
        .map(
          (style, index) =>
            `<w:p><w:pPr><w:pStyle w:val="${style}"/>` +
            `<w:spacing w:before="${SPACE * 20}" w:after="${SPACE * 20}"/><w:contextualSpacing/>` +
            `${index === marked ? SHEET : ''}</w:pPr><w:r><w:rPr><w:sz w:val="22"/></w:rPr><w:t>line ${index}</w:t></w:r></w:p>`
        )
        .join('') +
      `${SHEET}</w:body></w:document>`
  );

const paragraphBoxes = (layout: SemanticLayout) =>
  layout.pages.flatMap((page, index) =>
    paragraphFragmentsOf(page).map(({ box }) => ({ page: index, box }))
  );

describe('a cut between two paragraphs of the first section', () => {
  for (const [sections, marked] of [
    ['one section', undefined],
    ['two sections', 2],
  ] as const) {
    for (const [name, styles, spaceAfter] of [
      ['drops the space before the same style', ['Item', 'Item', 'Item', 'Item'], 0],
      ['keeps the space before another style', ['Item', 'Item', 'Other', 'Item'], SPACE],
    ] as const) {
      test(`${name}, ${sections}`, () => {
        const part = plainStory(styles, marked);
        const full = paragraphBoxes(lay(part));
        expect(full).toHaveLength(styles.length);
        expect(full[1]!.box.height).toBe(LINE + spaceAfter);
        for (const cut of ['bodyBlockLimit', 'noteRoundBlockLimit'] as const) {
          for (let limit = 1; limit < styles.length; limit += 1) {
            expect(paragraphBoxes(lay(part, { [cut]: limit }))).toEqual(full.slice(0, limit));
          }
        }
        // Each pass resumes from the one before it, and the last pass has no cut.
        const session = createLayoutSession();
        for (let bodyBlockLimit = 1; bodyBlockLimit < styles.length; bodyBlockLimit += 1) {
          expect(paragraphBoxes(lay(part, { session, bodyBlockLimit }))).toEqual(
            full.slice(0, bodyBlockLimit)
          );
        }
        expect(paragraphBoxes(lay(part, { session }))).toEqual(full);
      });
    }

    test(`follows an edit of the first paragraph after the cut, ${sections}`, () => {
      const session = createLayoutSession();
      const same = plainStory(['Item', 'Item', 'Item', 'Item'], marked);
      const other = plainStory(['Item', 'Item', 'Other', 'Item'], marked);
      for (const part of [same, other, same]) {
        const prefix = paragraphBoxes(lay(part, { session, bodyBlockLimit: 2 }));
        expect(prefix).toEqual(paragraphBoxes(lay(part)).slice(0, 2));
      }
    });
  }

  test('adds no work to the paragraphs of the earlier passes', () => {
    const count = 40;
    const part = plainStory(Array.from({ length: count }, () => 'Item'));
    const session = createLayoutSession();
    const placed: number[] = [];
    for (let bodyBlockLimit = 10; bodyBlockLimit <= count; bodyBlockLimit += 10) {
      lay(part, { session, bodyBlockLimit });
      placed.push(session.stats.placed);
    }
    // The last paragraph of a prefix keeps its spacing, so the next pass does not place it again.
    expect(placed).toEqual([10, 10, 10, 10]);
  });
});
