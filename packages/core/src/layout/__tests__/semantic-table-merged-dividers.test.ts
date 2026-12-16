// Column dividers on tables with merged cells: a divider shows where the row has a cell edge,
// and names the grid columns on either side even when this row's cell spans one of them.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlPart } from '../../store/package/ooxml-tree.ts';
import {
  findTableInteractionAt,
  pageContentToSheet,
  tableInteractionIndex,
} from '../semantic-table-interaction.ts';
import {
  createFixedMeasurer,
  layoutSemanticDocument,
  type SemanticLayout,
  type TableFragmentRecord,
} from '../semantic-layout.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const tc = (content: string, tcPr = '') =>
  `<w:tc>${tcPr ? `<w:tcPr>${tcPr}</w:tcPr>` : ''}${content}</w:tc>`;
const tr = (cells: string) => `<w:tr>${cells}</w:tr>`;
const GRID =
  '<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>';

function layout(body: string): SemanticLayout {
  const result = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'app/xml',
  });
  if (!result.ok) throw new Error(result.reason);
  const part: OoxmlPart = result.part;
  return layoutSemanticDocument(part, 1, {
    measurer: createFixedMeasurer(6, 14),
    geometry: { width: 400, height: 300, margin: { top: 10, right: 10, bottom: 10, left: 10 } },
  });
}

function tableOf(result: SemanticLayout): TableFragmentRecord {
  const table = result.pages[0]!.fragments.find((fragment) => fragment.kind === 'table');
  if (!table || table.kind !== 'table') throw new Error('no table');
  return table;
}

function hitAt(result: SemanticLayout, edge: number, row: number) {
  const table = tableOf(result);
  const x = table.box.x + table.columnEdges[edge]!;
  const y = table.rows[row]!.box.y + table.rows[row]!.box.height / 2;
  const sheet = pageContentToSheet(0, x, y, result);
  return findTableInteractionAt(tableInteractionIndex(result), sheet.x, sheet.y, result);
}

describe('column dividers on merged tables', () => {
  test('a row beside a vertical merge offers its dividers', () => {
    const result = layout(
      `<w:tbl>${GRID}` +
        tr(tc(p('A'), '<w:vMerge w:val="restart"/>') + tc(p('B')) + tc(p('C'))) +
        tr(tc(p(''), '<w:vMerge/>') + tc(p('E')) + tc(p('F'))) +
        `</w:tbl>${p('after')}`
    );
    const hit = hitAt(result, 1, 1);
    expect(hit?.kind).toBe('columnDivider');
    expect(hitAt(result, 2, 1)?.kind).toBe('columnDivider');
  });

  test('a divider names grid columns a merged cell in its row spans', () => {
    const result = layout(
      `<w:tbl>${GRID}` +
        tr(tc(p('A'), '<w:gridSpan w:val="2"/>') + tc(p('C'))) +
        tr(tc(p('D')) + tc(p('E')) + tc(p('F'))) +
        `</w:tbl>${p('after')}`
    );
    // Row 0 has no cell edge at grid boundary 1, so no divider there.
    expect(hitAt(result, 1, 0)?.kind).not.toBe('columnDivider');
    // At boundary 2 the left column is the spanned one, named from row 1.
    const hit = hitAt(result, 2, 0);
    expect(hit?.kind).toBe('columnDivider');
    if (hit?.kind === 'columnDivider') expect(hit.leftGridColumnId).not.toBe(hit.rightGridColumnId);
  });
});

