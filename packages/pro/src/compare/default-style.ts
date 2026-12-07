/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * The revised default paragraph style in the original's default style, as a tracked change.
 *
 * A paragraph without a style takes the default paragraph style, the paragraph style with
 * `w:default` on (`w:style`, `CT_Style`, §17.7.4.17). When the two documents give that style
 * different ids, the output keeps the original's id, so original paragraphs keep their
 * reference. The revised look then goes into the original's style: its paragraph properties
 * (`w:pPr`, `CT_PPrGeneral`, §17.7.8.2) and run properties (`w:rPr`, `CT_RPr`, §17.7.9.1)
 * take the revised sets, with a record of the original's sets, `w:pPrChange` (`CT_PPrChange`,
 * §17.13.5.29) and `w:rPrChange` (`CT_RPrChange`, §17.13.5.31). Accept gives the revised look,
 * and reject gives the original look, also to every style based on it.
 *
 * A record holds only properties. When the styles also differ in their parent style
 * (`w:basedOn`, §17.7.4.3), next style (`w:next`, §17.7.4.10), linked style (`w:link`,
 * §17.7.4.6), or table properties, the original's style stays as it is.
 */
import {
  declarationsOf,
  keyOf,
  propertySet,
  recordedSet,
  withoutDeclarationsIn,
  type Half,
} from './document-defaults.ts';
import {
  attributeOf,
  childNamed,
  elementChildren,
  elementXml,
  type ElementNode,
} from './xml-fragments.ts';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
/** Style children a property record cannot hold: references to styles and table properties. */
const UNRECORDED = ['basedOn', 'next', 'link', 'tblPr', 'trPr', 'tcPr', 'tblStylePr'] as const;
/** Children that follow the property sets in a style (`CT_Style`). */
const AFTER_SETS = new Set(['tblPr', 'trPr', 'tcPr', 'tblStylePr']);
const HALVES: readonly Half[] = ['pPr', 'rPr'];

const ownChildren = (style: ElementNode, name: string) =>
  elementChildren(style).filter((child) => child.namespaceUri === W_NS && child.localName === name);

/**
 * Whether `revised` names the same styles and has the same table properties as `original`.
 * A reference to the revised style's own id counts as a reference to the original's id.
 */
function sameUnrecorded(original: ElementNode, revised: ElementNode): boolean {
  const key = (style: ElementNode, name: string) => {
    const self = attributeOf(style, 'styleId');
    return ownChildren(style, name)
      .map((child) => (attributeOf(child, 'val') === self ? 'self' : keyOf(child)))
      .join('');
  };
  return UNRECORDED.every((name) => key(original, name) === key(revised, name));
}

/**
 * The original's default style element with the revised property sets and records of its own,
 * or null when the look is the same or a record cannot hold the difference. `scope` is the
 * namespace declarations of the styles root; `mapLists` maps revised list ids.
 */
export function recordedDefaultStyle(
  original: ElementNode,
  revised: ElementNode,
  record: () => string,
  scope: ReadonlyMap<string, string>,
  mapLists: (xml: string) => string
): string | null {
  if (!sameUnrecorded(original, revised)) return null;
  const sets = HALVES.map((half) => {
    const before = propertySet(childNamed(original, half), half);
    const after = propertySet(childNamed(revised, half), half);
    return { half, before, after, same: before.key === after.key };
  });
  if (sets.every((set) => set.same)) return null;
  const xml = elementXml(original);
  const shell = /^<[^>]*?\/?>/.exec(xml)![0];
  const name = /^<([^\s/>]+)/.exec(shell)![1];
  const inner = new Map(scope);
  for (const [prefix, uri] of declarationsOf(shell)) inner.set(prefix, uri);
  const own = (node: ElementNode) => withoutDeclarationsIn(elementXml(node), inner);
  let written = '';
  for (const set of sets) {
    const kept = childNamed(original, set.half);
    if (!set.same) written += recordedSet(set.before, set.after, set.half, record, inner, mapLists);
    else if (kept) written += own(kept);
  }
  let before = '';
  let after = '';
  for (const child of elementChildren(original)) {
    if (child.namespaceUri === W_NS && (child.localName === 'pPr' || child.localName === 'rPr'))
      continue;
    const childXml = own(child);
    if (child.namespaceUri === W_NS && AFTER_SETS.has(child.localName)) after += childXml;
    else before += childXml;
  }
  return `${shell.replace(/\/>$/, '>')}${before}${written}${after}</${name}>`;
}
