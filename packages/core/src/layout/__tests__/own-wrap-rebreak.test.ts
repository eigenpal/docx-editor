// A larger run on a cell line can reach the paragraph's own square-wrapped picture when the text
// before it does not. The whole line then wraps beside the picture, at the larger height.
//
// ECMA-376 Part 1: w:tc (CT_Tc, §17.4.65), w:sz (CT_HpsMeasure, §17.3.2.38), wp:wrapSquare
// (CT_WrapSquare, §20.4.2.17), wp:positionV (CT_PosV, §20.4.2.11), and w:spacing (CT_Spacing,
// §17.3.1.33). The standard does not say which height of a line meets the square. The offsets
// here are measured layouts, in compatibility modes 14 and 15.

import { describe, expect, test } from 'bun:test';
import { WML_NAMESPACE_URI } from '../../store/package/ooxml-tree.ts';
import { createParagraphLayoutCache } from '../layout-cache.ts';
import { createLayoutSession } from '../layout-session.ts';
import type { PendingLine } from '../paragraph-flow.ts';
import {
  createFixedMeasurer,
  forEachSemanticDrawing,
  paragraphFragmentsOf,
  type LineRecord,
  type SemanticLayout,
} from '../index.ts';
import { layoutSemanticDocument } from '../semantic-layout.ts';
import { layoutContext, load } from './anchored-drawing-test-fixtures.ts';

const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

// A character is half its font size wide, and a line is 1.15 times its font size high: 10.35pt
// for 9pt text, 14.95pt for 13pt text, and 16.1pt for 14pt text.
const measurer = createFixedMeasurer(5.5, 12.65);
const TEXT_HEIGHT = 10.35;

/** A 287pt cell with 5.4pt side margins leaves 276.2pt for text. */
const CELL_TWIPS = 5740;
const PHRASE = 'Start (Tested–Period)  ';
/** The part of the phrase that fits the 87pt left of the picture and its 9pt text distance. */
const NARROWED = 'H08 Start (Tested–';

const emu = (pt: number) => Math.round(pt * 12_700);

function run(text: string, halfPoints: number): string {
  return `<w:r><w:rPr><w:sz w:val="${halfPoints}"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
}

function picture(
  y: number,
  wrap = '<wp:wrapSquare wrapText="bothSides" distL="114300" distR="114300"/>'
) {
  const extent = `cx="${emu(180)}" cy="${emu(30)}"`;
  return (
    '<w:r><w:drawing>' +
    '<wp:anchor distT="0" distB="0" distL="114300" distR="114300" simplePos="0" behindDoc="0" locked="0" allowOverlap="1" layoutInCell="1" relativeHeight="1">' +
    '<wp:simplePos x="0" y="0"/>' +
    `<wp:positionH relativeFrom="column"><wp:posOffset>${emu(96)}</wp:posOffset></wp:positionH>` +
    `<wp:positionV relativeFrom="paragraph"><wp:posOffset>${emu(y)}</wp:posOffset></wp:positionV>` +
    `<wp:extent ${extent}/>${wrap}<wp:docPr id="1" name="pic"/>` +
    `<a:graphic><a:graphicData uri="${PIC}"><pic:pic><pic:nvPicPr><pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId1"/><a:srcRect/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    `<pic:spPr><a:xfrm><a:ext ${extent}/></a:xfrm><a:prstGeom prst="rect"/></pic:spPr></pic:pic></a:graphicData></a:graphic>` +
    '</wp:anchor></w:drawing></w:r>'
  );
}

/** The measured text: a 9pt phrase, a larger `X`, four 14pt spaces, and more 9pt text. */
function text(markSize = 26, spaceSize = 28, opening = run(`H08 ${PHRASE}`, 18)): string {
  return (
    opening +
    run('X', markSize) +
    run('    ', spaceSize) +
    run('Other (Give Details in box)  ', 18) +
    run('X', markSize)
  );
}

const paragraph = (content: string, properties = '') =>
  `<w:p>${properties ? `<w:pPr>${properties}</w:pPr>` : ''}${content}</w:p>`;

function cell(content: string): string {
  return (
    `<w:tbl><w:tblPr><w:tblW w:w="${CELL_TWIPS}" w:type="dxa"/><w:tblLayout w:type="fixed"/>` +
    '<w:tblCellMar><w:left w:w="108" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr>' +
    `<w:tblGrid><w:gridCol w:w="${CELL_TWIPS}"/></w:tblGrid>` +
    `<w:tr><w:tc><w:tcPr><w:tcW w:w="${CELL_TWIPS}" w:type="dxa"/></w:tcPr>${content}</w:tc></w:tr></w:tbl>` +
    '<w:p/>'
  );
}

function documentPart(body: string) {
  return load(
    `<w:document xmlns:w="${WML_NAMESPACE_URI}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:pic="${PIC}" xmlns:r="${R}">` +
      `<w:body>${body}</w:body></w:document>`
  );
}

function layoutOf(body: string, compatibilityMode = 15): SemanticLayout {
  const part = documentPart(body);
  return layoutSemanticDocument(part, 1, {
    measurer,
    compatibilityMode,
    inlineDrawingLayout: layoutContext(part),
  });
}

