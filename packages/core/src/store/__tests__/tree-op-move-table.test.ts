// moveTable: a table moves among the blocks of its story with every node id kept.

import { describe, expect, test } from 'bun:test';
import {
  readOoxmlPart,
  serializeOoxmlPart,
  WML_NAMESPACE_URI,
  type OoxmlNode,
  type OoxmlPart,
} from '../package/ooxml-tree.ts';
import { semanticDigest } from '../package/ooxml-digest.ts';
import { applyTreeOp } from '../store/tree-ops.ts';

const W = WML_NAMESPACE_URI;
const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const table = (text: string) =>
  `<w:tbl><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc>${p(text)}</w:tc></w:tr></w:tbl>`;

function load(body: string): OoxmlPart {
  const result = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body>${body}<w:sectPr/></w:body></w:document>`,
    {
      name: '/word/document.xml',
      contentType:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
    }
  );
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

const body = (part: OoxmlPart) =>
  (part.root.children[0] as Extract<OoxmlNode, { children: unknown }>).children;
const text = (node: OoxmlNode): string =>
  node.kind === 'textValue' ? node.value : node.children.map(text).join('');
/** Each body block as `P:text` or `T:text`, in order. */
const blocks = (part: OoxmlPart) =>
  body(part)
    .filter((node) => node.kind === 'paragraph' || node.kind === 'table')
    .map((node) => `${node.kind === 'table' ? 'T' : 'P'}:${text(node)}`);
const idsUnder = (node: OoxmlNode): string[] =>
  node.kind === 'textValue' ? [node.id] : [node.id, ...node.children.flatMap(idsUnder)];
const blockAt = (part: OoxmlPart, index: number) =>
  body(part).filter((node) => node.kind === 'paragraph' || node.kind === 'table')[index]!;

describe('moveTable', () => {
  test('moves the table before another block and keeps every node id', () => {
    const part = load(p('one') + p('two') + table('cell') + p('three'));
    const moved = blockAt(part, 2);
    const result = applyTreeOp(part, {
      op: 'moveTable',
      tableId: moved.id,
      beforeBlockId: blockAt(part, 0).id,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(blocks(result.part)).toEqual(['T:cell', 'P:one', 'P:two', 'P:three']);
    expect(idsUnder(blockAt(result.part, 0))).toEqual(idsUnder(moved));
    expect(result.effect.created).toEqual([]);
    expect(result.effect.impact).toBe('flow-structural');
  });

  test('mints a separator on each side that would touch another table', () => {
    const part = load(table('A') + p('gap') + table('B') + p('end') + table('moving') + p('tail'));
    const result = applyTreeOp(part, {
      op: 'moveTable',
      tableId: blockAt(part, 4).id,
      beforeBlockId: blockAt(part, 2).id,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // Before `B`, after `gap`: only the next sibling is a table.
    expect(blocks(result.part)).toEqual([
      'T:A',
      'P:gap',
      'T:moving',
      'P:',
      'T:B',
      'P:end',
      'P:tail',
    ]);
    expect(result.effect.created).toHaveLength(1);
  });

  test('a moved table survives save and reopen in its new place', () => {
    const part = load(p('one') + table('cell') + p('two'));
    const result = applyTreeOp(part, {
      op: 'moveTable',
      tableId: blockAt(part, 1).id,
      beforeBlockId: blockAt(part, 0).id,
    });
    if (!result.ok) throw new Error(result.reason);
    const reopened = load(
      serializeOoxmlPart(result.part)
        .replace(/.*<w:body>/s, '')
        .replace(/<w:sectPr\/>.*/s, '')
    );
    expect(blocks(reopened)).toEqual(['T:cell', 'P:one', 'P:two']);
    expect(semanticDigest([reopened])).toEqual(semanticDigest([result.part]));
  });

  test('refuses an anchor under another parent, a non-table, and itself', () => {
    const part = load(p('one') + table('cell') + p('two'));
    const tableNode = blockAt(part, 1);
    const paragraphIn = (node: OoxmlNode): OoxmlNode | undefined =>
      node.kind === 'paragraph'
        ? node
        : node.kind === 'textValue'
          ? undefined
          : node.children.map(paragraphIn).find(Boolean);
    const cellParagraph = paragraphIn(tableNode)!.id;
    const refused = (op: Parameters<typeof applyTreeOp>[1]) => {
      const result = applyTreeOp(part, op);
      return result.ok ? null : result.reason;
    };
    expect(refused({ op: 'moveTable', tableId: tableNode.id, beforeBlockId: cellParagraph })).toBe(
      'not-adjacent-siblings'
    );
    expect(
      refused({ op: 'moveTable', tableId: blockAt(part, 0).id, beforeBlockId: blockAt(part, 2).id })
    ).toBe('not-a-block');
    expect(refused({ op: 'moveTable', tableId: tableNode.id, beforeBlockId: tableNode.id })).toBe(
      'not-a-block'
    );
    expect(refused({ op: 'moveTable', tableId: tableNode.id, beforeBlockId: 'missing' })).toBe(
      'unknown-block'
    );
  });
  test('moves before a block-level content control, whose own lock guards only its content', () => {
    // `sdt` (Block-Level Structured Document Tag), §17.5.2.29: one sibling block.
    const control =
      '<w:sdt><w:sdtPr><w:lock w:val="sdtContentLocked"/></w:sdtPr>' +
      `<w:sdtContent>${p('ctl')}</w:sdtContent></w:sdt>`;
    const part = load(p('one') + control + table('cell') + p('two'));
    const sdt = body(part).find((node) => node.kind === 'contentControl')!;
    const tableNode = body(part).find((node) => node.kind === 'table')!;
    const result = applyTreeOp(part, {
      op: 'moveTable',
      tableId: tableNode.id,
      beforeBlockId: sdt.id,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const kinds = body(result.part).flatMap((node) =>
      node.kind === 'textValue' || node.localName === 'sectPr' ? [] : [`${node.kind}:${text(node)}`]
    );
    expect(kinds).toEqual(['paragraph:one', 'table:cell', 'contentControl:ctl', 'paragraph:two']);
  });

  test('enters a block-level content control and leaves it, keeping every node id', () => {
    // `sdtContent` (§17.5.2.34, `CT_SdtContentBlock`) holds paragraphs and tables.
    const control = `<w:sdt><w:sdtPr/><w:sdtContent>${p('S1')}${p('S2')}</w:sdtContent></w:sdt>`;
    const part = load(p('one') + control + table('cell') + p('two'));
    const sdt = body(part).find((node) => node.kind === 'contentControl')!;
    const content = sdt.kind === 'textValue' ? undefined : sdt.children[1]!;
    const s2 = content && content.kind !== 'textValue' ? content.children[1]! : undefined;
    const tableNode = body(part).find((node) => node.kind === 'table')!;
    const entered = applyTreeOp(part, {
      op: 'moveTable',
      tableId: tableNode.id,
      beforeBlockId: s2!.id,
    });
    if (!entered.ok) throw new Error(entered.reason);
    const inControl = body(entered.part).find((node) => node.kind === 'contentControl')!;
    expect(text(inControl)).toBe('S1cellS2');
    expect(idsUnder(inControl).filter((id) => idsUnder(tableNode).includes(id))).toEqual(
      idsUnder(tableNode)
    );
    // Back out, above the control.
    const left = applyTreeOp(entered.part, {
      op: 'moveTable',
      tableId: tableNode.id,
      beforeBlockId: sdt.id,
    });
    if (!left.ok) throw new Error(left.reason);
    expect(blocks(left.part)).toEqual(['P:one', 'T:cell', 'P:two']);
    expect(text(body(left.part).find((node) => node.kind === 'contentControl')!)).toBe('S1S2');
    // Save and reopen keep the table inside the control.
    const reopened = load(
      serializeOoxmlPart(entered.part)
        .replace(/.*<w:body>/s, '')
        .replace(/<w:sectPr\/>.*/s, '')
    );
    expect(semanticDigest([reopened])).toEqual(semanticDigest([entered.part]));
  });

  test('refuses a landing place inside locked or bound content, or in another story container', () => {
    const control = (properties: string) =>
      `<w:sdt><w:sdtPr>${properties}</w:sdtPr><w:sdtContent>${p('S1')}${p('S2')}</w:sdtContent></w:sdt>`;
    const landingIn = (properties: string) => {
      const part = load(p('one') + control(properties) + table('cell') + p('two'));
      const sdt = body(part).find((node) => node.kind === 'contentControl')!;
      const content = sdt.kind === 'textValue' ? undefined : sdt.children[1]!;
      const s2 = content && content.kind !== 'textValue' ? content.children[1]! : undefined;
      const tableNode = body(part).find((node) => node.kind === 'table')!;
      const result = applyTreeOp(part, {
        op: 'moveTable',
        tableId: tableNode.id,
        beforeBlockId: s2!.id,
      });
      return result.ok ? null : result.reason;
    };
    // `lock` (§17.5.2.23): contentLocked and sdtContentLocked guard the content; sdtLocked does not.
    expect(landingIn('<w:lock w:val="contentLocked"/>')).toBe('locked');
    expect(landingIn('<w:lock w:val="sdtContentLocked"/>')).toBe('locked');
    expect(landingIn('<w:lock w:val="sdtLocked"/>')).toBeNull();
    expect(landingIn('<w:dataBinding w:xpath="/a" w:storeItemID="{0}"/><w:richText/>')).toBe(
      'bound'
    );
    // A paragraph in another table's cell is in another story container.
    const part = load(p('one') + table('other') + p('mid') + table('cell') + p('two'));
    const other = blockAt(part, 1);
    const cellParagraph = (other.kind === 'textValue' ? [] : other.children)
      .flatMap((row) => (row.kind === 'textValue' ? [] : row.children))
      .flatMap((cell) => (cell.kind === 'textValue' ? [] : cell.children))
      .find((node) => node.kind === 'paragraph')!;
    const result = applyTreeOp(part, {
      op: 'moveTable',
      tableId: blockAt(part, 3).id,
      beforeBlockId: cellParagraph.id,
    });
    expect(result.ok ? null : result.reason).toBe('not-adjacent-siblings');
  });
});
