// Resize a DrawingML shape, line, group, or text box in every place that stores its size.
//
// `wp:extent` (CT_PositiveSize2D, ECMA-376 Part 1, 20.4.2.7) gives the displayed size of the
// object. A shape also stores its size in its own geometry:
// - A shape or a text box (`wps:wsp`) in `a:xfrm/a:ext` of its `wps:spPr` (CT_Transform2D,
//   20.1.7.6 and 20.1.7.3).
// - A group (`wpg:wgp`) in `a:xfrm/a:ext` of its `wpg:grpSpPr` (CT_GroupTransform2D, 20.1.7.5).
//   Its `a:chOff` and `a:chExt` (20.1.7.2, 20.1.7.1) stay: the members keep their child
//   coordinates, and the group maps the child extents onto the new extents.
// A resize writes the new size to `wp:extent` and to that `a:ext`, so the two agree as
// they do in saved files.
//
// A drawing in `mc:AlternateContent` (ECMA-376 Part 3, 7.5) can keep a VML copy in
// `mc:Fallback` (Part 3, 7.7). When that copy is one shape or group (Part 4, 19.1.2.19 `shape`,
// 19.1.2.16 `rect`, 19.1.2.13 `oval`, 19.1.2.17 `roundrect`, 19.1.2.7 `group`) whose `style`
// gives `width` and `height`, the resize writes them too. A copy with another form, such as a
// `v:line` with `from` and `to`, stays as it is.
//
// A turned shape (`a:xfrm/@rot`) refuses the resize: its frame and its wrap extents follow its
// turned box, which a size change alone does not keep.

import { parentNodeOf } from '../package/ooxml-edit.ts';
import { isMcAlternateContent } from '../package/drawing-projection-walk.ts';
import { findGraphicData } from '../package/drawing-group-frame.ts';
import { attribute, VML } from '../package/legacy-vml-values.ts';
import { MC_NAMESPACE_URI, WML_NAMESPACE_URI } from '../package/ooxml-shared.ts';
import {
  DRAWINGML_MAIN_NAMESPACE_URI as A,
  type OoxmlAttribute,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlPart,
} from '../package/ooxml-tree.ts';
import { pointsOfEmu, restyledVml } from './tree-op-legacy-vml-geometry.ts';

const WPS = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
const WPG = 'http://schemas.microsoft.com/office/word/2010/wordprocessingGroup';

/** The VML elements whose `style` gives a fallback copy's size. */
const VML_SIZED = new Set(['shape', 'rect', 'roundrect', 'oval', 'group']);

function isNamed(node: OoxmlNode, namespaceUri: string, localName: string): node is OoxmlElement {
  return (
    node.kind !== 'textValue' && node.namespaceUri === namespaceUri && node.localName === localName
  );
}

function childNamed(node: OoxmlElement, namespaceUri: string, localName: string) {
  return node.children.find((child) => isNamed(child, namespaceUri, localName)) as
    OoxmlElement | undefined;
}

function elementChildren(node: OoxmlElement): OoxmlElement[] {
  const values: readonly OoxmlNode[] = node.children;
  return values.filter((child): child is OoxmlElement => child.kind !== 'textValue');
}

/** `node` with `child` swapped for `next`. */
function withChild(node: OoxmlElement, child: OoxmlElement, next: OoxmlElement): OoxmlElement {
  return {
    ...node,
    children: node.children.map((each) => (each.id === child.id ? next : each)),
  } as OoxmlElement;
}

/** `attributes` with each unqualified name in `values` written in place, or appended. */
function withPlainAttributes(
  attributes: readonly OoxmlAttribute[],
  values: ReadonlyMap<string, string>
): OoxmlAttribute[] {
  const written = new Set<string>();
  const next = attributes.map((each): OoxmlAttribute => {
    const value = each.namespaceUri ? undefined : values.get(each.localName);
    if (value === undefined) return each;
    written.add(each.localName);
    return { ...each, value } as OoxmlAttribute;
  });
  for (const [localName, value] of values)
    if (!written.has(localName))
      next.push({ kind: 'genericExtension', namespaceUri: '', localName, value });
  return next;
}

/** The `a:xfrm` that stores the shape's or group's own size, with its owner, or null. */
function geometryTransform(
  anchor: OoxmlElement
): { readonly path: readonly OoxmlElement[]; readonly xfrm: OoxmlElement } | null {
  const data = findGraphicData(anchor);
  if (!data) return null;
  for (const root of elementChildren(data)) {
    const properties = isNamed(root, WPS, 'wsp')
      ? childNamed(root, WPS, 'spPr')
      : isNamed(root, WPG, 'wgp')
        ? childNamed(root, WPG, 'grpSpPr')
        : undefined;
    const xfrm = properties && childNamed(properties, A, 'xfrm');
    if (properties && xfrm) return { path: [data, root, properties], xfrm };
    if (properties) return null;
  }
  return null;
}

