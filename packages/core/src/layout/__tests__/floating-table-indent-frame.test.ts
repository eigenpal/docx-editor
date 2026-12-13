// The table indent (`w:tblInd`, CT_TblWidth, ECMA-376 Part 1, 17.4.50) of a floating table
// (`w:tblpPr`, CT_TblPPr, 17.4.57) before compatibility mode 15 (`w:compatSetting`, 17.15.3.4).
//
// `w:tblpPr` places a positioning frame that is the indent wider than the table. The table
// starts the indent after the frame's left edge, and text wraps around the frame. From mode
// 15 on, and for a right-to-left table (`w:bidiVisual`, 17.4.1), the indent does nothing.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlElement } from '@docx-editor.dev/core/store';
import { buildStyleCascadeTable } from '../style-cascade.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { linesOf } from '../semantic-records.ts';
import { readTableStructure } from '../semantic-table.ts';
import { positionedTableOriginX } from '../table-origin.ts';
import { floatingTableZone } from '../table-wrap-zone.ts';
import type { TableFragmentRecord } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const frames = {
  text: { left: 72, width: 468 },
  margin: { left: 72, width: 468 },
  page: { left: 0, width: 612 },
};

interface Shape {
  /** `w:tblpPr` horizontal position attributes. */
  readonly position: string;
  /** `w:tblInd` in twentieths of a point; omitted when undefined. */
  readonly indent?: number;
  readonly indentType?: string;
  readonly extra?: string;
  readonly style?: string;
  /** A `w:tblInd` on the first row's `w:tblPrEx`. */
  readonly rowIndent?: number;
  /** Leave out `w:leftFromText` and `w:rightFromText`. */
  readonly noDistances?: boolean;
  /** Left and right cell margins in twentieths of a point; 0 when undefined. */
  readonly cellMargin?: number;
}

/** A 100pt fixed table without cell margins, 9pt from text on its left and its right. */
function tableXml(shape: Shape): string {
  const indent =
    shape.indent === undefined
      ? ''
      : `<w:tblInd w:w="${shape.indent}" w:type="${shape.indentType ?? 'dxa'}"/>`;
  const exception =
    shape.rowIndent === undefined
      ? ''
      : `<w:tblPrEx><w:tblInd w:w="${shape.rowIndent}" w:type="dxa"/></w:tblPrEx>`;
  return (
    `<w:tbl><w:tblPr>${shape.style ? `<w:tblStyle w:val="${shape.style}"/>` : ''}` +
    `<w:tblpPr ${shape.noDistances ? '' : 'w:leftFromText="180" w:rightFromText="180" '}w:vertAnchor="text" ` +
    `w:horzAnchor="margin" ${shape.position} w:tblpY="1"/>${shape.extra ?? ''}` +
    `<w:tblW w:w="2000" w:type="dxa"/>${indent}<w:tblLayout w:type="fixed"/>` +
    `<w:tblCellMar><w:left w:w="${shape.cellMargin ?? 0}" w:type="dxa"/>` +
    `<w:right w:w="${shape.cellMargin ?? 0}" w:type="dxa"/></w:tblCellMar>` +
    '</w:tblPr><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>' +
    `<w:tr>${exception}<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>` +
    '<w:p><w:r><w:t>Cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
  );
}

const WORDS = Array.from({ length: 60 }, (_, index) => `word${index % 10}`).join(' ');