describe('overlapping table resize targets', () => {
  test('a row split across pages keeps column handles but has no single-page height handle', () => {
    const result = layout(
      `<w:tbl>${GRID}${tr(tc(p('A').repeat(34)) + tc(p('B')) + tc(p('C')))}</w:tbl>`
    );
    const index = tableInteractionIndex(result);
    expect(index.occurrences.length).toBeGreaterThan(1);
    for (const { pageIndex, table, row } of index.occurrences) {
      expect(row.isContinuation || row.hasContinuation).toBe(true);
      const hit = (x: number, y: number) => {
        const sheet = pageContentToSheet(pageIndex, x, y, result);
        return findTableInteractionAt(index, sheet.x, sheet.y, result, 0, pageIndex);
      };
      expect(hit(row.box.x + 30, row.box.y + row.box.height)?.kind).not.toBe('rowDivider');
      expect(hit(table.box.x + table.columnEdges[1]!, row.box.y + row.box.height / 2)?.kind).toBe(
        'columnDivider'
      );
    }
  });

  function at(result: SemanticLayout, x: number, y: number) {
    const sheet = pageContentToSheet(0, x, y, result);
    return findTableInteractionAt(
      tableInteractionIndex(result),
      sheet.x,
      sheet.y,
      result,
      0,
      0,
      2.25,
      { pixelPt: 0.75 }
    );
  }

  test('a thin horizontal stroke wins where the row below starts a new column', () => {
    const result = layout(
      `<w:tbl>${GRID}` +
        tr(
          tc(
            p('A'),
            '<w:gridSpan w:val="2"/><w:tcBorders><w:bottom w:val="single" w:sz="4"/></w:tcBorders>'
          ) + tc(p('B'))
        ) +
        tr(tc(p('C')) + tc(p('D')) + tc(p('E'))) +
        '</w:tbl>'
    );
    const table = tableOf(result);
    const x = table.box.x + table.columnEdges[1]!;
    const y = table.rows[1]!.box.y;
    expect(at(result, x, y + 0.6)?.kind).toBe('rowDivider');
    expect(at(result, x, y + 2)?.kind).toBe('columnDivider');
  });

  test('a short row keeps its column reachable where both row handles overlap', () => {
    // At 60% zoom an exact 3 pt row (w:trHeight, CT_Height, §17.4.80)
    // fits inside either row handle. Its vertical rule still has a target.
    const result = layout(
      `<w:tbl>${GRID}` +
        tr(
          tc(
            p('A'),
            '<w:gridSpan w:val="2"/><w:tcBorders><w:bottom w:val="single" w:sz="4"/></w:tcBorders>'
          ) + tc(p('B'))
        ) +
        '<w:tr><w:trPr><w:trHeight w:hRule="exact" w:val="60"/></w:trPr>' +
        tc(p(''), '<w:tcBorders><w:right w:val="single" w:sz="4"/></w:tcBorders>') +
        tc(p('')) +
        tc(p('')) +
        '</w:tr></w:tbl>'
    );
    const table = tableOf(result);
    const row = table.rows[1]!;
    expect(row.box.height).toBeCloseTo(3);
    const atZoom = (dx: number, dy: number) => {
      const sheet = pageContentToSheet(
        0,
        table.box.x + table.columnEdges[1]! + dx,
        row.box.y + dy,
        result
      );
      return findTableInteractionAt(
        tableInteractionIndex(result),
        sheet.x,
        sheet.y,
        result,
        0,
        0,
        3.75,
        {
          pixelPt: 1.25,
          dividersOnly: true,
        }
      );
    };
    expect(atZoom(5, 0)?.kind).toBe('rowDivider');
    expect(atZoom(0.25, 1)?.kind).toBe('columnDivider');
    expect(atZoom(5, 3)?.kind).toBe('rowDivider');
  });

  test('a vertical border wins where a row ends at a vertically merged cell', () => {
    const result = layout(
      `<w:tbl>${GRID}` +
        tr(
          tc(p('A'), '<w:vMerge w:val="restart"/>') +
            tc(p('B'), '<w:tcBorders><w:bottom w:val="single" w:sz="4"/></w:tcBorders>') +
            tc(p('C'))
        ) +
        tr(tc(p(''), '<w:vMerge/>') + tc(p('D')) + tc(p('E'))) +
        '</w:tbl>'
    );
    const table = tableOf(result);
    const x = table.box.x + table.columnEdges[1]!;
    const y = table.rows[1]!.box.y;
    expect(at(result, x + 0.25, y + 0.2)?.kind).toBe('columnDivider');
    expect(at(result, x - 10, y)?.kind).not.toBe('rowDivider');
    expect(at(result, x + 10, y)?.kind).toBe('rowDivider');
  });

  test('the lower cell can own the horizontal stroke beside a trailing gap', () => {
    const result = layout(
      `<w:tbl>${GRID}<w:tr><w:trPr><w:gridAfter w:val="1"/></w:trPr>` +
        tc(p('A'), '<w:gridSpan w:val="2"/>') +
        '</w:tr>' +
        tr(
          tc(p('B')) +
            tc(p('C')) +
            tc(p('D'), '<w:tcBorders><w:top w:val="single" w:sz="4"/></w:tcBorders>')
        ) +
        '</w:tbl>'
    );
    const table = tableOf(result);
    const cell = table.rows[1]!.cells[2]!;
    const top = cell.borders?.strokes?.find((stroke) => stroke.side === 'top');
    expect(top).toBeDefined();
    const x = cell.box.x + cell.box.width - 0.2;
    expect(at(result, x, cell.box.y + top!.y + 0.5)?.kind).toBe('rowDivider');
    expect(at(result, x, cell.box.y + 2)?.kind).toBe('rightEdge');
  });

  test('the nearer of two adjacent dividers wins within the hit radius', () => {
    const result = layout(
      '<w:tbl><w:tblPr><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>' +
        '<w:gridCol w:w="1700"/><w:gridCol w:w="35"/><w:gridCol w:w="2000"/></w:tblGrid>' +
        tr(tc(p('A')) + tc(p('')) + tc(p('B'))) +
        '</w:tbl>'
    );
    const table = tableOf(result);
    const x = table.box.x + table.columnEdges[2]!;
    const y = table.rows[0]!.box.y + table.rows[0]!.box.height / 2;
    const hit = at(result, x - 0.25, y);
    expect(hit?.kind).toBe('columnDivider');
    if (hit?.kind === 'columnDivider') expect(hit.edgeX).toBe(table.columnEdges[2]!);
  });

  test('an inactive footer control cannot cover a body row divider', () => {
    const result = layout(
      `<w:tbl><w:tblPr><w:tblLayout w:type="fixed"/></w:tblPr>${GRID}${tr(tc(p('A')) + tc(p('B')) + tc(p('C')))}</w:tbl>`
    );
    const table = tableOf(result);
    const index = tableInteractionIndex(result);
    const row = index.occurrences[0]!;
    const y = row.row.box.y + row.row.box.height;
    const sheet = pageContentToSheet(0, table.box.x + 30, y, result);
    const footer = {
      ...row,
      nestingDepth: row.nestingDepth + 1,
      table: { ...table, tableId: 'other-story', box: { ...table.box, y: y + 5 } },
      row: { ...row.row, box: { ...row.row.box, y: y + 5 } },
    };
    const overlap = { ...index, occurrences: [row, footer] };
    expect(findTableInteractionAt(overlap, sheet.x, sheet.y, result)?.tableId).toBe('other-story');
    const hit = findTableInteractionAt(overlap, sheet.x, sheet.y, result, 0, 0, 2.25, {
      includeTable: (id) => id === table.tableId,
    });
    expect(hit?.kind).toBe('rowDivider');
    expect(hit?.tableId).toBe(table.tableId);
  });
});
