// A blank paragraph with a first-line indent (`w:ind`, CT_Ind, ECMA-376 Part 1 §17.3.1.12) on the
// right of a floating table (`w:tblpPr`, CT_TblPPr, §17.4.57). The line takes the indent again
// from the edge of the passage. The passage holds a blank line when it is at least as wide as the
// indent and as a quarter inch. A paragraph with only a tab (`w:tab`, CT_Empty, §17.3.3.32) needs
// more than the indent.
//
// The standard gives no minimum. The expected limits are captured mode-15 output for a 468pt
// column and a fixed table grid.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlElement, type OoxmlPart } from '../../store/index.ts';
import type { ExclusionZone } from '../drawing-exclusion.ts';
import { createParagraphLayoutCache } from '../layout-cache.ts';
import { narrowRectangularWrapSkip } from '../narrow-wrap-clearance.ts';
import type { PendingLine } from '../paragraph-flow.ts';
import {
  createFixedMeasurer,
  createLayoutSession,
  layoutSemanticDocument,
  type SemanticLayout,
} from '../semantic-layout.ts';
import type { ParagraphFragmentRecord } from '../semantic-records.ts';
import { elevenPointDefaults } from './fixtures/eleven-point-defaults.ts';
import { squareWrapZone } from './float-over-table-harness.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
/** The text column, less `w:rightFromText` and the 15 twips of a right side with no border. */
const ROOM = 9360 - 180 - 15;
/** The table is 40pt tall. */
const TABLE_BOTTOM = 40;

interface Shape {
  /** The passage on the right of the table, in twips. */
  readonly passage: number;
  /** `w:firstLine`, in twips. */
  readonly indent: number;
  readonly fontSize?: number;
  readonly content?: string;
}

const TAB = '<w:r><w:tab/></w:r>';

