// Delete cells and shift the others left or up, through the tree ops. Each case checks the
// saved markup for the selection: `w:tc` (CT_Tc, ECMA-376 Part 1
// §17.4.65), `w:gridAfter` (§17.4.14), `w:wAfter` (§17.4.85), `w:vMerge` (§17.4.84).

import { describe, expect, test } from 'bun:test';
import {
  readOoxmlPart,
  serializeOoxmlPart,
  WML_NAMESPACE_URI,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlPart,
} from '../package/ooxml-tree.ts';
import { applyTreeOp } from '../store/tree-ops.ts';
import { wmlAttributeValue, wmlChildNamed } from '../store/tree-op-table-shared.ts';
import { TreeDocumentStore } from '../store/tree-store.ts';
import type { TreeDocOp } from '../store/tree-op-types.ts';

const W = WML_NAMESPACE_URI;

function load(body: string): OoxmlPart {
  const result = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
  });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

const P = (text: string): string => (text ? `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>` : '<w:p/>');
const CELL = (text: string, tcPr = ''): string =>
  `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/>${tcPr}</w:tcPr>${P(text)}</w:tc>`;
const ROW = (...cells: string[]): string => `<w:tr>${cells.join('')}</w:tr>`;
const GRID = (...widths: number[]): string =>
  `<w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>`;
const TABLE = (grid: string, ...rows: string[]): string =>
  `<w:tbl><w:tblPr/>${grid}${rows.join('')}</w:tbl><w:p/>`;

function all(root: OoxmlNode, kind: OoxmlElement['kind']): OoxmlElement[] {
  const found: OoxmlElement[] = [];
  const visit = (node: OoxmlNode): void => {
    if (node.kind === 'textValue') return;
    if (node.kind === kind) found.push(node);
    for (const child of node.children) visit(child);
  };
  visit(root);
  return found;
}

function textOf(node: OoxmlNode): string {
  if (node.kind === 'textValue') return node.value;
  return node.children.map(textOf).join('');
}

/** Rows of `text/span^` (`^` restart, `|` continue), paragraphs joined by `+`. */
function shape(part: OoxmlPart): string[] {
  const table = all(part.root, 'table')[0]!;
  return table.children
    .filter((child) => child.kind === 'tableRow')
    .map((row) =>
      (row as OoxmlElement).children
        .filter((child) => child.kind === 'tableCell')
        .map((cell) => {
          const tcPr = wmlChildNamed(cell as OoxmlElement, 'tcPr');
          const span = tcPr && wmlChildNamed(tcPr, 'gridSpan');
          const vMerge = tcPr && wmlChildNamed(tcPr, 'vMerge');
          const text = (cell as OoxmlElement).children
            .filter((child) => child.kind === 'paragraph')
            .map(textOf)
            .join('+');
          return (
            (text || '_') +
            (span ? `/${wmlAttributeValue(span, 'val')}` : '') +
            (vMerge ? (wmlAttributeValue(vMerge, 'val') === 'restart' ? '^' : '|') : '')
          );
        })
        .join(' ')
    );
}

function gridOf(part: OoxmlPart): string[] {
  const grid = wmlChildNamed(all(part.root, 'table')[0]!, 'tblGrid')!;
  return grid.children.map((col) => wmlAttributeValue(col as OoxmlElement, 'w') ?? '');
}

function cellIds(part: OoxmlPart): string[][] {
  return all(part.root, 'tableRow').map((row) =>
    row.children.filter((child) => child.kind === 'tableCell').map((cell) => cell.id)
  );
}

function tableId(part: OoxmlPart): string {
  return all(part.root, 'table')[0]!.id;
}

