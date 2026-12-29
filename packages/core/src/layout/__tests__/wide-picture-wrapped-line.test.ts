// Compatibility mode 14, a body paragraph that opens with an inline picture (`wp:inline`,
// CT_Inline, ECMA-376 Part 1 §20.4.2.8). U+0020 spaces (`w:t`, CT_Text, §17.3.3.31) that end the
// paragraph wrap when the picture alone is wider than the line. When text or a space wraps, the
// picture's line takes the picture's height under single automatic spacing (`w:spacing`,
// CT_Spacing, §17.3.1.33; ST_LineSpacingRule, §17.18.48).

import { describe, expect, test } from 'bun:test';
import { WML_NAMESPACE_URI, type OoxmlPart } from '../../store/package/ooxml-tree.ts';
import {
  caretAt,
  createFixedMeasurer,
  createLayoutSession,
  createParagraphLayoutCache,
  layoutSemanticDocument,
  type SemanticLayoutOptions,
} from '../index.ts';
import { buildNumberingIndex } from '../numbering-index.ts';
import type { PendingLine } from '../pending-line.ts';
import { paragraphFragmentsOf } from '../semantic-records.ts';
import { layoutContext, load } from './anchored-drawing-test-fixtures.ts';

const DML = 'http://schemas.openxmlformats.org/drawingml/2006';
const EMU = 12_700;
// A 468pt column, 4pt characters, and a 9.2pt text line.
const TEXT = 9.2;
// The measurer states its sizes for 11pt text, and these runs take the 10pt default.
const measurer = createFixedMeasurer(4 * 1.1, TEXT * 1.1);
const geometry = { width: 612, height: 792, margin: { top: 72, right: 72, bottom: 72, left: 72 } };

function picture(width: number, height = 0.75, run = ''): string {
  const size = `cx="${Math.round(width * EMU)}" cy="${Math.round(height * EMU)}"`;
  return (
    `<w:r><w:rPr>${run}</w:rPr><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">` +
    `<wp:extent ${size}/><wp:docPr id="1" name="d"/><a:graphic><a:graphicData uri="${DML}/picture">` +
    '<pic:pic><pic:nvPicPr><pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill>' +
    '<a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm>' +
    `<a:ext ${size}/></a:xfrm><a:prstGeom prst="rect"/></pic:spPr></pic:pic></a:graphicData>` +
    '</a:graphic></wp:inline></w:drawing></w:r>'
  );
}
const text = (value: string) => `<w:r><w:t xml:space="preserve">${value}</w:t></w:r>`;
const AUTO = '<w:spacing w:line="240" w:lineRule="auto"/>';
const paragraph = (content: string, properties = AUTO) =>
  `<w:p><w:pPr>${properties}</w:pPr>${content}</w:p>`;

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
    geometry,
    compatibilityMode: 14,
    inlineDrawingLayout: layoutContext(source),
    ...options,
  });

/** The first paragraph's lines, their heights, and the next paragraph's top. */
function first(content: string, properties = AUTO, options: Partial<SemanticLayoutOptions> = {}) {
  const source = part(paragraph(content, properties) + paragraph(text('Next')));
  const [block, next] = paragraphFragmentsOf(lay(source, options).pages[0]!);
  return {
    lines: block!.lines.map(
      (line) => '#'.repeat(line.drawings?.length ?? 0) + line.spans.map((s) => s.text).join('')
    ),
    heights: block!.lines.map((line) => Number(line.box.height.toFixed(3))),
    nextTop: Number(next!.box.y.toFixed(3)),
    widths: block!.lines.map((line) => line.spans.map((span) => Number(span.box.width.toFixed(3)))),
  };
}
const mode = (compatibilityMode: number | undefined) => ({ compatibilityMode });

describe('spaces that end the paragraph', () => {
  for (const width of [390, 460, 465, 466, 467, 468])
    test(`stay beside a ${width}pt picture`, () => {
      expect(first(picture(width) + text(' '))).toMatchObject({ lines: ['# '], heights: [TEXT] });
    });

  for (const width of [469, 482, 513.75])
    test(`wrap after a ${width}pt picture and keep their advance`, () => {
      expect(first(picture(width) + text('  '))).toEqual({
        lines: ['#', '  '],
        heights: [0.75, TEXT],
        nextTop: 9.95,
        widths: [[], [4, 4]],
      });
    });

  for (const height of [0.75, 4, 12, 20])
    test(`the first line takes the ${height}pt of the picture`, () => {
      expect(first(picture(482, height) + text(' ')).heights).toEqual([height, TEXT]);
    });

  test('only mode 14 wraps them', () => {
    for (const value of [undefined, 11, 12, 13, 15, 16])
      expect(first(picture(482) + text(' '), AUTO, mode(value))).toMatchObject({
        lines: ['# '],
        heights: [TEXT],
      });
  });
});

describe('text that wraps after the picture', () => {
  for (const suffix of ['x', '\u00a0'])
    for (const width of [465, 466, 482])
      test(`U+${suffix.charCodeAt(0).toString(16)} after ${width}pt`, () => {
        expect(first(picture(width) + text(suffix))).toMatchObject({
          lines: ['#', suffix],
          heights: [0.75, TEXT],
        });
        expect(first(picture(width) + text(suffix), AUTO, mode(15)).heights).toEqual([TEXT, TEXT]);
      });

  test('text that fits keeps the font height', () => {
    expect(first(picture(460) + text('x'))).toMatchObject({ lines: ['#x'], heights: [TEXT] });
  });
});

