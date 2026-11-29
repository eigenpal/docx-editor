// Two floating tables that may not overlap (`w:tblOverlap`, CT_TblOverlap, ECMA-376 Part 1,
// 17.4.56), each with a table indent (`w:tblInd`, CT_TblWidth, 17.4.50), before compatibility
// mode 15 (`w:compatSetting`, 17.15.3.4).
//
// The positioning frame of a floating table (`w:tblpPr`, CT_TblPPr, 17.4.57) holds the table
// indent, so the later table clears the frame of the earlier one, and its own grid starts its
// own indent after the place the frame takes.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlElement } from '@docx-editor.dev/core/store';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import type { BlockFragmentRecord, TableFragmentRecord } from '../semantic-records.ts';
import { positionedTableAnchors } from '../table-float-position.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const WORDS = Array.from({ length: 60 }, (_, index) => `word${index % 10}`).join(' ');
const measurer = createFixedMeasurer(6, 12);

/** A 100pt left-aligned floating table without cell margins, 9pt from text on both sides. */
function floatingTable(rows: number, indent: number | undefined, xSpec = 'left'): string {
  const row =
    '<w:tr><w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>' +
    '<w:p><w:r><w:t>Cell</w:t></w:r></w:p></w:tc></w:tr>';
  return (
    '<w:tbl><w:tblPr><w:tblpPr w:leftFromText="180" w:rightFromText="180" w:vertAnchor="text" ' +
    `w:horzAnchor="margin" w:tblpXSpec="${xSpec}" w:tblpY="1"/><w:tblOverlap w:val="never"/>` +
    '<w:tblW w:w="2000" w:type="dxa"/>' +
    (indent === undefined ? '' : `<w:tblInd w:w="${indent}" w:type="dxa"/>`) +
    '<w:tblLayout w:type="fixed"/>' +
    '<w:tblCellMar><w:left w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar>' +
    `</w:tblPr><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>${row.repeat(rows)}</w:tbl>`
  );
}

/** A tall table, a paragraph, then a short table that meets the tall one. */
function pair(first: number | undefined, second: number | undefined): string {
  return (
    floatingTable(5, first) +
    '<w:p><w:r><w:t>Between</w:t></w:r></w:p>' +
    floatingTable(1, second) +
    `<w:p><w:r><w:t>${WORDS}</w:t></w:r></w:p>`
  );
}

