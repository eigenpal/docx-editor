import {
  NESTED_PARAGRAPH,
  paragraphContentFlags,
} from '../store/package/paragraph-content-flags.ts';
import type { OoxmlElement } from '../store/package/ooxml-tree.ts';
import { createFontFamilyTreeCache } from '../layout/font-family-tree-cache.ts';

const ids = new WeakMap<OoxmlElement, string>();
let nextId = 0;
// w:pPr (CT_PPr, ECMA-376 Part 1, 17.3.1.26) identifies the marker's inputs.
function propertyId(node: OoxmlElement): string {
  let id = ids.get(node);
  if (!id) {
    id = String(++nextId);
    ids.set(node, id);
  }
  return id;
}

const scan = createFontFamilyTreeCache((node) => {
  if (node.kind === 'paragraphProperties') return { families: [propertyId(node)], children: [] };
  if (node.kind !== 'paragraph') return;
  const props = node.children.find((child) => child.kind === 'paragraphProperties');
  if (!(paragraphContentFlags(node) & NESTED_PARAGRAPH))
    return { families: [props ? propertyId(props) : 'default-paragraph'], children: [] };
  if (!props) return { families: ['default-paragraph'] };
});

/** Marker faces depend on paragraph properties and global definitions, not text or counters. */
export function numberingFontInputs(roots: readonly OoxmlElement[]): readonly string[] {
  return scan(roots, { key: '' });
}
