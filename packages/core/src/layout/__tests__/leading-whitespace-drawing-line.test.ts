// A mode 14 body line that holds only tabs (`w:tab`, CT_Empty, ECMA-376 Part 1 §17.3.3.32) or
// spaces (`w:t`, CT_Text, §17.3.3.31) before one inline drawing (`wp:inline`, CT_Inline,
// §20.4.2.8). With automatic spacing above single (`w:spacing`, CT_Spacing, §17.3.1.33), the font
// size of that whitespace (`w:sz`, CT_HpsMeasure, §17.3.2.38) gives the extra spacing:
//
//   line height = max(drawing height, N) + (w:line / 240 - 1) × N

import { describe, expect, test } from 'bun:test';
import { WML_NAMESPACE_URI, type OoxmlPart } from '../../store/package/ooxml-tree.ts';
import {
  caretAt,
  createLayoutSession,
  createParagraphLayoutCache,
  layoutSemanticDocument,
  type SemanticLayoutOptions,
} from '../index.ts';
import { buildNumberingIndex } from '../numbering-index.ts';
import type { PendingLine } from '../pending-line.ts';
import { paragraphFragmentsOf, type TextMeasurer } from '../semantic-records.ts';
import { layoutContext, load } from './anchored-drawing-test-fixtures.ts';

const DML = 'http://schemas.openxmlformats.org/drawingml/2006';
const EMU = 12_700;

/** The natural line height of a font size in points. */
const natural = (points: number) => points * 1.15;
const measurer: TextMeasurer = {
  measure: (text) => text.length * 6,
  lineMetrics: (style) => ({
    height: natural(style.fontSizePt),
    baseline: style.fontSizePt * 0.9,
  }),
};

/** An inline picture. `points` is the font size of its run. */
function picture(height: number, points = 1): string {
  const size = `cx="${40 * EMU}" cy="${Math.round(height * EMU)}"`;
  return (
    `<w:r><w:rPr><w:sz w:val="${points * 2}"/></w:rPr><w:drawing>` +
    '<wp:inline distT="0" distB="0" distL="0" distR="0">' +
    `<wp:extent ${size}/><wp:effectExtent l="0" t="0" r="0" b="0"/>` +
    `<wp:docPr id="1" name="d"/><a:graphic><a:graphicData uri="${DML}/picture"><pic:pic>` +
    '<pic:nvPicPr><pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill>' +
    '<a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr>' +
    `<a:xfrm><a:ext ${size}/></a:xfrm><a:prstGeom prst="rect"/></pic:spPr></pic:pic>` +
    '</a:graphicData></a:graphic></wp:inline></w:drawing></w:r>'
  );
}

const run = (content: string, points = 12, properties = '') =>
  `<w:r><w:rPr>${properties}<w:sz w:val="${points * 2}"/></w:rPr>${content}</w:r>`;
const tab = (points = 12, properties = '') => run('<w:tab/>', points, properties);
const text = (value: string, points = 12) =>
  run(`<w:t xml:space="preserve">${value}</w:t>`, points);

const spacing = (line: number, rule = 'auto') =>
  `<w:spacing w:line="${line}" w:lineRule="${rule}"/>`;
const paragraph = (content: string, properties = spacing(276), markPoints = 12) =>
  `<w:p><w:pPr>${properties}<w:rPr><w:sz w:val="${markPoints * 2}"/></w:rPr></w:pPr>${content}</w:p>`;

const part = (body: string): OoxmlPart =>
  load(
    `<w:document xmlns:w="${WML_NAMESPACE_URI}" xmlns:wp="${DML}/wordprocessingDrawing"` +
      ` xmlns:a="${DML}/main" xmlns:pic="${DML}/picture"` +
      ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      `<w:body>${body}</w:body></w:document>`
  );

const lay = (source: OoxmlPart, options: Partial<SemanticLayoutOptions> = {}) =>
  layoutSemanticDocument(source, 1, {
    measurer,
    compatibilityMode: 14,
    inlineDrawingLayout: layoutContext(source),
    ...options,
  });

const linesOf = (body: string, options: Partial<SemanticLayoutOptions> = {}) =>
  paragraphFragmentsOf(lay(part(body), options).pages[0]!).map((fragment) => fragment.lines);

const heightOf = (
  content: string,
  properties?: string,
  markPoints?: number,
  options: Partial<SemanticLayoutOptions> = {}
) => linesOf(paragraph(content, properties, markPoints), options)[0]![0]!.box.height;

/** The same content without the rule: an undeclared mode keeps the font of the picture's run. */
const plainHeightOf = (content: string, properties?: string) =>
  heightOf(content, properties, undefined, { compatibilityMode: undefined });

describe('mode 14 whitespace before an inline picture', () => {
  test('a 12pt tab before a 66pt picture', () => {
    expect(heightOf(tab() + picture(66))).toBeCloseTo(68.07, 3);
    expect(heightOf(tab() + picture(66), spacing(360))).toBeCloseTo(72.9, 3);
  });

  for (const points of [1, 5, 8, 10, 12, 16])
    test(`a ${points}pt tab before a tall and a short picture`, () => {
      const band = natural(points);
      expect(heightOf(tab(points) + picture(66))).toBeCloseTo(66 + 0.15 * band, 3);
      expect(heightOf(tab(points) + picture(2))).toBeCloseTo(Math.max(2, band) + 0.15 * band, 3);
    });

  test('spaces, two tabs, and a mix of tabs and spaces', () => {
    for (const lead of [text(' '), text('   '), tab() + tab(), tab() + text('  ')])
      expect(heightOf(lead + picture(66))).toBeCloseTo(68.07, 3);
  });

  test('the largest whitespace font counts', () => {
    expect(heightOf(tab(8) + text(' ', 16) + picture(66))).toBeCloseTo(66 + 0.15 * natural(16), 3);
  });

  test('the fonts of the picture run and the paragraph mark do not count', () => {
    for (const points of [1, 8, 12, 16])
      expect(heightOf(tab() + picture(66, points))).toBeCloseTo(68.07, 3);
    for (const points of [1, 16])
      expect(heightOf(tab() + picture(66), undefined, points)).toBeCloseTo(68.07, 3);
  });

  test('the picture stands on the baseline and the next paragraph moves down', () => {
    const [line, next] = linesOf(paragraph(tab() + picture(66)) + paragraph(text('Next')));
    const [drawn] = line![0]!.drawings!;
    expect(drawn!.y + drawn!.height).toBeCloseTo(66, 3);
    expect(next![0]!.box.y).toBeCloseTo(68.07, 3);
  });
});

