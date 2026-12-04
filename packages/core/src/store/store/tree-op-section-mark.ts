// The section mark on a paragraph: removing the `w:sectPr` a paragraph's mark carries.
//
// A mid-body `w:sectPr` rides on the mark of the paragraph that ends a section (`sectPr`,
// ECMA-376 §17.6.18; `CT_SectPr`). Deleting that mark deletes the section break.

import type { OoxmlNode } from '../package/ooxml-tree.ts';
import { namedChild, paragraphPropertiesNodeOf } from './tree-op-nodes.ts';

/**
 * A `w:pPr` without its `w:sectPr`, keeping identity when there is none. `undefined`
 * when the section mark was its only content — an empty `w:pPr` serializes markup a
 * paragraph that never had one does not.
 */
export function withoutSectionMark(pPr: OoxmlNode): OoxmlNode | undefined {
  if (pPr.kind === 'textValue') return undefined;
  const children = pPr.children.filter(
    (child) => !('localName' in child) || child.localName !== 'sectPr'
  );
  if (children.length === pPr.children.length) return pPr;
  if (children.length === 0) return undefined;
  return { ...pPr, children } as OoxmlNode;
}

/**
 * The survivor without a `w:sectPr` of its own, for a join whose second paragraph carries none.
 *
 * A join deletes the FIRST paragraph's mark, and a mid-body `w:sectPr` rides on that mark: it
 * is where the section ends (`sectPr`, ECMA-376 §17.6.18; `CT_SectPr`). Deleting the mark
 * deletes the section break, so the joined content takes the properties of the section that
 * followed it — its page size, orientation, columns, page numbering, and header and footer
 * references.
 */
export function withoutOwnSectionMark(
  survivor: OoxmlNode & { readonly children: readonly OoxmlNode[] }
): OoxmlNode & { readonly children: readonly OoxmlNode[] } {
  const pPr = paragraphPropertiesNodeOf(survivor);
  if (!pPr || !namedChild(pPr, 'sectPr')) return survivor;
  const stripped = withoutSectionMark(pPr);
  return {
    ...survivor,
    children: stripped
      ? survivor.children.map((child) => (child.id === pPr.id ? stripped : child))
      : survivor.children.filter((child) => child.id !== pPr.id),
  } as OoxmlNode & { readonly children: readonly OoxmlNode[] };
}
