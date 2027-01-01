// The mark of a suggested row: one `w:ins` or `w:del` in its `w:trPr` (`CT_TrPr`, ECMA-376 Part 1
// §17.4.81; §17.13.5.17, §17.13.5.12). Its cells hold no mark, and files that mark the cells as
// well (`w:cellIns`, §17.13.5.2; `w:cellDel`, §17.13.5.1) still read as one row change.
import { describe, expect, test } from 'bun:test';
import {
  applyTreeOp,
  planRevisionBatch,
  readOoxmlPart,
  revisionItemsOf,
  serializeOoxmlPart,
  WML_NAMESPACE_URI,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlPart,
  type TreeDocOp,
} from '../index.ts';

const DATE = '2026-01-01T00:00:00Z';
const by = (author: string) => ({ author, date: DATE });
const mark = (name: string, author: string, id = 90) =>
  `<w:${name} w:id="${id}" w:author="${author}" w:date="${DATE}"/>`;
const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const tc = (text: string, tcPr = '') => `<w:tc><w:tcPr>${tcPr}</w:tcPr>${p(text)}</w:tc>`;
const tr = (cells: string, properties = '') => `<w:tr>${properties}${cells}</w:tr>`;
const trPr = (content: string) => `<w:trPr>${content}</w:trPr>`;
const table = (...rows: string[]) =>
  '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
  `${rows.join('')}</w:tbl>`;
const PLAIN = (name: string) => tr(tc(`${name}1`) + tc(`${name}2`));

function load(body: string, alter = (xml: string) => xml): OoxmlPart {
  const read = readOoxmlPart(
    alter(
      `<w:document xmlns:w="${WML_NAMESPACE_URI}"><w:body>${body}${p('after')}</w:body></w:document>`
    ),
    { name: '/word/document.xml', contentType: 'application/xml' }
  );
  if (!read.ok) throw new Error(read.reason);
  return read.part;
}
/** The document with `w` as its default namespace, which leaves its attributes no prefix. */
const unprefixed = (xml: string) =>
  xml
    .replace('xmlns:w=', 'xmlns=')
    .replace(/(<\/?)w:/g, '$1')
    .replace(/ w:[a-zA-Z]+="[^"]*"/g, '');

function named(root: OoxmlNode, localName: string): OoxmlElement[] {
  if (root.kind === 'textValue') return [];
  const below = root.children.flatMap((child) => named(child, localName));
  return root.localName === localName ? [root, ...below] : below;
}
const textOf = (node: OoxmlNode): string =>
  node.kind === 'textValue' ? node.value : node.children.map(textOf).join('');
const childNames = (node: OoxmlElement) =>
  node.children.flatMap((child) => (child.kind === 'textValue' ? [] : [child.localName]));
/** Each row: its marks, `+` inserted and `-` deleted, then the text of its cells. */
const outline = (part: OoxmlPart): string[] =>
  named(part.root, 'tr').map((row) => {
    const marks = named(row, 'trPr').slice(0, 1).flatMap(childNames);
    const signs = marks.map((name) => ({ ins: '+', del: '-' })[name] ?? '').join('');
    return `${signs}${named(row, 'tc').map(textOf).join('|')}`;
  });

const rowOp = (
  part: OoxmlPart,
  op: 'deleteTableRow' | 'insertTableRow',
  index: number,
  author = 'Writer'
) =>
  ({
    op,
    tableId: named(part.root, 'tbl')[0]!.id,
    rowId: named(part.root, 'tr')[index]!.id,
    ...(op === 'insertTableRow' ? { where: 'below' } : {}),
    revision: by(author),
  }) as TreeDocOp;
function apply(part: OoxmlPart, op: TreeDocOp): OoxmlPart {
  const result = applyTreeOp(part, op);
  if (!result.ok) throw new Error(result.reason);
  // What a file with these marks reads as, not only what this session holds.
  const reread = readOoxmlPart(serializeOoxmlPart(result.part), part);
  if (!reread.ok) throw new Error(reread.reason);
  expect(outline(reread.part)).toEqual(outline(result.part));
  return result.part;
}
const deleteRow = (part: OoxmlPart, index: number, author?: string) =>
  apply(part, rowOp(part, 'deleteTableRow', index, author));