describe('lines that keep their height', () => {
  test('other compatibility modes', () => {
    const content = tab() + picture(66);
    for (const compatibilityMode of [11, 12, 15])
      expect(heightOf(content, undefined, undefined, { compatibilityMode })).toBeCloseTo(
        plainHeightOf(content),
        6
      );
    expect(plainHeightOf(content)).toBeCloseTo(66 + 0.15 * natural(1), 3);
  });

  const cases: readonly (readonly [string, string, string?])[] = [
    ['single spacing', tab() + picture(66), spacing(240)],
    ['spacing below single', tab() + picture(66), spacing(200)],
    ['minimum spacing', tab() + picture(66), spacing(276, 'atLeast')],
    ['exact spacing', tab() + picture(66), spacing(276, 'exact')],
    ['a picture alone', picture(66)],
    ['text before the picture', text('a') + tab() + picture(66)],
    ['text after the picture', tab() + picture(66) + text('a')],
    ['a tab after the picture', picture(66) + tab()],
    ['a space after the picture', tab() + picture(66) + text(' ')],
    ['two pictures', tab() + picture(66) + picture(20)],
    ['an underlined tab', tab(12, '<w:u w:val="single"/>') + picture(66)],
    ['a raised tab', tab(12, '<w:position w:val="4"/>') + picture(66)],
    ['a no-break space', text('\u00a0') + picture(66)],
    ['a right-to-left paragraph', tab() + picture(66), `<w:bidi/>${spacing(276)}`],
    [
      'centered text alignment',
      tab() + picture(66),
      `${spacing(276)}<w:textAlignment w:val="center"/>`,
    ],
  ];
  for (const [name, content, properties] of cases)
    test(name, () => {
      expect(heightOf(content, properties)).toBeCloseTo(plainHeightOf(content, properties), 6);
    });

  test('a list marker, a line grid, and a table cell', () => {
    const lead = tab(16) + picture(66);
    const bare = picture(66);

    const numberingIndex = buildNumberingIndex(
      load(
        `<w:numbering xmlns:w="${WML_NAMESPACE_URI}"><w:abstractNum w:abstractNumId="1">` +
          '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/>' +
          '</w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>'
      ).root
    );
    const item = `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>${spacing(276)}`;
    const itemHeight = (content: string) => heightOf(content, item, undefined, { numberingIndex });
    expect(itemHeight(lead)).toBeCloseTo(itemHeight(bare), 6);

    const grid = '<w:sectPr><w:docGrid w:type="lines" w:linePitch="360"/></w:sectPr>';
    const gridHeight = (content: string) => linesOf(paragraph(content) + grid)[0]![0]!.box.height;
    expect(gridHeight(lead)).toBeCloseTo(gridHeight(bare), 6);

    const cellHeight = (content: string) =>
      lay(
        part(
          '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc>' +
            `${paragraph(content)}</w:tc></w:tr></w:tbl>${paragraph('')}`
        )
      ).pages[0]!.fragments[0]!.box.height;
    expect(cellHeight(lead)).toBeCloseTo(cellHeight(bare), 6);
  });
});

test('the caret keeps a place before the tab and on each side of the picture', () => {
  const layout = lay(part(paragraph(tab() + picture(66))));
  const { paragraphId } = paragraphFragmentsOf(layout.pages[0]!)[0]!;
  const carets = [0, 1, 2].map((offset) => caretAt(layout, { paragraphId, offset }));
  for (const caret of carets) {
    expect(caret).not.toBeNull();
    expect(caret!.height).toBeGreaterThan(0);
  }
  expect(carets[1]!.x).toBeGreaterThan(carets[0]!.x);
  expect(carets[2]!.x).toBeGreaterThan(carets[1]!.x);
});

test('an incremental pass matches a cold pass when the whitespace changes', () => {
  const session = createLayoutSession();
  const cache = createParagraphLayoutCache<readonly PendingLine[]>();
  const heights: number[] = [];
  for (const lead of ['', tab(), tab(16), text('a') + tab(), tab(), '']) {
    const source = part(paragraph(lead + picture(66)) + paragraph(text('Next')));
    const warm = paragraphFragmentsOf(lay(source, { session, cache }).pages[0]!);
    expect(warm).toEqual(paragraphFragmentsOf(lay(source).pages[0]!));
    heights.push(warm[0]!.lines[0]!.box.height);
  }
  expect(heights[1]).toBeCloseTo(68.07, 3);
  expect(heights[2]).toBeCloseTo(66 + 0.15 * natural(16), 3);
  expect(heights[4]).toBeCloseTo(heights[1]!, 6);
  expect(heights[5]).toBeCloseTo(heights[0]!, 6);
  expect(heights[0]).toBeLessThan(heights[1]!);
});