function linesOfFirstParagraph(layout: SemanticLayout): readonly LineRecord[] {
  return paragraphFragmentsOf(layout.pages[0]!)[0]!.lines;
}

const textOf = (line: LineRecord | undefined) =>
  (line?.spans ?? []).map((span) => span.text).join('');

/** The text of each line of the first paragraph. */
const linesIn = (body: string, compatibilityMode?: number) =>
  linesOfFirstParagraph(layoutOf(body, compatibilityMode)).map(textOf);

describe('a larger run that reaches the square-wrapped picture of its cell paragraph', () => {
  for (const mode of [14, 15]) {
    for (const y of [10.5, 11, 12, 13, 13.7, 14]) {
      test(`breaks the earlier text beside a picture ${y}pt down in mode ${mode}`, () => {
        const lines = linesIn(cell(paragraph(picture(y) + text())), mode);
        expect(lines[0]).toBe(NARROWED);
        expect(lines[1]).toStartWith('Period)  X');
      });
    }

    test(`keeps the whole phrase above a picture 15pt down in mode ${mode}`, () => {
      const lines = linesIn(cell(paragraph(picture(15) + text())), mode);
      expect(lines[0]).toStartWith(`H08 ${PHRASE}X`);
    });
  }

  test('keeps the text height of the narrowed line and the place of the picture', () => {
    const layout = layoutOf(cell(paragraph(picture(12) + text())));
    const [first, second] = linesOfFirstParagraph(layout);
    expect(first!.box.height).toBeCloseTo(TEXT_HEIGHT, 3);
    expect(second!.box.y - first!.box.y).toBeCloseTo(TEXT_HEIGHT, 3);

    const drawings: number[] = [];
    forEachSemanticDrawing(layout, ({ drawing }) => drawings.push(drawing.y));
    expect(drawings).toHaveLength(1);
    expect(drawings[0]! - first!.box.y).toBeCloseTo(12, 3);
  });

  test('breaks the same way when the picture follows the text', () => {
    const lines = linesIn(cell(paragraph(text() + picture(12))));
    expect(lines[0]).toBe(NARROWED);
  });

  test('breaks the same way when all the spaces have the size of the text', () => {
    expect(linesIn(cell(paragraph(picture(12) + text(26, 18))))[0]).toBe(NARROWED);
    expect(linesIn(cell(paragraph(picture(15) + text(26, 18))))[0]).toStartWith(`H08 ${PHRASE}X`);
  });

  test('breaks a line below the first one', () => {
    // The second line starts at 10.35pt. Its small text ends at 20.7pt and `X` at 25.3pt.
    const lead = `${run('lead', 18)}<w:r><w:br/></w:r>`;
    const lines = linesIn(cell(paragraph(picture(22) + lead + text())));
    expect(lines[0]).toStartWith('lead');
    expect(lines[1]).toBe(NARROWED);
    expect(lines[2]).toStartWith('Period)  X');
  });

  test('keeps cold and incremental layout equal', () => {
    const part = documentPart(cell(paragraph(picture(12) + text())));
    const options = { measurer, compatibilityMode: 15, inlineDrawingLayout: layoutContext(part) };
    const cold = layoutSemanticDocument(part, 0, options);
    const session = createLayoutSession();
    const cache = createParagraphLayoutCache<readonly PendingLine[]>();
    for (let revision = 0; revision < 2; revision += 1)
      expect(layoutSemanticDocument(part, revision, { ...options, session, cache }).pages).toEqual(
        cold.pages
      );
  });
});

describe('lines that keep their first break beside the picture', () => {
  test('larger spaces alone do not reach the picture', () => {
    const lines = linesIn(cell(paragraph(picture(10.5) + text(18, 28))));
    expect(lines[0]).toStartWith(`H08 ${PHRASE}X`);
  });

  test('text of one size does not reach the picture', () => {
    const lines = linesIn(cell(paragraph(picture(10.5) + text(18, 18))));
    expect(lines[0]).toStartWith(`H08 ${PHRASE}X`);
  });

  test('a line of exact height does not grow', () => {
    const exact = '<w:spacing w:line="220" w:lineRule="exact"/>';
    const lines = linesIn(cell(paragraph(picture(12) + text(), exact)));
    expect(lines[0]).toStartWith(`H08 ${PHRASE}X`);
  });

  test('a picture without wrapping leaves the line whole', () => {
    const lines = linesIn(cell(paragraph(picture(12, '<wp:wrapNone/>') + text())));
    expect(lines[0]).toStartWith(`H08 ${PHRASE}X`);
  });

  test('a line with a tab keeps the text before the larger run', () => {
    const tabbed = `${run('H08', 18)}<w:r><w:tab/></w:r>${run(PHRASE, 18)}`;
    const lines = linesIn(cell(paragraph(picture(12) + text(26, 28, tabbed))));
    expect(lines[0]).toContain('Period)');
  });

  test('a body paragraph keeps the text before the larger run', () => {
    // The page leaves the same 276.2pt for text as the cell does.
    const section =
      '<w:sectPr><w:pgSz w:w="8404" w:h="15840"/>' +
      '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>';
    const lines = linesIn(paragraph(picture(12) + text()) + section);
    expect(lines[0]).toContain('Period)');
  });
});
