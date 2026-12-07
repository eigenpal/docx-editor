// Column resize from laid-out widths: an autofit table (`w:tblLayout`, ECMA-376 Part 1
// 17.4.52) paints columns at other widths than its `w:gridCol` values (17.4.16). The resize
// writes the painted widths to every column and keeps the layout type.

import { describe, expect, test } from 'bun:test';
import {
  readOoxmlPart,
  WML_NAMESPACE_URI,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlPart,
} from '../package/ooxml-tree.ts';
import { applyTreeOp, validateTreeOp } from '../store/tree-ops.ts';
import { wmlChildNamed } from '../store/tree-op-table-shared.ts';

const W = WML_NAMESPACE_URI;

function load(body: string): OoxmlPart {
  const result = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
  });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

function collect(root: OoxmlNode, match: (node: OoxmlElement) => boolean): OoxmlElement[] {
  const found: OoxmlElement[] = [];
  const visit = (node: OoxmlNode): void => {
    if (node.kind === 'textValue') return;
    if (match(node)) found.push(node);
    for (const child of node.children ?? []) visit(child);
  };
  visit(root);
  return found;
}

const attr = (node: OoxmlElement | undefined, name: string): string | undefined =>
  node?.attributes.find((a) => a.localName === name)?.value;

function table(part: OoxmlPart): OoxmlElement {
  return collect(part.root, (node) => node.kind === 'table')[0]!;
}

function gridCols(part: OoxmlPart): OoxmlElement[] {
  return collect(part.root, (node) => node.localName === 'gridCol');
}

function tblPrChild(part: OoxmlPart, name: string): OoxmlElement | undefined {
  const tblPr = wmlChildNamed(table(part), 'tblPr');
  return tblPr && wmlChildNamed(tblPr, name);
}

/** `w:tcW` of each cell, row by row. */
function cellWidths(part: OoxmlPart): string[][] {
  return collect(part.root, (node) => node.kind === 'tableRow').map((row) =>
    row.children
      .filter((child): child is OoxmlElement => child.kind === 'tableCell')
      .map((cell) => {
        const tcPr = wmlChildNamed(cell, 'tcPr');
        return attr(tcPr && wmlChildNamed(tcPr, 'tcW'), 'w') ?? '';
      })
  );
}