describe('lines that keep their height', () => {
  test('a picture alone in its paragraph', () => {
    for (const value of [14, 15])
      for (const width of [100, 482])
        expect(first(picture(width), AUTO, mode(value))).toMatchObject({
          lines: ['#'],
          heights: [TEXT],
        });
  });

  test('exact and minimum spacing', () => {
    for (const rule of ['exact', 'atLeast'])
      expect(
        first(picture(482) + text(' '), `<w:spacing w:line="240" w:lineRule="${rule}"/>`)
      ).toMatchObject({ lines: ['#', ' '], heights: [12, 12] });
  });

  const cases: readonly (readonly [string, string, string?])[] = [
    ['multiple spacing', picture(482) + text('x'), '<w:spacing w:line="480" w:lineRule="auto"/>'],
    ['a line break', `${picture(482)}<w:r><w:br/></w:r>${text('x')}`],
    ['a second picture', picture(482) + picture(20) + text('x')],
    ['an underlined run', picture(482, 0.75, '<w:u w:val="single"/>') + text('x')],
    ['a raised run', picture(482, 0.75, '<w:position w:val="4"/>') + text('x')],
    ['centered text alignment', picture(482) + text('x'), '<w:textAlignment w:val="center"/>'],
    ['a right-to-left paragraph', picture(482) + text('x'), '<w:bidi/>'],
  ];
  for (const [name, content, properties] of cases)
    test(name, () => {
      const result = first(content, properties);
      expect(result).toEqual(first(content, properties, mode(12)));
      expect(result.heights[0]).toBeGreaterThanOrEqual(TEXT);
    });

  test('content before the picture', () => {
    for (const lead of ['a', ' ']) {
      const content = text(lead) + picture(482) + text(' ');
      expect(first(content)).toEqual(first(content, AUTO, mode(15)));
    }
  });

  test('a list marker', () => {
    const numberingIndex = buildNumberingIndex(
      load(
        `<w:numbering xmlns:w="${WML_NAMESPACE_URI}"><w:abstractNum w:abstractNumId="1">` +
          '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/>' +
          '</w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>'
      ).root
    );
    const item = '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>';
    for (const suffix of [' ', 'x'])
      expect(first(picture(482) + text(suffix), item, { numberingIndex })).toEqual(
        first(picture(482) + text(suffix), item, { numberingIndex, ...mode(12) })
      );
  });

  test('a table cell', () => {
    const cell = (content: string) =>
      '<w:tbl><w:tblPr><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/>' +
      `</w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>${paragraph(content)}` +
      `</w:tc></w:tr></w:tbl>${paragraph('')}`;
    const height = (content: string, value: number) =>
      lay(part(cell(content)), mode(value)).pages[0]!.fragments[0]!.box.height;
    for (const suffix of [' ', 'x'])
      expect(height(picture(300) + text(suffix), 14)).toBeCloseTo(
        height(picture(300) + text(suffix), 12),
        6
      );
  });
});

test('the picture stands on its line and carets follow the wrapped spaces', () => {
  const layout = lay(part(paragraph(picture(482, 4) + text('  ')) + paragraph(text('Next'))));
  const [block] = paragraphFragmentsOf(layout.pages[0]!);
  const [line, tail] = block!.lines;
  const [drawing] = line!.drawings!;
  expect(drawing!.x).toBe(0);
  expect(drawing!.y).toBeCloseTo(line!.box.y, 4);
  expect(drawing!.y + drawing!.height).toBeCloseTo(line!.box.y + 4, 4);
  expect([line!.range.start, line!.range.end]).toEqual([0, 1]);
  expect([tail!.range.start, tail!.range.end]).toEqual([1, 3]);

  const { paragraphId } = block!;
  const carets = [0, 1, 2, 3].map((offset) => caretAt(layout, { paragraphId, offset })!);
  expect(carets.map((caret) => Number(caret.x.toFixed(3)))).toEqual([0, 0, 4, 8]);
  expect(carets[0]!.y).toBeCloseTo(line!.box.y, 4);
  expect(carets[0]!.height).toBeGreaterThan(0);
  for (const caret of carets.slice(1)) expect(caret.y).toBeCloseTo(4, 4);
});

test('an incremental pass matches a cold pass as the suffix changes', () => {
  const session = createLayoutSession();
  const cache = createParagraphLayoutCache<readonly PendingLine[]>();
  const heights: number[][] = [];
  for (const suffix of ['', ' ', '  ', 'x', '', '\u00a0', ' ']) {
    const source = part(
      paragraph(picture(482) + (suffix ? text(suffix) : '')) + paragraph(text('Next'))
    );
    const warm = paragraphFragmentsOf(lay(source, { session, cache }).pages[0]!);
    expect(warm).toEqual(paragraphFragmentsOf(lay(source).pages[0]!));
    heights.push(warm[0]!.lines.map((line) => Number(line.box.height.toFixed(3))));
  }
  const wrapped = [0.75, TEXT];
  expect(heights).toEqual([[TEXT], wrapped, wrapped, wrapped, [TEXT], wrapped, wrapped]);
});
