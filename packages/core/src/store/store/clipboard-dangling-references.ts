// What stays of pasted or copied content when a part it names cannot come along.
//
// The rule is to keep what the reader sees, and to lose the smallest thing:
//
// - an extra goes alone: a hyperlink on a picture, a picture's link to its source file, a
//   vector or effect version of a picture, a picture fill
// - an embedded object (`CT_Object`, ECMA-376 Part 1 §17.3.3.19) without its data becomes its
//   preview picture
// - a picture in a group goes, and the group stays
// - compatibility markup (`mc:AlternateContent`, Part 3 §7.5) falls back to its `mc:Fallback`
// - a drawing goes only when what it draws is gone
// - a `w:hyperlink` (CT_Hyperlink, Part 1 §17.16.22) becomes its text, without the link style
//
// Nothing keeps an id of a relationship that is not there: in the target the same id can name
// another part.

import { MC_NAMESPACE_URI, RELATIONSHIPS_NAMESPACE_URI } from '../package/ooxml-shared.ts';
import {
  DRAWINGML_MAIN_NAMESPACE_URI,
  WML_NAMESPACE_URI,
  type OoxmlElement,
  type OoxmlNode,
} from '../package/ooxml-tree.ts';
import { OFFICE, VML } from '../package/legacy-vml-values.ts';
import { withoutCharacterStyles } from './hyperlink-run-style.ts';
import { withParentBindings } from './tree-op-fragment.ts';

const PICTURE = 'http://schemas.openxmlformats.org/drawingml/2006/picture';

const isIn = (node: OoxmlElement, namespaceUri: string, ...names: readonly string[]): boolean =>
  node.namespaceUri === namespaceUri && names.includes(node.localName);

/** `w:drawing`, `w:pict` or `w:object`: what goes as a whole when its drawing is gone. */
const isDrawingHolder = (node: OoxmlElement): boolean =>
  node.kind === 'drawing' || isIn(node, WML_NAMESPACE_URI, 'drawing', 'pict', 'object');

/** The data behind the preview picture of an embedded object or a control. */
const isObjectData = (node: OoxmlElement): boolean =>
  isIn(node, OFFICE, 'OLEObject') ||
  isIn(node, WML_NAMESPACE_URI, 'objectEmbed', 'objectLink', 'control', 'movie');

/** An element that can go alone when the picture or part under it is gone. */
function isOptional(node: OoxmlElement, parent: OoxmlElement | null): boolean {
  // `a:ext` is an extension here; the size with the same name has no children.
  if (isIn(node, DRAWINGML_MAIN_NAMESPACE_URI, 'ext', 'blipFill', 'buBlip')) return true;
  return (
    parent !== null &&
    isIn(node, PICTURE, 'pic') &&
    !isIn(parent, DRAWINGML_MAIN_NAMESPACE_URI, 'graphicData')
  );
}

/** An embedded object whose data is gone, as the picture it showed. */
function previewOf(node: OoxmlElement, children: readonly OoxmlNode[]): OoxmlNode | null {
  const drawing = children.find((child) => child.kind !== 'textValue' && child.kind === 'drawing');
  if (drawing) return withParentBindings(drawing, node);
  if (!children.some((child) => child.kind !== 'textValue' && child.namespaceUri === VML))
    return null;
  return {
    ...node,
    localName: 'pict',
    // `w:dxaOrig` and `w:dyaOrig` belong to an object only.
    attributes: node.attributes.filter(({ namespaceUri }) => namespaceUri !== WML_NAMESPACE_URI),
    children,
  } as OoxmlElement;
}

const NO_STYLES: ReadonlySet<string> = new Set();

export interface DanglingReferenceRules {
  /** The character styles that only mark a link. */
  readonly linkStyleIds?: ReadonlySet<string>;
  /** Object data that names no part goes too: nothing vouches for it in a foreign fragment. */
  readonly namelessObjectData?: 'drop';
  /** What takes the place of a drawing in a run that would go, or null when it goes. */
  readonly standIn?: (drawing: OoxmlElement) => OoxmlNode | null;
}

