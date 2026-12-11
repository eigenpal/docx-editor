// An edit that gives a removed node's id to a different element in a different place gets a
// fresh id for that element (#2343). A rename in place and a move keep their ids.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlNode, type OoxmlPart } from '../package/ooxml-tree.ts';
import {
  createNodeIdAllocator,
  findNode,
  replaceChildren,
  replaceNode,
} from '../package/ooxml-edit.ts';
import { complexFieldNodes } from '../store/field-simple-to-complex.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

function load(body: string): OoxmlPart {
  const result = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'app/xml',
  });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

type Element = Extract<OoxmlNode, { children: readonly OoxmlNode[] }>;

function first(part: OoxmlPart, localName: string): Element {
  let found: Element | null = null;
  const visit = (node: OoxmlNode): void => {
    if (found || node.kind === 'textValue') return;
    if (node.localName === localName) found = node as Element;
    else node.children.forEach(visit);
  };
  visit(part.root);
  if (!found) throw new Error(`no ${localName}`);
  return found;
}

function parentOf(part: OoxmlPart, id: string): Element {
  const visit = (node: OoxmlNode): Element | null => {
    if (node.kind === 'textValue') return null;
    if (node.children.some((child) => child.id === id)) return node as Element;
    for (const child of node.children) {
      const found = visit(child);
      if (found) return found;
    }
    return null;
  };
  const found = visit(part.root);
  if (!found) throw new Error('no parent');
  return found;
}

const SIMPLE =
  '<w:p><w:r><w:t xml:space="preserve">Page </w:t></w:r>' +
  '<w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p><w:sectPr/>';

describe('reassigned node ids', () => {
  test('a simple field id given to the begin fldChar of a new run gets a fresh id', () => {
    const part = load(SIMPLE);
    const simple = first(part, 'fldSimple');
    const resultRun = simple.children[0]!;
    const nodes = complexFieldNodes(simple, createNodeIdAllocator(part));
    const begin = nodes[0] as Element;
    nodes[0] = {
      ...begin,
      children: begin.children.map((child) =>
        child.kind !== 'textValue' && child.localName === 'fldChar'
          ? { ...child, id: simple.id }
          : child
      ),
    } as OoxmlNode;
    const paragraph = parentOf(part, simple.id);
    const edited = replaceChildren(
      part,
      paragraph.id,
      paragraph.children.flatMap((child) => (child.id === simple.id ? nodes : [child]))
    );
    if (!edited.ok) throw new Error('edit refused');
    const fldChar = first(edited.part, 'fldChar');
    expect(fldChar.id).not.toBe(simple.id);
    expect(findNode(edited.part, simple.id)).toBeNull();
    // The result run moved to the paragraph as the same element, so it keeps its id.
    expect(findNode(edited.part, resultRun.id)?.kind).toBe('run');
  });

  test('a rename in place keeps its id', () => {
    const part = load(SIMPLE);
    const simple = first(part, 'fldSimple');
    const edited = replaceNode(part, simple.id, {
      ...simple,
      kind: 'generic',
      localName: 'smartTag',
      attributes: [],
    } as OoxmlNode);
    if (!edited.ok) throw new Error('edit refused');
    expect(first(edited.part, 'smartTag').id).toBe(simple.id);
  });

  test('a known id given to a different element in another place does not keep it', () => {
    const part = load(SIMPLE);
    const lead = first(part, 'r');
    const paragraph = parentOf(part, lead.id);
    const body = parentOf(part, paragraph.id);
    const fresh = { ...paragraph, id: lead.id, children: [] } as unknown as OoxmlNode;
    const edited = replaceChildren(part, body.id, [
      ...body.children.slice(0, 1),
      fresh,
      ...body.children.slice(1),
    ]);
    if (!edited.ok) throw new Error('edit refused');
    // The run keeps its id; the new empty paragraph after it takes a fresh one.
    expect(findNode(edited.part, lead.id)?.kind).toBe('run');
    const inserted = (findNode(edited.part, body.id) as Element).children[1]!;
    expect(inserted.kind).toBe('paragraph');
    expect(inserted.id).not.toBe(lead.id);
  });
});
