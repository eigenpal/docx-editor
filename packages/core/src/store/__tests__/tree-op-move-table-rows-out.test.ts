// moveTableRowsOut: rows at a table's edge leave it past one paragraph or block content
// control, as a new table with the source's properties, or join the table beyond; every id is
// kept; the tracked form is the moved-paragraph form: moveTo rows in an untracked new table and
// a moveFrom copy left in the source table.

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

const W = WML_NAMESPACE_URI;
const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const tc = (text: string, tcPr = '') =>
  `<w:tc>${tcPr ? `<w:tcPr>${tcPr}</w:tcPr>` : ''}${p(text)}</w:tc>`;
const tr = (cells: string, trPr = '') =>
  `<w:tr>${trPr ? `<w:trPr>${trPr}</w:trPr>` : ''}${cells}</w:tr>`;
const TBLPR = '<w:tblPr><w:tblStyle w:val="TableGrid"/><w:jc w:val="center"/></w:tblPr>';
const table = (labels: string, cols = 2, tblPr = TBLPR) =>
  `<w:tbl>${tblPr}<w:tblGrid>${'<w:gridCol w:w="1500"/>'.repeat(cols)}</w:tblGrid>${[...labels]
    .map((label) => tr(Array.from({ length: cols }, (_, at) => tc(`${label}${at + 1}`)).join('')))
    .join('')}</w:tbl>`;