function part({ passage, indent, fontSize = 11, content = '' }: Shape): OoxmlPart {
  const grid = ROOM - passage;
  const size = `<w:rPr><w:sz w:val="${fontSize * 2}"/></w:rPr>`;
  const table =
    '<w:tbl><w:tblPr><w:tblpPr w:rightFromText="180" w:vertAnchor="text" w:tblpY="1"/>' +
    `<w:tblW w:w="${grid}" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>` +
    `<w:tblGrid><w:gridCol w:w="${grid}"/></w:tblGrid>` +
    '<w:tr><w:trPr><w:trHeight w:val="800" w:hRule="exact"/></w:trPr><w:tc><w:tcPr>' +
    `<w:tcW w:w="${grid}" w:type="dxa"/></w:tcPr><w:p/></w:tc></w:tr></w:tbl>`;
  const tested =
    '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="247" w:lineRule="auto"/>' +
    `<w:ind w:firstLine="${indent}"/>${size}</w:pPr>${content}</w:p>`;
  const read = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body>${table}${tested}` +
      '<w:p><w:r><w:t>Following text</w:t></w:r></w:p></w:body></w:document>',
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!read.ok) throw new Error(read.reason);
  return read.part;
}

const options = {
  measurer: createFixedMeasurer(6, 12),
  styleCascade: elevenPointDefaults(),
  geometry: { width: 468, height: 400, margin: { top: 0, right: 0, bottom: 0, left: 0 } },
  compatibilityMode: 15,
};

/** The tops of the first line of the tested paragraph and of the text after it. */
function tops(layout: SemanticLayout): readonly [number, number] {
  const [tested, following] = layout.pages[0]!.fragments.filter(
    (fragment): fragment is ParagraphFragmentRecord => fragment.kind === 'paragraph'
  );
  return [tested!.lines[0]!.box.y, following!.lines[0]!.box.y];
}
const top = (shape: Shape): number => tops(layoutSemanticDocument(part(shape), 0, options))[0];

const expectBeside = (shape: Shape) => expect(top(shape)).toBeCloseTo(0, 3);
const expectBelow = (shape: Shape) => expect(top(shape)).toBeGreaterThanOrEqual(TABLE_BOTTOM);

describe('a blank paragraph on the right of a floating table', () => {
  for (const indent of [400, 500, 720])
    test(`an indent of ${indent} twips needs a passage of the same width`, () => {
      expectBeside({ passage: indent, indent });
      expectBeside({ passage: indent + 1, indent });
      expectBelow({ passage: indent - 1, indent });
    });

  for (const indent of [0, 300])
    test(`an indent of ${indent} twips needs a passage of a quarter inch`, () => {
      expectBeside({ passage: 360, indent });
      expectBelow({ passage: 359, indent });
    });

  for (const fontSize of [8, 16])
    test(`a mark of ${fontSize}pt does not change the limit`, () => {
      expectBeside({ passage: 720, indent: 720, fontSize });
      expectBelow({ passage: 719, indent: 720, fontSize });
    });

  test('the text after it has no indent and moves below a passage it does not fit', () => {
    const [blank, following] = tops(
      layoutSemanticDocument(part({ passage: 720, indent: 720 }), 0, options)
    );
    expect(blank).toBeCloseTo(0, 3);
    expect(following).toBeGreaterThanOrEqual(TABLE_BOTTOM);
  });

  test('a leading line break keeps the limit for text', () => {
    const content = '<w:r><w:br/></w:r>';
    expectBelow({ passage: 500, indent: 720 });
    expectBeside({ passage: 500, indent: 720, content });
  });

  test('a table edit gives the same warm and cold layout', () => {
    const bodyOf = (source: OoxmlPart) =>
      source.root.children.find((node) => node.kind === 'body') as OoxmlElement;
    const initial = part({ passage: 720, indent: 720 });
    const body = bodyOf(initial);
    // Only the table changes, so the paragraphs keep their identity and their cached lines.
    const withPassage = (passage: number): OoxmlPart => {
      const table = bodyOf(part({ passage, indent: 720 })).children[0]!;
      const children = body.children.map((child, index) => (index === 0 ? table : child));
      return {
        ...initial,
        root: {
          ...initial.root,
          children: initial.root.children.map((node) =>
            node === body ? { ...body, children } : node
          ),
        } as OoxmlPart['root'],
      };
    };
    const session = createLayoutSession();
    const cache = createParagraphLayoutCache<readonly PendingLine[]>();
    for (const [revision, source] of [initial, withPassage(719), initial].entries()) {
      const warm = layoutSemanticDocument(source, revision, { ...options, session, cache });
      expect(warm.pages).toEqual(layoutSemanticDocument(source, revision, options).pages);
    }
  });
});

describe('a paragraph with only a tab on the right of a floating table', () => {
  test('needs a passage wider than its first-line indent', () => {
    expectBelow({ passage: 719, indent: 720, content: TAB });
    expectBelow({ passage: 720, indent: 720, content: TAB });
    expectBeside({ passage: 721, indent: 720, content: TAB });
  });
});

describe('the passages that a blank line tests', () => {
  /** A band from 20pt to 120pt, `width` wide from `left`, in a 200pt column. */
  const picture = (left: number, width: number): ExclusionZone =>
    squareWrapZone({
      anchorParagraphId: 'p',
      top: 20,
      height: 100,
      left,
      width,
      contentWidth: 200,
    });
  const table = (left: number, width: number): ExclusionZone => ({
    ...picture(left, width),
    sourceKind: 'table',
  });
  /** The skip of a line at 30pt with a 36pt indent, and with a limit for blank lines. */
  const skip = (zones: readonly ExclusionZone[], glyph: number, blank?: number) =>
    narrowRectangularWrapSkip(30, 14, zones, 36, 200, glyph, undefined, blank);

  test('on the right of a table, the limit replaces the glyph width', () => {
    expect(skip([table(0, 164)], 6, 36)).toBe(0);
    expect(skip([table(0, 164.05)], 6, 36)).toBe(90);
    expect(skip([table(0, 182)], 30, 18)).toBe(0);
    expect(skip([table(0, 182)], 6)).toBe(90);
  });

  test('on the left of a table, the limit for text stays', () => {
    expect(skip([table(55, 145)], 6, 36)).toBe(0);
    expect(skip([table(54, 146)], 6, 18)).toBe(90);
  });

  test('beside a picture, the limit for text stays', () => {
    for (const width of [164, 170, 176, 182, 188])
      expect(skip([picture(0, width)], 6, 36)).toBe(skip([picture(0, width)], 6));
    const both = [table(0, 100), picture(130, 70)];
    expect(skip(both, 6, 36)).toBe(skip(both, 6));
  });
});
