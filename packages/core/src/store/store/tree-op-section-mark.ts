// The section mark on a paragraph: removing the `w:sectPr` a paragraph's mark carries.
//
// A mid-body `w:sectPr` rides on the mark of the paragraph that ends a section (`sectPr`,
// ECMA-376 §17.6.18; `CT_SectPr`). Deleting that mark deletes the section break.

import {
  WML_NAMESPACE_URI,
  type OoxmlNode,
  type OoxmlParagraphNode,
} from '../package/ooxml-tree.ts';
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

/**
 * The join survivor `withMark` ending with the SECOND paragraph's section mark, or with none when
 * the second paragraph carries none. The first paragraph's own `w:sectPr` goes with its deleted
 * mark (`sectPr`, ECMA-376 §17.6.18).
 */
export function withSectionMarkCarried(
  withMark: OoxmlNode & { readonly children: readonly OoxmlNode[] },
  second: OoxmlParagraphNode,
  nextId: () => string
): OoxmlNode & { readonly children: readonly OoxmlNode[] } {
  const sectPr = namedChild(paragraphPropertiesNodeOf(second), 'sectPr');
  if (!sectPr) return withoutOwnSectionMark(withMark);
  // The section properties MOVE, keeping their node ids, like the runs the join moves: a peer
  // that edits them at the same time (a note properties write, a page setup) then edits the
  // node the survivor holds, and the edit is not lost to a copy.
  const carried = sectPr;
  const pPr = paragraphPropertiesNodeOf(withMark);
  if (!pPr) {
    const minted = {
      id: nextId(),
      kind: 'paragraphProperties',
      namespaceUri: WML_NAMESPACE_URI,
      localName: 'pPr',
      prefix: 'w',
      namespaceBindings: [],
      attributes: [],
      children: [carried],
    } as unknown as OoxmlNode;
    // `w:pPr` must be the paragraph's FIRST child per the schema.
    return { ...withMark, children: [minted, ...withMark.children] } as OoxmlNode & {
      readonly children: readonly OoxmlNode[];
    };
  }
  // The survivor's own mark, if it had one, goes with the paragraph mark being deleted.
  // `w:sectPr` sits near the END of CT_PPr's sequence, before only `w:pPrChange`.
  const others = pPr.children.filter(
    (child) => child.kind === 'textValue' || child.localName !== 'sectPr'
  );
  const change = others.findIndex(
    (child) => child.kind !== 'textValue' && child.localName === 'pPrChange'
  );
  const at = change === -1 ? others.length : change;
  const rebuilt = {
    ...pPr,
    children: [...others.slice(0, at), carried, ...others.slice(at)],
  } as OoxmlNode;
  return {
    ...withMark,
    children: withMark.children.map((child) => (child.id === pPr.id ? rebuilt : child)),
  } as OoxmlNode & { readonly children: readonly OoxmlNode[] };
}