function apply(part: OoxmlPart, op: TreeDocOp): OoxmlPart {
  const result = applyTreeOp(part, op);
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

function reopen(part: OoxmlPart): OoxmlPart {
  const result = readOoxmlPart(serializeOoxmlPart(part), {
    name: part.name,
    contentType: part.contentType,
  });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

/** `w:gridAfter`/`w:wAfter` of each row, as `after:width`, or `-`. */
function ends(part: OoxmlPart): string[] {
  return all(part.root, 'tableRow').map((row) => {
    const trPr = wmlChildNamed(row, 'trPr');
    const after = trPr && wmlChildNamed(trPr, 'gridAfter');
    const width = trPr && wmlChildNamed(trPr, 'wAfter');
    return after
      ? `${wmlAttributeValue(after, 'val')}:${width ? wmlAttributeValue(width, 'w') : '?'}`
      : '-';
  });
}

const PLAIN = TABLE(
  GRID(2000, 2000, 2000),
  ROW(CELL('r1c1'), CELL('r1c2'), CELL('r1c3')),
  ROW(CELL('r2c1'), CELL('r2c2'), CELL('r2c3')),
  ROW(CELL('r3c1'), CELL('r3c2'), CELL('r3c3'))
);
const RAGGED = TABLE(
  GRID(2000, 2000, 2000),
  ROW(CELL('r1c1'), CELL('r1c2'), CELL('r1c3')),
  `<w:tr><w:trPr><w:gridAfter w:val="1"/><w:wAfter w:w="2000" w:type="dxa"/></w:trPr>${CELL('r2c1')}${CELL('r2c2')}</w:tr>`,
  ROW(CELL('r3c1'), CELL('r3c2'), CELL('r3c3'))
);
const MERGED = TABLE(
  GRID(2000, 2000, 2000),
  ROW(CELL('r1c12', '<w:gridSpan w:val="2"/>'), CELL('r1c3')),
  ROW(CELL('r2c1'), CELL('r2c2'), CELL('r2c3', '<w:vMerge w:val="restart"/>')),
  ROW(CELL('r3c1'), CELL('r3c2'), CELL('', '<w:vMerge/>'))
);

const shift = (part: OoxmlPart, cells: readonly string[], direction: 'left' | 'up'): OoxmlPart =>
  apply(part, { op: 'shiftTableCells', tableId: tableId(part), cellIds: cells, direction });

const refused = (part: OoxmlPart, cells: readonly string[], direction: 'left' | 'up') => {
  const result = applyTreeOp(part, {
    op: 'shiftTableCells',
    tableId: tableId(part),
    cellIds: cells,
    direction,
  });
  return result.ok ? null : result.reason;
};

describe('shiftTableCells left', () => {
  test('removes a column part and ends those rows early', () => {
    const part = load(PLAIN);
    const ids = cellIds(part);
    const out = reopen(shift(part, [ids[0]![0]!, ids[1]![0]!], 'left'));
    expect(shape(out)).toEqual(['r1c2 r1c3', 'r2c2 r2c3', 'r3c1 r3c2 r3c3']);
    expect(ends(out)).toEqual(['1:2000', '1:2000', '-']);
    expect(gridOf(out)).toEqual(['2000', '2000', '2000']);
  });

  test('removes cells at the right edge, two grid columns at once', () => {
    const part = load(PLAIN);
    const ids = cellIds(part);
    const out = shift(part, [ids[0]![1]!, ids[0]![2]!, ids[1]![1]!, ids[1]![2]!], 'left');
    expect(shape(out)).toEqual(['r1c1', 'r2c1', 'r3c1 r3c2 r3c3']);
    expect(ends(out)).toEqual(['2:4000', '2:4000', '-']);
  });

  test('removes one cell in the middle', () => {
    const part = load(PLAIN);
    const out = shift(part, [cellIds(part)[1]![1]!], 'left');
    expect(shape(out)).toEqual(['r1c1 r1c2 r1c3', 'r2c1 r2c3', 'r3c1 r3c2 r3c3']);
    expect(ends(out)).toEqual(['-', '1:2000', '-']);
  });

  test('adds to the gridAfter a ragged row already has', () => {
    const part = load(RAGGED);
    const out = shift(part, [cellIds(part)[1]![0]!], 'left');
    expect(shape(out)).toEqual(['r1c1 r1c2 r1c3', 'r2c2', 'r3c1 r3c2 r3c3']);
    expect(ends(out)).toEqual(['-', '2:4000', '-']);
  });

  test('undoes a vertical merge that no longer lines up', () => {
    const part = load(MERGED);
    const out = shift(part, [cellIds(part)[1]![0]!], 'left');
    expect(shape(out)).toEqual(['r1c12/2 r1c3', 'r2c2 r2c3', 'r3c1 r3c2 _']);
  });

  test('deletes a row that loses every cell', () => {
    const part = load(PLAIN);
    const ids = cellIds(part);
    const out = shift(part, [...ids[1]!], 'left');
    expect(shape(out)).toEqual(['r1c1 r1c2 r1c3', 'r3c1 r3c2 r3c3']);
  });

  test('is one undo step in the store', () => {
    const part = load(PLAIN);
    const store = new TreeDocumentStore(part);
    const before = serializeOoxmlPart(store.part);
    const result = store.transact((tx) => {
      tx.apply({
        op: 'shiftTableCells',
        tableId: tableId(part),
        cellIds: [cellIds(part)[0]![0]!],
        direction: 'left',
      });
    });
    expect(result.ok).toBe(true);
    store.undo();
    expect(serializeOoxmlPart(store.part)).toBe(before);
  });
});

describe('shiftTableCells up', () => {
  test('moves a column part up and empties the bottom cells', () => {
    const part = load(PLAIN);
    const ids = cellIds(part);
    const out = reopen(shift(part, [ids[0]![0]!, ids[1]![0]!], 'up'));
    expect(shape(out)).toEqual(['r3c1 r1c2 r1c3', '_ r2c2 r2c3', '_ r3c2 r3c3']);
    expect(ends(out)).toEqual(['-', '-', '-']);
  });

  test('moves a block up by its height', () => {
    const part = load(PLAIN);
    const ids = cellIds(part);
    const out = shift(part, [ids[0]![0]!, ids[0]![1]!, ids[1]![0]!, ids[1]![1]!], 'up');
    expect(shape(out)).toEqual(['r3c1 r3c2 r1c3', '_ _ r2c3', '_ _ r3c3']);
  });

  test('moves one cell up', () => {
    const part = load(PLAIN);
    const out = shift(part, [cellIds(part)[1]![1]!], 'up');
    expect(shape(out)).toEqual(['r1c1 r1c2 r1c3', 'r2c1 r3c2 r2c3', 'r3c1 _ r3c3']);
  });

  test('keeps the moved paragraphs and the selected cells by id', () => {
    const part = load(PLAIN);
    const ids = cellIds(part);
    const moved = all(part.root, 'paragraph').find((p) => textOf(p) === 'r3c2')!.id;
    const out = shift(part, [ids[1]![1]!], 'up');
    expect(cellIds(out)[1]![1]).toBe(ids[1]![1]!);
    expect(all(out.root, 'paragraph').find((p) => textOf(p) === 'r3c2')!.id).toBe(moved);
  });

  test('works in a ragged table above the skipped column', () => {
    const part = load(RAGGED);
    const out = shift(part, [cellIds(part)[0]![1]!], 'up');
    expect(shape(out)).toEqual(['r1c1 r2c2 r1c3', 'r2c1 r3c2', 'r3c1 _ r3c3']);
  });

  test('keeps the span and the shading of the cells whose content moves up', () => {
    const wide = (text: string) =>
      CELL(text, '<w:gridSpan w:val="2"/><w:shd w:val="clear" w:color="auto" w:fill="FFFF00"/>');
    const part = load(
      TABLE(
        GRID(2000, 2000, 2000),
        ROW(wide('a1'), CELL('c1')),
        ROW(wide('a2'), CELL('c2')),
        ROW(wide('a3'), CELL('c3'))
      )
    );
    const out = reopen(shift(part, [cellIds(part)[0]![0]!], 'up'));
    expect(shape(out)).toEqual(['a2/2 c1', 'a3/2 c2', '_/2 c3']);
    const fills = all(out.root, 'tableRow').map((row) => {
      const tcPr = wmlChildNamed(
        row.children.find((c) => c.kind === 'tableCell') as OoxmlElement,
        'tcPr'
      );
      const shd = tcPr && wmlChildNamed(tcPr, 'shd');
      return shd ? wmlAttributeValue(shd, 'fill') : null;
    });
    expect(fills).toEqual(['FFFF00', 'FFFF00', 'FFFF00']);
  });

  test('refuses a column with a skipped grid column below', () => {
    const part = load(RAGGED);
    expect(refused(part, [cellIds(part)[0]![2]!], 'up')).toBe('cells-cannot-shift');
  });

  test('refuses merged cells in the columns', () => {
    const part = load(MERGED);
    const ids = cellIds(part);
    expect(refused(part, [ids[0]![0]!], 'up')).toBe('cells-cannot-shift');
    expect(refused(part, [ids[0]![1]!], 'up')).toBe('cells-cannot-shift');
  });

  test('refuses a selection that is no rectangle', () => {
    const part = load(PLAIN);
    const ids = cellIds(part);
    expect(refused(part, [ids[0]![0]!, ids[1]![1]!], 'up')).toBe('cells-cannot-shift');
  });
});

describe('shiftTableCells arguments', () => {
  test('refuses unknown cells, an unknown direction, and cells in a vertical merge', () => {
    const part = load(MERGED);
    const ids = cellIds(part);
    expect(refused(part, ['nope'], 'left')).toBe('invalidArgs');
    expect(refused(part, [ids[1]![0]!], 'down' as 'left')).toBe('invalidArgs');
    expect(refused(part, [ids[1]![2]!], 'left')).toBe('cells-cannot-shift');
  });
});

test('shifting away the last cells cannot drop a permission between cells', () => {
  const part = load(
    TABLE(
      GRID(2000, 2000),
      ROW(CELL('A'), '<w:permStart w:id="note" w:edGrp="everyone"/>', CELL('B')),
      ROW(CELL('C'), CELL('D'), '<w:permEnd w:id="note"/>')
    )
  );
  const ids = cellIds(part);
  expect(refused(part, ids[0]!, 'left')).toBe('unsupported');
  expect(refused(part, ids[1]!, 'left')).toBe('unsupported');
});
