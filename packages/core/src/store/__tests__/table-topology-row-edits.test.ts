// A table read after an edit of some rows reuses the read before it. Its answer must be the
// answer of a full read, whatever the edit wrote in the row: `CT_Row` and its `w:trPr`
// (ECMA-376 Part 1, 17.4.78 and 17.4.81), `w:tcPr` (17.4.69), `w:vMerge` (17.4.84).

import { describe, expect, test } from 'bun:test';
import { findNode, replaceNode } from '../package/ooxml-edit.ts';
import {
  readOoxmlPart,
  WML_NAMESPACE_URI,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlPart,
} from '../package/ooxml-tree.ts';
import { healedTableProperties } from '../store/tree-op-table-heal.ts';
import { DEFAULT_TABLE_TOPOLOGY_LIMITS as limits } from '../store/table-constraints.ts';
import { readEditableTableTopology } from '../store/tree-op-table-topology.ts';

const p = '<w:p><w:r><w:t>x</w:t></w:r></w:p>';
const cell = (properties = '') => `<w:tc>${properties}${p}</w:tc>`;
const plain = `<w:tr>${cell()}${cell()}</w:tr>`;
const head = `<w:tr>${cell('<w:tcPr><w:vMerge w:val="restart"/></w:tcPr>')}${cell()}</w:tr>`;
const below = `<w:tr>${cell('<w:tcPr><w:vMerge/></w:tcPr>')}${cell()}</w:tr>`;
const deletion = '<w:trPr><w:del w:id="1" w:author="Writer"/></w:trPr>';

const ROW_CONTENT: Record<string, string> = {
  'the same shape': plain,
  'a deletion mark': `<w:tr>${deletion}${cell()}${cell()}</w:tr>`,
  'a merge head': head,
  'a merged cell': below,
  'more cells': `<w:tr>${cell()}${cell()}${cell()}</w:tr>`,
  'more cells than the limit': `<w:tr>${cell().repeat(6)}</w:tr>`,
  'no cells': '<w:tr/>',
  'a table inside': `<w:tr><w:tc><w:tbl><w:tblPr/><w:tblGrid/>${plain}</w:tbl><w:p/></w:tc></w:tr>`,
  'two row containers': `<w:tr><w:trPr><w:cantSplit/></w:trPr>${cell()}</w:tr>`,
  'two marked row containers': `<w:tr>${deletion}${cell()}</w:tr>`,
  'two cell containers': `<w:tr>${cell('<w:tcPr><w:noWrap/></w:tcPr>')}</w:tr>`,
  'a cell property twice': `<w:tr>${cell('<w:tcPr><w:noWrap/></w:tcPr>')}</w:tr>`,
};
// A parse merges a repeat, so these come from two people who write at the same time.
const REPEATED: Record<string, string> = {
  'two row containers': 'trPr',
  'two marked row containers': 'trPr',
  'two cell containers': 'tcPr',
  'a cell property twice': 'noWrap',
};
const TABLES: Record<string, readonly string[]> = {
  plain: [plain, plain, plain, plain],
  merged: [plain, head, below, plain],
};