function layOut(bodyXml: string, compatibilityMode: number) {
  const parsed = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body>${bodyXml}` +
      '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/>' +
      '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>' +
      '</w:body></w:document>',
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!parsed.ok) throw new Error(parsed.reason);
  return layoutSemanticDocument(parsed.part, 1, { measurer, compatibilityMode });
}

const tablesOf = (blocks: readonly BlockFragmentRecord[]) =>
  blocks.filter((block): block is TableFragmentRecord => block.kind === 'table');

/** Two tables in a row with the same `w:tblpPr`: they stack as one table. */
function stack(first: number | undefined, second: number | undefined): string {
  return (
    floatingTable(2, first) + floatingTable(2, second) + `<w:p><w:r><w:t>${WORDS}</w:t></w:r></w:p>`
  );
}

type Indent = number | undefined;

/** The left edges of the two tables, from the left edge of what holds them. */
function bodyLefts(first: Indent, second: Indent, mode: number, xml = pair) {
  const [upper, lower] = tablesOf(layOut(xml(first, second), mode).pages[0]!.fragments);
  if (xml === pair) expect(lower!.box.y).toBeLessThan(upper!.box.y + upper!.box.height);
  else expect(lower!.box.y).toBeCloseTo(upper!.box.y + upper!.box.height, 6);
  return [upper!.box.x, lower!.box.x];
}

function cellLefts(first: Indent, second: Indent, mode: number, xml = pair) {
  const cell =
    '<w:tbl><w:tblPr><w:tblW w:w="8000" w:type="dxa"/><w:tblLayout w:type="fixed"/>' +
    '<w:tblCellMar><w:left w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar>' +
    '</w:tblPr><w:tblGrid><w:gridCol w:w="8000"/></w:tblGrid><w:tr><w:tc>' +
    `${xml(first, second)}</w:tc></w:tr></w:tbl><w:p/>`;
  const outer = tablesOf(layOut(cell, mode).pages[0]!.fragments)[0]!;
  const [upper, lower] = tablesOf(outer.rows[0]!.cells[0]!.blocks);
  if (xml === pair) expect(lower!.box.y).toBeLessThan(upper!.box.y + upper!.box.height);
  else expect(lower!.box.y).toBeCloseTo(upper!.box.y + upper!.box.height, 6);
  return [upper!.box.x - outer.box.x, lower!.box.x - outer.box.x];
}

describe('two floating tables that may not overlap, with table indents', () => {
  test('without an indent, the later table starts both text distances after the earlier one', () => {
    expect(bodyLefts(undefined, undefined, 14)).toEqual([0, 118]);
    expect(cellLefts(undefined, undefined, 14)).toEqual([0, 118]);
  });

  test('the indent of the later table moves that table only', () => {
    expect(bodyLefts(undefined, 400, 14)).toEqual([0, 138]);
    expect(cellLefts(undefined, 400, 14)).toEqual([0, 138]);
  });

  test('the indent of the earlier table moves both tables', () => {
    expect(bodyLefts(400, undefined, 14)).toEqual([20, 138]);
    expect(cellLefts(400, undefined, 14)).toEqual([20, 138]);
    expect(bodyLefts(400, 400, 14)).toEqual([20, 158]);
    expect(cellLefts(400, 400, 14)).toEqual([20, 158]);
  });

  test('a negative indent moves the tables left in the body', () => {
    // The later table then starts 1pt inside the earlier table's 9pt text distance.
    expect(bodyLefts(undefined, -200, 14)).toEqual([0, 108]);
    expect(bodyLefts(-200, undefined, 14)).toEqual([-10, 108]);
  });

  test('a negative indent does nothing in a table cell', () => {
    expect(cellLefts(undefined, -200, 14)).toEqual([0, 118]);
    expect(cellLefts(-200, undefined, 14)).toEqual([0, 118]);
  });

  test('mode 15 places the tables as it does without an indent', () => {
    expect(bodyLefts(400, 400, 15)).toEqual(bodyLefts(undefined, undefined, 15));
    expect(cellLefts(400, 400, 15)).toEqual(cellLefts(undefined, undefined, 15));
  });
});

describe('floating tables with the same position that stack as one table', () => {
  // One frame positions the stack. It holds the indent of the first table.
  test('the indent of the first table moves every table of the stack', () => {
    expect(bodyLefts(400, undefined, 14, stack)).toEqual([20, 20]);
    expect(bodyLefts(400, 400, 14, stack)).toEqual([20, 20]);
    expect(bodyLefts(-200, undefined, 14, stack)).toEqual([-10, -10]);
    expect(cellLefts(400, undefined, 14, stack)).toEqual([20, 20]);
    expect(cellLefts(400, 400, 14, stack)).toEqual([20, 20]);
  });

  test('the indent of a later table does not move it', () => {
    expect(bodyLefts(undefined, 400, 14, stack)).toEqual([0, 0]);
    expect(bodyLefts(undefined, -200, 14, stack)).toEqual([0, 0]);
    expect(bodyLefts(400, -200, 14, stack)).toEqual([20, 20]);
    expect(cellLefts(undefined, 400, 14, stack)).toEqual([0, 0]);
  });

  test('text beside a later table wraps around the frame of the first table', () => {
    const lineLeft = (first: Indent, second: Indent) => {
      const layout = layOut(stack(first, second), 14);
      const [, lower] = tablesOf(layout.pages[0]!.fragments);
      const paragraph = layout.pages[0]!.fragments.find((block) => block.kind === 'paragraph')!;
      if (paragraph.kind !== 'paragraph') throw new Error('expected the wrapped paragraph');
      const line = paragraph.lines.find((candidate) => candidate.box.y >= lower!.box.y)!;
      const word = line.spans.find((span) => span.text.trim() !== '')!;
      return line.box.x + word.box.x;
    };
    expect(lineLeft(undefined, 400)).toBe(lineLeft(undefined, undefined));
    expect(lineLeft(400, undefined)).toBe(lineLeft(undefined, undefined) + 20);
  });

  test('text on the left of a right-aligned stack ends the first indent sooner, beside each table', () => {
    const lineRights = (first: Indent, second: Indent) => {
      const xml =
        floatingTable(2, first, 'right') +
        floatingTable(2, second, 'right') +
        `<w:p><w:r><w:t>${WORDS}</w:t></w:r></w:p>`;
      const layout = layOut(xml, 14);
      const [upper, lower] = tablesOf(layout.pages[0]!.fragments);
      expect(lower!.box.x).toBe(upper!.box.x);
      const paragraph = layout.pages[0]!.fragments.find((block) => block.kind === 'paragraph')!;
      if (paragraph.kind !== 'paragraph') throw new Error('expected the wrapped paragraph');
      const right = (line: (typeof paragraph.lines)[number]) => {
        const word = line.spans.filter((span) => span.text.trim() !== '').at(-1)!;
        return line.box.x + word.box.x + word.box.width;
      };
      const beside = (table: TableFragmentRecord) =>
        right(paragraph.lines.find((line) => line.box.y >= table.box.y)!);
      return [upper!.box.x, beside(upper!), beside(lower!)];
    };
    const [left, upper, lower] = lineRights(undefined, undefined);
    // The band starts 9pt before the tables, and 29pt before them with the indent. A line
    // holds whole words.
    expect(upper).toBe(lower);
    expect(upper).toBeLessThanOrEqual(left! - 9);
    expect(upper).toBeGreaterThan(left! - 29);
    const framed = lineRights(400, undefined);
    expect(framed[0]).toBe(left);
    expect(framed[1]).toBe(framed[2]);
    expect(framed[1]).toBeLessThanOrEqual(left! - 29);
    expect(lineRights(undefined, 400)).toEqual([left, upper, lower]);
  });

  test('one walk of the blocks gives each table of a stack the frame of the first table', () => {
    // A fresh tree: no earlier layout recorded its stacks.
    const frames = (xml: string) => {
      const parsed = readOoxmlPart(
        `<w:document xmlns:w="${W}"><w:body>${xml}<w:sectPr/></w:body></w:document>`,
        { name: '/word/document.xml', contentType: 'app/xml' }
      );
      if (!parsed.ok) throw new Error(parsed.reason);
      const body = parsed.part.root.children.find((node) => node.kind === 'body') as OoxmlElement;
      const blocks = body.children
        .filter((node): node is OoxmlElement => node.kind === 'table' || node.kind === 'paragraph')
        .map((node) =>
          node.kind === 'table'
            ? { kind: 'table' as const, table: node }
            : { kind: 'paragraph' as const, paragraph: node, props: [] }
        );
      return positionedTableAnchors(blocks, 468, undefined, 'all-markup', undefined, 14).map(
        (anchor) => anchor.float.frameIndentPt ?? 0
      );
    };
    expect(frames(stack(400, undefined))).toEqual([20, 20]);
    expect(frames(stack(undefined, 400))).toEqual([0, 0]);
    expect(frames(pair(400, undefined))).toEqual([20, 0]);
  });

  test('a table that stops stacking takes its own indent again', () => {
    // The same two tables with a paragraph between them: the later one is on its own.
    expect(bodyLefts(undefined, 400, 14, stack)[1]).toBe(0);
    expect(bodyLefts(undefined, 400, 14)[1]).toBe(138);
  });

  test('mode 15 places the stack as it does without an indent', () => {
    expect(bodyLefts(400, 400, 15, stack)).toEqual(bodyLefts(undefined, undefined, 15, stack));
    expect(cellLefts(400, undefined, 15, stack)).toEqual(
      cellLefts(undefined, undefined, 15, stack)
    );
  });
});