/** `nodes` without the relationship ids in `dropped`. */
export function withoutDanglingReferences(
  nodes: readonly OoxmlNode[],
  dropped: ReadonlySet<string>,
  { linkStyleIds = NO_STYLES, namelessObjectData, standIn }: DanglingReferenceRules = {}
): OoxmlNode[] {
  if (dropped.size === 0 && !namelessObjectData) return [...nodes];
  /** Whether the drawing being walked lost what it draws. */
  let lost = false;

  /** The node, what takes its place, or null when it goes. */
  const walk = (node: OoxmlNode, parent: OoxmlElement | null): OoxmlNode | OoxmlNode[] | null => {
    const kept = walkNode(node, parent);
    return kept === null &&
      standIn &&
      parent?.kind === 'run' &&
      node.kind !== 'textValue' &&
      (isDrawingHolder(node) || isIn(node, MC_NAMESPACE_URI, 'AlternateContent'))
      ? standIn(node)
      : kept;
  };

  const walkNode = (
    node: OoxmlNode,
    parent: OoxmlElement | null
  ): OoxmlNode | OoxmlNode[] | null => {
    if (node.kind === 'textValue') return node;
    const before = lost;
    lost = false;
    const children = walkAll(node.children, node);
    const lostInside = lost;
    lost = before;

    const gone = (name: string): boolean =>
      node.attributes.some(
        (a) =>
          a.namespaceUri === RELATIONSHIPS_NAMESPACE_URI &&
          a.localName === name &&
          dropped.has(a.value)
      );
    const attributes = node.attributes.filter(
      (a) => a.namespaceUri !== RELATIONSHIPS_NAMESPACE_URI || !dropped.has(a.value)
    );
    const dangling = attributes.length !== node.attributes.length;

    if (
      namelessObjectData &&
      isObjectData(node) &&
      !attributes.some((a) => a.namespaceUri === RELATIONSHIPS_NAMESPACE_URI && a.value !== '')
    )
      return null;
    if (node.kind === 'hyperlink' && dangling)
      return children.map((child) =>
        withParentBindings(withoutCharacterStyles(child, linkStyleIds), node)
      );
    if (isIn(node, MC_NAMESPACE_URI, 'AlternateContent')) {
      const kept = alternateContent(node, children);
      // Inside a drawing, markup with no branch left is a drawing with nothing to draw.
      if (kept === null && parent !== null && parent.kind !== 'run') lost = true;
      return kept;
    }
    if (dangling) {
      if (isIn(node, DRAWINGML_MAIN_NAMESPACE_URI, 'hlinkClick', 'hlinkHover')) return null;
      if (isObjectData(node)) return null;
      const embedded = attributes.some(
        (a) => a.namespaceUri === RELATIONSHIPS_NAMESPACE_URI && a.value !== ''
      );
      const extra =
        isIn(node, VML, 'fill', 'stroke') ||
        // A picture that is both embedded and linked still shows one of them.
        (isIn(node, DRAWINGML_MAIN_NAMESPACE_URI, 'blip') && embedded) ||
        // `r:pict` or `r:href` beside the picture itself.
        (isIn(node, VML, 'imagedata') && !gone('id'));
      if (!extra) lost = true;
    }
    if (lostInside && !isDrawingHolder(node) && node.kind !== 'paragraph') {
      if (isOptional(node, parent)) return null;
      if (isIn(node, MC_NAMESPACE_URI, 'Choice', 'Fallback'))
        return { ...node, children: [] } as OoxmlElement;
      lost = true;
    }
    if (isDrawingHolder(node)) {
      if (lostInside) return null;
      const dataGone = node.children.some(
        (child) => child.kind !== 'textValue' && isObjectData(child) && !children.includes(child)
      );
      if (dataGone && node.localName === 'object') return previewOf(node, children);
    }
    return !dangling &&
      children.length === node.children.length &&
      children.every((child, index) => child === node.children[index])
      ? node
      : ({ ...node, attributes, children } as OoxmlElement);
  };

  const walkAll = (list: readonly OoxmlNode[], parent: OoxmlElement | null): OoxmlNode[] => {
    const out: OoxmlNode[] = [];
    for (const child of list) {
      const kept = walk(child, parent);
      if (Array.isArray(kept)) out.push(...kept);
      else if (kept) out.push(kept);
    }
    return out;
  };

  /** A choice that lost its drawing is no choice: the next branch that has content stands. */
  const alternateContent = (
    node: OoxmlElement,
    children: readonly OoxmlNode[]
  ): OoxmlNode | OoxmlNode[] | null => {
    const branches = children.filter((child) => child.kind !== 'textValue');
    const full = branches.filter((branch) => branch.children.some((c) => c.kind !== 'textValue'));
    const wasFull = node.children.filter(
      (child) =>
        child.kind !== 'textValue' && child.children.some((inner) => inner.kind !== 'textValue')
    );
    if (full.length === wasFull.length)
      return children.every((child, index) => child === node.children[index])
        ? node
        : ({ ...node, children } as OoxmlElement);
    if (full.some((branch) => branch.localName === 'Choice'))
      return { ...node, children: full } as OoxmlElement;
    const fallback = full[0];
    return fallback
      ? fallback.children.map((child) =>
          withParentBindings(withParentBindings(child, fallback), node)
        )
      : null;
  };

  return walkAll(nodes, null);
}
