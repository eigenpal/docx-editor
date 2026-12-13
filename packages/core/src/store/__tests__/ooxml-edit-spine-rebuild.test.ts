// An edit rebuilds only the spine from the root to the node it changes.
//
// A whole-document format command emits one `setRunProperties` op (`w:rPr`, CT_RPr, ECMA-376
// Part 1 §17.3.2.28) per run. Each op used to copy every child of every ancestor by id and
// diff each rebuilt child list, so the body's width multiplied the op count. These tests pin
// what the cheaper spine rebuild must keep: the same tree, siblings shared by identity, an
// index equal to a fresh walk, and the old path for a tree with duplicate ids.

import { elementTreeKey } from '../package/subtree-memo-policy.ts';
import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlNode, type OoxmlPart } from '../package/ooxml-tree.ts';
import { collectNodeIds, findNode, parentNodeOf, removeNode } from '../package/ooxml-edit.ts';
import { applyTreeOp, type TreeDocOp } from '../store/tree-ops.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

function load(body: string): OoxmlPart {
  const xml = `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`;
  const result = readOoxmlPart(xml, { name: '/word/document.xml', contentType: 'app/xml' });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

const paragraphs = (count: number) =>
  Array.from({ length: count }, (_, i) => `<w:p><w:r><w:t>Paragraph ${i}</w:t></w:r></w:p>`).join(
    ''
  );

function bodyOf(part: OoxmlPart): OoxmlNode {
  const body = (part.root as { children: readonly OoxmlNode[] }).children[0]!;
  return body;
}

function expectIndexMatchesTree(part: OoxmlPart): void {
  const nodes = new Map<string, OoxmlNode>();
  const parents = new Map<string, OoxmlNode>();
  const visit = (node: OoxmlNode, parent: OoxmlNode | null): void => {
    nodes.set(node.id, node);
    if (parent) parents.set(node.id, parent);
    if (node.kind !== 'textValue') for (const child of node.children) visit(child, node);
  };
  visit(part.root, null);
  expect([...collectNodeIds(part)].sort()).toEqual([...nodes.keys()].sort());
  for (const [id, node] of nodes) {
    expect(findNode(part, id)).toBe(node);
    const parent = parents.get(id);
    expect(parentNodeOf(part, id)).toBe(parent && parent.kind !== 'textValue' ? parent : null);
  }
}

describe('spine rebuild', () => {
  test('only a text leaf edit preserves element keys on the rebuilt path', () => {
    const part = load(paragraphs(2));
    const body = bodyOf(part);
    if (body.kind !== 'body') throw new Error('body');
    const paragraphId = body.children[0]!.id;
    const rootKey = elementTreeKey(part.root);
    const bodyKey = elementTreeKey(body);
    const edit = applyTreeOp(part, { op: 'insertText', paragraphId, offset: 4, text: '🪁' });
    if (!edit.ok) throw new Error(edit.reason);
    const next = bodyOf(edit.part);
    if (next.kind !== 'body') throw new Error('body');
    expect(next).not.toBe(body);
    expect(elementTreeKey(edit.part.root)).toBe(rootKey);
    expect(elementTreeKey(next)).toBe(bodyKey);
    const styled = applyTreeOp(edit.part, {
      op: 'setRunProperties',
      paragraphId,
      start: 0,
      end: 2,
      properties: [{ localName: 'i' }],
    });
    if (!styled.ok) throw new Error(styled.reason);
    const updated = bodyOf(styled.part);
    if (updated.kind !== 'body') throw new Error('body');
    expect(elementTreeKey(styled.part.root)).not.toBe(rootKey);
    expect(elementTreeKey(updated)).not.toBe(bodyKey);
    expect(elementTreeKey(part.root)).toBe(rootKey);
  });

  test('bold on every run keeps the index exact and shares untouched siblings', () => {
    let part = load(paragraphs(300));
    expectIndexMatchesTree(part);
    const ids = (bodyOf(part) as { children: readonly OoxmlNode[] }).children.map((p) => p.id);
    for (const [at, paragraphId] of ids.entries()) {
      const before = (bodyOf(part) as { children: readonly OoxmlNode[] }).children;
      const op: TreeDocOp = {
        op: 'setRunProperties',
        paragraphId,
        start: 0,
        end: 9,
        properties: [{ localName: 'b' }],
      };
      const result = applyTreeOp(part, op, { deferValidation: true });
      if (!result.ok) throw new Error(`op ${at} refused`);
      part = result.part;
      const after = (bodyOf(part) as { children: readonly OoxmlNode[] }).children;
      // Only the edited paragraph is a new object; every sibling is shared.
      expect(after.length).toBe(before.length);
      expect(after.filter((child, index) => child !== before[index]).map((c) => c.id)).toEqual([
        paragraphId,
      ]);
    }
    expectIndexMatchesTree(part);
    for (const paragraph of (bodyOf(part) as { children: readonly OoxmlNode[] }).children) {
      expect(JSON.stringify(paragraph)).toContain('"localName":"b"');
    }
  });

  test('a removal patches the index along the spine', () => {
    let part = load(paragraphs(20));
    expectIndexMatchesTree(part);
    const third = (bodyOf(part) as { children: readonly OoxmlNode[] }).children[2]!;
    const result = removeNode(part, third.id, { deferValidation: true });
    if (!result.ok) throw new Error('remove refused');
    part = result.part;
    expect(findNode(part, third.id)).toBeNull();
    expect((bodyOf(part) as { children: readonly OoxmlNode[] }).children.length).toBe(19);
    expectIndexMatchesTree(part);
  });
});

describe('duplicate ids', () => {
  test('a tree with duplicate ids uses the id walk and replaces every copy', () => {
    const parsed = load(paragraphs(3));
    const body = bodyOf(parsed) as OoxmlNode & { children: readonly OoxmlNode[] };
    const [first, second] = body.children;
    // A copy of the first paragraph (same id, different object) after the second one.
    const copy = Object.freeze({ ...first! }) as OoxmlNode;
    const dupBody = Object.freeze({ ...body, children: [first!, second!, copy] });
    const root = parsed.root as OoxmlNode & { children: readonly OoxmlNode[] };
    const part: OoxmlPart = Object.freeze({
      ...parsed,
      root: Object.freeze({ ...root, children: [dupBody] }) as OoxmlPart['root'],
    });
    const op: TreeDocOp = {
      op: 'setRunProperties',
      paragraphId: first!.id,
      start: 0,
      end: 9,
      properties: [{ localName: 'b' }],
    };
    const result = applyTreeOp(part, op, { deferValidation: true });
    if (!result.ok) throw new Error('op refused');
    const after = (bodyOf(result.part) as { children: readonly OoxmlNode[] }).children;
    expect(after.length).toBe(3);
    // The id walk puts the one rebuilt paragraph at both positions that hold its id.
    expect(after[0]).toBe(after[2]);
    expect(after[1]).toBe(second);
    expect(JSON.stringify(after[0])).toContain('"localName":"b"');
  });
});
