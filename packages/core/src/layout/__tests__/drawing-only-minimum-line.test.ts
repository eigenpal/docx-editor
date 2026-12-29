// A body paragraph that holds only inline drawings (`wp:inline`, CT_Inline, ECMA-376 Part 1
// §20.4.2.8) with a minimum line height (`w:spacing/@w:lineRule="atLeast"`, CT_Spacing,
// §17.3.1.33; ST_LineSpacingRule, §17.18.48). The line is the larger of the minimum and the
// drawing with its effect extent (`wp:effectExtent`, CT_EffectExtent, §20.4.2.6).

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
const WPS = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
const WPG = 'http://schemas.microsoft.com/office/word/2010/wordprocessingGroup';
const EMU = 12_700;
const measurer = createFixedMeasurer(6, 14);

interface DrawingOptions {
  /** The run size in half-points. */
  readonly size?: number;
  readonly width?: number;
  readonly effectBottom?: number;
  readonly distB?: number;
  readonly group?: boolean;
  readonly run?: string;
}

function drawing(height: number, options: DrawingOptions = {}): string {
  const size = `cx="${(options.width ?? 40) * EMU}" cy="${Math.round(height * EMU)}"`;
  const picture =
    `<a:graphicData uri="${DML}/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="1" name=""/>` +
    '<pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/>' +
    `</a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:ext ${size}/></a:xfrm>` +
    '<a:prstGeom prst="rect"/></pic:spPr></pic:pic></a:graphicData>';
  const group =
    `<a:graphicData uri="${WPG}"><wpg:wgp><wpg:cNvGrpSpPr/><wpg:grpSpPr><a:xfrm>` +
    `<a:off x="0" y="0"/><a:ext ${size}/><a:chOff x="0" y="0"/><a:chExt ${size}/></a:xfrm>` +
    '</wpg:grpSpPr><wps:wsp><wps:cNvPr id="2" name=""/><wps:cNvSpPr/><wps:spPr><a:xfrm>' +
    `<a:off x="0" y="0"/><a:ext ${size}/></a:xfrm><a:prstGeom prst="rect"/><a:solidFill>` +
    '<a:srgbClr val="000000"/></a:solidFill></wps:spPr><wps:bodyPr/></wps:wsp></wpg:wgp>' +
    '</a:graphicData>';
  return (
    `<w:r><w:rPr>${options.run ?? ''}<w:sz w:val="${options.size ?? 24}"/></w:rPr><w:drawing>` +
    `<wp:inline distT="0" distB="${(options.distB ?? 0) * EMU}" distL="0" distR="0">` +
    `<wp:extent ${size}/>` +
    `<wp:effectExtent l="0" t="0" r="0" b="${(options.effectBottom ?? 0) * EMU}"/>` +
    `<wp:docPr id="1" name="d"/><a:graphic>${options.group ? group : picture}</a:graphic>` +
    '</wp:inline></w:drawing></w:r>'
  );
}

const text = (value: string, size = 24) =>
  `<w:r><w:rPr><w:sz w:val="${size}"/></w:rPr><w:t xml:space="preserve">${value}</w:t></w:r>`;

const AT_LEAST = '<w:spacing w:line="90" w:lineRule="atLeast"/>';
const paragraph = (content: string, properties = AT_LEAST, markSize = 24) =>
  `<w:p><w:pPr>${properties}<w:rPr><w:sz w:val="${markSize}"/></w:rPr></w:pPr>${content}</w:p>`;

const part = (body: string): OoxmlPart =>
  load(
    `<w:document xmlns:w="${WML_NAMESPACE_URI}" xmlns:wp="${DML}/wordprocessingDrawing"` +
      ` xmlns:a="${DML}/main" xmlns:pic="${DML}/picture" xmlns:wps="${WPS}" xmlns:wpg="${WPG}"` +
      ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      `<w:body>${body}</w:body></w:document>`
  );

const lay = (source: OoxmlPart, options: Partial<SemanticLayoutOptions> = {}) =>
  layoutSemanticDocument(source, 1, {
    measurer,
    compatibilityMode: 15,
    inlineDrawingLayout: layoutContext(source),
    ...options,
  });