function documentPart(bodyXml: string) {
  const parsed = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body>${bodyXml}<w:p><w:r><w:t>${WORDS}</w:t></w:r></w:p>` +
      '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/>' +
      '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>' +
      '</w:body></w:document>',
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.part;
}

const STYLES = (() => {
  const parsed = readOoxmlPart(
    `<w:styles xmlns:w="${W}"><w:style w:type="table" w:styleId="Indented">` +
      '<w:tblPr><w:tblInd w:w="400" w:type="dxa"/></w:tblPr></w:style></w:styles>',
    { name: '/word/styles.xml', contentType: 'app/xml' }
  );
  if (!parsed.ok) throw new Error(parsed.reason);
  return buildStyleCascadeTable(parsed.part.root);
})();

function structure(shape: Shape, mode: number | undefined) {
  const body = documentPart(tableXml(shape)).root.children.find((node) => node.kind === 'body');
  const table = (body as OoxmlElement).children.find((node) => node.kind === 'table');
  return readTableStructure(table as OoxmlElement, 468, 0, STYLES, 'all-markup', undefined, mode)!;
}

/** The table's left edge and the two edges of its wrap band, in page coordinates. */
function placed(shape: Shape, mode: number | undefined) {
  const read = structure(shape, mode);
  const left = positionedTableOriginX(read, frames, mode);
  const distances = read.float!.distances!;
  return {
    left: round(left),
    bandLeft: round(left - distances.left),
    bandRight: round(left + 100 + distances.right),
  };
}
const round = (value: number) => Math.round(value * 1000) / 1000;

const LEFT = 'w:tblpXSpec="left"';
const RIGHT = 'w:tblpXSpec="right"';
const CENTER = 'w:tblpXSpec="center"';
const OFFSET = 'w:tblpX="2001"';
const LEGACY = [undefined, 11, 12, 14] as const;

describe('the table indent of a floating table before compatibility mode 15', () => {
  test('a left alignment or an offset moves the table and the text on its right by the indent', () => {
    for (const mode of LEGACY) {
      expect(placed({ position: LEFT }, mode)).toEqual({ left: 72, bandLeft: 63, bandRight: 181 });
      expect(placed({ position: LEFT, indent: 400 }, mode)).toEqual({
        left: 92,
        bandLeft: 63,
        bandRight: 201,
      });
      expect(placed({ position: 'w:tblpXSpec="inside"', indent: 400 }, mode).left).toBe(92);
      // The text on the left of an offset table keeps its place: the frame did not move.
      expect(placed({ position: OFFSET }, mode)).toEqual({
        left: 172,
        bandLeft: 163,
        bandRight: 281,
      });
      expect(placed({ position: OFFSET, indent: 400 }, mode)).toEqual({
        left: 192,
        bandLeft: 163,
        bandRight: 301,
      });
    }
  });

  test('a right alignment keeps the table and ends the text on its left the indent sooner', () => {
    for (const mode of LEGACY) {
      expect(placed({ position: RIGHT }, mode)).toEqual({
        left: 440,
        bandLeft: 431,
        bandRight: 549,
      });
      expect(placed({ position: RIGHT, indent: 400 }, mode)).toEqual({
        left: 440,
        bandLeft: 411,
        bandRight: 549,
      });
      expect(placed({ position: 'w:tblpXSpec="outside"', indent: 400 }, mode).bandLeft).toBe(411);
    }
  });

  test('a centered table moves by half the indent and text clears it by half more on each side', () => {
    for (const mode of LEGACY) {
      expect(placed({ position: CENTER }, mode)).toEqual({
        left: 256,
        bandLeft: 247,
        bandRight: 365,
      });
      expect(placed({ position: CENTER, indent: 400 }, mode)).toEqual({
        left: 266,
        bandLeft: 237,
        bandRight: 375,
      });
    }
  });

  test('a negative indent does the reverse, past the left text distance', () => {
    expect(placed({ position: LEFT, indent: -200 }, 14)).toEqual({
      left: 62,
      bandLeft: 63,
      bandRight: 171,
    });
    // The text on the left ends one point inside the table: 9pt of distance less 10pt.
    expect(placed({ position: RIGHT, indent: -200 }, 14)).toEqual({
      left: 440,
      bandLeft: 441,
      bandRight: 549,
    });
    expect(placed({ position: CENTER, indent: -200 }, 14)).toEqual({
      left: 251,
      bandLeft: 252,
      bandRight: 360,
    });
  });

  test('a frame is never narrower than nothing, and a table edge never passes a sheet edge', () => {
    // An indent more negative than the table is wide counts as the table width.
    expect(placed({ position: OFFSET, indent: -6000 }, 14)).toEqual({
      left: 72,
      bandLeft: 163,
      bandRight: 181,
    });
    expect(structure({ position: OFFSET, indent: -6000 }, 14).floatFrameIndentPt).toBe(-100);
    // A right alignment keeps the table whatever the indent.
    expect(placed({ position: RIGHT, indent: 30000 }, 14).left).toBe(440);
    expect(placed({ position: RIGHT, indent: -30000 }, 14).left).toBe(440);
    // The leading edge of a table that the indent moves stays between the sheet edges.
    expect(placed({ position: LEFT, indent: 30000 }, 14).left).toBe(612);
    expect(placed({ position: 'w:tblpX="-2000"', indent: -1000 }, 14).left).toBe(0);
  });

  test('cell margins move the table after the frame indent applies', () => {
    // Below mode 15 the first cell's content, not the table's outer edge, takes the position,
    // and a right-aligned table moves right by its right cell margin. The frame indent adds
    // to the first and leaves the second alone.
    const margins = { indent: 400, cellMargin: 108 };
    expect(placed({ position: LEFT, ...margins }, 14).left).toBeCloseTo(86.6, 6);
    expect(placed({ position: OFFSET, ...margins }, 14).left).toBeCloseTo(186.6, 6);
    expect(placed({ position: RIGHT, ...margins }, 14).left).toBeCloseTo(445.4, 6);
    // A frame that reaches the text column's leading edge keeps the table's outer edge.
    expect(placed({ position: RIGHT, indent: 7400, cellMargin: 108 }, 14).left).toBe(440);
    expect(placed({ position: LEFT, ...margins }, 15).left).toBe(72);
    // Mode 15 ignores the indent. The left-aligned grid leaves 15 twips
    // inside the frame. Right alignment puts the grid on the frame edge.
    const right = { position: RIGHT, ...margins };
    expect(placed(right, 15).left).toBe(439.25);
    expect(placed({ ...right, indent: 0 }, 15).left).toBe(439.25);
    expect(placed({ ...right, extra: '<w:jc w:val="right"/>' }, 15).left).toBe(440);
  });

  test('the page and text anchors frame the table the same way', () => {
    const anchored = (anchor: string, shape: Shape) => {
      const read = structure(shape, 14);
      const float = { ...read.float!, horzAnchor: anchor as 'page' | 'text' };
      return round(positionedTableOriginX({ ...read, float }, frames, 14));
    };
    expect(anchored('page', { position: LEFT, indent: 400 })).toBe(20);
    expect(anchored('page', { position: RIGHT, indent: 400 })).toBe(512);
    expect(anchored('text', { position: OFFSET, indent: 400 })).toBe(192);
  });

  test('a table style or the first row exception states the indent, and a direct zero overrides', () => {
    expect(placed({ position: RIGHT, style: 'Indented' }, 14).bandLeft).toBe(411);
    expect(placed({ position: LEFT, style: 'Indented' }, 14).left).toBe(92);
    expect(placed({ position: RIGHT, style: 'Indented', indent: 0 }, 14).bandLeft).toBe(431);
    expect(placed({ position: RIGHT, rowIndent: 400 }, 14).bandLeft).toBe(411);
    expect(placed({ position: LEFT, rowIndent: 400 }, 14).left).toBe(92);
  });

  test('an indent that is not an absolute measure states nothing', () => {
    for (const indentType of ['pct', 'auto', 'nil']) {
      expect(placed({ position: RIGHT, indent: 400, indentType }, 14).bandLeft).toBe(431);
      expect(placed({ position: LEFT, indent: 400, indentType }, 14).left).toBe(72);
    }
  });
});

describe('controls: the indent of a floating table does nothing', () => {
  test('from compatibility mode 15 on', () => {
    for (const mode of [15, 16, 99]) {
      for (const position of [LEFT, RIGHT, CENTER, OFFSET]) {
        expect(placed({ position, indent: 400 }, mode)).toEqual(placed({ position }, mode));
        expect(structure({ position, indent: 400 }, mode).floatFrameIndentPt).toBeUndefined();
      }
    }
  });

  test('for a right-to-left table in every mode', () => {
    const extra = '<w:bidiVisual/>';
    for (const mode of [12, 14, 15]) {
      for (const position of [LEFT, RIGHT, OFFSET]) {
        expect(placed({ position, indent: 400, extra }, mode)).toEqual(
          placed({ position, extra }, mode)
        );
      }
    }
  });

  test('for an unlisted compatibility mode', () => {
    expect(placed({ position: LEFT, indent: 400 }, 13)).toEqual(placed({ position: LEFT }, 13));
  });
});

describe('laid out beside text', () => {
  const measurer = createFixedMeasurer(6, 12);
  const lay = (shape: Shape, compatibilityMode: number) => {
    const layout = layoutSemanticDocument(documentPart(tableXml(shape)), 1, {
      measurer,
      compatibilityMode,
    });
    const table = layout.pages[0]!.fragments.find(
      (block): block is TableFragmentRecord => block.kind === 'table'
    )!;
    const beside = linesOf(layout).filter(
      (line) => line.box.y < table.box.y + table.box.height && !line.id.includes('cell')
    );
    const first = beside.find((line) => line.spans.some((span) => span.text.includes('word')))!;
    const words = first.spans.filter((span) => span.text.trim() !== '');
    return {
      tableLeft: round(table.box.x),
      lineLeft: round(first.box.x + words[0]!.box.x),
      lineRight: round(first.box.x + words.at(-1)!.box.x + words.at(-1)!.box.width),
      layout,
    };
  };

  test('text on the left of a right-aligned table ends the indent sooner', () => {
    const plain = lay({ position: RIGHT }, 14);
    const indented = lay({ position: RIGHT, indent: 400 }, 14);
    expect(indented.tableLeft).toBe(plain.tableLeft);
    // The band starts at 359 and 339 in content coordinates; a line holds whole 6pt cells.
    expect(plain.lineRight).toBeLessThanOrEqual(359);
    expect(plain.lineRight).toBeGreaterThan(339);
    expect(indented.lineRight).toBeLessThanOrEqual(339);
    expect(indented.lineRight).toBeGreaterThan(319);
  });

  test('a left-aligned table and the text on its right move by the indent', () => {
    const plain = lay({ position: LEFT }, 14);
    const indented = lay({ position: LEFT, indent: 400 }, 14);
    expect(indented.tableLeft).toBe(plain.tableLeft + 20);
    expect(indented.lineLeft).toBe(plain.lineLeft + 20);
  });

  test('mode 15 lays the indented table out as the one without an indent', () => {
    for (const position of [LEFT, RIGHT]) {
      const plain = lay({ position }, 15);
      const indented = lay({ position, indent: 400 }, 15);
      expect(indented.tableLeft).toBe(plain.tableLeft);
      expect([indented.lineLeft, indented.lineRight]).toEqual([plain.lineLeft, plain.lineRight]);
    }
  });

  test('a negative indent lets the text on the left end inside the table', () => {
    // The frame is 75pt narrower than the 100pt table: text ends 66pt past the grid's left edge.
    const plain = lay({ position: RIGHT }, 14);
    const indented = lay({ position: RIGHT, indent: -1500 }, 14);
    expect(indented.tableLeft).toBe(plain.tableLeft);
    expect(indented.lineRight).toBeGreaterThan(plain.tableLeft);
    expect(indented.lineRight).toBeLessThanOrEqual(plain.tableLeft + 66);
  });

  test('the outer border term follows the stated left distance, not the indent', () => {
    const borders =
      '<w:tblBorders><w:left w:val="single" w:sz="48"/><w:right w:val="single" w:sz="48"/></w:tblBorders>';
    const band = (shape: Shape) => {
      const { layout } = lay({ ...shape, extra: borders + (shape.extra ?? '') }, 14);
      const table = layout.pages[0]!.fragments.find(
        (block): block is TableFragmentRecord => block.kind === 'table'
      )!;
      const zone = floatingTableZone(table, table.floatingWrap!, {
        left: 0,
        width: 468,
        columnIndex: 0,
        pageFramed: false,
        reachesWhenSpanning: false,
      });
      return round(zone.verticalBand.x);
    };
    const zero = (indent?: number) => band({ position: RIGHT, indent, noDistances: true });
    // With a left distance, the 6pt border term holds for every indent, a negative one included.
    expect(band({ position: RIGHT }) - band({ position: RIGHT, indent: 400 })).toBe(20);
    expect(band({ position: RIGHT, indent: -200 }) - band({ position: RIGHT })).toBe(10);
    // Without one, the term stays off, with or without an indent.
    expect(zero() - zero(400)).toBe(20);
  });

  test('an indent more negative than the table is wide still lays out', () => {
    const { layout } = lay({ position: OFFSET, indent: -6000 }, 14);
    expect(layout.pages).toHaveLength(1);
  });
});

describe('a floating table in a table cell', () => {
  const measurer = createFixedMeasurer(6, 12);
  /** A 300pt cell that holds a 100pt floating table and a paragraph that wraps around it. */
  const lay = (shape: Shape, compatibilityMode: number) => {
    const cell =
      `<w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa"/><w:tblLayout w:type="fixed"/>` +
      '<w:tblCellMar><w:left w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar>' +
      '</w:tblPr><w:tblGrid><w:gridCol w:w="6000"/></w:tblGrid><w:tr><w:tc>' +
      `${tableXml(shape)}<w:p><w:r><w:t>${WORDS}</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`;
    const layout = layoutSemanticDocument(documentPart(cell), 1, { measurer, compatibilityMode });
    const outer = layout.pages[0]!.fragments.find(
      (block): block is TableFragmentRecord => block.kind === 'table'
    )!;
    const blocks = outer.rows[0]!.cells[0]!.blocks;
    const inner = blocks.find((block): block is TableFragmentRecord => block.kind === 'table')!;
    const paragraph = blocks.find((block) => block.kind === 'paragraph')!;
    if (paragraph.kind !== 'paragraph') throw new Error('expected the wrapped paragraph');
    const line = paragraph.lines[0]!;
    const words = line.spans.filter((span) => span.text.trim() !== '');
    return {
      tableLeft: round(inner.box.x),
      lineLeft: round(line.box.x + words[0]!.box.x),
      lineRight: round(line.box.x + words.at(-1)!.box.x + words.at(-1)!.box.width),
    };
  };

  test('a right-aligned table stays and the text on its left ends the indent sooner', () => {
    const plain = lay({ position: RIGHT }, 14);
    const indented = lay({ position: RIGHT, indent: 400 }, 14);
    expect(indented.tableLeft).toBe(plain.tableLeft);
    // The band starts at 191 and 171 in the cell; a line holds whole 6pt cells.
    expect(plain.lineRight).toBeLessThanOrEqual(plain.tableLeft - 9);
    expect(plain.lineRight).toBeGreaterThan(plain.tableLeft - 29);
    expect(indented.lineRight).toBeLessThanOrEqual(plain.tableLeft - 29);
    expect(indented.lineRight).toBeGreaterThan(plain.tableLeft - 49);
  });

  test('a left-aligned table and the text on its right move by the indent', () => {
    const plain = lay({ position: LEFT }, 14);
    const indented = lay({ position: LEFT, indent: 400 }, 14);
    expect(indented.tableLeft).toBe(plain.tableLeft + 20);
    expect(indented.lineLeft).toBe(plain.lineLeft + 20);
  });

  test('a centered table moves right by half the indent', () => {
    expect(lay({ position: CENTER, indent: 400 }, 14).tableLeft).toBe(
      lay({ position: CENTER }, 14).tableLeft + 10
    );
  });

  test('controls: a negative indent, mode 15, and a right-to-left table change nothing', () => {
    for (const position of [LEFT, RIGHT]) {
      expect(lay({ position, indent: -200 }, 14)).toEqual(lay({ position }, 14));
      expect(lay({ position, indent: 400 }, 15)).toEqual(lay({ position }, 15));
      const extra = '<w:bidiVisual/>';
      expect(lay({ position, indent: 400, extra }, 14)).toEqual(lay({ position, extra }, 14));
    }
  });
});