const CELL = (text: string, width: number): string =>
  `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/></w:tcPr>` +
  `<w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;

/** Three columns whose stored grid (1300/560/1700) is not what an autofit layout paints. */
function autofitTable(tblPr: string): string {
  const grid = [1300, 560, 1700];
  const row = (prefix: string): string =>
    `<w:tr>${grid.map((width, i) => CELL(`${prefix}${i}`, width)).join('')}</w:tr>`;
  return (
    `<w:tbl><w:tblPr>${tblPr}</w:tblPr><w:tblGrid>` +
    grid.map((width) => `<w:gridCol w:w="${width}"/>`).join('') +
    `</w:tblGrid>${row('a')}${row('b')}</w:tbl>`
  );
}

const PAINTED = [1290, 1080, 1190];

describe('column resize from laid-out widths', () => {
  test('divider resize writes painted widths to every column and keeps autofit layout', () => {
    const part = load(autofitTable('<w:tblW w:w="3560" w:type="dxa"/>'));
    const [c0, c1, c2] = gridCols(part);
    const result = applyTreeOp(part, {
      op: 'setTableColumnWidths',
      tableId: table(part).id,
      leftGridColumnId: c0!.id,
      rightGridColumnId: c1!.id,
      leftWidthTwips: 800,
      rightWidthTwips: 1570,
      layoutWidthsTwips: PAINTED,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(gridCols(result.part).map((col) => attr(col, 'w'))).toEqual(['800', '1570', '1190']);
    expect(cellWidths(result.part)).toEqual([
      ['800', '1570', '1190'],
      ['800', '1570', '1190'],
    ]);
    expect(tblPrChild(result.part, 'tblLayout')).toBeUndefined();
    expect(attr(tblPrChild(result.part, 'tblW'), 'w')).toBe('3560');
    expect(attr(tblPrChild(result.part, 'tblW'), 'type')).toBe('dxa');
    expect(c2!.id).toBe(gridCols(result.part)[2]!.id);
  });

  test('keeps a percent table width and a stated autofit layout', () => {
    const part = load(
      autofitTable('<w:tblW w:w="5000" w:type="pct"/><w:tblLayout w:type="autofit"/>')
    );
    const [, c1, c2] = gridCols(part);
    const result = applyTreeOp(part, {
      op: 'setTableColumnWidths',
      tableId: table(part).id,
      leftGridColumnId: c1!.id,
      rightGridColumnId: c2!.id,
      leftWidthTwips: 1280,
      rightWidthTwips: 990,
      layoutWidthsTwips: PAINTED,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(attr(tblPrChild(result.part, 'tblLayout'), 'type')).toBe('autofit');
    expect(attr(tblPrChild(result.part, 'tblW'), 'type')).toBe('pct');
    expect(attr(tblPrChild(result.part, 'tblW'), 'w')).toBe('5000');
    expect(gridCols(result.part).map((col) => attr(col, 'w'))).toEqual(['1290', '1280', '990']);
  });

  test('keeps fixed layout on a fixed table', () => {
    const part = load(autofitTable('<w:tblLayout w:type="fixed"/>'));
    const [c0, c1] = gridCols(part);
    const result = applyTreeOp(part, {
      op: 'setTableColumnWidths',
      tableId: table(part).id,
      leftGridColumnId: c0!.id,
      rightGridColumnId: c1!.id,
      leftWidthTwips: 1000,
      rightWidthTwips: 1370,
      layoutWidthsTwips: PAINTED,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(attr(tblPrChild(result.part, 'tblLayout'), 'type')).toBe('fixed');
    expect(tblPrChild(result.part, 'tblW')).toBeUndefined();
  });

  test('right edge resize writes the painted grid and the new total, and keeps autofit', () => {
    const part = load(autofitTable('<w:tblW w:w="0" w:type="auto"/>'));
    const [, , c2] = gridCols(part);
    const result = applyTreeOp(part, {
      op: 'setTableRightEdgeWidth',
      tableId: table(part).id,
      gridColumnId: c2!.id,
      columnWidthTwips: 1500,
      tableWidthTwips: 3870,
      layoutWidthsTwips: PAINTED,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(gridCols(result.part).map((col) => attr(col, 'w'))).toEqual(['1290', '1080', '1500']);
    expect(tblPrChild(result.part, 'tblLayout')).toBeUndefined();
    expect(attr(tblPrChild(result.part, 'tblW'), 'w')).toBe('3870');
    expect(attr(tblPrChild(result.part, 'tblW'), 'type')).toBe('dxa');
  });

  test('a cell that spans columns takes the sum of their laid-out widths', () => {
    const merged =
      `<w:tr><w:tc><w:tcPr><w:tcW w:w="1860" w:type="dxa"/><w:gridSpan w:val="2"/></w:tcPr>` +
      `<w:p><w:r><w:t>span</w:t></w:r></w:p></w:tc>${CELL('x', 1700)}</w:tr>`;
    const part = load(autofitTable('').replace('</w:tblGrid>', `</w:tblGrid>${merged}`));
    const [, c1, c2] = gridCols(part);
    const result = applyTreeOp(part, {
      op: 'setTableColumnWidths',
      tableId: table(part).id,
      leftGridColumnId: c1!.id,
      rightGridColumnId: c2!.id,
      leftWidthTwips: 1280,
      rightWidthTwips: 990,
      layoutWidthsTwips: PAINTED,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(cellWidths(result.part)).toEqual([
      ['2570', '990'],
      ['1290', '1280', '990'],
      ['1290', '1280', '990'],
    ]);
  });

  test('an undefined layoutWidthsTwips is the same as none', () => {
    const part = load(autofitTable(''));
    const [c0, c1] = gridCols(part);
    const result = applyTreeOp(part, {
      op: 'setTableColumnWidths',
      tableId: table(part).id,
      leftGridColumnId: c0!.id,
      rightGridColumnId: c1!.id,
      leftWidthTwips: 1000,
      rightWidthTwips: 860,
      layoutWidthsTwips: undefined,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(attr(tblPrChild(result.part, 'tblLayout'), 'type')).toBe('fixed');
  });

  test('refuses widths that do not match the laid-out start', () => {
    const part = load(autofitTable(''));
    const [c0, c1, c2] = gridCols(part);
    const tableId = table(part).id;
    const divider = {
      op: 'setTableColumnWidths' as const,
      tableId,
      leftGridColumnId: c0!.id,
      rightGridColumnId: c1!.id,
    };
    // The stored pair total (1860) is valid only without laid-out widths.
    expect(
      validateTreeOp(part, {
        ...divider,
        leftWidthTwips: 900,
        rightWidthTwips: 960,
        layoutWidthsTwips: PAINTED,
      })
    ).toBe('invalidArgs');
    // No change from the laid-out start.
    expect(
      validateTreeOp(part, {
        ...divider,
        leftWidthTwips: 1290,
        rightWidthTwips: 1080,
        layoutWidthsTwips: PAINTED,
      })
    ).toBe('invalidArgs');
    for (const layoutWidthsTwips of [[1290, 1080], [1290, 1080, 0], [1290, 1080, 1.5], []]) {
      expect(
        validateTreeOp(part, {
          ...divider,
          leftWidthTwips: 1000,
          rightWidthTwips: 1370,
          layoutWidthsTwips,
        })
      ).toBe('invalidArgs');
    }
    expect(
      validateTreeOp(part, {
        op: 'setTableRightEdgeWidth',
        tableId,
        gridColumnId: c2!.id,
        columnWidthTwips: 1500,
        tableWidthTwips: 3560 - 1700 + 1500,
        layoutWidthsTwips: PAINTED,
      })
    ).toBe('invalidArgs');
  });
});