/**
 * Whether the shape or group in `anchor` is turned (`a:xfrm/@rot` other than 0). Only the
 * value the schema allows (`ST_Angle`, an integer) counts; another value reads as no turn.
 */
export function shapeGeometryTurned(anchor: OoxmlElement): boolean {
  const found = geometryTransform(anchor);
  const rot = found ? attribute(found.xfrm, 'rot') : undefined;
  if (rot === undefined || !/^-?\d+$/.test(rot.trim())) return false;
  return Number(rot) % 21_600_000 !== 0;
}

/**
 * `anchor` with the shape's or group's `a:xfrm/a:ext` set to `cx` by `cy` EMU, after its
 * `wp:extent` was. An anchor without that `a:ext` returns as it is: the shape then fills its
 * `wp:extent`, which already holds the new size.
 */
export function withShapeGeometryExtent(
  anchor: OoxmlElement,
  cx: number,
  cy: number
): OoxmlElement {
  const found = geometryTransform(anchor);
  const ext = found && childNamed(found.xfrm, A, 'ext');
  if (!found || !ext) return anchor;
  const size = new Map([
    ['cx', String(Math.round(cx))],
    ['cy', String(Math.round(cy))],
  ]);
  const nextExt = { ...ext, attributes: withPlainAttributes(ext.attributes, size) } as OoxmlElement;
  let replaced = withChild(found.xfrm, ext, nextExt);
  let current: OoxmlElement = found.xfrm;
  for (const owner of [...found.path].reverse()) {
    replaced = withChild(owner, current, replaced);
    current = owner;
  }
  // `current` is now the graphic data; rebuild its ancestors up to the anchor.
  return rebuildToAnchor(anchor, current, replaced);
}

/** `anchor` with the descendant `from` swapped for `to`, copying only the ancestor path. */
export function rebuildToAnchor(
  anchor: OoxmlElement,
  from: OoxmlElement,
  to: OoxmlElement
): OoxmlElement {
  if (anchor.id === from.id) return to;
  let changed = false;
  const children = anchor.children.map((child) => {
    if (child.kind === 'textValue') return child;
    const next = rebuildToAnchor(child, from, to);
    if (next !== child) changed = true;
    return next;
  });
  return changed ? ({ ...anchor, children } as OoxmlElement) : anchor;
}

/** The `mc:AlternateContent` whose `mc:Choice` holds `drawing`, or null. */
export function alternateContentOf(part: OoxmlPart, drawing: OoxmlElement): OoxmlElement | null {
  const choice = parentNodeOf(part, drawing.id);
  if (!choice || !isNamed(choice, MC_NAMESPACE_URI, 'Choice')) return null;
  const wrapper = parentNodeOf(part, choice.id);
  return wrapper && isMcAlternateContent(wrapper) ? wrapper : null;
}

/**
 * `alternate` with its `mc:Choice` drawing replaced by `drawing`, and its VML fallback copy
 * resized to `cx` by `cy` EMU when the copy is one sized shape or group. The fallback stays as
 * it is otherwise.
 */
export function withResizedAlternate(
  alternate: OoxmlElement,
  previousDrawing: OoxmlElement,
  drawing: OoxmlElement,
  cx: number,
  cy: number
): OoxmlElement {
  const withDrawing = rebuildToAnchor(alternate, previousDrawing, drawing);
  const fallback = childNamed(withDrawing, MC_NAMESPACE_URI, 'Fallback');
  const picts = fallback
    ? elementChildren(fallback).filter((node) => isNamed(node, WML_NAMESPACE_URI, 'pict'))
    : [];
  if (!fallback || picts.length !== 1) return withDrawing;
  const pict = picts[0]!;
  const shapes = elementChildren(pict).filter(
    (node) => node.namespaceUri === VML && node.localName !== 'shapetype'
  );
  const shape = shapes.length === 1 ? shapes[0]! : null;
  const style = shape && VML_SIZED.has(shape.localName) ? attribute(shape, 'style') : undefined;
  if (!shape || style === undefined || !hasSize(style)) return withDrawing;
  const restyled = restyledVml(
    style,
    new Map([
      ['width', pointsOfEmu(cx)],
      ['height', pointsOfEmu(cy)],
    ]),
    new Set()
  );
  const nextShape = {
    ...shape,
    attributes: withPlainAttributes(shape.attributes, new Map([['style', restyled]])),
  } as OoxmlElement;
  return withChild(
    withDrawing,
    fallback,
    withChild(fallback, pict, withChild(pict, shape, nextShape))
  );
}

/** Whether a VML `style` gives both `width` and `height`. */
function hasSize(style: string): boolean {
  const keys = new Set(
    style
      .split(';')
      .map((entry) => entry.slice(0, entry.indexOf(':')).trim().toLowerCase())
      .filter(Boolean)
  );
  return keys.has('width') && keys.has('height');
}