const insertRow = (part: OoxmlPart, index: number, author?: string) =>
  apply(part, rowOp(part, 'insertTableRow', index, author));
function decide(part: OoxmlPart, action: 'accept' | 'reject'): OoxmlPart {
  const plan = planRevisionBatch(part, action);
  expect(plan.result.skipped).toEqual([]);
  return plan.ops.reduce(apply, part);
}
const cellMarks = (part: OoxmlPart) =>
  ['cellIns', 'cellDel'].flatMap((name) => named(part.root, name)).length;

describe('the mark on the row', () => {
  test('is one, on the row alone, and is one change to decide', () => {
    const start = load(table(PLAIN('a'), PLAIN('b')));
    const deleted = deleteRow(start, 0);
    expect(outline(deleted)).toEqual(['-a1|a2', 'b1|b2']);
    expect(cellMarks(deleted)).toBe(0);
    expect(revisionItemsOf(deleted)).toHaveLength(1);
    expect(outline(decide(deleted, 'accept'))).toEqual(['b1|b2']);
    expect(outline(decide(deleted, 'reject'))).toEqual(['a1|a2', 'b1|b2']);

    const inserted = insertRow(start, 0);
    expect(outline(inserted)).toEqual(['a1|a2', '+|', 'b1|b2']);
    expect(cellMarks(inserted)).toBe(0);
    expect(revisionItemsOf(inserted)).toHaveLength(1);
    expect(outline(decide(inserted, 'accept'))).toEqual(['a1|a2', '|', 'b1|b2']);
    expect(outline(decide(inserted, 'reject'))).toEqual(['a1|a2', 'b1|b2']);
  });

  // `CT_Row` (§17.4.78) is a sequence: `w:tblPrEx`, then `w:trPr`, then the cells.
  test('goes after the table exceptions of the row', () => {
    const exceptions = '<w:tblPrEx><w:jc w:val="center"/></w:tblPrEx>';
    const part = load(table(tr(tc('a1') + tc('a2'), exceptions), PLAIN('b')));
    expect(childNames(named(deleteRow(part, 0).root, 'tr')[0]!)).toEqual([
      'tblPrEx',
      'trPr',
      'tc',
      'tc',
    ]);
    const inserted = named(insertRow(part, 0).root, 'tr')[1]!;
    const names = childNames(inserted);
    expect(names.indexOf('trPr')).toBe(names.indexOf('tblPrEx') + 1);
  });

  // `CT_TrPr`: `w:ins`, `w:del` and `w:trPrChange` close the sequence, in that order.
  test('goes after the other properties of the row and before their history', () => {
    const history = `<w:trPrChange w:id="7" w:author="Other" w:date="${DATE}"><w:trPr/></w:trPrChange>`;
    const part = load(table(tr(tc('a1') + tc('a2'), trPr(`<w:cantSplit/>${history}`)), PLAIN('b')));
    const row = named(deleteRow(part, 0).root, 'tr')[0]!;
    expect(childNames(named(row, 'trPr')[0]!)).toEqual(['cantSplit', 'del', 'trPrChange']);
  });

  test('is readable in a file with a default namespace', () => {
    const part = load(table(PLAIN('a'), PLAIN('b')), unprefixed);
    for (const [change, action, left] of [
      [deleteRow, 'accept', ['b1|b2']],
      [insertRow, 'reject', ['a1|a2', 'b1|b2']],
    ] as const) {
      const marked = change(part, 0);
      const read = readOoxmlPart(serializeOoxmlPart(marked), part);
      if (!read.ok) throw new Error(read.reason);
      expect(revisionItemsOf(read.part)).toMatchObject([{ author: 'Writer' }]);
      expect(outline(decide(read.part, action))).toEqual([...left]);
    }
  });
});

