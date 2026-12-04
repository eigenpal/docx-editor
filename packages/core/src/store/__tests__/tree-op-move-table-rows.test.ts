// moveTableRows / moveTableColumns: rows and grid columns reorder inside their table with
// every node id kept; merges are never cut. The tracked row form is the moved-paragraph form:
// `w:moveTo` marks and wrappers at the destination, a `w:moveFrom` copy at the source, and one
// named range per half (17.13.5.21 to 17.13.5.28); no `w:trPr/w:ins` or `w:trPr/w:del`.

import { describe, expect, test } from 'bun:test';
import {
  readOoxmlPart,
  serializeOoxmlPart,
  WML_NAMESPACE_URI,
  type OoxmlNode,
  type OoxmlPart,
} from '../package/ooxml-tree.ts';
import { applyTreeOp, validateTreeOp, type TreeDocOp } from '../store/tree-ops.ts';
import { revisionItemsOf } from '../store/review-reads.ts';
import { planRevisionBatch, reviewItemKey } from '../index.ts';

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

  /** The body XML without the surrounding paragraphs, attribution dropped for reading. */
  const bodyOf = (part: OoxmlPart) => {
    const xml = serializeOoxmlPart(part);
    return xml
      .slice(xml.indexOf('<w:tbl>'), xml.indexOf('<w:sectPr'))
      .replace(/ w:author="Ann" w:date="2026-01-01T00:00:00Z"/g, '');
  };

  test('writes the moved-paragraph form: moveTo where the rows arrive, a moveFrom copy at the source', () => {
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
    const body = bodyOf(result.part);
    expect(body).not.toMatch(/<w:trPr|w:ins|w:del|cellIns|cellDel/);
    const id = 'w:id="\\d+"';
    const moved = (half: string, cell: string, start = '') =>
      `<w:p(?: w14:paraId="\\w+" w14:textId="\\w+")?><w:pPr><w:rPr><w:${half} ${id}/></w:rPr></w:pPr>${start}<w:${half} ${id}><w:r><w:t>${cell}</w:t></w:r></w:${half}></w:p>`;
    const startOf = (half: string) => `<w:${half}RangeStart ${id} w:name="(move\\d+)"/>`;
    const expected = new RegExp(
      '^<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1000"/><w:gridCol w:w="1000"/></w:tblGrid>' +
        `<w:tr><w:tc>${moved('moveTo', 'C1', startOf('moveTo'))}</w:tc><w:tc>${moved('moveTo', 'C2')}</w:tc></w:tr>` +
        `<w:moveToRangeEnd ${id}/>` +
        `<w:tr><w:tc>${p('A1')}</w:tc><w:tc>${p('A2')}</w:tc></w:tr>` +
        `<w:tr><w:tc>${p('B1')}</w:tc><w:tc>${p('B2')}</w:tc></w:tr>` +
        `<w:tr><w:tc>${moved('moveFrom', 'C1', startOf('moveFrom'))}</w:tc><w:tc>${moved('moveFrom', 'C2')}</w:tc></w:tr>` +
        // The source rows were the last rows: the range closes after the table.
        `</w:tbl><w:moveFromRangeEnd ${id}/>`
    );
    const match = expected.exec(body);
    expect(match).not.toBeNull();
    // One move name on both halves; each range end closes its own start.
    expect(match![1]).toBe(match![2]);
    const ids = [...body.matchAll(/w:id="(\d+)"/g)].map((m) => m[1]);
    const toStart = /<w:moveToRangeStart w:id="(\d+)"/.exec(body)![1];
    const fromStart = /<w:moveFromRangeStart w:id="(\d+)"/.exec(body)![1];
    expect(/<w:moveToRangeEnd w:id="(\d+)"/.exec(body)![1]).toBe(toStart);
    expect(/<w:moveFromRangeEnd w:id="(\d+)"/.exec(body)![1]).toBe(fromStart);
    // Every mark and wrapper has a revision id of its own.
    expect(new Set(ids).size).toBe(ids.length - 2);
  });

  test('a move down closes the destination range after the table and the source range inside it', () => {
    const part = load(table(simpleRows('ABC')));
    const body = bodyOf(apply(part, moveRows(part, 0, 1, null, { revision })));
    expect(body.indexOf('<w:moveFromRangeEnd')).toBeLessThan(body.indexOf('</w:tbl>'));
    expect(body.indexOf('<w:moveToRangeEnd')).toBeGreaterThan(body.indexOf('</w:tbl>'));
  });

  test('keeps paragraph and mark properties, wraps hyperlink runs inside the link, and marks empty paragraphs', () => {
    const cell =
      '<w:tc><w:p><w:pPr><w:jc w:val="center"/><w:rPr><w:b/></w:rPr></w:pPr><w:hyperlink w:anchor="x"><w:r><w:t>L</w:t></w:r></w:hyperlink><w:r><w:t>T</w:t></w:r></w:p><w:p/></w:tc>';
    const part = load(table(simpleRows('A') + tr(cell + tc('B2'))));
    const body = bodyOf(apply(part, moveRows(part, 1, 1, 0, { revision })));
    expect(body).toMatch(
      /<w:p><w:pPr><w:jc w:val="center"\/><w:rPr><w:moveTo w:id="\d+"\/><w:b\/><\/w:rPr><\/w:pPr><w:moveToRangeStart [^>]*\/><w:hyperlink w:anchor="x"><w:moveTo w:id="\d+"><w:r><w:t>L<\/w:t><\/w:r><\/w:moveTo><\/w:hyperlink><w:moveTo w:id="\d+"><w:r><w:t>T<\/w:t><\/w:r><\/w:moveTo><\/w:p><w:p><w:pPr><w:rPr><w:moveTo w:id="\d+"\/><\/w:rPr><\/w:pPr><\/w:p>/
    );
  });

  test('wraps the runs inside run containers, so a decision leaves no copy of their text', () => {
    const cell =
      '<w:tc><w:p><w:smartTag w:uri="u" w:element="e"><w:r><w:t>S</w:t></w:r></w:smartTag><w:dir w:val="rtl"><w:r><w:t>D</w:t></w:r></w:dir><w:hyperlink w:anchor="x"><w:r><w:t>L</w:t></w:r></w:hyperlink></w:p></w:tc>';
    const part = load(table(simpleRows('A') + tr(cell + tc('B2'))));
    const tracked = apply(part, moveRows(part, 1, 1, 0, { revision }));
    expect(bodyOf(tracked)).toMatch(
      /<w:smartTag [^>]*><w:moveTo w:id="\d+"><w:r><w:t>S<\/w:t><\/w:r><\/w:moveTo><\/w:smartTag><w:dir w:val="rtl"><w:moveTo w:id="\d+"><w:r><w:t>D<\/w:t><\/w:r><\/w:moveTo><\/w:dir>/
    );
    expect(revisionItemsOf(tracked).map((item) => [item.revisionKind, item.text])).toEqual([
      ['moveTo', 'SDL\nB2'],
      ['moveFrom', 'SDL\nB2'],
    ]);
    expect(rowTexts(apply(tracked, { op: 'acceptAllRevisions' }))).toEqual(['SDL|B2', 'A1|A2']);
    expect(rowTexts(apply(tracked, { op: 'rejectAllRevisions' }))).toEqual(['A1|A2', 'SDL|B2']);
  });

  test('two moves take two move names, and the review lists two changes per move', () => {
    const part = load(table(simpleRows('ABCD')));
    const once = apply(part, moveRows(part, 2, 1, 0, { revision }));
    // The D row, fifth now, moves above the second row.
    const twice = apply(once, moveRows(once, 4, 1, 1, { revision }));
    const names = [...serializeOoxmlPart(twice).matchAll(/w:name="([^"]+)"/g)].map((m) => m[1]);
    expect(names).toHaveLength(4);
    expect(new Set(names).size).toBe(2);
    expect(revisionItemsOf(twice).map((item) => item.revisionKind)).toEqual([
      'moveTo',
      'moveTo',
      'moveFrom',
      'moveFrom',
    ]);
  });

  test('the saved form reads back as the same moves', () => {
    const part = load(table(simpleRows('ABC')));
    const tracked = apply(part, moveRows(part, 2, 1, 0, { revision }));
    const reread = readOoxmlPart(serializeOoxmlPart(tracked), {
      name: '/word/document.xml',
      contentType:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
    });
    if (!reread.ok) throw new Error(reread.reason);
    expect(serializeOoxmlPart(reread.part)).toBe(serializeOoxmlPart(tracked));
    expect(revisionItemsOf(reread.part).map((item) => [item.revisionKind, item.text])).toEqual([
      ['moveTo', 'C1\nC2'],
      ['moveFrom', 'C1\nC2'],
    ]);
  });

  test('accepting keeps the rows at the destination; rejecting restores the order', () => {
    const part = load(table(simpleRows('ABC')));
    const tracked = apply(part, moveRows(part, 2, 1, 0, { revision }));
    const accepted = apply(tracked, { op: 'acceptAllRevisions' });
    expect(rowTexts(accepted)).toEqual(['C1|C2', 'A1|A2', 'B1|B2']);
    expect(serializeOoxmlPart(accepted)).not.toMatch(/w:ins|w:del|cellIns|cellDel|moveFrom|moveTo/);
    const rejected = apply(tracked, { op: 'rejectAllRevisions' });
    expect(rowTexts(rejected)).toEqual(['A1|A2', 'B1|B2', 'C1|C2']);
    expect(serializeOoxmlPart(rejected)).not.toMatch(/w:ins|w:del|cellIns|cellDel|moveFrom|moveTo/);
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

  describe("another author's pending changes in a moved row", () => {
    const bob = (id: number) => `w:id="${id}" w:author="Bob" w:date="2025-01-01T00:00:00Z"`;
    const insertedRow = tr(
      `<w:tc><w:p><w:r><w:t>B1</w:t></w:r><w:ins ${bob(70)}><w:r><w:t>X</w:t></w:r></w:ins></w:p></w:tc>` +
        tc('B2')
    );
    const moved = () => {
      const part = load(table(simpleRows('A') + insertedRow + simpleRows('C')));
      return apply(part, moveRows(part, 1, 1, 0, { revision }));
    };
    const revisionIdsOf = (part: OoxmlPart) =>
      [
        ...serializeOoxmlPart(part).matchAll(
          /<w:(?:ins|rPrChange|moveFrom|moveTo) [^>]*w:id="(\d+)"/g
        ),
      ].map((m) => m[1]);
    /** One decision on the review item of `kind`, as the review rail makes it. */
    const decide = (part: OoxmlPart, action: 'accept' | 'reject', kind: string) => {
      const item = revisionItemsOf(part).find((entry) => entry.revisionKind === kind)!;
      const plan = planRevisionBatch(part, action, [reviewItemKey(item)], undefined, {
        explicit: true,
      });
      return plan.ops.reduce(apply, part);
    };

    test('an insertion stays pending in the source copy; the destination holds its text as moved text', () => {
      const part = moved();
      expect(rowTexts(part)).toEqual(['B1X|B2', 'A1|A2', 'B1X|B2', 'C1|C2']);
      const [arrived, , source] = rowsOf(part).map((row) =>
        serializeOoxmlPart({ ...part, root: row })
      );
      expect(arrived).not.toContain('<w:ins');
      expect(arrived).toMatch(
        /<w:moveTo [^>]*><w:r><w:t>B1<\/w:t><\/w:r><w:r><w:t>X<\/w:t><\/w:r><\/w:moveTo>/
      );
      expect(source).toMatch(
        /<w:moveFrom [^>]*><w:r><w:t>B1<\/w:t><\/w:r><w:ins w:author="Bob" [^>]*><w:r><w:t>X<\/w:t><\/w:r><\/w:ins><\/w:moveFrom>/
      );
      const ids = revisionIdsOf(part);
      expect(new Set(ids).size).toBe(ids.length);
      expect(
        revisionItemsOf(part).map((item) => [item.revisionKind, item.author, item.text])
      ).toEqual([
        ['moveTo', 'Ann', 'B1X\nB2'],
        ['moveFrom', 'Ann', 'B1X\nB2'],
        ['insert', 'Bob', 'X'],
      ]);
    });

    test('a decision on the move or on the insertion decides only that change', () => {
      // Rejecting the move restores the row as it was, with the insertion still pending.
      const rejected = decide(moved(), 'reject', 'moveTo');
      expect(rowTexts(rejected)).toEqual(['A1|A2', 'B1X|B2', 'C1|C2']);
      expect(revisionItemsOf(rejected).map((item) => item.revisionKind)).toEqual(['insert']);
      expect(rowTexts(decide(moved(), 'accept', 'moveFrom'))).toEqual(['B1X|B2', 'A1|A2', 'C1|C2']);
      // Rejecting the insertion takes its text out of the source copy only.
      const noInsert = decide(moved(), 'reject', 'insert');
      expect(rowTexts(noInsert)).toEqual(['B1X|B2', 'A1|A2', 'B1|B2', 'C1|C2']);
      expect(revisionItemsOf(noInsert).map((item) => item.revisionKind)).toEqual([
        'moveTo',
        'moveFrom',
      ]);
    });

    test('accepting the move keeps the inserted text; rejecting all takes it out', () => {
      expect(rowTexts(apply(moved(), { op: 'acceptAllRevisions' }))).toEqual([
        'B1X|B2',
        'A1|A2',
        'C1|C2',
      ]);
      expect(rowTexts(apply(moved(), { op: 'rejectAllRevisions' }))).toEqual([
        'A1|A2',
        'B1|B2',
        'C1|C2',
      ]);
    });

    test('a row whose run formatting change another author proposed keeps it in both copies', () => {
      const formatted = tr(
        `<w:tc><w:p><w:r><w:rPr><w:b/><w:rPrChange ${bob(71)}><w:rPr/></w:rPrChange></w:rPr><w:t>B1</w:t></w:r></w:p></w:tc>` +
          tc('B2')
      );
      const part = load(table(simpleRows('A') + formatted));
      const after = apply(part, moveRows(part, 1, 1, 0, { revision }));
      expect(serializeOoxmlPart(after).match(/<w:rPrChange /g)).toHaveLength(2);
      const ids = revisionIdsOf(after);
      expect(new Set(ids).size).toBe(ids.length);
      for (const action of ['accept', 'reject'] as const) {
        const decided = decide(after, action, 'moveTo');
        expect(rowTexts(decided)).toEqual(
          action === 'accept' ? ['B1|B2', 'A1|A2'] : ['A1|A2', 'B1|B2']
        );
        expect(revisionItemsOf(decided).map((item) => [item.revisionKind, item.author])).toEqual([
          ['format', 'Bob'],
        ]);
      }
    });

    test("refuses the moving author's own insertion, a deletion, and paragraph mark or row revisions", () => {
      const ann = 'w:id="72" w:author="Ann" w:date="2026-01-01T00:00:00Z"';
      const cells = [
        `<w:tc><w:p><w:ins ${ann}><w:r><w:t>B1</w:t></w:r></w:ins></w:p></w:tc>`,
        `<w:tc><w:p><w:del ${bob(73)}><w:r><w:delText>B1</w:delText></w:r></w:del></w:p></w:tc>`,
        `<w:tc><w:p><w:pPr><w:rPr><w:ins ${bob(74)}/></w:rPr></w:pPr><w:r><w:t>B1</w:t></w:r></w:p><w:p/></w:tc>`,
        `<w:tc><w:p><w:pPr><w:rPr><w:b/><w:rPrChange ${bob(75)}><w:rPr/></w:rPrChange></w:rPr></w:pPr><w:r><w:t>B1</w:t></w:r></w:p></w:tc>`,
      ];
      for (const cell of cells) {
        const part = load(table(simpleRows('A') + tr(cell + tc('B2'))));
        expect(validateTreeOp(part, moveRows(part, 1, 1, 0, { revision }))).toBe(
          'unsupported-revision'
        );
      }
    });
  });

  describe('a moved row that holds a block content control', () => {
    const control = (id: string, text: string) =>
      `<w:sdt><w:sdtPr><w:alias w:val="Box"/><w:id w:val="${id}"/><w15:appearance w15:val="hidden" xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml"/></w:sdtPr><w:sdtContent>${p(text)}</w:sdtContent></w:sdt>`;
    const build = () =>
      load(
        table(
          simpleRows('A') + tr(`<w:tc>${control('4242', 'B1')}</w:tc>` + tc('B2')) + simpleRows('C')
        )
      );
    const moved = () => {
      const part = build();
      return apply(part, moveRows(part, 1, 1, 0, { revision }));
    };

    test('keeps the control in both copies, marks its tags, and gives the copy a control id of its own', () => {
      const part = moved();
      expect(rowTexts(part)).toEqual(['B1|B2', 'A1|A2', 'B1|B2', 'C1|C2']);
      const [arrived, , source] = rowsOf(part).map((row) =>
        serializeOoxmlPart({ ...part, root: row })
      );
      // The destination keeps the control's id; the named range opens before the control.
      expect(arrived).toMatch(
        /<w:tc><w:moveToRangeStart [^>]*w:displacedByCustomXml="next"[^>]*\/><w:customXmlMoveToRangeStart w:author="Ann" [^>]*w:id="(\d+)"\/><w:sdt><w:sdtPr><w:alias w:val="Box"\/><w:id w:val="4242"\/>.*<\/w:sdtPr><w:sdtContent><w:customXmlMoveToRangeEnd w:id="\1"\/><w:p><w:pPr><w:rPr><w:moveTo [^>]*\/><\/w:rPr><\/w:pPr><w:moveTo [^>]*><w:r><w:t>B1<\/w:t><\/w:r><\/w:moveTo><\/w:p><w:customXmlMoveToRangeStart [^>]*w:id="(\d+)"\/><\/w:sdtContent><\/w:sdt><w:customXmlMoveToRangeEnd w:id="\2"\/><\/w:tc>/
      );
      expect(source).toContain('<w:customXmlMoveFromRangeStart ');
      expect(source).not.toContain('w:val="4242"');
      expect(source).toMatch(/<w:sdtPr><w:alias w:val="Box"\/><w:id w:val="\d+"\/>/);
      expect(revisionItemsOf(part).map((item) => [item.revisionKind, item.text])).toEqual([
        ['moveTo', 'B1\nB2'],
        ['moveFrom', 'B1\nB2'],
      ]);
    });

    test('accept and reject keep one control and no move markup', () => {
      for (const op of ['acceptAllRevisions', 'rejectAllRevisions'] as const) {
        const decided = apply(moved(), { op });
        const xml = serializeOoxmlPart(decided);
        expect(xml).not.toMatch(/moveFrom|moveTo|MoveFrom|MoveTo/);
        expect(xml.match(/<w:sdt>/g)).toHaveLength(1);
        expect(rowTexts(decided)).toEqual(
          op === 'acceptAllRevisions' ? ['B1|B2', 'A1|A2', 'C1|C2'] : ['A1|A2', 'B1|B2', 'C1|C2']
        );
      }
    });

    test('moving the arrived rows again moves the proposal', () => {
      const part = moved();
      const again = apply(part, moveRows(part, 0, 1, 2, { revision }));
      expect(rowTexts(again)).toEqual(['A1|A2', 'B1|B2', 'B1|B2', 'C1|C2']);
      expect(serializeOoxmlPart(again).match(/<w:sdt>/g)).toHaveLength(2);
      expect(revisionItemsOf(again).map((item) => item.revisionKind)).toEqual([
        'moveTo',
        'moveFrom',
      ]);
    });

    test('refuses an inline control and a cell-level control; a content lock refuses as locked', () => {
      const inline = `<w:tc><w:p><w:sdt><w:sdtPr><w:id w:val="7"/></w:sdtPr><w:sdtContent><w:r><w:t>B1</w:t></w:r></w:sdtContent></w:sdt></w:p></w:tc>`;
      const locked = (lock: string) =>
        `<w:tc><w:sdt><w:sdtPr><w:lock w:val="${lock}"/><w:id w:val="8"/></w:sdtPr><w:sdtContent>${p('B1')}</w:sdtContent></w:sdt></w:tc>`;
      const refusal = (cells: string) => {
        const part = load(table(simpleRows('A') + tr(cells + tc('B2'))));
        return validateTreeOp(part, moveRows(part, 1, 1, 0, { revision }));
      };
      expect(refusal(inline)).toBe('unsupported-revision');
      expect(refusal(locked('contentLocked'))).toBe('locked');
      expect(refusal(locked('sdtContentLocked'))).toBe('locked');
      // A lock that keeps the content editable moves.
      expect(refusal(locked('sdtLocked'))).toBeNull();
      const cellLevel = `<w:sdt><w:sdtPr><w:id w:val="9"/></w:sdtPr><w:sdtContent>${tc('B1')}</w:sdtContent></w:sdt>`;
      expect(refusal(cellLevel)).toBe('unsupported-revision');
    });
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
