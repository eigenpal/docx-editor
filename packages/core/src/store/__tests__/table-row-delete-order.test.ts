// Tracked deletion of many rows (`w:del` in `w:trPr`, CT_TrackChange, ECMA-376 Part 1,
// 17.13.5.12), one operation per row. Every row can take the mark, whatever the order of the
// operations, and the check of one row must not read the other rows each time.

import { describe, expect, test } from 'bun:test';
import {
  readOoxmlPart,
  serializeOoxmlPart,
  WML_NAMESPACE_URI,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlPart,
} from '../package/ooxml-tree.ts';
import { findNode } from '../package/ooxml-edit.ts';
import { validateTableRowOp } from '../store/tree-op-tables.ts';
import { applyTreeOp } from '../store/tree-ops.ts';

const ROWS = 64;
const revision = { author: 'Writer', date: '2026-10-01T00:00:00Z' };
const mark = (name: 'del' | 'ins') => `<w:trPr><w:${name} w:id="1" w:author="Writer"/></w:trPr>`;

/** A table of `ROWS` rows. The rows in `deleted` and `inserted` already carry a tracked change. */
function load(deleted = new Set<number>(), inserted = new Set<number>()): OoxmlPart {
  const rows = Array.from(
    { length: ROWS },
    (_, index) =>
      `<w:tr>${deleted.has(index) ? mark('del') : inserted.has(index) ? mark('ins') : ''}` +
      `<w:tc><w:p><w:r><w:t>r${index}</w:t></w:r></w:p></w:tc></w:tr>`
  );
  const result = readOoxmlPart(
    `<w:document xmlns:w="${WML_NAMESPACE_URI}"><w:body><w:tbl><w:tblPr/>` +
      `<w:tblGrid><w:gridCol w:w="2400"/></w:tblGrid>${rows.join('')}</w:tbl></w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'application/xml' }
  );
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

function tableOf(part: OoxmlPart): { body: OoxmlElement; table: OoxmlElement; rowIds: string[] } {
  const body = part.root.children[0] as OoxmlElement;
  const table = body.children[0] as OoxmlElement;
  const rowIds = table.children.filter((c) => c.kind === 'tableRow').map((c) => c.id);
  return { body, table, rowIds };
}

const deletionOf = (part: OoxmlPart, index: number) => {
  const { table, rowIds } = tableOf(part);
  return {
    op: 'deleteTableRow' as const,
    tableId: table.id,
    rowId: rowIds[index]!,
    revision,
  };
};

const markedRows = (part: OoxmlPart): number[] =>
  serializeOoxmlPart(part)
    .split('<w:tr>')
    .slice(1)
    .flatMap((row, index) => (row.includes('<w:del ') ? [index] : []));

const forward = Array.from({ length: ROWS }, (_, index) => index);
/** The middle row of each block goes last, so its nearest kept row is as far away as possible. */
const halves = (from: number, to: number): number[] => {
  if (from >= to) return [];
  const middle = (from + to) >> 1;
  return [...halves(from, middle), ...halves(middle + 1, to), middle];
};
const ORDERS: Record<string, readonly number[]> = {
  'first to last': forward,
  'last to first': [...forward].reverse(),
  'every second row, then the rows between': [
    ...forward.filter((index) => index % 2 === 0),
    ...forward.filter((index) => index % 2 === 1),
  ],
  'pairs, each in reverse': forward.map((index) => index ^ 1),
  'the middle of each block last': halves(0, ROWS),
};

/** How many other rows the check of one deletion reads, from a table that is already known. */
function rowsRead(deleted: Set<number>, target: number): number {
  const part = load(deleted);
  const { body, table } = tableOf(part);
  const op = deletionOf(part, target);
  const read = new Set<string>();
  const watched = (node: OoxmlNode): OoxmlNode =>
    node.kind !== 'tableRow' || node.id === op.rowId
      ? node
      : new Proxy(node, {
          get(row, key) {
            if (key === 'children') read.add(row.id);
            return Reflect.get(row, key);
          },
        });
  const watchedTable = { ...table, children: table.children.map(watched) } as OoxmlElement;
  const watchedBody = { ...body, children: [watchedTable] } as OoxmlElement;
  const root = { ...part.root, children: [watchedBody] } as OoxmlPart['root'];
  const subject: OoxmlPart = { ...part, root };
  // With the node index of an open document, the first check keeps the shape of the table.
  expect(findNode(subject, op.tableId)).toBe(watchedTable);
  expect(validateTableRowOp(subject, op)).toBeNull();
  read.clear();
  expect(validateTableRowOp(subject, op)).toBeNull();
  return read.size;
}

describe('tracked deletion of many rows', () => {
  for (const [name, order] of Object.entries(ORDERS)) {
    test(`marks every row once: ${name}`, () => {
      let part = load();
      for (const index of order) {
        const result = applyTreeOp(part, deletionOf(part, index));
        if (!result.ok) throw new Error(`row ${index}: ${result.reason}`);
        part = result.part;
      }
      expect(markedRows(part)).toEqual(forward);
      const before = serializeOoxmlPart(part);
      expect(applyTreeOp(part, deletionOf(part, order[0]!))).toEqual({
        ok: false,
        reason: 'unsupported-revision',
      });
      expect(serializeOoxmlPart(part)).toBe(before);
    });
  }

  test('the check of a row reads no other row', () => {
    const between = new Set(forward.slice(1, -1));
    for (const [deleted, target] of [
      [new Set(forward.slice(0, 40)), 40],
      [new Set(forward.slice(41)), 40],
      [between, 0],
      [between, ROWS - 1],
    ] as const)
      expect(rowsRead(deleted, target)).toBe(0);
  });

  // Without a suggestion the author's own inserted row (`w:ins`, CT_TrackChange, Part 1,
  // 17.13.5.17) goes, because a row that nobody else has seen needs no deletion mark.
  test("a deletion takes back the author's own inserted row", () => {
    const part = load(new Set(forward.slice(2)), new Set([1]));
    const result = applyTreeOp(part, deletionOf(part, 1));
    if (!result.ok) throw new Error(result.reason);
    expect(tableOf(result.part).rowIds).toHaveLength(ROWS - 1);
    expect(serializeOoxmlPart(result.part)).not.toContain('<w:t>r1</w:t>');
  });
});
