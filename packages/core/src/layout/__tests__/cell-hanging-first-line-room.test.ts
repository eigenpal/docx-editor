// A hanging indent wider than its table cell.
//
// The w:left and w:hanging of a w:ind (CT_Ind, ECMA-376 Part 1 §17.3.1.12) can pass the right
// edge of a narrow w:tc (CT_Tc, §17.4.65). The continuation lines then keep a safe minimum
// width. The first line starts w:hanging before them and still ends at the cell's right edge,
// so it has the room of the cell between its margins (w:tblCellMar, CT_TblCellMar, §17.4.42).

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlNode, type OoxmlPart } from '@docx-editor.dev/core/store';
import {
  createFixedMeasurer,
  createLayoutSession,
  layoutSemanticDocument,
  type SemanticLayout,
} from '../index.ts';
import type { ParagraphFragmentRecord, TableFragmentRecord } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
/** The cell margin on each side, in points. */
const MARGIN = 5.4;
/** One glyph of the 11pt text. Two of them need a content width of 12.24pt. */
const GLYPH = 6.12;
const measurer = createFixedMeasurer(GLYPH, 14);
const SIZE = '<w:rPr><w:sz w:val="22"/></w:rPr>';

const run = (content: string) => `<w:r>${SIZE}${content}</w:r>`;
const text = (value: string) => run(`<w:t xml:space="preserve">${value}</w:t>`);
const hangingBy = (twips: number, extra = '') =>
  `<w:ind w:left="${twips}" w:hanging="${twips}"${extra}/>`;
const paragraph = (content: string, properties = '') =>
  `<w:p><w:pPr><w:spacing w:before="0" w:after="0"/>${properties}${SIZE}</w:pPr>${content}</w:p>`;

// An empty text form field: FORMTEXT (§17.16.5.22) with a w:textInput (CT_FFTextInput) in its
// w:ffData (CT_FFData, §17.16.17). Its result is two U+2002 characters.
const formText =
  run(
    '<w:fldChar w:fldCharType="begin"><w:ffData><w:name w:val="Field"/><w:enabled/>' +
      '<w:calcOnExit w:val="0"/><w:textInput/></w:ffData></w:fldChar>'
  ) +
  run('<w:instrText xml:space="preserve"> FORMTEXT </w:instrText>') +
  run('<w:fldChar w:fldCharType="separate"/>') +
  text('\u2002\u2002') +
  run('<w:fldChar w:fldCharType="end"/>');

/** A one-column fixed table. Each entry of `cells` is the content of one row's cell. */
function tableDocument(cellTwips: number, cells: readonly string[]): OoxmlPart {
  const rows = cells
    .map(
      (cell) =>
        `<w:tr><w:tc><w:tcPr><w:tcW w:w="${cellTwips}" w:type="dxa"/></w:tcPr>${cell}</w:tc></w:tr>`
    )
    .join('');
  const read = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body><w:tbl><w:tblPr>` +
      `<w:tblW w:w="${cellTwips}" w:type="dxa"/><w:tblLayout w:type="fixed"/>` +
      '<w:tblCellMar><w:left w:w="108" w:type="dxa"/><w:right w:w="108" w:type="dxa"/>' +
      `</w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="${cellTwips}"/></w:tblGrid>` +
      `${rows}</w:tbl>${paragraph(text('After'))}</w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'application/xml' }
  );
  if (!read.ok) throw new Error(read.reason);
  return read.part;
}

/** `part` with every column at `cellTwips`. Each paragraph node keeps its identity. */
function withCellWidth(part: OoxmlPart, cellTwips: number): OoxmlPart {
  const resize = (node: OoxmlNode): OoxmlNode => {
    if (node.kind === 'textValue' || node.kind === 'paragraph') return node;
    const children = node.children.map(resize);
    const sized = ['gridCol', 'tcW', 'tblW'].includes(node.localName);
    if (!sized && children.every((child, index) => child === node.children[index])) return node;
    const attributes = sized
      ? node.attributes.map((attribute) =>
          attribute.localName === 'w' ? { ...attribute, value: String(cellTwips) } : attribute
        )
      : node.attributes;
    return { ...node, attributes, children } as unknown as OoxmlNode;
  };
  return { ...part, root: resize(part.root) } as OoxmlPart;
}

const optionsFor = (compatibilityMode: number) => ({
  measurer,
  compatibilityMode,
  geometry: { width: 300, height: 400, margin: { top: 0, right: 0, bottom: 0, left: 50 } },
});

const layoutOf = (part: OoxmlPart, mode = 15): SemanticLayout =>
  layoutSemanticDocument(part, 0, optionsFor(mode));

/** The cells of the document's table, top to bottom. */
function cellsOf(layout: SemanticLayout) {
  return layout.pages
    .flatMap((page) => page.fragments)
    .filter((fragment): fragment is TableFragmentRecord => fragment.kind === 'table')
    .flatMap((table) => table.rows)
    .flatMap((row) => row.cells);
}

const paragraphsOf = (layout: SemanticLayout): ParagraphFragmentRecord[] =>
  cellsOf(layout)
    .flatMap((cell) => cell.blocks)
    .filter((block): block is ParagraphFragmentRecord => block.kind === 'paragraph');