function load(rows: readonly string[]): { part: OoxmlPart; table: OoxmlElement } {
  const result = readOoxmlPart(
    `<w:document xmlns:w="${WML_NAMESPACE_URI}"><w:body><w:tbl><w:tblPr/><w:tblGrid>` +
      `<w:gridCol w:w="900"/><w:gridCol w:w="900"/></w:tblGrid>${rows.join('')}</w:tbl>` +
      `<w:p/></w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'application/xml' }
  );
  if (!result.ok) throw new Error(result.reason);
  const body = result.part.root.children[0] as OoxmlElement;
  const table = body.children[0] as OoxmlElement;
  findNode(result.part, table.id);
  return { part: result.part, table };
}

/** `node` as new objects with ids of their own, or with its own ids when `prefix` is empty. */
const copyOf = (node: OoxmlNode, prefix = ''): OoxmlNode =>
  node.kind === 'textValue'
    ? { ...node, id: prefix + node.id }
    : ({
        ...node,
        id: prefix + node.id,
        children: node.children.map((child) => copyOf(child, prefix)),
      } as OoxmlElement);

/** `node` with a second copy of each `localName` element after the first. */
const repeating = (node: OoxmlNode, localName: string | undefined): OoxmlNode =>
  node.kind === 'textValue' || !localName
    ? node
    : ({
        ...node,
        children: node.children.flatMap((child) =>
          child.kind !== 'textValue' && child.localName === localName
            ? [child, copyOf(child, 'again:')]
            : [repeating(child, localName)]
        ),
      } as OoxmlElement);

const sizeOf = (node: OoxmlNode): number =>
  node.kind === 'textValue' ? 1 : node.children.reduce((sum, child) => sum + sizeOf(child), 1);

/** `part` with new content in row `at`, which keeps its id, as every edit of a row does. */
function withRow(part: OoxmlPart, tableId: string, at: number, content: string): OoxmlPart {
  const xml = ROW_CONTENT[content] ?? content;
  const table = findNode(part, tableId) as OoxmlElement;
  const row = table.children.filter((child) => child.kind === 'tableRow')[at] as OoxmlElement;
  const source = load([xml]).table.children.find((child) => child.kind === 'tableRow')!;
  const written = repeating(
    copyOf(source, `${xml.length}:${at}:`),
    REPEATED[content]
  ) as OoxmlElement;
  const edited = replaceNode(part, row.id, { ...written, id: row.id } as OoxmlElement, {
    deferValidation: true,
  });
  if (!edited.ok) throw new Error(edited.reason);
  findNode(edited.part, tableId);
  return edited.part;
}

/** The same table as objects that no read knows, so the read is a full one. */
function fullRead(part: OoxmlPart, tableId: string, given = limits) {
  const root = copyOf(part.root) as OoxmlPart['root'];
  findNode({ ...part, root }, tableId);
  return readEditableTableTopology(root, tableId, given);
}

describe('a table read after an edit of some rows', () => {
  for (const [name, rows] of Object.entries(TABLES)) {
    for (const content of Object.keys(ROW_CONTENT)) {
      test(`${name} table, a row with ${content}: the answer of a full read`, () => {
        const given = { ...limits, maxColumns: 5 };
        for (let at = 0; at < rows.length; at += 1) {
          const { part, table } = load(rows);
          expect(readEditableTableTopology(part.root, table.id, given).ok).toBe(true);
          const edited = withRow(part, table.id, at, content);
          const read = readEditableTableTopology(edited.root, table.id, given);
          expect(read).toEqual(fullRead(edited, table.id, given));
          // The next edit starts from that answer.
          const next = withRow(edited, table.id, (at + 1) % rows.length, plain);
          expect(readEditableTableTopology(next.root, table.id, given)).toEqual(
            fullRead(next, table.id, given)
          );
        }
      });
    }
  }

  test('the traversal budget counts the rows as they are now', () => {
    const wide = `<w:tr>${cell().repeat(4)}</w:tr>`;
    for (const [from, to] of [
      [plain, wide],
      [wide, plain],
    ] as const) {
      const { part, table } = load([plain, from, plain]);
      const edited = withRow(part, table.id, 1, to);
      const size = sizeOf(findNode(edited, table.id)!);
      for (const maxTraversalNodes of [size - 1, size]) {
        const given = { ...limits, maxTraversalNodes };
        readEditableTableTopology(part.root, table.id, given);
        const read = readEditableTableTopology(edited.root, table.id, given);
        expect(read.ok).toBe(maxTraversalNodes === size);
        expect(read).toEqual(fullRead(edited, table.id, given));
      }
    }
  });

  test('the rows that an edit did not touch keep their entry', () => {
    const { part, table } = load(TABLES.plain!);
    const first = readEditableTableTopology(part.root, table.id);
    const edited = withRow(part, table.id, 2, 'a deletion mark');
    const next = readEditableTableTopology(edited.root, table.id);
    if (!first.ok || !next.ok) throw new Error('unreadable table');
    expect(next.topology.rows.map((entry, at) => entry === first.topology.rows[at])).toEqual([
      true,
      true,
      false,
      true,
    ]);
    expect(next.topology.table).toBe(findNode(edited, table.id) as typeof next.topology.table);
  });

  test('the merge of repeated containers reads each new row', () => {
    const { part, table } = load(TABLES.plain!);
    expect(healedTableProperties(part, table.id)).toBe(part);
    for (const name of ['two row containers', 'two cell containers', 'a cell property twice']) {
      const edited = withRow(part, table.id, 3, name);
      const healed = healedTableProperties(edited, table.id, { deferValidation: true });
      if (!healed) throw new Error(name);
      expect(healed, name).not.toBe(edited);
      findNode(healed, table.id);
      expect(healedTableProperties(healed, table.id), name).toBe(healed);
    }
    const kept = withRow(part, table.id, 3, 'a deletion mark');
    expect(healedTableProperties(kept, table.id)).toBe(kept);
  });
});
