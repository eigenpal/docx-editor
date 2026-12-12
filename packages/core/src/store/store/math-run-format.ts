// Run formatting that reaches the runs inside an equation.
//
// An equation (`m:oMath`, ECMA-376 Part 1, 22.1.2.77) is one model atom, so a formatting
// range that covers it names no `w:r`. Its text sits in math runs (`m:r`, 22.1.2.87), and
// each math run carries WordprocessingML run properties in a `w:rPr` after its own math
// properties (`m:rPr`, 22.1.2.91). A highlight (`w:highlight`, 17.3.2.15) over a selected
// equation goes into each of those `w:rPr`, as layout reads it (`equation-run-paint.ts`).
// A structure draws its own characters (delimiter fences, an n-ary or radical sign) in the
// format of its control properties (`m:ctrlPr`, 22.1.2.23), so each structure also takes the
// highlight there: `m:ctrlPr` is the last child of the structure's property element, which is
// the structure's first child (`CT_D`, `CT_Nary`, and the others in `shared-math.xsd`).
//
// Only the highlight is written. Other formats change an equation differently: a bold
// equation takes the math style `m:sty`, which this does not author.
//
// An equation inside a tracked change, or a math run inside one, is left alone: its
// formatting would need a tracked record inside the equation, which this does not author.

import { OFFICE_MATH_NAMESPACE_URI } from '../package/omml-equation.ts';
import { isOmmlEquationAtom } from '../package/omml-display.ts';
import { WML_NAMESPACE_URI } from '../package/ooxml-shared.ts';
import type { OoxmlNode, OoxmlParagraphNode } from '../package/ooxml-tree.ts';
import { segmentsOf } from './tree-op-segments.ts';

/** The run properties a formatting write carries into the runs of a covered equation. */
export const MATH_RUN_FORMAT_PROPERTIES: ReadonlySet<string> = new Set(['highlight']);

const REVISION_WRAPPERS = new Set(['ins', 'del', 'moveFrom', 'moveTo']);

/** The math structures whose first child is a property element `<name>Pr` with `m:ctrlPr`. */
const STRUCTURES = new Set([
  'acc',
  'bar',
  'borderBox',
  'box',
  'd',
  'eqArr',
  'f',
  'func',
  'groupChr',
  'limLow',
  'limUpp',
  'm',
  'nary',
  'phant',
  'rad',
  'sPre',
  'sSub',
  'sSubSup',
  'sSup',
]);

/** A math run (`m:r`). */
export function isMathRun(node: OoxmlNode): boolean {
  return (
    node.kind !== 'textValue' &&
    node.namespaceUri === OFFICE_MATH_NAMESPACE_URI &&
    node.localName === 'r'
  );
}

function isMathStructure(node: OoxmlNode): boolean {
  return (
    node.kind !== 'textValue' &&
    node.namespaceUri === OFFICE_MATH_NAMESPACE_URI &&
    STRUCTURES.has(node.localName)
  );
}

function isRevisionWrapper(node: OoxmlNode): boolean {
  return (
    node.kind !== 'textValue' &&
    node.namespaceUri === WML_NAMESPACE_URI &&
    REVISION_WRAPPERS.has(node.localName)
  );
}

/**
 * One equation a range covers whole, its model offsets, and the nodes that take its format:
 * its math runs and its structures, outside any tracked change.
 */
export interface CoveredEquation {
  readonly start: number;
  readonly end: number;
  readonly targets: readonly OoxmlNode[];
}

/**
 * The equations of `paragraph` that lie whole inside `[start, end)`, outside any tracked
 * change, each with the math runs outside a tracked change.
 */
export function equationsCoveredBy(
  paragraph: OoxmlParagraphNode,
  start: number,
  end: number
): readonly CoveredEquation[] {
  const tracked = new Set<string>();
  const visit = (node: OoxmlNode, inRevision: boolean): void => {
    if (node.kind === 'textValue') return;
    if (inRevision && isOmmlEquationAtom(node)) tracked.add(node.id);
    for (const child of node.children) visit(child, inRevision || isRevisionWrapper(node));
  };
  visit(paragraph, false);
  const covered: CoveredEquation[] = [];
  for (const segment of segmentsOf(paragraph)) {
    if (segment.start < start || segment.end > end) continue;
    if (!isOmmlEquationAtom(segment.node) || tracked.has(segment.node.id)) continue;
    const targets: OoxmlNode[] = [];
    const collect = (node: OoxmlNode): void => {
      if (node.kind === 'textValue' || isRevisionWrapper(node)) return;
      if (isMathRun(node)) {
        targets.push(node);
        return;
      }
      if (isMathStructure(node)) targets.push(node);
      for (const child of node.children) collect(child);
    };
    collect(segment.node);
    if (targets.length > 0) covered.push({ start: segment.start, end: segment.end, targets });
  }
  return covered;
}