describe('a row with a pending insertion', () => {
  const INSERTED = (author: string) => tr(tc('n1') + tc('n2'), trPr(mark('ins', author)));

  test('goes at once when the same author deletes it', () => {
    const part = load(table(PLAIN('a'), INSERTED('Writer')));
    expect(outline(deleteRow(part, 1))).toEqual(['a1|a2']);
  });

  test('goes at once when a file marks its cells as well', () => {
    const own = mark('cellIns', 'Writer');
    const row = tr(tc('n1', own) + tc('n2', own), trPr(mark('ins', 'Writer')));
    expect(outline(deleteRow(load(table(PLAIN('a'), row)), 1))).toEqual(['a1|a2']);
  });

  test('takes a deletion beside the insertion of another author', () => {
    const part = deleteRow(load(table(PLAIN('a'), INSERTED('Other'))), 1);
    expect(outline(part)).toEqual(['a1|a2', '+-n1|n2']);
    const items = revisionItemsOf(part);
    expect(items.map((item) => item.author).sort()).toEqual(['Other', 'Writer']);
    const one = (author: string, op: 'acceptRevision' | 'rejectRevision') =>
      outline(apply(part, { op, revision: items.find((item) => item.author === author)!.address }));
    expect(one('Writer', 'acceptRevision')).toEqual(['a1|a2']);
    expect(one('Writer', 'rejectRevision')).toEqual(['a1|a2', '+n1|n2']);
    expect(one('Other', 'acceptRevision')).toEqual(['a1|a2', '-n1|n2']);
    expect(one('Other', 'rejectRevision')).toEqual(['a1|a2']);
    expect(outline(decide(part, 'accept'))).toEqual(['a1|a2']);
    expect(outline(decide(part, 'reject'))).toEqual(['a1|a2']);
  });

  test('takes a deletion when another author has pending text in it', () => {
    const typed = `<w:p><w:ins w:id="91" w:author="Other" w:date="${DATE}"><w:r><w:t>x</w:t></w:r></w:ins></w:p>`;
    const row = tr(`<w:tc>${typed}</w:tc>${tc('n2')}`, trPr(mark('ins', 'Writer')));
    expect(outline(deleteRow(load(table(PLAIN('a'), row)), 1))).toEqual(['a1|a2', '+-x|n2']);
  });
});