const linesOf = (body: string, options: Partial<SemanticLayoutOptions> = {}) =>
  paragraphFragmentsOf(lay(part(body), options).pages[0]!).map((fragment) => fragment.lines);

const heightOf = (content: string, properties?: string, markSize?: number, mode = 15) =>
  linesOf(paragraph(content, properties, markSize), { compatibilityMode: mode })[0]![0]!.box.height;

/** The line of the same content without the rule: an undeclared mode keeps the font height. */
const fontHeightOf = (content: string, properties?: string, markSize?: number) =>
  linesOf(paragraph(content, properties, markSize), { compatibilityMode: undefined })[0]![0]!.box
    .height;

describe('a paragraph of only an inline drawing with a minimum line height', () => {
  for (const mode of [14, 15])
    for (const height of [1.5, 2.4, 3.6, 5, 9, 12.5, 14, 22])
      test(`mode ${mode}: a ${height}pt drawing`, () => {
        expect(heightOf(drawing(height), undefined, undefined, mode)).toBeCloseTo(
          Math.max(4.5, height),
          3
        );
      });

  for (const halfPoints of [12, 24, 36])
    test(`the ${halfPoints / 2}pt run and mark fonts add no height`, () => {
      expect(heightOf(drawing(2.4), AT_LEAST, halfPoints)).toBeCloseTo(4.5, 4);
      expect(heightOf(drawing(2.4, { size: halfPoints }))).toBeCloseTo(4.5, 4);
      expect(heightOf(drawing(7, { size: halfPoints }), AT_LEAST, halfPoints)).toBeCloseTo(7, 4);
    });

  test('a larger minimum and a trailing space', () => {
    expect(heightOf(drawing(2.4), '<w:spacing w:line="230" w:lineRule="atLeast"/>')).toBeCloseTo(
      11.5,
      4
    );
    expect(heightOf(drawing(2.4) + text(' '))).toBeCloseTo(4.5, 4);
    expect(heightOf(drawing(7) + text('  ', 36))).toBeCloseTo(7, 4);
  });

  test('the effect extent joins the drawing and distB does not', () => {
    expect(heightOf(drawing(7, { effectBottom: 1 }))).toBeCloseTo(8, 4);
    expect(heightOf(drawing(2.4, { effectBottom: 1 }))).toBeCloseTo(4.5, 4);
    expect(heightOf(drawing(7, { distB: 2 }))).toBeCloseTo(7, 4);
  });

  test('a drawing group', () => {
    expect(heightOf(drawing(3.6, { group: true, effectBottom: 0.95 }))).toBeCloseTo(4.55, 3);
    expect(heightOf(drawing(9, { group: true }))).toBeCloseTo(9, 4);
  });

  test('the drawing stands on the line foot and the next paragraphs move up', () => {
    const [rule, next, last] = linesOf(
      paragraph(drawing(2.4)) + paragraph(text('Next')) + paragraph(drawing(7))
    );
    const [picture] = rule![0]!.drawings!;
    expect(picture!.y + picture!.height).toBeCloseTo(4.5, 4);
    expect(next![0]!.box.y).toBeCloseTo(4.5, 4);
    expect(last![0]!.box.height).toBeCloseTo(7, 4);
  });

  test('each wrapped line of drawings takes its own height', () => {
    const [lines] = linesOf(
      paragraph(drawing(2.4, { width: 400 }) + drawing(9, { width: 400 }) + drawing(6))
    );
    expect(lines!.map((line) => Number(line.box.height.toFixed(3)))).toEqual([4.5, 9]);
  });
});