function load(body: string, root = 'body'): OoxmlPart {
  const xml =
    root === 'body'
      ? `<w:document xmlns:w="${W}"><w:body>${body}<w:sectPr/></w:body></w:document>`
      : `<w:hdr xmlns:w="${W}">${body}</w:hdr>`;
  const result = readOoxmlPart(xml, {
    name: root === 'body' ? '/word/document.xml' : '/word/header1.xml',
    contentType: 'application/xml',
  });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

type Element = Extract<OoxmlNode, { children: unknown }>;
const text = (node: OoxmlNode): string =>
  node.kind === 'textValue' ? node.value : node.children.map(text).join('');
const story = (part: OoxmlPart): Element =>
  (part.root.localName === 'document' ? part.root.children[0] : part.root) as Element;
const tables = (part: OoxmlPart) =>
  story(part).children.filter((node) => node.kind === 'table') as Element[];
const rowsOf = (tbl: Element) =>
  tbl.children.filter((node) => node.kind === 'tableRow') as Element[];

/** The story's blocks: `P:text` or `T[A1|A2,B1|B2]`. */
function blocks(part: OoxmlPart): string[] {
  return story(part)
    .children.filter((node) => node.kind !== 'textValue' && node.localName !== 'sectPr')
    .map((node) => {
      if (node.kind === 'table') {
        return `T[${rowsOf(node)
          .map((row) =>
            row.children
              .filter((cell) => cell.kind === 'tableCell')
              .map(text)
              .join('|')
          )
          .join(',')}]`;
      }
      return node.kind === 'textValue'
        ? ''
        : `${node.localName === 'p' ? 'P' : node.localName}:${text(node)}`;
    });
}

function out(
  part: OoxmlPart,
  direction: 'up' | 'down',
  count = 1,
  tableIndex = 0,
  extra: Partial<Extract<TreeDocOp, { op: 'moveTableRowsOut' }>> = {}
): Extract<TreeDocOp, { op: 'moveTableRowsOut' }> {
  const tbl = tables(part)[tableIndex]!;
  const rows = rowsOf(tbl);
  const picked = direction === 'up' ? rows.slice(0, count) : rows.slice(rows.length - count);
  return {
    op: 'moveTableRowsOut',
    tableId: tbl.id,
    rowIds: picked.map((row) => row.id),
    direction,
    ...extra,
  };
}

function apply(part: OoxmlPart, op: TreeDocOp): OoxmlPart {
  const result = applyTreeOp(part, op);
  if (!result.ok) throw new Error(`refused: ${result.reason}`);
  return result.part;
}

const revision = { author: 'Ann', date: '2026-12-03T00:00:00Z' };

describe('moveTableRowsOut', () => {
  test('the first row passes the paragraph above as a new table and keeps its ids', () => {
    const part = load(p('B1') + p('B2') + table('RST') + p('A1'));
    const row = rowsOf(tables(part)[0]!)[0]!;
    const moved = apply(part, out(part, 'up'));
    expect(blocks(moved)).toEqual(['P:B1', 'T[R1|R2]', 'P:B2', 'T[S1|S2,T1|T2]', 'P:A1']);
    expect(rowsOf(tables(moved)[0]!)[0]).toBe(row);
    // A second step passes the next paragraph, and a third has nothing left to pass.
    const twice = apply(moved, out(moved, 'up'));
    expect(blocks(twice)).toEqual(['T[R1|R2]', 'P:B1', 'P:B2', 'T[S1|S2,T1|T2]', 'P:A1']);
    expect(validateTreeOp(twice, out(twice, 'up'))).toBe('no-block-beside-table');
  });

  test('the new table copies the source properties and grid with fresh ids', () => {
    const part = load(p('B1') + table('RS') + p('A1'));
    const moved = apply(part, out(part, 'up'));
    const [fresh, source] = tables(moved);
    const xml = serializeOoxmlPart(moved);
    expect(xml.match(/<w:tblStyle w:val="TableGrid"\/><w:jc w:val="center"\/>/g)).toHaveLength(2);
    expect(
      xml.match(/<w:tblGrid><w:gridCol w:w="1500"\/><w:gridCol w:w="1500"\/><\/w:tblGrid>/g)
    ).toHaveLength(2);
    expect(fresh!.id).not.toBe(source!.id);
    expect(fresh!.children[0]!.id).not.toBe(source!.children[0]!.id);
  });

  test('the last row passes the last paragraph and gets an empty paragraph after it', () => {
    const part = load(p('B1') + table('RST') + p('A1') + p('A2'));
    const once = apply(part, out(part, 'down'));
    expect(blocks(once)).toEqual(['P:B1', 'T[R1|R2,S1|S2]', 'P:A1', 'T[T1|T2]', 'P:A2']);
    const twice = apply(once, out(once, 'down', 1, 1));
    expect(blocks(twice)).toEqual(['P:B1', 'T[R1|R2,S1|S2]', 'P:A1', 'P:A2', 'T[T1|T2]', 'P:']);
  });

  test('several edge rows leave together', () => {
    const part = load(p('B1') + table('RST') + p('A1'));
    expect(blocks(apply(part, out(part, 'up', 2)))).toEqual([
      'T[R1|R2,S1|S2]',
      'P:B1',
      'T[T1|T2]',
      'P:A1',
    ]);
    expect(blocks(apply(part, out(part, 'down', 2)))).toEqual([
      'P:B1',
      'T[R1|R2]',
      'P:A1',
      'T[S1|S2,T1|T2]',
      'P:',
    ]);
  });

  test('every row of the table moves the table itself', () => {
    const part = load(p('B1') + table('R') + p('A1') + p('A2'));
    const id = tables(part)[0]!.id;
    const moved = apply(part, out(part, 'down'));
    expect(blocks(moved)).toEqual(['P:B1', 'P:A1', 'T[R1|R2]', 'P:A2']);
    expect(tables(moved)[0]!.id).toBe(id);
  });

  test('a row cannot enter a permission on the other side of a paragraph', () => {
    const first = '<w:permStart w:id="team" w:edGrp="everyone"/>';
    const last = '<w:permEnd w:id="team"/>';
    const a = table('RS'),
      gap = p('Mid'),
      b = table('XY');
    for (const [body, way, index] of [
      [a + gap + first + b + last, 'down', 0],
      [first + a + last + gap + b, 'up', 1],
      [
        a + gap + b.replace('<w:tr>', first + '<w:tr>').replace('</w:tr>', '</w:tr>' + last),
        'down',
        0,
      ],
    ] as const) {
      const part = load(body + p('After'));
      const op = out(part, way, 1, index);
      expect(validateTreeOp(part, op)).toBe('unsupported');
      expect(applyTreeOp(part, op)).toMatchObject({ ok: false, reason: 'unsupported' });
    }
    const marked = (body: string) =>
      body.replace('<w:tr>', first + '<w:tr>').replace('</w:tr>', '</w:tr>' + last);
    const safe = load(marked(a) + gap + b + p('After'));
    expect(validateTreeOp(safe, out(safe, 'down'))).toBeNull();
    expect(blocks(apply(safe, out(safe, 'down')))).toContain('T[S1|S2,X1|X2,Y1|Y2]');
  });

  test('rows join a table of the same grid beyond the paragraph', () => {
    const part = load(p('B1') + table('RS') + p('Mid') + table('XY') + p('A1'));
    expect(blocks(apply(part, out(part, 'down')))).toEqual([
      'P:B1',
      'T[R1|R2]',
      'P:Mid',
      'T[S1|S2,X1|X2,Y1|Y2]',
      'P:A1',
    ]);
    expect(blocks(apply(part, out(part, 'up', 1, 1)))).toEqual([
      'P:B1',
      'T[R1|R2,S1|S2,X1|X2]',
      'P:Mid',
      'T[Y1|Y2]',
      'P:A1',
    ]);
    // A whole one-row table that joins leaves no empty table behind.
    const single = load(p('B1') + table('R') + p('Mid') + table('XY') + p('A1'));
    const joined = applyTreeOp(single, out(single, 'down'));
    expect(joined.ok && blocks(joined.part)).toEqual([
      'P:B1',
      'P:Mid',
      'T[R1|R2,X1|X2,Y1|Y2]',
      'P:A1',
    ]);
    expect(joined.ok && joined.effect.deleted).toEqual([tables(single)[0]!.id]);
  });

  test('a table of another grid width is kept apart by a new paragraph', () => {
    const part = load(p('B1') + table('RS') + p('Mid') + table('XY', 3) + p('A1'));
    expect(blocks(apply(part, out(part, 'down')))).toEqual([
      'P:B1',
      'T[R1|R2]',
      'P:Mid',
      'T[S1|S2]',
      'P:',
      'T[X1|X2|X3,Y1|Y2|Y3]',
      'P:A1',
    ]);
  });

  test('passes a block content control and a section break as one block each', () => {
    const sdt = `<w:sdt><w:sdtPr><w:id w:val="5"/></w:sdtPr><w:sdtContent>${p('C')}</w:sdtContent></w:sdt>`;
    const part = load(sdt + table('RS') + p('A1'));
    expect(blocks(apply(part, out(part, 'up')))).toEqual(['T[R1|R2]', 'sdt:C', 'T[S1|S2]', 'P:A1']);
    const section =
      '<w:p><w:pPr><w:sectPr><w:type w:val="nextPage"/></w:sectPr></w:pPr><w:r><w:t>Sec</w:t></w:r></w:p>';
    const split = load(p('B1') + table('RS') + section + p('A1'));
    expect(blocks(apply(split, out(split, 'down')))).toEqual([
      'P:B1',
      'T[R1|R2]',
      'P:Sec',
      'T[S1|S2]',
      'P:A1',
    ]);
  });

  test('works in a header and in a table cell', () => {
    const header = load(p('hB') + table('HI') + p('hA'), 'hdr');
    expect(blocks(apply(header, out(header, 'up')))).toEqual([
      'T[H1|H2]',
      'P:hB',
      'T[I1|I2]',
      'P:hA',
    ]);
    const nested = load(
      p('B1') +
        `<w:tbl>${TBLPR}<w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid><w:tr><w:tc>${p('cB')}${table('NO')}${p('cA')}</w:tc></w:tr></w:tbl>` +
        p('A1')
    );
    let inner: Element | undefined;
    const find = (node: OoxmlNode): void => {
      if (node.kind === 'textValue') return;
      if (node.kind === 'table' && node !== tables(nested)[0]) inner = node;
      node.children.forEach(find);
    };
    find(nested.root);
    const moved = apply(nested, {
      op: 'moveTableRowsOut',
      tableId: inner!.id,
      rowIds: [rowsOf(inner!)[1]!.id],
      direction: 'down',
    });
    const cell = rowsOf(tables(moved)[0]!)[0]!.children.find(
      (node) => node.kind === 'tableCell'
    ) as Element;
    expect(
      cell.children.map((node) => (node.kind === 'table' ? `T:${text(node)}` : `P:${text(node)}`))
    ).toEqual(['P:cB', 'T:N1N2', 'P:cA', 'T:O1O2', 'P:']);
  });

  test('a header row keeps w:tblHeader in its new table', () => {
    const part = load(
      p('B1') +
        `<w:tbl>${TBLPR}<w:tblGrid><w:gridCol/><w:gridCol/></w:tblGrid>${tr(tc('H1') + tc('H2'), '<w:tblHeader/>')}${tr(tc('R1') + tc('R2'))}</w:tbl>` +
        p('A1')
    );
    const xml = serializeOoxmlPart(apply(part, out(part, 'up')));
    expect(xml).toMatch(/^.*<w:body><w:tbl>.*?<w:trPr><w:tblHeader\/><\/w:trPr>.*?<\/w:tbl><w:p>/);
  });

  test('a vertical merge group leaves whole, and a cut through it is refused', () => {
    const merged =
      `<w:tbl>${TBLPR}<w:tblGrid><w:gridCol/><w:gridCol/></w:tblGrid>` +
      tr(tc('R1', '<w:vMerge w:val="restart"/>') + tc('R2')) +
      tr(tc('', '<w:vMerge/>') + tc('S2')) +
      tr(tc('T1') + tc('T2')) +
      '</w:tbl>';
    const part = load(p('B1') + merged + p('A1'));
    expect(validateTreeOp(part, out(part, 'up', 1))).toBe('table-has-merge');
    expect(blocks(apply(part, out(part, 'up', 2)))).toEqual([
      'T[R1|R2,|S2]',
      'P:B1',
      'T[T1|T2]',
      'P:A1',
    ]);
  });

  test('refuses rows that are not at the edge, and a table with nothing to pass', () => {
    const part = load(p('B1') + table('RST') + p('A1'));
    const rows = rowsOf(tables(part)[0]!);
    expect(
      validateTreeOp(part, {
        op: 'moveTableRowsOut',
        tableId: tables(part)[0]!.id,
        rowIds: [rows[1]!.id],
        direction: 'up',
      })
    ).toBe('invalidArgs');
    const first = load(table('RS') + p('A1'));
    expect(validateTreeOp(first, out(first, 'up'))).toBe('no-block-beside-table');
    const wrapped = load(
      p('B1') + `<w:customXml w:element="x">${p('X')}</w:customXml>` + table('RS') + p('A1')
    );
    expect(validateTreeOp(wrapped, out(wrapped, 'up'))).toBe('no-block-beside-table');
  });

  test('tracked: the rows arrive in an untracked table as moveTo, and a moveFrom copy stays in the source', () => {
    const part = load(p('B1') + table('RS') + p('A1'));
    const row = rowsOf(tables(part)[0]!)[0]!;
    const result = applyTreeOp(part, out(part, 'up', 1, 0, { revision }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // The arrived range closes after the new table: its row is the table's last row.
    expect(blocks(result.part)).toEqual([
      'T[R1|R2]',
      'moveToRangeEnd:',
      'P:B1',
      'T[R1|R2,S1|S2]',
      'P:A1',
    ]);
    expect(rowsOf(tables(result.part)[0]!)[0]!.id).toBe(row.id);
    const xml = serializeOoxmlPart(result.part);
    // No row or table structure is tracked; each paragraph records the move.
    expect(xml).not.toMatch(/<w:trPr>|w:ins|w:del|cellIns|cellDel/);
    const rowXml = xml.match(/<w:tr>.*?<\/w:tr>/g)!;
    expect(rowXml[0]!.match(/<w:moveTo w:author="Ann"[^>]*\/>/g)).toHaveLength(2);
    expect(rowXml[0]).toMatch(/<w:moveToRangeStart [^>]*w:name="(move\d+)"/);
    expect(rowXml[1]!.match(/<w:moveFrom w:author="Ann"[^>]*\/>/g)).toHaveLength(2);
    expect(/<w:moveToRangeStart [^>]*w:name="([^"]+)"/.exec(xml)![1]).toBe(
      /<w:moveFromRangeStart [^>]*w:name="([^"]+)"/.exec(xml)![1]
    );
    expect(rowXml[2]).not.toMatch(/moveFrom|moveTo/);
    expect(revisionItemsOf(result.part).map((item) => item.revisionKind)).toEqual([
      'moveTo',
      'moveFrom',
    ]);
    const accepted = apply(result.part, { op: 'acceptAllRevisions' });
    expect(blocks(accepted)).toEqual(['T[R1|R2]', 'P:B1', 'T[S1|S2]', 'P:A1']);
    const rejected = apply(result.part, { op: 'rejectAllRevisions' });
    expect(blocks(rejected)).toEqual(['P:B1', 'T[R1|R2,S1|S2]', 'P:A1']);
    for (const decided of [accepted, rejected])
      expect(serializeOoxmlPart(decided)).not.toMatch(/moveFrom|moveTo|w:ins|w:del/);
  });

  test('tracked: a paragraph the move adds is a proposed paragraph', () => {
    const part = load(p('B1') + table('RS') + p('A1'));
    const tracked = apply(part, out(part, 'down', 1, 0, { revision }));
    expect(blocks(tracked)).toEqual([
      'P:B1',
      'T[R1|R2,S1|S2]',
      'moveFromRangeEnd:',
      'P:A1',
      'T[S1|S2]',
      'moveToRangeEnd:',
      'P:',
    ]);
    expect(serializeOoxmlPart(tracked)).toMatch(
      /<w:p><w:pPr><w:rPr><w:ins [^>]*w:author="Ann"[^>]*\/><\/w:rPr><\/w:pPr><\/w:p><w:sectPr/
    );
    // Rejecting takes the rows back. The story's last paragraph mark cannot join a
    // paragraph after it, so the empty paragraph stays, without its mark.
    const rejected = apply(tracked, { op: 'rejectAllRevisions' });
    expect(blocks(rejected)).toEqual(['P:B1', 'T[R1|R2,S1|S2]', 'P:A1', 'P:']);
    expect(serializeOoxmlPart(rejected)).not.toMatch(/w:ins|w:del/);
  });

  test("tracked: the author's own proposed rows just move", () => {
    const own = '<w:ins w:id="7" w:author="Ann" w:date="2026-01-01T00:00:00Z"/>';
    const part = load(
      p('B1') +
        `<w:tbl>${TBLPR}<w:tblGrid><w:gridCol/><w:gridCol/></w:tblGrid>${tr(tc('R1') + tc('R2'), own)}${tr(tc('S1') + tc('S2'))}</w:tbl>` +
        p('A1')
    );
    const moved = apply(part, out(part, 'up', 1, 0, { revision }));
    expect(blocks(moved)).toEqual(['T[R1|R2]', 'P:B1', 'T[S1|S2]', 'P:A1']);
    expect(serializeOoxmlPart(moved).match(/w:author="Ann"/g)).toHaveLength(1);
  });

  test("tracked: another author's insertion stays pending in the source copy, and a block control moves", () => {
    const inserted = `<w:tc><w:p><w:r><w:t>R1</w:t></w:r><w:ins w:id="8" w:author="Bo" w:date="2025-01-01T00:00:00Z"><w:r><w:t>X</w:t></w:r></w:ins></w:p></w:tc>`;
    const control = `<w:tc><w:sdt><w:sdtPr><w:id w:val="77"/></w:sdtPr><w:sdtContent>${p('R2')}</w:sdtContent></w:sdt></w:tc>`;
    const part = load(
      p('B1') +
        `<w:tbl>${TBLPR}<w:tblGrid><w:gridCol/><w:gridCol/></w:tblGrid><w:tr>${inserted}${control}</w:tr>${tr(tc('S1') + tc('S2'))}</w:tbl>` +
        p('A1')
    );
    const moved = apply(part, out(part, 'up', 1, 0, { revision }));
    expect(blocks(moved)).toEqual([
      'T[R1X|R2]',
      'moveToRangeEnd:',
      'P:B1',
      'T[R1X|R2,S1|S2]',
      'P:A1',
    ]);
    expect(revisionItemsOf(moved).map((item) => [item.revisionKind, item.author])).toEqual([
      ['moveTo', 'Ann'],
      ['moveFrom', 'Ann'],
      ['insert', 'Bo'],
    ]);
    const xml = serializeOoxmlPart(moved);
    expect(xml.match(/<w:ins /g)).toHaveLength(1);
    expect(xml.match(/w:val="77"/g)).toHaveLength(1);
    expect(blocks(apply(moved, { op: 'acceptAllRevisions' }))).toEqual([
      'T[R1X|R2]',
      'P:B1',
      'T[S1|S2]',
      'P:A1',
    ]);
  });

  test("tracked: the mover's own insertion and a content-locked control take their forms at the table edge", () => {
    const own = `<w:tc><w:p><w:r><w:t>R1</w:t></w:r><w:ins w:id="8" w:author="Ann" w:date="2025-01-01T00:00:00Z"><w:r><w:t>X</w:t></w:r></w:ins></w:p></w:tc>`;
    const locked = `<w:tc><w:sdt><w:sdtPr><w:id w:val="77"/><w:lock w:val="contentLocked"/></w:sdtPr><w:sdtContent>${p('R1')}</w:sdtContent></w:sdt></w:tc>`;
    for (const [cell, kinds] of [
      [own, ['structural', 'structural']],
      [locked, ['moveTo', 'moveFrom', 'structural']],
    ] as const) {
      const part = load(
        p('B1') +
          `<w:tbl>${TBLPR}<w:tblGrid><w:gridCol/><w:gridCol/></w:tblGrid><w:tr>${cell}${tc('R2')}</w:tr>${tr(tc('S1') + tc('S2'))}</w:tbl>` +
          p('A1')
      );
      const moved = apply(part, out(part, 'up', 1, 0, { revision }));
      expect(revisionItemsOf(moved).map((item) => item.revisionKind)).toEqual([...kinds]);
      const accepted = apply(moved, { op: 'acceptAllRevisions' });
      expect(blocks(accepted)).toEqual(
        ['T[R1X|R2]', 'P:B1', 'T[S1|S2]', 'P:A1'].map((block) =>
          cell === locked ? block.replace('R1X', 'R1') : block
        )
      );
      expect(serializeOoxmlPart(accepted)).not.toMatch(
        /<w:(?:ins|del|moveFrom|moveTo|customXml)\b/
      );
      const rejected = apply(moved, { op: 'rejectAllRevisions' });
      expect(blocks(rejected)).toEqual(['P:B1', 'T[R1|R2,S1|S2]', 'P:A1']);
    }
  });

  test('tracked: refuses rows a copy would duplicate, and a pending table property change', () => {
    const bookmark = `<w:tc><w:p><w:bookmarkStart w:id="1" w:name="b"/><w:r><w:t>R1</w:t></w:r><w:bookmarkEnd w:id="1"/></w:p></w:tc>`;
    const part = load(
      p('B1') +
        `<w:tbl>${TBLPR}<w:tblGrid><w:gridCol/></w:tblGrid><w:tr>${bookmark}</w:tr><w:tr>${tc('S1')}</w:tr></w:tbl>` +
        p('A1')
    );
    expect(validateTreeOp(part, out(part, 'up', 1, 0, { revision }))).toBe('unsupported-revision');
    expect(validateTreeOp(part, out(part, 'up'))).toBeNull();
    const change =
      '<w:tblPr><w:jc w:val="left"/><w:tblPrChange w:id="3" w:author="Bo"><w:tblPr/></w:tblPrChange></w:tblPr>';
    const pending = load(p('B1') + table('RS', 2, change) + p('A1'));
    expect(validateTreeOp(pending, out(pending, 'up'))).toBe('unsupported-revision');
  });
});