/** The text of each line of the first cell paragraph. */
const firstLines = (layout: SemanticLayout): string[] =>
  paragraphsOf(layout)[0]!.lines.map((line) => line.spans.map((span) => span.text).join(''));

const linesIn = (part: OoxmlPart, mode = 15): string[] => firstLines(layoutOf(part, mode));

// Cell widths and indents in twips. The content is 10.8pt narrower than the cell.
const SPLIT_WIDTHS = [360, 400, 432, 450, 460];
const JOINED_WIDTHS = [465, 480];
const INDENTS = [0, 100, 228, 342, 420];

for (const mode of [14, 15]) {
  describe(`compatibility mode ${mode}`, () => {
    test('two characters that the cell cannot hold split at every hanging indent', () => {
      for (const width of SPLIT_WIDTHS)
        for (const indent of INDENTS)
          for (const value of ['12', 'ab'])
            expect(
              linesIn(tableDocument(width, [paragraph(text(value), hangingBy(indent))]), mode),
              `cell ${width}, indent ${indent}, text ${value}`
            ).toEqual([...value]);
    });

    test('two characters that the cell holds stay together at every hanging indent', () => {
      for (const width of JOINED_WIDTHS)
        for (const indent of INDENTS)
          expect(
            linesIn(tableDocument(width, [paragraph(text('12'), hangingBy(indent))]), mode),
            `cell ${width}, indent ${indent}`
          ).toEqual(['12']);
    });

    test('an empty text form field breaks as it does without an indent', () => {
      for (const width of [...SPLIT_WIDTHS, ...JOINED_WIDTHS]) {
        const plain = linesIn(tableDocument(width, [paragraph(formText)]), mode);
        expect(plain).toHaveLength(SPLIT_WIDTHS.includes(width) ? 2 : 1);
        for (const indent of INDENTS)
          expect(
            linesIn(tableDocument(width, [paragraph(formText, hangingBy(indent))]), mode),
            `cell ${width}, indent ${indent}`
          ).toEqual(plain);
      }
    });
  });
}

test('spaces outside a field still hang on the first line', () => {
  for (const value of ['\u2002\u2002', '1 '])
    expect(linesIn(tableDocument(450, [paragraph(text(value), hangingBy(342))]))).toEqual([value]);
});

// w:jc (CT_Jc, §17.3.1.13) places the first line inside the room that the cell really has.
test('the first line aligns inside the cell, and later lines keep their indent', () => {
  const room = 450 / 20 - 2 * MARGIN;
  const offsets = { left: 0, center: (room - GLYPH) / 2, right: room - GLYPH };
  for (const [alignment, offset] of Object.entries(offsets)) {
    const layout = layoutOf(
      tableDocument(450, [paragraph(text('12'), `${hangingBy(342)}<w:jc w:val="${alignment}"/>`)])
    );
    const contentLeft = cellsOf(layout)[0]!.box.x + MARGIN;
    const [first, second] = paragraphsOf(layout)[0]!.lines;
    expect(first!.spans[0]!.box.x, alignment).toBeCloseTo(contentLeft + offset, 5);
    expect(second!.spans[0]!.box.x, alignment).toBeCloseTo(contentLeft + 342 / 20, 5);
    expect(second!.box.width, alignment).toBe(1);
  }
});

test('a cell with room for the continuation lines keeps its line breaks', () => {
  // 29.2pt of content: four characters on the first line, then 12.1pt, one character a line.
  expect(linesIn(tableDocument(800, [paragraph(text('1234567'), hangingBy(342))]))).toEqual([
    '1234',
    '5',
    '6',
    '7',
  ]);
});

test('a negative right indent keeps its line break', () => {
  expect(
    linesIn(tableDocument(360, [paragraph(text('12'), hangingBy(342, ' w:right="-20"'))]))
  ).toEqual(['12']);
});

describe('incremental layout', () => {
  const rows = [
    paragraph(text('12'), hangingBy(342)),
    paragraph(text('1'), `${hangingBy(342)}<w:jc w:val="right"/>`),
    paragraph('', `${hangingBy(342)}<w:jc w:val="right"/>`),
    paragraph('', `${hangingBy(342)}<w:jc w:val="center"/>`),
    paragraph(formText, hangingBy(342)),
  ];
  const widths = [450, 465, 432, 450, 1200, 360, 465, 450];

  test('a second pass over the same document equals a fresh layout', () => {
    const part = tableDocument(450, rows);
    const session = createLayoutSession();
    const cold = layoutOf(part);
    for (let revision = 0; revision < 3; revision += 1)
      expect(layoutSemanticDocument(part, revision, { ...optionsFor(15), session }).pages).toEqual(
        cold.pages
      );
  });

  // The narrow widths all leave the continuation lines the same 1pt minimum, so a break or a
  // moved row that names only that minimum would keep the lines of the previous width.
  test('a column resize equals a fresh layout at each width', () => {
    const session = createLayoutSession();
    const source = tableDocument(widths[0]!, rows);
    for (const [revision, width] of widths.entries()) {
      const part = withCellWidth(source, width);
      const label = `pass ${revision}, cell ${width}`;
      const warm = layoutSemanticDocument(part, revision, { ...optionsFor(15), session });
      expect(firstLines(warm), label).toEqual(width < 465 ? ['1', '2'] : ['12']);
      expect(warm.pages, label).toEqual(layoutOf(part).pages);
    }
  });
});