describe('a row with other pending or merged structure', () => {
  test('a second deletion refuses, also when a file marks the cells as well', () => {
    const deleted = mark('cellDel', 'Other');
    for (const row of [
      tr(tc('d1') + tc('d2'), trPr(mark('del', 'Other'))),
      tr(tc('d1', deleted) + tc('d2', deleted), trPr(mark('del', 'Other'))),
    ]) {
      const part = load(table(PLAIN('a'), row));
      expect(applyTreeOp(part, rowOp(part, 'deleteTableRow', 1))).toEqual({
        ok: false,
        reason: 'unsupported-revision',
      });
      expect(outline(decide(part, 'accept'))).toEqual(['a1|a2']);
      const kept = decide(part, 'reject');
      expect(outline(kept)).toEqual(['a1|a2', 'd1|d2']);
      expect(cellMarks(kept)).toBe(0);
    }
  });

  test('a wrapped cell revision still blocks a tracked row deletion', () => {
    for (const change of [
      mark('cellIns', 'Other'),
      mark('cellDel', 'Other'),
      '<w:cellMerge w:id="92" w:author="Other" w:vMerge="cont"/>',
    ]) {
      const wrapped = `<w:customXml w:element="item">${tc('a1', change)}</w:customXml>`;
      const part = load(table(tr(wrapped + tc('a2')), PLAIN('b')));
      expect(applyTreeOp(part, rowOp(part, 'deleteTableRow', 0))).toEqual({
        ok: false,
        reason: 'unsupported-revision',
      });
    }
  });

  test('a column suggestion reaches wrapped cells when a row is deleted', () => {
    const column = mark('cellDel', 'Other');
    const control = `<w:sdt><w:sdtContent>${tc('a1', column)}</w:sdtContent></w:sdt>`;
    const part = load(table(tr(control + tc('a2')), tr(tc('b1', column) + tc('b2'))));
    const proposed = deleteRow(part, 1);
    expect(outline(proposed)).toEqual(['a1|a2', '-b1|b2']);
    expect(outline(decide(proposed, 'reject'))).toEqual(['a1|a2', 'b1|b2']);
    expect(outline(decide(proposed, 'accept'))).toEqual(['a2']);
  });

  test('a row across a suggested column keeps the mark of the column', () => {
    for (const name of ['cellIns', 'cellDel']) {
      const column = mark(name, 'Other');
      const rows = ['a', 'b'].map((row) => tr(tc(`${row}1`) + tc(`${row}2`, column)));
      const part = deleteRow(load(table(...rows)), 0);
      expect(outline(part)).toEqual(['-a1|a2', 'b1|b2']);
      expect(named(part.root, name)).toHaveLength(2);
    }
  });

  // A vertical merge (`w:vMerge`, §17.4.84) that starts in the row starts in the next row once
  // the row is gone, not while its deletion is a suggestion.
  test('a vertical merge changes only when the deletion is accepted', () => {
    const merged = table(
      tr(tc('a1', '<w:vMerge w:val="restart"/>') + tc('a2')),
      tr(tc('', '<w:vMerge/>') + tc('b2')),
      tr(tc('', '<w:vMerge/>') + tc('c2'))
    );
    const part = load(merged);
    const marked = deleteRow(part, 0);
    const merges = (from: OoxmlPart) =>
      named(from.root, 'vMerge').map((merge) => merge.attributes.map(({ value }) => value).join());
    expect(merges(marked)).toEqual(merges(part));
    const accepted = decide(marked, 'accept');
    expect(outline(accepted)).toEqual(['|b2', '|c2']);
    expect(merges(accepted)[0]).toBe('restart');
    const rejected = decide(marked, 'reject');
    expect(merges(rejected)).toEqual(merges(part));
    expect(outline(rejected)).toEqual(outline(part));
  });

  // `CT_Tc` (§17.4.65) can hold a table. Its rows share the revision of the row around it.
  test('a row that holds a table marks the inner rows with one revision', () => {
    const inner = `<w:tc>${table(PLAIN('x'), PLAIN('y'))}${p('a1')}</w:tc>`;
    const start = load(table(tr(inner + tc('a2')), PLAIN('b'), PLAIN('c')));
    const part = deleteRow(start, 0);
    expect(outline(part)).toEqual([
      '-x1x2y1y2a1|x1|x2|y1|y2|a2',
      '-x1|x2',
      '-y1|y2',
      'b1|b2',
      'c1|c2',
    ]);
    expect(revisionItemsOf(part)).toHaveLength(1);
    expect(outline(decide(part, 'accept'))).toEqual(['b1|b2', 'c1|c2']);
    expect(outline(decide(part, 'reject'))).toEqual(outline(start));
    const [item] = revisionItemsOf(part);
    const one = (op: 'acceptRevision' | 'rejectRevision') =>
      outline(apply(part, { op, revision: item!.address }));
    expect(one('acceptRevision')).toEqual(['b1|b2', 'c1|c2']);
    expect(one('rejectRevision')).toEqual(outline(start));
    // The rows after it still join the same card.
    const next = named(part.root, 'tr').findIndex((row) => textOf(row) === 'b1b2');
    expect(revisionItemsOf(deleteRow(part, next))).toHaveLength(1);
  });

  test('an inner row keeps the deletion that it has', () => {
    const inner = table(tr(tc('x1') + tc('x2'), trPr(mark('del', 'Other'))), PLAIN('y'));
    const part = deleteRow(
      load(table(tr(`<w:tc>${inner}${p('a1')}</w:tc>${tc('a2')}`), PLAIN('b'))),
      0
    );
    expect(named(part.root, 'del')).toHaveLength(3);
    expect(
      revisionItemsOf(part)
        .map(({ author }) => author)
        .sort()
    ).toEqual(['Other', 'Writer']);
    expect(outline(decide(part, 'accept'))).toEqual(['b1|b2']);
  });
});
