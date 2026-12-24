// Building one `w:sectPr`: its elements, and their order in `CT_SectPr` (ECMA-376 Part 1 §17.6.17).

import { WML_NAMESPACE_URI, type OoxmlNode } from '../package/ooxml-tree.ts';

export function wmlAttribute(localName: string, value: string) {
  return {
    kind: 'genericExtension' as const,
    namespaceUri: WML_NAMESPACE_URI,
    localName,
    prefix: 'w',
    value,
  };
}

export function sectionElement(
  id: string,
  localName: string,
  attributes: readonly unknown[],
  children: readonly OoxmlNode[]
): OoxmlNode {
  return {
    id,
    kind: 'generic',
    namespaceUri: WML_NAMESPACE_URI,
    localName,
    prefix: 'w',
    namespaceBindings: [],
    attributes,
    children,
  } as unknown as OoxmlNode;
}

/**
 * `CT_SectPr`'s child sequence — a minted element must precede every LATER-sequence
 * sibling already present (`docGrid`, `sectPrChange`, …), or the file is
 * invalid. `w:headerReference` / `w:footerReference` are deliberately absent: they head
 * the sequence, so leaving them out keeps them ahead of everything minted here.
 */
const SECT_PR_SEQUENCE = [
  'footnotePr',
  'endnotePr',
  'type',
  'pgSz',
  'pgMar',
  'paperSrc',
  'pgBorders',
  'lnNumType',
  'pgNumType',
  'cols',
  'formProt',
  'vAlign',
  'noEndnote',
  'titlePg',
  'textDirection',
  'bidi',
  'rtlGutter',
  'docGrid',
  'printerSettings',
  'sectPrChange',
] as const;

export function sectionInsertIndex(children: readonly OoxmlNode[], localName: string): number {
  const laterSiblings = new Set(
    SECT_PR_SEQUENCE.slice(
      SECT_PR_SEQUENCE.indexOf(localName as (typeof SECT_PR_SEQUENCE)[number]) + 1
    )
  );
  const before = children.findIndex(
    (child) =>
      child.kind !== 'textValue' &&
      'localName' in child &&
      laterSiblings.has(child.localName as (typeof SECT_PR_SEQUENCE)[number])
  );
  return before === -1 ? children.length : before;
}

/**
 * One section's children with `w:type` set to the requested break.
 *
 * `nextPage` REMOVES the element rather than writing it: an absent `w:type` already means
 * nextPage (§17.6.22), and that is the usual markup for the plain break. Removing it
 * is also what makes a next-page break inside a continuous section really start a page —
 * the cloned type would otherwise keep the two halves on one sheet.
 *
 * A section with a pending `w:sectPrChange` (§17.13.5.32) keeps the type explicit. Its record
 * names the earlier type, and a reader can take a missing live type as unchanged, which loses
 * the suggested start.
 */
export function withSectionBreakType(
  children: readonly OoxmlNode[],
  breakType: 'nextPage' | 'continuous',
  nextId: () => string
): OoxmlNode[] {
  const without = children.filter(
    (child) => child.kind === 'textValue' || !('localName' in child) || child.localName !== 'type'
  );
  const recorded = without.some(
    (child) =>
      child.kind !== 'textValue' && 'localName' in child && child.localName === 'sectPrChange'
  );
  if (breakType === 'nextPage' && !recorded) return without;
  return insertSectionType(without, breakType, nextId);
}

/** `children`, which hold no `w:type`, with one in its `CT_SectPr` position. */
function insertSectionType(
  children: readonly OoxmlNode[],
  breakType: string,
  nextId: () => string
): OoxmlNode[] {
  const index = sectionInsertIndex(children, 'type');
  const type = sectionElement(nextId(), 'type', [wmlAttribute('val', breakType)], []);
  return [...children.slice(0, index), type, ...children.slice(index)];
}

/** `children` with an explicit `w:type`: a missing one means `nextPage` (§17.6.22). */
export function withExplicitSectionType(
  children: readonly OoxmlNode[],
  nextId: () => string
): OoxmlNode[] {
  return children.some(
    (child) => child.kind !== 'textValue' && 'localName' in child && child.localName === 'type'
  )
    ? [...children]
    : insertSectionType(children, 'nextPage', nextId);
}
