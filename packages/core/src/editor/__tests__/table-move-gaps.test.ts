// One key step of a whole table: past one paragraph or table of its story, into and out of
// block-level content controls (`w:sdt`, ECMA-376 Part 1 §17.5.2.29) and block-level custom XML
// (`w:customXml`, §17.5.1.6), and never past locked content (`w:lock`, §17.5.2.23).

import { describe, expect, test } from 'bun:test';
import {
  readOoxmlPart,
  WML_NAMESPACE_URI,
  type OoxmlNode,
  type OoxmlPart,
} from '../../store/package/ooxml-tree.ts';
import { applyTreeOp } from '../../store/store/tree-ops.ts';
import { tableStepTarget } from '../surface-table-move-gaps.ts';

const W = WML_NAMESPACE_URI;
const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const table = (text = 'cell') =>
  `<w:tbl><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc>${p(text)}</w:tc></w:tr></w:tbl>`;
const sdt = (content: string, lock = '') =>
  `<w:sdt><w:sdtPr>${lock ? `<w:lock w:val="${lock}"/>` : ''}</w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;

function load(body: string, root: 'body' | 'hdr' = 'body'): OoxmlPart {
  const xml =
    root === 'body'
      ? `<w:document xmlns:w="${W}"><w:body>${body}<w:sectPr/></w:body></w:document>`
      : `<w:hdr xmlns:w="${W}">${body}</w:hdr>`;
  const result = readOoxmlPart(xml, {
    name: root === 'body' ? '/word/document.xml' : '/word/header1.xml',
    contentType:
      root === 'body'
        ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml'
        : 'application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml',
  });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

const text = (node: OoxmlNode): string =>
  node.kind === 'textValue' ? node.value : node.children.map(text).join('');

/** The blocks of a container: `[T:text]` for a table, `{…}` for a control, `<…>` for custom XML. */
function shape(nodes: readonly OoxmlNode[]): string {
  return nodes
    .flatMap((node): string[] => {
      if (node.kind === 'textValue') return [];
      if (node.kind === 'paragraph') return [text(node) || '¶'];
      if (node.kind === 'table') return [`[T:${text(node)}]`];
      if (node.kind === 'contentControl') {
        const content = node.children.find((child) => child.kind === 'contentControlContent');
        return [`{${content && content.kind !== 'textValue' ? shape(content.children) : ''}}`];
      }
      if (node.localName === 'customXml') return [`<${shape(node.children)}>`];
      return [];
    })
    .join(' ');
}

const storyRoot = (part: OoxmlPart): OoxmlNode =>
  part.root.localName === 'hdr' ? part.root : part.root.children[0]!;
const blocksOf = (part: OoxmlPart) => {
  const root = storyRoot(part);
  return shape(root.kind === 'textValue' ? [] : root.children);
};

function tableWith(part: OoxmlPart, cellText: string): string {
  const visit = (node: OoxmlNode): string | null => {
    if (node.kind === 'textValue') return null;
    if (node.kind === 'table' && text(node) === cellText) return node.id;
    for (const child of node.children) {
      const found = visit(child);
      if (found) return found;
    }
    return null;
  };
  return visit(part.root)!;
}

/** Press the step `direction` once; answers the new part, or the refusal. */
function step(part: OoxmlPart, direction: 'up' | 'down', cellText = 'cell') {
  const tableId = tableWith(part, cellText);
  const before = tableStepTarget(part, tableId, direction);
  if (before === null || before === 'locked') return { part, refused: before };
  const result = applyTreeOp(part, { op: 'moveTable', tableId, beforeBlockId: before });
  if (!result.ok) throw new Error(result.reason);
  return { part: result.part, refused: null };
}

function steps(part: OoxmlPart, direction: 'up' | 'down', count: number): string[] {
  const seen: string[] = [];
  for (let press = 0; press < count; press += 1) {
    part = step(part, direction).part;
    seen.push(blocksOf(part));
  }
  return seen;
}

describe('a key step of a whole table', () => {
  test('moving up enters an unlocked control between its paragraphs, then leaves it above', () => {
    const part = load(p('P1') + sdt(p('S1') + p('S2')) + table() + p('P2'));
    expect(steps(part, 'up', 3)).toEqual([
      'P1 {S1 [T:cell] S2} P2',
      'P1 [T:cell] {S1 S2} P2',
      '[T:cell] P1 {S1 S2} P2',
    ]);
  });

  test('moving down enters the control and leaves it below', () => {
    const part = load(p('P1') + table() + sdt(p('S1') + p('S2')) + p('P2') + p('P3'));
    expect(steps(part, 'down', 3)).toEqual([
      'P1 {S1 [T:cell] S2} P2 P3',
      'P1 {S1 S2} [T:cell] P2 P3',
      'P1 {S1 S2} P2 [T:cell] P3',
    ]);
  });

  test('a table inside a control leaves it at its edge', () => {
    const inside = load(p('P1') + sdt(p('S1') + table() + p('S2')) + p('P2'));
    expect(steps(inside, 'down', 1)).toEqual(['P1 {S1 S2} [T:cell] P2']);
    expect(steps(inside, 'up', 1)).toEqual(['P1 [T:cell] {S1 S2} P2']);
    // At the bottom edge, the next step down passes the paragraph after the control.
    const last = load(p('P1') + sdt(p('S1') + table()) + p('P2') + p('P3'));
    expect(steps(last, 'down', 1)).toEqual(['P1 {S1} P2 [T:cell] P3']);
  });

  test('a control that the table leaves empty keeps an empty paragraph', () => {
    const part = load(p('P1') + sdt(table()) + p('P2') + p('P3'));
    expect(steps(part, 'down', 1)).toEqual(['P1 {¶} P2 [T:cell] P3']);
  });

  test('a single-paragraph control is passed in one step, from outside to outside', () => {
    const part = load(p('P1') + sdt(p('S1')) + table() + p('P2'));
    expect(steps(part, 'up', 1)).toEqual(['P1 [T:cell] {S1} P2']);
  });

  test('locked content stops the table, with a reason', () => {
    for (const lock of ['contentLocked', 'sdtContentLocked']) {
      const above = load(p('P1') + sdt(p('S1') + p('S2'), lock) + table() + p('P2'));
      expect(step(above, 'up')).toEqual({ part: above, refused: 'locked' });
      // A single locked paragraph is not jumped over either.
      const below = load(p('P1') + table() + sdt(p('S1'), lock) + p('P2') + p('P3'));
      expect(step(below, 'down')).toEqual({ part: below, refused: 'locked' });
    }
  });

  test('a control locked only against deletion takes the table in', () => {
    const part = load(p('P1') + sdt(p('S1') + p('S2'), 'sdtLocked') + table() + p('P2'));
    expect(steps(part, 'up', 1)).toEqual(['P1 {S1 [T:cell] S2} P2']);
  });

  test('nested controls are entered and left one paragraph at a time', () => {
    const part = load(p('P1') + sdt(sdt(p('S1') + p('S2')) + p('S3')) + table() + p('P2'));
    expect(steps(part, 'up', 4)).toEqual([
      'P1 {{S1 S2} [T:cell] S3} P2',
      'P1 {{S1 [T:cell] S2} S3} P2',
      'P1 [T:cell] {{S1 S2} S3} P2',
      '[T:cell] P1 {{S1 S2} S3} P2',
    ]);
  });

  test('block-level custom XML is entered like a control', () => {
    const custom = `<w:customXml w:element="clause">${p('C1')}${p('C2')}</w:customXml>`;
    const part = load(p('P1') + custom + table() + p('P2'));
    expect(steps(part, 'up', 2)).toEqual(['P1 <C1 [T:cell] C2> P2', 'P1 [T:cell] <C1 C2> P2']);
  });

  test('a header story steps the same way', () => {
    const part = load(p('H1') + sdt(p('S1') + p('S2')) + table() + p('H2'), 'hdr');
    expect(steps(part, 'up', 2)).toEqual(['H1 {S1 [T:cell] S2} H2', 'H1 [T:cell] {S1 S2} H2']);
  });

  test('a nested table steps among the blocks of its cell and stays in it', () => {
    const cell = p('c1') + sdt(p('S1') + p('S2')) + table('inner') + p('c2');
    const grid = '<w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>';
    const part = load(
      p('P1') + `<w:tbl>${grid}<w:tr><w:tc>${cell}</w:tc></w:tr></w:tbl>` + p('P2')
    );
    const cellShape = (current: OoxmlPart) => {
      const outer = current.root.children[0]!;
      const tbl = outer.kind === 'textValue' ? null : outer.children[1]!;
      const tr =
        tbl && tbl.kind !== 'textValue' ? tbl.children.find((c) => c.kind === 'tableRow') : null;
      const tc =
        tr && tr.kind !== 'textValue' ? tr.children.find((c) => c.kind === 'tableCell') : null;
      return tc && tc.kind !== 'textValue' ? shape(tc.children) : '';
    };
    const once = step(part, 'up', 'inner');
    expect(cellShape(once.part)).toBe('c1 {S1 [T:inner] S2} c2');
    const twice = step(once.part, 'up', 'inner');
    const thrice = step(twice.part, 'up', 'inner');
    expect(cellShape(thrice.part)).toBe('[T:inner] c1 {S1 S2} c2');
    // The first block of the cell is the edge: the table never leaves its cell.
    expect(step(thrice.part, 'up', 'inner').refused).toBeNull();
    expect(cellShape(step(thrice.part, 'up', 'inner').part)).toBe('[T:inner] c1 {S1 S2} c2');
  });

  test('the edge of the story is not a stop', () => {
    const part = load(p('P1') + table() + sdt(p('S1')));
    expect(steps(part, 'down', 1)).toEqual(['P1 [T:cell] {S1}']);
    const top = load(sdt(p('S1')) + table() + p('P1'));
    expect(steps(top, 'up', 2)).toEqual(['[T:cell] {S1} P1', '[T:cell] {S1} P1']);
  });
});