describe('content that keeps the font height', () => {
  const cases: readonly (readonly [string, string, string?])[] = [
    ['text after the drawing', drawing(2.4) + text('a')],
    ['text before the drawing', text('a') + drawing(2.4)],
    ['a space before the drawing', text(' ') + drawing(2.4)],
    ['a line break after the drawing', `${drawing(2.4)}<w:r><w:br/></w:r>`],
    ['a raised run', drawing(2.4, { run: '<w:position w:val="4"/>' })],
    ['an underlined run', drawing(2.4, { run: '<w:u w:val="single"/>' })],
    ['no content', ''],
    ['automatic spacing', drawing(2.4), '<w:spacing w:line="240" w:lineRule="auto"/>'],
    ['exact spacing', drawing(2.4), '<w:spacing w:line="90" w:lineRule="exact"/>'],
    ['a zero minimum', drawing(2.4), '<w:spacing w:line="0" w:lineRule="atLeast"/>'],
    ['centered text alignment', drawing(2.4), `${AT_LEAST}<w:textAlignment w:val="center"/>`],
    ['a right-to-left paragraph', drawing(2.4), `<w:bidi/>${AT_LEAST}`],
  ];
  for (const [name, content, properties] of cases)
    test(name, () => {
      const height = heightOf(content, properties);
      expect(height).toBeCloseTo(fontHeightOf(content, properties), 6);
      if (!properties?.includes('exact')) expect(height).toBeGreaterThan(10);
    });

  test('a list marker', () => {
    const numberingIndex = buildNumberingIndex(
      load(
        `<w:numbering xmlns:w="${WML_NAMESPACE_URI}"><w:abstractNum w:abstractNumId="1">` +
          '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/>' +
          '</w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>'
      ).root
    );
    const item = `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>${AT_LEAST}`;
    const [lines] = linesOf(paragraph(drawing(2.4), item), { numberingIndex });
    expect(lines![0]!.box.height).toBeGreaterThan(10);
  });

  test('modes 11 and 12, a table cell, and a grid line', () => {
    const plain = fontHeightOf(drawing(2.4));
    for (const mode of [11, 12])
      expect(heightOf(drawing(2.4), undefined, undefined, mode)).toBeCloseTo(plain, 6);

    const cell =
      '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc>' +
      `${paragraph(drawing(2.4))}</w:tc></w:tr></w:tbl>${paragraph('')}`;
    const tableHeight = (compatibilityMode?: number) =>
      lay(part(cell), { compatibilityMode }).pages[0]!.fragments[0]!.box.height;
    expect(tableHeight(15)).toBeCloseTo(tableHeight(undefined), 6);

    const grid = '<w:sectPr><w:docGrid w:type="lines" w:linePitch="360"/></w:sectPr>';
    const [snapped] = linesOf(paragraph(drawing(2.4)) + grid);
    expect(snapped![0]!.box.height).toBeCloseTo(18, 4);
  });
});

test('the caret keeps a place on each side of the drawing and its trailing space', () => {
  const layout = lay(part(paragraph(drawing(2.4) + text(' '))));
  const { paragraphId } = paragraphFragmentsOf(layout.pages[0]!)[0]!;
  const carets = [0, 1, 2].map((offset) => caretAt(layout, { paragraphId, offset }));
  for (const caret of carets) {
    expect(caret).not.toBeNull();
    expect(caret!.height).toBeGreaterThan(0);
  }
  expect(carets[1]!.x).toBeGreaterThan(carets[0]!.x);
});

test('an incremental pass matches a cold pass when text joins and leaves the drawing', () => {
  const session = createLayoutSession();
  const cache = createParagraphLayoutCache<readonly PendingLine[]>();
  const body = (content: string) => paragraph(content) + paragraph(text('Next'));
  const heights: number[] = [];
  for (const suffix of ['', ' ', ' a', '', 'a', ' ']) {
    const source = part(body(drawing(2.4) + (suffix ? text(suffix) : '')));
    const warm = lay(source, { session, cache });
    const cold = lay(source);
    expect(paragraphFragmentsOf(warm.pages[0]!)).toEqual(paragraphFragmentsOf(cold.pages[0]!));
    heights.push(paragraphFragmentsOf(warm.pages[0]!)[0]!.lines[0]!.box.height);
  }
  const [bare, space, letters] = heights;
  expect([bare, space]).toEqual([4.5, 4.5]);
  expect(letters).toBeGreaterThan(10);
  expect(heights.slice(3)).toEqual([4.5, letters!, 4.5]);
});
