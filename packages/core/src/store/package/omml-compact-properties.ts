// An equation write keeps the property markup of the equation that it replaces, where the
// markup means the same values.
//
// Compact text spells a matrix (`m:m`, ECMA-376 Part 1, 22.1.2.60) only with default
// properties, and a delimiter (`m:d`, 22.1.2.24) only as a fence pair, so the generated OMML has
// no `m:mPr` (22.1.2.68) or `m:dPr` (22.1.2.31) values of its own. The source can still spell
// the same defaults, for example a centered column group (`m:mcs`, 22.1.2.67) or explicit `(`
// and `)` characters (`m:begChr`, 22.1.2.10; `m:endChr`, 22.1.2.33). The n-th matrix and the
// n-th delimiter of the write take the property children of the n-th source matrix and
// delimiter when both mean the same values. An expression write does this too, after its
// read-back check, with exact column groups. The markup then stays as it was, and the id
// alignment keeps an unchanged structure whole, so a concurrent cell edit keeps its place.

import { equationMatrixProperties } from './omml-matrix.ts';
import { equationMathChild as namedChild } from './omml-run-format.ts';
import {
  delimiterCharacter,
  isSupportedExpressionNode,
  mathOnOff,
  mathVal,
} from './omml-structure-support.ts';
type NextNodeId = () => string;
import type { OoxmlGenericElementNode, OoxmlNode } from './ooxml-tree.ts';

const MATH = 'http://schemas.openxmlformats.org/officeDocument/2006/math';

const isMath = (node: OoxmlNode, localName: string): node is OoxmlGenericElementNode =>
  node.kind === 'generic' && node.namespaceUri === MATH && node.localName === localName;

/** The `localName` math elements under `root`, in document order. */
function structures(root: OoxmlNode, localName: string): OoxmlGenericElementNode[] {
  const found: OoxmlGenericElementNode[] = [];
  const visit = (node: OoxmlNode) => {
    if (node.kind === 'textValue') return;
    if (isMath(node, localName)) found.push(node);
    for (const child of node.children) visit(child);
  };
  visit(root);
  return found;
}

/** The number of cells (`m:e`) in the first row (`m:mr`, 22.1.2.69) of a matrix. */
function columnCount(node: OoxmlGenericElementNode): number {
  const row = node.children.find((child) => isMath(child, 'mr'));
  return row && row.kind === 'generic'
    ? row.children.filter((cell) => isMath(cell, 'e')).length
    : 0;
}

/**
 * What the properties of a matrix mean. For a compact write, a column group that only centers
 * means none; an expression write names its column groups exactly. The meaning includes the
 * column count, because a column group counts columns (`m:count`, 22.1.2.21): after a column
 * insert or delete, the source groups no longer describe the matrix, so they are not carried.
 */
function matrixMeaning(node: OoxmlGenericElementNode, compact: boolean): string {
  const properties = equationMatrixProperties(node);
  const centered = properties.columns.every((group) => group.justification === 'center');
  return JSON.stringify({
    ...properties,
    columns: compact && centered ? [] : properties.columns,
    columnCount: columnCount(node),
  });
}

/** What the properties of a delimiter mean: its characters, growth, and shape. */
function delimiterMeaning(node: OoxmlGenericElementNode, _compact: boolean): string {
  const property = namedChild(node, 'dPr');
  const grow = property ? namedChild(property, 'grow') : null;
  const shape = property ? namedChild(property, 'shp') : null;
  return JSON.stringify([
    delimiterCharacter(node, 'begChr'),
    delimiterCharacter(node, 'sepChr'),
    delimiterCharacter(node, 'endChr'),
    grow === null || mathOnOff(grow),
    shape !== null && mathVal(shape) === 'match',
  ]);
}

const KINDS = [
  { structure: 'm', property: 'mPr', meaning: matrixMeaning },
  { structure: 'd', property: 'dPr', meaning: delimiterMeaning },
] as const;

/**
 * The schema order of the property children that a write carries: `CT_MPr` (22.1.2.68),
 * `CT_DPr` (22.1.2.31), and `CT_MCPr` (22.1.2.66). A source in another order is written in
 * this order, so a write never keeps invalid markup.
 */
