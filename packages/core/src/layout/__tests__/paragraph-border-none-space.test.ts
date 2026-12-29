// A `none` paragraph border keeps its `w:space` without a rule. A `nil` border keeps nothing.
//
// ECMA-376 Part 1: `w:pBdr` (CT_PBdr, §17.3.1.24) with `w:top` (§17.3.1.42), `w:bottom`
// (§17.3.1.7) and `w:between` (§17.3.1.5), each a CT_Border whose `w:val` is an ST_Border
// (§17.18.2). The schema text gives both values the same meaning. The heights below are measured.

import { describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { openHeadlessDocument, readOoxmlPart, type OoxmlPart } from '@docx-editor.dev/core/store';
import { layoutContext } from './anchored-drawing-test-fixtures.ts';
import { createDocumentFurnitureSource } from '../document-furniture-source.ts';
import { createDocumentLinkProjectors } from '../document-link-projector.ts';
import { createDocumentStyleDependencies } from '../document-style-deps.ts';
import { createParagraphLayoutCache } from '../layout-cache.ts';
import { borderEdgeFromAttributes } from '../paragraph-style.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import type { ParagraphFragmentRecord, SemanticLayout } from '../semantic-records.ts';
import { buildStyleCascadeTable } from '../style-cascade.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

function load(xml: string, name = 'document'): OoxmlPart {
  const result = readOoxmlPart(xml, { name: `/word/${name}.xml`, contentType: 'app/xml' });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

const measurer = createFixedMeasurer(6, 14);
const cascadeOf = (styles: string) =>
  buildStyleCascadeTable(load(`<w:styles xmlns:w="${W}">${styles}</w:styles>`, 'styles').root);
const lay = (body: string, styles?: string, compatibilityMode = 15): SemanticLayout =>
  layoutSemanticDocument(
    load(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`),
    1,
    { measurer, compatibilityMode, ...(styles ? { styleCascade: cascadeOf(styles) } : {}) }
  );

const edge = (side: string, val: string, space = 1, sz = 0) =>
  `<w:${side} w:val="${val}" w:sz="${sz}" w:space="${space}" w:color="auto"/>`;
const pBdr = (...edges: string[]) => `<w:pBdr>${edges.join('')}</w:pBdr>`;
const topBottom = (val: string, space = 1, sz = 0) =>
  pBdr(edge('top', val, space, sz), edge('bottom', val, space, sz));
const box = (val: string, space = 1) =>
  pBdr(...['top', 'left', 'bottom', 'right', 'between'].map((side) => edge(side, val, space)));
/** A 13pt exact line, so each paragraph is 13pt high without borders. */
const p = (text: string, props = '') =>
  `<w:p><w:pPr>${props}<w:spacing w:before="0" w:after="0" w:line="260" w:lineRule="exact"/>` +
  `</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;

function paragraphs(layout: SemanticLayout): ParagraphFragmentRecord[] {
  return layout.pages.flatMap((page) =>
    page.fragments.flatMap((fragment) => {
      if (fragment.kind === 'paragraph') return [fragment];
      if (fragment.kind !== 'table') return [];
      return fragment.rows.flatMap((row) =>
        row.cells.flatMap((cell) =>
          cell.blocks.filter(
            (block): block is ParagraphFragmentRecord => block.kind === 'paragraph'
          )
        )
      );
    })
  );
}

/** The top of each paragraph's first line, relative to the first paragraph's. */
function lineTops(layout: SemanticLayout): number[] {
  const tops = paragraphs(layout).map((fragment) => fragment.lines[0]!.box.y);
  return tops.map((top) => Math.round((top - tops[0]!) * 1000) / 1000);
}

function expectNoRules(layout: SemanticLayout): void {
  for (const fragment of paragraphs(layout)) {
    expect(fragment.borders).toBeUndefined();
    expect(fragment.bottomBorder).toBeUndefined();
  }
}

const inCell = (content: string) =>
  `<w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="6000"/>` +
  `</w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="6000" w:type="dxa"/></w:tcPr>${content}</w:tc>` +
  `</w:tr></w:tbl><w:p/>`;
const lanes = { body: (content: string) => content, cell: inCell };

for (const [lane, wrap] of Object.entries(lanes)) {
  /** Tops of the authored paragraphs only; the cell lane adds a paragraph after the table. */
  const tops = (content: string, count: number, mode?: number) =>
    lineTops(lay(wrap(content), undefined, mode)).slice(0, count);

  describe(`none and nil paragraph borders in the ${lane}`, () => {
    for (const sz of [0, 8])
      for (const space of [1, 2])
        test(`none with w:sz=${sz} and w:space=${space} keeps space and draws nothing`, () => {
          const content = p('a') + p('b', topBottom('none', space, sz)) + p('c');
          expect(tops(content, 3)).toEqual([0, 13 + space, 26 + 2 * space]);
          expectNoRules(lay(wrap(content)));
        });

    test('nil, a zero space, and side edges add no height', () => {
      const sides = pBdr(edge('left', 'none', 4), edge('right', 'none', 4));
      for (const borders of [topBottom('nil'), topBottom('none', 0), sides, box('nil')]) {
        const content = p('a') + p('b', borders) + p('c');
        expect(tops(content, 3)).toEqual([0, 13, 26]);
        expectNoRules(lay(wrap(content)));
      }
    });

    test('identical neighbors share one between space on each side of the boundary', () => {
      const sample = (val: string) =>
        p('1') + p('2', topBottom(val)) + p('3') + p('4', box(val)) + p('5', box(val)) + p('6');
      for (const mode of [12, 14, 15]) {
        expect(tops(sample('none'), 6, mode)).toEqual([0, 14, 28, 42, 57, 71]);
        expect(tops(sample('nil'), 6, mode)).toEqual([0, 13, 26, 39, 52, 65]);
      }
      expectNoRules(lay(wrap(sample('none'))));
    });

    test('identical neighbors without a between edge open and close once', () => {
      const content = p('a', topBottom('none')) + p('b', topBottom('none')) + p('c');
      expect(tops(content, 3)).toEqual([0, 13, 27]);
    });

    test('equal fills stay joined when only the undrawn edges differ', () => {
      const fill = '<w:shd w:val="clear" w:color="auto" w:fill="FFF4CE"/>';
      const content = p('a', topBottom('none', 1) + fill) + p('b', topBottom('none', 3) + fill);
      const [upper, lower] = paragraphs(lay(wrap(content)));
      expect(upper!.shadingBox!.y + upper!.shadingBox!.height).toBeCloseTo(lower!.shadingBox!.y, 6);
    });
  });
}

const STYLES =
  '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>' +
  `<w:style w:type="paragraph" w:styleId="Ruled"><w:name w:val="Ruled"/><w:pPr>${topBottom('single', 5, 8)}</w:pPr></w:style>` +
  `<w:style w:type="paragraph" w:styleId="Spaced"><w:name w:val="Spaced"/><w:pPr>${topBottom('none', 3)}</w:pPr></w:style>`;
const styled = (style: string, props = '') => p('b', `<w:pStyle w:val="${style}"/>${props}`);

describe('inherited paragraph borders', () => {
  const cases: [string, string, number[]][] = [
    [
      'none replaces an inherited rule with its space',
      styled('Ruled', topBottom('none')),
      [14, 28],
    ],
    ['nil removes an inherited rule and its space', styled('Ruled', topBottom('nil')), [13, 26]],
    ['none without a space only removes the rule', styled('Ruled', topBottom('none', 0)), [13, 26]],
    ['a style supplies the space', styled('Spaced'), [16, 32]],
    ['nil removes the space of a style', styled('Spaced', topBottom('nil')), [13, 26]],
  ];
  for (const [name, paragraph, tops] of cases)
    test(name, () => {
      const layout = lay(p('a') + paragraph + p('c'), STYLES);
      expect(lineTops(layout)).toEqual([0, ...tops]);
      expectNoRules(layout);
    });

  test('an edge that the paragraph does not state keeps its rule', () => {
    const layout = lay(p('a') + styled('Ruled', pBdr(edge('top', 'none'))) + p('c'), STYLES);
    const bordered = paragraphs(layout)[1]!;
    expect(bordered.borders?.map(({ side }) => side)).toEqual(['bottom']);
    expect(bordered.bottomBorder?.edge.val).toBe('single');
    expect(lineTops(layout)).toEqual([0, 14, 33]);
  });
});

test('a paragraph that breaks across pages keeps its space at its own ends only', () => {
  const sectPr =
    '<w:sectPr><w:pgSz w:w="6000" w:h="1600"/><w:pgMar w:top="200" w:right="200" ' +
    'w:bottom="200" w:left="200" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr>';
  const text = Array.from({ length: 8 }, () => '<w:t>x</w:t>').join('<w:br/>');
  const layout = lay(
    p('', `<w:widowControl w:val="0"/>${topBottom('none', 4)}`).replace('<w:t></w:t>', text) +
      sectPr
  );
  expect(layout.pages.length).toBe(2);
  const [first, second] = paragraphs(layout);
  expect(first!.lines[0]!.box.y - first!.box.y).toBe(4);
  expect(second!.lines[0]!.box.y).toBe(second!.box.y);
  const last = second!.lines.at(-1)!.box;
  expect(second!.box.y + second!.box.height - last.y - last.height).toBe(4);
  expectNoRules(layout);
});

test('an aligned square in a cell starts below the space, and its mark clears it', () => {
  const extent = 'cx="368300" cy="190500"';
  const shape =
    '<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" ' +
    'behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1" relativeHeight="1">' +
    '<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="margin"><wp:align>center</wp:align>' +
    '</wp:positionH><wp:positionV relativeFrom="line"><wp:align>top</wp:align></wp:positionV>' +
    `<wp:extent ${extent}/><wp:wrapSquare wrapText="bothSides"/><wp:docPr id="1" name="Shape"/>` +
    '<wp:cNvGraphicFramePr/><a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">' +
    `<wps:wsp><wps:cNvSpPr/><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext ${extent}/></a:xfrm>` +
    '<a:prstGeom prst="ellipse"><a:avLst/></a:prstGeom></wps:spPr><wps:bodyPr/></wps:wsp>' +
    '</a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>';
  const place = (val: string) => {
    const paragraph = p('', topBottom(val, 3)).replace('<w:r><w:t></w:t></w:r>', shape);
    const part = load(
      `<w:document xmlns:w="${W}" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ` +
        'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
        'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><w:body>' +
        `${inCell(paragraph).replaceAll('6000', '1008')}</w:body></w:document>`
    );
    const layout = layoutSemanticDocument(part, 1, {
      measurer,
      inlineDrawingLayout: layoutContext(part),
      compatibilityMode: 15,
    });
    return {
      drawing: layout.pages[0]!.anchoredDrawings![0]!.y,
      mark: paragraphs(layout)[0]!.lines[0]!.box.y,
    };
  };
  const [none, nil] = [place('none'), place('nil')];
  expect(nil.mark - nil.drawing).toBeCloseTo(15, 6);
  expect(none.drawing - nil.drawing).toBeCloseTo(3, 6);
  expect(none.mark - nil.mark).toBeCloseTo(3, 6);
});

test('the shared border reader still drops none for page and character borders', () => {
  expect(borderEdgeFromAttributes({ val: 'none', sz: '8', space: '4' })).toBeUndefined();
  expect(borderEdgeFromAttributes({ val: 'nil', sz: '8', space: '4' })).toBeUndefined();
});

/** Height of the implicit first-page header of a document with a solid background. */
function implicitHeaderHeight(borders: string): number {
  const types = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
  const loaded = openHeadlessDocument(
    zipSync({
      '[Content_Types].xml': strToU8(
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          `<Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${types}.document.main+xml"/>` +
          `<Override PartName="/word/header.xml" ContentType="${types}.header+xml"/></Types>`
      ),
      '_rels/.rels': strToU8(
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="main" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
      ),
      'word/_rels/document.xml.rels': strToU8(
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="header" Type="${R}/header" Target="header.xml"/></Relationships>`
      ),
      'word/document.xml': strToU8(
        `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:background w:color="FFFFFF"/><w:body><w:p/>` +
          '<w:sectPr><w:headerReference w:type="default" r:id="header"/><w:titlePg/></w:sectPr></w:body></w:document>'
      ),
      'word/header.xml': strToU8(
        `<w:hdr xmlns:w="${W}"><w:p><w:r><w:t>Header</w:t></w:r></w:p></w:hdr>`
      ),
      'word/styles.xml': strToU8(
        `<w:styles xmlns:w="${W}"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>` +
          `<w:style w:type="paragraph" w:styleId="Header"><w:name w:val="header"/><w:pPr>${borders}</w:pPr></w:style></w:styles>`
      ),
    })
  );
  if (!loaded.ok) throw new Error(loaded.reason);
  const { view } = loaded;
  const header = createDocumentFurnitureSource({
    view,
    measurer,
    producer: 'none-border-test',
    cache: createParagraphLayoutCache(),
    ...createDocumentStyleDependencies(view),
    linkProjectors: createDocumentLinkProjectors(view),
    displayMode: 'proposed',
    inlineDrawingLayoutForPart: () => undefined,
  })
    .furniture()!
    .headers.get('first')!;
  expect(header.fragments).toEqual([]);
  return header.flowHeight;
}

test('the header style adds its none space to an implicit blank header', () => {
  const plain = implicitHeaderHeight('');
  expect(implicitHeaderHeight(topBottom('none', 1))).toBeCloseTo(plain + 2, 6);
  expect(implicitHeaderHeight(topBottom('none', 2, 8))).toBeCloseTo(plain + 4, 6);
  expect(implicitHeaderHeight(topBottom('nil'))).toBeCloseTo(plain, 6);
});
