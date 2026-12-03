// moveTableRows / moveTableColumns: rows and grid columns reorder inside their table with
// every node id kept; merges are never cut; the tracked row form is a row insertion plus a
// deleted copy at the source.

import { describe, expect, test } from 'bun:test';
import {
  readOoxmlPart,
  serializeOoxmlPart,
  WML_NAMESPACE_URI,
  type OoxmlNode,
  type OoxmlPart,
} from '../package/ooxml-tree.ts';
import { applyTreeOp, validateTreeOp, type TreeDocOp } from '../store/tree-ops.ts';

const W = WML_NAMESPACE_URI;
const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
const p = (text: string, attrs = '') => `<w:p${attrs}><w:r><w:t>${text}</w:t></w:r></w:p>`;
const tc = (text: string, tcPr = '') =>
  `<w:tc>${tcPr ? `<w:tcPr>${tcPr}</w:tcPr>` : ''}${p(text)}</w:tc>`;
const tr = (cells: string, trPr = '') =>
  `<w:tr>${trPr ? `<w:trPr>${trPr}</w:trPr>` : ''}${cells}</w:tr>`;
const grid = (n: number) =>
  `<w:tblGrid>${Array.from({ length: n }, () => '<w:gridCol w:w="1000"/>').join('')}</w:tblGrid>`;
const table = (rows: string, cols = 2) => `<w:tbl><w:tblPr/>${grid(cols)}${rows}</w:tbl>`;
const simpleRows = (labels: string) =>
  [...labels].map((label) => tr(tc(`${label}1`) + tc(`${label}2`))).join('');