const SCHEMA_ORDER: ReadonlyMap<string, readonly string[]> = new Map([
  ['mPr', ['baseJc', 'plcHide', 'rSpRule', 'cGpRule', 'rSp', 'cSp', 'cGp', 'mcs', 'ctrlPr']],
  ['dPr', ['begChr', 'sepChr', 'endChr', 'grow', 'shp', 'ctrlPr']],
  ['mcPr', ['count', 'mcJc']],
]);

/** `children` of a `parent` property element, in schema order. The sort is stable. */
function inSchemaOrder<T extends OoxmlNode>(parent: string, children: readonly T[]): T[] {
  const order = SCHEMA_ORDER.get(parent);
  if (!order) return [...children];
  const rank = (node: T) => (node.kind === 'textValue' ? -1 : order.indexOf(node.localName));
  return [...children].sort((a, b) => rank(a) - rank(b));
}

/** A copy of a math-only property subtree with fresh ids and the `m` prefix. */
function copy(node: OoxmlNode, nextId: NextNodeId): OoxmlNode {
  if (node.kind === 'textValue') return Object.freeze({ ...node, id: nextId() });
  return Object.freeze({
    ...node,
    id: nextId(),
    prefix: 'm',
    namespaceBindings: Object.freeze([]),
    attributes: Object.freeze(
      node.attributes.map((attribute) =>
        attribute.namespaceUri === MATH ? Object.freeze({ ...attribute, prefix: 'm' }) : attribute
      )
    ),
    children: Object.freeze(
      inSchemaOrder(node.localName, node.children).map((child) => copy(child, nextId))
    ),
  }) as OoxmlNode;
}

/** A property subtree in the math namespace only: no `w:` or foreign markup to carry. */
function mathOnly(node: OoxmlNode): boolean {
  if (node.kind === 'textValue') return true;
  return (
    node.namespaceUri === MATH &&
    node.attributes.every((attribute) => attribute.namespaceUri === MATH) &&
    node.children.every(mathOnly)
  );
}

/**
 * `generated` (a compact write) with the property markup of the matching structures of
 * `source` (the replaced `m:oMath`), where both mean the same values. The generated
 * `m:ctrlPr` stays, after the copied children.
 */
export function keepSourceStructureProperties(
  generated: OoxmlGenericElementNode,
  source: OoxmlNode,
  nextId: NextNodeId,
  compact: boolean
): OoxmlGenericElementNode {
  const carried = new Map<string, { property: string; children: OoxmlNode[] }>();
  for (const kind of KINDS) {
    const before = structures(source, kind.structure);
    const after = structures(generated, kind.structure);
    for (let index = 0; index < Math.min(before.length, after.length); index += 1) {
      const old = before[index]!;
      const now = after[index]!;
      const property = namedChild(old, kind.property);
      if (!property || !isSupportedExpressionNode(old)) continue;
      if (kind.meaning(old, compact) !== kind.meaning(now, compact)) continue;
      const children = property.children.filter((child) => !isMath(child, 'ctrlPr'));
      if (children.length === 0 || !children.every(mathOnly)) continue;
      carried.set(now.id, { property: kind.property, children });
    }
  }
  if (carried.size === 0) return generated;
  const rebuild = (node: OoxmlNode): OoxmlNode => {
    if (node.kind === 'textValue') return node;
    const children = node.children.map(rebuild);
    const carry = carried.get(node.id);
    if (!carry) {
      return children.every((child, index) => child === node.children[index])
        ? node
        : (Object.freeze({ ...node, children: Object.freeze(children) }) as OoxmlNode);
    }
    const own = children.find((child) => isMath(child, carry.property)) as
      OoxmlGenericElementNode | undefined;
    const control = own?.children.filter((child) => isMath(child, 'ctrlPr')) ?? [];
    const property = Object.freeze({
      kind: 'generic',
      id: own?.id ?? nextId(),
      namespaceUri: MATH,
      localName: carry.property,
      prefix: 'm',
      attributes: Object.freeze([]),
      namespaceBindings: Object.freeze([]),
      children: Object.freeze([
        ...inSchemaOrder(carry.property, carry.children).map((child) => copy(child, nextId)),
        ...control,
      ]),
    }) as OoxmlNode;
    return Object.freeze({
      ...node,
      children: Object.freeze([
        property,
        ...children.filter((child) => !isMath(child, carry.property)),
      ]),
    }) as OoxmlNode;
  };
  return rebuild(generated) as OoxmlGenericElementNode;
}