const isRunProperties = (child: OoxmlNode): boolean =>
  child.kind !== 'textValue' &&
  child.namespaceUri === WML_NAMESPACE_URI &&
  child.localName === 'rPr';

const isMathChild = (child: OoxmlNode, localName: string): boolean =>
  child.kind !== 'textValue' &&
  child.namespaceUri === OFFICE_MATH_NAMESPACE_URI &&
  child.localName === localName;

function emptied(node: OoxmlNode): OoxmlNode {
  return { ...node, children: [] } as OoxmlNode;
}

function mathElement(localName: string, children: readonly OoxmlNode[], id: string): OoxmlNode {
  return {
    id,
    kind: 'generic',
    namespaceUri: OFFICE_MATH_NAMESPACE_URI,
    localName,
    prefix: 'm',
    namespaceBindings: [],
    attributes: [],
    children,
  } as unknown as OoxmlNode;
}

/**
 * Where a format write puts the `w:rPr` of a math run or a math structure: the node whose
 * children change, its current `w:rPr`, and its children with `rPr` in place (null takes the
 * `w:rPr` away). Null for any other node, and for a structure whose `m:ctrlPr` holds a tracked
 * change, which this does not author.
 */
export interface MathFormatTarget {
  readonly existing: OoxmlNode | null;
  readonly children: (rPr: OoxmlNode | null) => readonly OoxmlNode[];
}

export function mathFormatTarget(node: OoxmlNode, nextId: () => string): MathFormatTarget | null {
  if (node.kind === 'textValue') return null;
  if (isMathRun(node)) {
    // `w:rPr` goes after `m:rPr` and before the run's content.
    const rest = node.children.filter((child) => !isRunProperties(child));
    const at = rest.findIndex((child) => isMathChild(child, 'rPr')) + 1;
    const existing = node.children.find(isRunProperties) ?? null;
    return {
      existing,
      children: (rPr) => {
        // Null keeps the container, emptied: a participant's concurrent write to it then
        // merges into the one node, and an undo cannot bring back a second `w:rPr`.
        const next = rPr ?? (existing ? emptied(existing) : null);
        return next ? [...rest.slice(0, at), next, ...rest.slice(at)] : rest;
      },
    };
  }
  if (!isMathStructure(node)) return null;
  const name = `${node.localName}Pr`;
  const property = node.children.find((child) => isMathChild(child, name));
  const control =
    property && property.kind !== 'textValue'
      ? property.children.find((child) => isMathChild(child, 'ctrlPr'))
      : undefined;
  // Whitespace between elements carries nothing; a tracked change in `m:ctrlPr` is left alone.
  const blank = (child: OoxmlNode) => child.kind === 'textValue' && child.value.trim() === '';
  if (
    control &&
    control.kind !== 'textValue' &&
    !control.children.every((child) => isRunProperties(child) || blank(child))
  )
    return null;
  return {
    existing:
      control && control.kind !== 'textValue'
        ? (control.children.find(isRunProperties) ?? null)
        : null,
    children: (rPr) => {
      if (!rPr && !control) return node.children;
      // Null keeps `m:ctrlPr` and its emptied `w:rPr`, as for a math run.
      const existing =
        control && control.kind !== 'textValue'
          ? control.children.find(isRunProperties)
          : undefined;
      const next = rPr ?? (existing ? emptied(existing) : null);
      const nextControl = control
        ? ({ ...control, children: next ? [next] : [] } as OoxmlNode)
        : mathElement('ctrlPr', [rPr!], nextId());
      if (!property || property.kind === 'textValue')
        return [mathElement(name, [nextControl], nextId()), ...node.children];
      const nextProperty = {
        ...property,
        children: [...property.children.filter((child) => child !== control), nextControl],
      } as OoxmlNode;
      return node.children.map((child) => (child === property ? nextProperty : child));
    },
  };
}