function load(body: string): OoxmlPart {
  const result = readOoxmlPart(
    `<w:document xmlns:w="${W}" xmlns:w14="${W14}"><w:body>${p('before')}${body}${p('after')}<w:sectPr/></w:body></w:document>`,
    {
      name: '/word/document.xml',
      contentType:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
    }
  );
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

type Element = Extract<OoxmlNode, { children: unknown }>;
const text = (node: OoxmlNode): string =>
  node.kind === 'textValue' ? node.value : node.children.map(text).join('');
const tableOf = (part: OoxmlPart) =>
  (part.root.children[0] as Element).children.find((node) => node.kind === 'table') as Element;
const rowsOf = (part: OoxmlPart) =>
  tableOf(part).children.filter((node) => node.kind === 'tableRow') as Element[];
const gridColsOf = (part: OoxmlPart) =>
  (tableOf(part).children.find((node) => node.kind === 'tableGrid') as Element).children;
/** Each row as its cells' text joined by `|`. */
const rowTexts = (part: OoxmlPart) =>
  rowsOf(part).map((row) =>
    row.children
      .filter((node) => node.kind === 'tableCell')
      .map(text)
      .join('|')
  );
const idsUnder = (node: OoxmlNode): string[] =>
  node.kind === 'textValue' ? [node.id] : [node.id, ...node.children.flatMap(idsUnder)];

function apply(part: OoxmlPart, op: TreeDocOp): OoxmlPart {
  const result = applyTreeOp(part, op);
  if (!result.ok) throw new Error(`refused: ${result.reason}`);
  return result.part;
}

const moveRows = (
  part: OoxmlPart,
  from: number,
  count: number,
  before: number | null,
  extra: Partial<Extract<TreeDocOp, { op: 'moveTableRows' }>> = {}
): Extract<TreeDocOp, { op: 'moveTableRows' }> => {
  const rows = rowsOf(part);
  return {
    op: 'moveTableRows',
    tableId: tableOf(part).id,
    rowIds: rows.slice(from, from + count).map((row) => row.id),
    beforeRowId: before === null ? null : rows[before]!.id,
    ...extra,
  };
};

const moveColumns = (
  part: OoxmlPart,
  from: number,
  count: number,
  before: number | null
): TreeDocOp => {
  const cols = gridColsOf(part);
  return {
    op: 'moveTableColumns',
    tableId: tableOf(part).id,
    gridColumnIds: cols.slice(from, from + count).map((col) => col.id),
    beforeGridColumnId: before === null ? null : cols[before]!.id,
  };
};

describe('moveTableRows', () => {
  test('moves a row up and keeps every node id', () => {
    const part = load(table(simpleRows('ABCD')));
    const moved = rowsOf(part)[2]!;
    const result = applyTreeOp(part, moveRows(part, 2, 1, 1));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(rowTexts(result.part)).toEqual(['A1|A2', 'C1|C2', 'B1|B2', 'D1|D2']);
    expect(idsUnder(rowsOf(result.part)[1]!)).toEqual(idsUnder(moved));
    expect(result.effect.created).toEqual([]);
    expect(result.effect.deleted).toEqual([]);
    expect(result.effect.impact).toBe('flow-structural');
  });

  test('moves rows down, to the end, and several rows at once', () => {
    const part = load(table(simpleRows('ABCD')));
    expect(rowTexts(apply(part, moveRows(part, 1, 1, 3)))).toEqual([
      'A1|A2',
      'C1|C2',
      'B1|B2',
      'D1|D2',
    ]);
    expect(rowTexts(apply(part, moveRows(part, 0, 1, null)))).toEqual([
      'B1|B2',
      'C1|C2',
      'D1|D2',
      'A1|A2',
    ]);
    expect(rowTexts(apply(part, moveRows(part, 1, 2, 0)))).toEqual([
      'B1|B2',
      'C1|C2',
      'A1|A2',
      'D1|D2',
    ]);
    expect(rowTexts(apply(part, moveRows(part, 0, 2, null)))).toEqual([
      'C1|C2',
      'D1|D2',
      'A1|A2',
      'B1|B2',
    ]);
  });

  test('refuses a move that leaves every row in place, and a gap in the run', () => {
    const part = load(table(simpleRows('ABCD')));
    expect(validateTreeOp(part, moveRows(part, 1, 1, 1))).toBe('invalidArgs');
    expect(validateTreeOp(part, moveRows(part, 1, 1, 2))).toBe('invalidArgs');
    const rows = rowsOf(part);
    expect(
      validateTreeOp(part, {
        op: 'moveTableRows',
        tableId: tableOf(part).id,
        rowIds: [rows[0]!.id, rows[2]!.id],
        beforeRowId: null,
      })
    ).toBe('invalidArgs');
  });

  test('a header row keeps its own w:tblHeader wherever it goes', () => {
    const part = load(table(tr(tc('H1') + tc('H2'), '<w:tblHeader/>') + simpleRows('AB')));
    const moved = apply(part, moveRows(part, 1, 1, 0));
    expect(rowTexts(moved)).toEqual(['A1|A2', 'H1|H2', 'B1|B2']);
    const xml = serializeOoxmlPart(moved);
    expect(xml.match(/<w:tblHeader\/>/g)).toHaveLength(1);
    expect(xml.indexOf('<w:tblHeader/>')).toBeGreaterThan(xml.indexOf('A1'));
  });

  test('never cuts a vertical merge', () => {
    const restart = '<w:vMerge w:val="restart"/>';
    const cont = '<w:vMerge/>';
    const part = load(
      table(
        tr(tc('A1') + tc('A2')) +
          tr(tc('B1', restart) + tc('B2')) +
          tr(tc('', cont) + tc('C2')) +
          tr(tc('D1') + tc('D2'))
      )
    );
    // The continuing row alone, and the merge head alone, would each split the merge.
    expect(validateTreeOp(part, moveRows(part, 2, 1, 0))).toBe('table-has-merge');
    expect(validateTreeOp(part, moveRows(part, 1, 1, 0))).toBe('table-has-merge');
    // Nor can another row land inside it.
    expect(validateTreeOp(part, moveRows(part, 0, 1, 2))).toBe('table-has-merge');
    // The whole merge group moves.
    const moved = apply(part, moveRows(part, 1, 2, 0));
    expect(rowTexts(moved)).toEqual(['B1|B2', '|C2', 'A1|A2', 'D1|D2']);
    expect(rowTexts(apply(part, moveRows(part, 3, 1, 1)))).toEqual([
      'A1|A2',
      'D1|D2',
      'B1|B2',
      '|C2',
    ]);
  });

  test('a nested table moves with its row and keeps its own rows', () => {
    const inner = table(simpleRows('XY'));
    const part = load(table(tr(tc('A1') + `<w:tc>${inner}${p('')}</w:tc>`) + simpleRows('B')));
    const moved = apply(part, moveRows(part, 1, 1, 0));
    expect(rowTexts(moved)).toEqual(['B1|B2', 'A1|X1X2Y1Y2']);
  });

  test('refuses a table with a row inside a row-level wrapper', () => {
    const part = load(
      table(
        simpleRows('A') +
          `<w:sdt><w:sdtContent>${simpleRows('B')}</w:sdtContent></w:sdt>` +
          simpleRows('C')
      )
    );
    expect(validateTreeOp(part, moveRows(part, 1, 1, 0))).toBe('row-hides-cell');
  });
});

describe('moveTableRows with a revision', () => {
  const revision = { author: 'Ann', date: '2026-01-01T00:00:00Z' };

  test('moves the rows as an insertion and leaves a deleted copy at the source', () => {
    const part = load(table(simpleRows('ABC')));
    const original = rowsOf(part)[2]!;
    const result = applyTreeOp(part, moveRows(part, 2, 1, 0, { revision }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(rowTexts(result.part)).toEqual(['C1|C2', 'A1|A2', 'B1|B2', 'C1|C2']);
    const rows = rowsOf(result.part);
    // The moved row keeps its id (a peer typing in it keeps typing in it); the copy is new.
    expect(rows[0]!.id).toBe(original.id);
    expect(idsUnder(rows[3]!).some((id) => idsUnder(original).includes(id))).toBe(false);
    expect(result.effect.created).toContain(rows[3]!.id);
    const xml = serializeOoxmlPart(result.part);
    const rowXml = xml.match(/<w:tr>.*?<\/w:tr>/g)!;
    expect(rowXml[0]).toMatch(/<w:trPr><w:ins [^>]*w:author="Ann"/);
    expect(rowXml[3]).toMatch(/<w:trPr><w:del [^>]*w:author="Ann"/);
    expect(rowXml[1]).not.toMatch(/w:ins|w:del/);
  });

  test('accepting keeps the rows at the destination; rejecting restores the order', () => {
    const part = load(table(simpleRows('ABC')));
    const tracked = apply(part, moveRows(part, 2, 1, 0, { revision }));
    const accepted = apply(tracked, { op: 'acceptAllRevisions' });
    expect(rowTexts(accepted)).toEqual(['C1|C2', 'A1|A2', 'B1|B2']);
    expect(serializeOoxmlPart(accepted)).not.toMatch(/w:ins|w:del|cellIns|cellDel/);
    const rejected = apply(tracked, { op: 'rejectAllRevisions' });
    expect(rowTexts(rejected)).toEqual(['A1|A2', 'B1|B2', 'C1|C2']);
    expect(serializeOoxmlPart(rejected)).not.toMatch(/w:ins|w:del|cellIns|cellDel/);
  });

  test('re-mints paragraph identities in the copy', () => {
    const part = load(
      table(
        tr(`<w:tc>${p('A', ' w14:paraId="0000AAAA"')}</w:tc>`) + tr(`<w:tc>${p('B')}</w:tc>`),
        1
      )
    );
    const xml = serializeOoxmlPart(apply(part, moveRows(part, 0, 1, null, { revision })));
    expect(xml.match(/w14:paraId="0000AAAA"/g)).toHaveLength(1);
  });

  test("the author's own proposed rows just move", () => {
    const own = '<w:ins w:id="7" w:author="Ann" w:date="2026-01-01T00:00:00Z"/>';
    const part = load(table(simpleRows('AB') + tr(tc('C1') + tc('C2'), own)));
    const moved = apply(part, moveRows(part, 2, 1, 0, { revision }));
    expect(rowTexts(moved)).toEqual(['C1|C2', 'A1|A2', 'B1|B2']);
    expect(serializeOoxmlPart(moved).match(/w:author="Ann"/g)).toHaveLength(1);
  });

  test('refuses rows with other revisions or content a copy would duplicate', () => {
    const other = '<w:ins w:id="7" w:author="Bob"/>';
    const withOther = load(table(simpleRows('A') + tr(tc('B1') + tc('B2'), other)));
    expect(validateTreeOp(withOther, moveRows(withOther, 1, 1, 0, { revision }))).toBe(
      'unsupported-revision'
    );
    const bookmark = load(
      table(
        simpleRows('A') +
          tr(
            `<w:tc><w:p><w:bookmarkStart w:id="1" w:name="b"/><w:r><w:t>B</w:t></w:r><w:bookmarkEnd w:id="1"/></w:p></w:tc>` +
              tc('B2')
          )
      )
    );
    expect(validateTreeOp(bookmark, moveRows(bookmark, 1, 1, 0, { revision }))).toBe(
      'unsupported-revision'
    );
    // Untracked, the same rows move: nothing is copied.
    expect(validateTreeOp(bookmark, moveRows(bookmark, 1, 1, 0))).toBeNull();
  });
});

describe('moveTableColumns', () => {
  test('moves a column left with its grid column and every cell id', () => {
    const part = load(table(simpleRows('AB'), 2));
    const cells = rowsOf(part).map(
      (row) => row.children.filter((n) => n.kind === 'tableCell')[1]!.id
    );
    const gridCol = gridColsOf(part)[1]!.id;
    const moved = apply(part, moveColumns(part, 1, 1, 0));
    expect(rowTexts(moved)).toEqual(['A2|A1', 'B2|B1']);
    expect(gridColsOf(moved)[0]!.id).toBe(gridCol);
    expect(
      rowsOf(moved).map((row) => row.children.filter((n) => n.kind === 'tableCell')[0]!.id)
    ).toEqual(cells);
  });

  test('moves columns right and to the far edge', () => {
    const rows = tr(tc('a') + tc('b') + tc('c')) + tr(tc('d') + tc('e') + tc('f'));
    const part = load(table(rows, 3));
    expect(rowTexts(apply(part, moveColumns(part, 0, 1, 2)))).toEqual(['b|a|c', 'e|d|f']);
    expect(rowTexts(apply(part, moveColumns(part, 0, 1, null)))).toEqual(['b|c|a', 'e|f|d']);
    expect(rowTexts(apply(part, moveColumns(part, 1, 2, 0)))).toEqual(['b|c|a', 'e|f|d']);
  });

  test('never cuts a horizontal span, and moves the spanned columns together', () => {
    const rows =
      tr(tc('ab', '<w:gridSpan w:val="2"/>') + tc('c')) + tr(tc('d') + tc('e') + tc('f'));
    const part = load(table(rows, 3));
    expect(validateTreeOp(part, moveColumns(part, 1, 1, 0))).toBe('table-has-merge');
    expect(validateTreeOp(part, moveColumns(part, 2, 1, 1))).toBe('table-has-merge');
    expect(rowTexts(apply(part, moveColumns(part, 2, 1, 0)))).toEqual(['c|ab', 'f|d|e']);
  });

  test('keeps vertical merges whole, since every row moves the same column', () => {
    const rows =
      tr(tc('a', '<w:vMerge w:val="restart"/>') + tc('b')) + tr(tc('', '<w:vMerge/>') + tc('d'));
    const part = load(table(rows, 2));
    const xml = serializeOoxmlPart(apply(part, moveColumns(part, 0, 1, null)));
    expect(rowTexts(apply(part, moveColumns(part, 0, 1, null)))).toEqual(['b|a', 'd|']);
    expect(xml.indexOf('w:val="restart"')).toBeLessThan(xml.indexOf('<w:vMerge/>'));
  });

  test('refuses rows that skip grid columns', () => {
    const rows = tr(tc('a') + tc('b')) + tr(tc('c'), '<w:gridBefore w:val="1"/>');
    const part = load(table(rows, 2));
    expect(validateTreeOp(part, moveColumns(part, 1, 1, 0))).toBe('row-hides-cell');
  });
});
