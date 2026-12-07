/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * The section properties rules (`w:sectPr`, `CT_SectPr`, ECMA-376 Part 1 §17.6.17 and §17.6.18).
 *
 * A body with no `w:sectPr` gets one when an edit writes the last section's properties
 * (§17.6.17, the last child of `w:body`, §17.2.2). Two participants who make such an edit at the
 * same time each add one. Each copy starts from the same known state, a body with no section
 * properties, so every child in a copy is a property its author wrote. The copies merge into
 * the first one in shared order, as two concurrent `w:pPr` copies do: the first copy shows the
 * properties that the later copies hold and it lacks. The merged copy shows as the body's last
 * child, because a block that one participant adds at the end can land after it.
 *
 * Inside one `w:sectPr`, `CT_SectPr` allows each child once, and one header or footer reference
 * per type (`CT_HdrFtrRef`, `ST_HdrFtr`, §17.10.5 and §17.10.2). Two participants who each add
 * a `w:pgMar` to a section that had none leave two. The first copy shows, and the children show
 * in schema order, because a merged copy's properties follow the first copy's own.
 *
 * The rules act only on content that a participant wrote. A file that holds two copies has no
 * known starting state: nothing tells which properties each copy changed, so they stay as loaded.
 */
import { WML_NAMESPACE_URI } from '@docx-editor.dev/core/store';

/** The rule kind of a `w:sectPr` element, a generic element in the canonical tree. */
export const SECTION_PROPERTIES = 'sectionProperties';

/** The body's kind in the canonical tree (`w:body`, §17.2.2). */
export const BODY = 'body';

/** The group of the body's own `w:sectPr` copies. */
export const BODY_SECTION_GROUP = 'wml:sectPr';

const REFERENCES = new Set(['headerReference', 'footerReference']);

/**
 * `CT_SectPr` children in schema order (`wml.xsd`): `EG_HdrFtrReferences`, whose two elements
 * can mix, then `EG_SectPrContents`, then `w:sectPrChange`.
 */
const SECTION_RANK: ReadonlyMap<string, number> = new Map(
  [
    ['headerReference', 'footerReference'],
    ['footnotePr'],
    ['endnotePr'],
    ['type'],
    ['pgSz'],
    ['pgMar'],
    ['paperSrc'],
    ['pgBorders'],
    ['lnNumType'],
    ['pgNumType'],
    ['cols'],
    ['formProt'],
    ['vAlign'],
    ['noEndnote'],
    ['titlePg'],
    ['textDirection'],
    ['bidi'],
    ['rtlGutter'],
    ['docGrid'],
    ['printerSettings'],
    ['sectPrChange'],
  ].flatMap((names, rank) => names.map((name) => [name, rank] as const))
);

interface Shell {
  readonly kind: string;
  readonly namespaceUri: string;
  readonly localName: string;
  readonly key?: string;
}

const isWml = (shell: Shell): boolean =>
  shell.kind === 'generic' && shell.namespaceUri === WML_NAMESPACE_URI;

/** Whether an element is a `w:sectPr`. */
export function isSectionProperties(
  kind: string,
  namespaceUri: string | undefined,
  localName: string | undefined
): boolean {
  return kind === 'generic' && namespaceUri === WML_NAMESPACE_URI && localName === 'sectPr';
}

/** Whether a child is a header or footer reference, which a section holds once per type. */
export function isSectionReference(shell: Shell): boolean {
  return isWml(shell) && REFERENCES.has(shell.localName);
}

/**
 * The value a reference's `w:type` attribute keys it by. `w:type` is required, so an absent or
 * unknown value keys apart from the three types, and two such references stay as written.
 */
export function referenceTypeKey(type: string | undefined): string {
  return type === 'default' || type === 'first' || type === 'even' ? type : `other:${type ?? ''}`;
}

/** The group a child of a section rule parent joins, or null for none. */
export function sectionGroupKey(parentKind: string, child: Shell): string | null {
  if (parentKind === BODY) {
    return isSectionProperties(child.kind, child.namespaceUri, child.localName)
      ? BODY_SECTION_GROUP
      : null;
  }
  if (parentKind !== SECTION_PROPERTIES || !isWml(child)) return null;
  if (REFERENCES.has(child.localName)) {
    return child.key?.startsWith('other:') === false ? `wml:${child.localName}:${child.key}` : null;
  }
  return SECTION_RANK.has(child.localName) ? `wml:${child.localName}` : null;
}

/**
 * `order` (indexes of shown children) in `CT_SectPr` order, or null when it already is. A child
 * this rule does not know keeps its place after the child before it.
 */
export function sectionSchemaOrder(
  order: readonly number[],
  shells: readonly (Shell | null | undefined)[]
): number[] | null {
  let previous = -1;
  let sorted = true;
  const ranks = order.map((index) => {
    const shell = shells[index];
    const own = shell && isWml(shell) ? SECTION_RANK.get(shell.localName) : undefined;
    const rank = own ?? Math.max(previous, 0);
    if (rank < previous) sorted = false;
    previous = rank;
    return rank;
  });
  if (sorted) return null;
  return order
    .map((index, at) => ({ index, at, rank: ranks[at]! }))
    .sort((left, right) => left.rank - right.rank || left.at - right.at)
    .map((entry) => entry.index);
}

/**
 * The `w:pgMar` sides (`CT_PageMar`, §17.6.11) that a section without a `w:pgMar` reads, as
 * `metricsOfSection` in the core store applies them. `CT_PageMar` requires every side, so an
 * edit of one margin writes all seven, with these values for the sides it does not change.
 */
const IMPLICIT_MARGINS: ReadonlyMap<string, string> = new Map([
  ['top', '1440'],
  ['right', '1440'],
  ['bottom', '1440'],
  ['left', '1440'],
  ['header', '720'],
  ['footer', '720'],
  ['gutter', '0'],
]);

/**
 * Whether the copies of a child merge their attributes. Concurrent copies of `w:pgMar` start
 * from the same known state, a section without one, so a side that a copy holds at its implicit
 * value is a side its author did not change.
 */
export function mergesAttributes(shell: Shell): boolean {
  return isWml(shell) && shell.localName === 'pgMar';
}

interface Attribute {
  readonly namespaceUri: string;
  readonly localName: string;
  readonly value: string;
}

/**
 * The attributes a shown `w:pgMar` holds: its own, except that a side it holds at the implicit
 * value takes the first hidden copy's other value for that side. Null when nothing changes.
 */
export function mergedMarginAttributes<Item extends Attribute>(
  own: readonly Item[],
  copies: readonly (readonly Item[])[]
): Item[] | null {
  let changed = false;
  const merged = own.map((attribute) => {
    const implicit =
      attribute.namespaceUri === WML_NAMESPACE_URI
        ? IMPLICIT_MARGINS.get(attribute.localName)
        : undefined;
    if (implicit === undefined || attribute.value !== implicit) return attribute;
    for (const copy of copies) {
      const other = copy.find(
        (entry) =>
          entry.namespaceUri === WML_NAMESPACE_URI && entry.localName === attribute.localName
      );
      if (other && other.value !== implicit) {
        changed = true;
        return { ...attribute, value: other.value };
      }
    }
    return attribute;
  });
  return changed ? merged : null;
}
