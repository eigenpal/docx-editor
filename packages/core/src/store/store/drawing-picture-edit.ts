// Edit the content of the picture a drawing shows: its image, its crop, and its turn and flips.
//
// The picture is a `pic:pic` (CT_Picture, ECMA-376 Part 1, 20.2.2.5) in `a:graphicData`:
// - the image is `a:blip/@r:embed` in its `pic:blipFill` (CT_BlipFillProperties, 20.2.2.1);
// - the crop is `a:srcRect` (CT_RelativeRect, 20.1.8.55) in the same `pic:blipFill`;
// - the turn and flips are on `a:xfrm` (CT_Transform2D, 20.1.7.6) in its `pic:spPr`
//   (CT_ShapeProperties, 20.2.2.6). `a:xfrm` is optional there, so a turn creates it.
//
// `mc:AlternateContent` (Part 3, 7.5) can hold the drawing, or the picture in its
// `a:graphicData`. The edit writes the picture in the `mc:Choice` that the page shows and leaves
// the copy in `mc:Fallback` (Part 3, 7.7) as it is, as the wrap and position edits do. A picture
// that itself comes from `mc:Fallback` stands in for an object the editor does not draw. An
// application that draws the object would never show the edit, so the edit refuses.

import { childrenWithoutImageVersions } from '../package/blip-versions.ts';
import { findGraphicData } from '../package/drawing-group-frame.ts';
import {
  selectedRunLevelMcBranch,
  type DrawingTransform,
  type SourceCrop,
} from '../package/drawing-projection.ts';
import {
  isElement,
  isMcAlternateContent,
  isMcFallback,
} from '../package/drawing-projection-walk.ts';
import { findDirectChild } from '../package/drawing-shape-readers.ts';
import { outerNamespaceScope } from '../package/omml-align-ids.ts';
import { parentNodeOf } from '../package/ooxml-edit.ts';
import {
  DRAWINGML_MAIN_NAMESPACE_URI,
  PIC_NAMESPACE_URI,
  WP_NAMESPACE_URI,
  type OoxmlAttribute,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlPart,
} from '../package/ooxml-tree.ts';
import { schemaAttributeValue } from './drawing-distance-attributes.ts';
import { attr, setRelationshipAttribute, setSchemaAttribute } from './drawing-attributes.ts';
import { rebuildToAnchor } from './shape-resize.ts';

/** The ops that change the picture inside a drawing's frame. */
export type PictureContentOp = 'replaceDrawingResource' | 'cropDrawing' | 'transformDrawing';

type Extent = Readonly<{ cx: number; cy: number }>;
type PictureTurn = 'rotateCW' | 'rotateCCW' | 'flipH' | 'flipV';

/** The wrap elements that can hold a `wp:effectExtent` (20.4.2.17 and 20.4.2.20). */
const WRAPS_WITH_EFFECT = new Set(['wrapSquare', 'wrapTopAndBottom']);

const DML = { namespaceUri: DRAWINGML_MAIN_NAMESPACE_URI } as const;
const PIC = { namespaceUri: PIC_NAMESPACE_URI } as const;

const isPicture = (node: OoxmlElement): boolean =>
  node.kind === 'picture' ||
  (node.kind === 'generic' && node.namespaceUri === PIC_NAMESPACE_URI && node.localName === 'pic');

/** The `pic:pic` in `anchor` that the page shows, or null. */
function shownPicture(part: OoxmlPart, anchor: OoxmlElement): OoxmlElement | null {
  const data = findGraphicData(anchor);
  for (const child of data?.children ?? []) {
    if (!isElement(child)) continue;
    if (isPicture(child)) return child;
    if (!isMcAlternateContent(child)) continue;
    const { branch } = selectedRunLevelMcBranch(child, outerNamespaceScope(part, child.id));
    // A branch shows its first element (`selectCompatibilityBranch`).
    const children: readonly OoxmlNode[] = branch && isElement(branch) ? branch.children : [];
    const shown = children.find(isElement);
    if (shown && isPicture(shown)) return shown;
  }
  return null;
}

/** Whether `node` is in the `mc:Fallback` of an alternate in its own paragraph. */
function inFallback(part: OoxmlPart, node: OoxmlElement): boolean {
  for (let at = parentNodeOf(part, node.id); at && at.kind !== 'paragraph';) {
    if (isMcFallback(at)) return true;
    at = parentNodeOf(part, at.id);
  }
  return false;
}

const blipFillOf = (picture: OoxmlElement) =>
  findDirectChild(picture.children, {
    typedKind: 'pictureBlipFill',
    ...PIC,
    localName: 'blipFill',
  });
const blipOf = (blipFill: OoxmlElement) =>
  findDirectChild(blipFill.children, { typedKind: 'pictureBlip', ...DML, localName: 'blip' });
const shapePropertiesOf = (picture: OoxmlElement) =>
  findDirectChild(picture.children, {
    typedKind: 'pictureShapeProperties',
    ...PIC,
    localName: 'spPr',
  });

const transformOf = (parent: OoxmlElement) =>
  findDirectChild(parent.children, { typedKind: 'pictureTransform', ...DML, localName: 'xfrm' });

/** The most alternates in alternates that a search enters. Deeper content counts as a match. */
const MAX_ALTERNATE_DEPTH = 32;

/** Whether alternate content in `parent` holds the `a:xfrm`. A second one beside it is not valid. */
function holdsAlternateTransform(parent: OoxmlElement, depth = 0): boolean {
  if (depth > MAX_ALTERNATE_DEPTH) return true;
  return parent.children.some(
    (child) =>
      isElement(child) &&
      isMcAlternateContent(child) &&
      child.children.some(
        (branch) =>
          isElement(branch) && (!!transformOf(branch) || holdsAlternateTransform(branch, depth + 1))
      )
  );
}

/** The element of the shown picture that `op` writes, or null when it has none to write. */
function editTarget(part: OoxmlPart, anchor: OoxmlElement, op: PictureContentOp) {
  const picture = shownPicture(part, anchor);
  if (!picture || inFallback(part, picture)) return null;
  if (op === 'transformDrawing') {
    const spPr = shapePropertiesOf(picture);
    return spPr && !transformOf(spPr) && holdsAlternateTransform(spPr) ? null : spPr;
  }
  const blipFill = blipFillOf(picture);
  return blipFill && op === 'replaceDrawingResource' ? blipOf(blipFill) : blipFill;
}

/** Whether `op` has a picture to change in `anchor`. When it has none, the op must refuse. */
export function pictureContentEditable(
  part: OoxmlPart,
  anchor: OoxmlElement,
  op: PictureContentOp
): boolean {
  return editTarget(part, anchor, op) !== null;
}

type DrawingMlName = Pick<OoxmlElement, 'prefix' | 'namespaceBindings'>;

/**
 * The prefix of a DrawingML child of `parent`. A document can bind DrawingML as the default
 * namespace, which `pic:pic` then replaces, so the child declares a prefix when none is in scope.
 */
function drawingMlNameIn(part: OoxmlPart, parent: OoxmlElement): DrawingMlName {
  const scope = outerNamespaceScope(part, parent.id);
  for (const binding of parent.namespaceBindings) scope.set(binding.prefix, binding.namespaceUri);
  for (const [prefix, uri] of scope)
    if (uri === DRAWINGML_MAIN_NAMESPACE_URI)
      return { namespaceBindings: [], ...(prefix === '' ? {} : { prefix }) };
  return {
    prefix: 'a',
    namespaceBindings: [{ prefix: 'a', namespaceUri: DRAWINGML_MAIN_NAMESPACE_URI }],
  };
}

/**
 * A DrawingML element for `parent`. A typed element is valid only in a typed parent, and a
 * picture in `mc:AlternateContent` keeps its elements generic.
 */
function createdIn(
  parent: OoxmlElement,
  name: DrawingMlName,
  id: string,
  kind: string,
  localName: string,
  attributes: readonly OoxmlAttribute[],
  children: readonly OoxmlElement[] = []
): OoxmlElement {
  return {
    id,
    kind: parent.kind === 'generic' ? 'generic' : kind,
    ...DML,
    localName,
    ...name,
    attributes,
    children,
  } as OoxmlElement;
}

/**
 * `anchor` with `relationshipId` as the image of its picture. The extensions of `a:blip` that
 * hold another version of the old image go, so no application shows it.
 */
export function withPictureResource(
  part: OoxmlPart,
  anchor: OoxmlElement,
  relationshipId: string
): OoxmlElement {
  const blip = editTarget(part, anchor, 'replaceDrawingResource');
  if (!blip) return anchor;
  const embedded = setRelationshipAttribute(blip.attributes, 'embed', relationshipId);
  return rebuildToAnchor(anchor, blip, {
    ...blip,
    attributes: setRelationshipAttribute(embedded, 'link', undefined),
    children: childrenWithoutImageVersions(blip),
  } as OoxmlElement);
}

/** `anchor` with `crop`, in 1/1000 of a percent, as the source rectangle of its picture. */
export function withPictureCrop(
  part: OoxmlPart,
  anchor: OoxmlElement,
  crop: SourceCrop,
  nextId: () => string
): OoxmlElement {
  const blipFill = editTarget(part, anchor, 'cropDrawing');
  if (!blipFill) return anchor;
  const srcRect = findDirectChild(blipFill.children, {
    typedKind: 'pictureSrcRect',
    ...DML,
    localName: 'srcRect',
  });
  let attributes: readonly OoxmlAttribute[] = srcRect?.attributes ?? [];
  const edges = [
    ['l', crop.left],
    ['t', crop.top],
    ['r', crop.right],
    ['b', crop.bottom],
  ] as const;
  for (const [name, value] of edges)
    attributes = setSchemaAttribute(attributes, name, String(Math.round(value)));
  if (srcRect) return rebuildToAnchor(anchor, srcRect, { ...srcRect, attributes } as OoxmlElement);
  // `a:srcRect` follows `a:blip` in CT_BlipFillProperties.
  const blip = blipOf(blipFill);
  const at = blip ? blipFill.children.findIndex((child) => child.id === blip.id) + 1 : 0;
  const children = [...blipFill.children];
  const name = drawingMlNameIn(part, blipFill);
  children.splice(
    at,
    0,
    createdIn(blipFill, name, nextId(), 'pictureSrcRect', 'srcRect', attributes)
  );
  return rebuildToAnchor(anchor, blipFill, { ...blipFill, children } as OoxmlElement);
}

/**
 * `anchor` with the own size of its picture, `a:xfrm/a:ext` (CT_PositiveSize2D, 20.1.7.3), set
 * to `cx` by `cy` EMU, after its `wp:extent` was. An application can keep the proportions of
 * `a:ext` in the new `wp:extent`, so an old `a:ext` would show a smaller picture. A picture
 * without `a:ext` returns as it is.
 */
export function withPictureExtent(
  part: OoxmlPart,
  anchor: OoxmlElement,
  cx: number,
  cy: number
): OoxmlElement {
  const picture = shownPicture(part, anchor);
  const spPr = picture && shapePropertiesOf(picture);
  const xfrm = spPr && transformOf(spPr);
  const ext =
    xfrm &&
    findDirectChild(xfrm.children, {
      typedKind: 'pictureTransformExtent',
      ...DML,
      localName: 'ext',
    });
  if (!ext) return anchor;
  const attributes = setSchemaAttribute(
    setSchemaAttribute(ext.attributes, 'cx', String(Math.round(cx))),
    'cy',
    String(Math.round(cy))
  );
  return rebuildToAnchor(anchor, ext, { ...ext, attributes } as OoxmlElement);
}

/** How far the box of a `cx` by `cy` frame that turns about its centre reaches past the frame. */
function turnOverhang({ cx, cy }: Extent, rotationDegrees: number) {
  const turn = (rotationDegrees * Math.PI) / 180;
  const cos = Math.abs(Math.cos(turn));
  const sin = Math.abs(Math.sin(turn));
  return {
    x: Math.max(0, (cx * cos + cy * sin - cx) / 2),
    y: Math.max(0, (cx * sin + cy * cos - cy) / 2),
  };
}

/** Two points. Saved sides of `wp:effectExtent` can be more than one point below the overhang. */
const EFFECT_ROUNDING_EMU = 25_400;

/**
 * Whether the sides of a `wp:effectExtent` count the `overhang` of a turned picture. A turn
 * without `turnRoom` leaves the sides as they are, and so do some applications. A frame without
 * overhang, such as a square with a quarter turn, does not tell, so it counts as no. A frame
 * near a square has little overhang, so the room of an effect can count as the turn there.
 */
function holdsOverhang(
  attributes: readonly OoxmlAttribute[],
  overhang: ReturnType<typeof turnOverhang>
): boolean {
  const holds = (name: string, need: number) => {
    const side = Number(schemaAttributeValue(attributes, name) ?? 0);
    return Math.round(need) === 0 || (side > 0 && side >= need - EFFECT_ROUNDING_EMU);
  };
  return (
    Math.round(overhang.x + overhang.y) > 0 &&
    holds('l', overhang.x) &&
    holds('r', overhang.x) &&
    holds('t', overhang.y) &&
    holds('b', overhang.y)
  );
}

/** The sides of a `wp:effectExtent` with `x` more at the left and right, `y` at the top and bottom. */
function withMoreEffect(
  attributes: readonly OoxmlAttribute[],
  x: number,
  y: number
): readonly OoxmlAttribute[] {
  const sides = [
    ['l', x],
    ['t', y],
    ['r', x],
    ['b', y],
  ] as const;
  let next = attributes;
  for (const [name, change] of sides) {
    const text = schemaAttributeValue(next, name);
    const side = Number(text);
    if (!text || !Number.isFinite(side)) continue;
    // An application rounds the sides, so a side without overhang ends at 0, not below it.
    const value = change < 0 ? Math.max(Math.min(side, 0), side + change) : side + change;
    next = setSchemaAttribute(next, name, String(Math.round(value)));
  }
  return next;
}

/**
 * `anchor` with the room for its turned picture after the frame goes from `from` to `to`.
 * `wp:effectExtent` (CT_EffectExtent, 20.4.2.6) holds the room that the picture takes past its
 * `wp:extent`, and a turned picture can count its corners there. Only sides that do so change,
 * and the rest of each side stays as it is. The wrap element of a floating picture can hold a
 * copy, which changes in the same way. A frame without overhang, such as a square with a quarter
 * turn, does not tell whether its sides count the turn. They do with `countsTurn`.
 */
export function withTurnedEffectExtent(
  anchor: OoxmlElement,
  rotationDegrees: number,
  from: Extent,
  to: Extent,
  countsTurn = false
): OoxmlElement {
  const before = turnOverhang(from, rotationDegrees);
  const after = turnOverhang(to, rotationDegrees);
  const x = after.x - before.x;
  const y = after.y - before.y;
  if (Math.round(x) === 0 && Math.round(y) === 0) return anchor;
  const untold = countsTurn && Math.round(before.x + before.y) === 0;
  const follow = (node: OoxmlNode): OoxmlNode => {
    if (!isElement(node) || node.namespaceUri !== WP_NAMESPACE_URI) return node;
    if (WRAPS_WITH_EFFECT.has(node.localName))
      return { ...node, children: node.children.map(follow) } as OoxmlElement;
    if (node.localName !== 'effectExtent') return node;
    if (!untold && !holdsOverhang(node.attributes, before)) return node;
    return { ...node, attributes: withMoreEffect(node.attributes, x, y) } as OoxmlElement;
  };
  return { ...anchor, children: anchor.children.map(follow) } as OoxmlElement;
}

/** The turn of a picture in degrees after `action`, from a turn of `degrees`. */
export function degreesAfter(degrees: number, action: PictureTurn): number {
  return (degrees + (action === 'rotateCW' ? 90 : action === 'rotateCCW' ? 270 : 0)) % 360;
}

/**
 * `anchor` whose `wp:effectExtent` holds the room of its picture at `to` degrees instead of `from`:
 * the overhang of the old turn goes, if the sides count it, and that of the new turn comes. The
 * rest of each side stays, and a copy in the wrap element of a floating picture changes in the
 * same way. An anchor without the element gets one after its `wp:extent` (CT_Inline, 20.4.2.8;
 * CT_Anchor, 20.4.2.3), with sides of 0 for a square, so that a resize finds it.
 */
export function withTurnRoom(
  anchor: OoxmlElement,
  extentEmu: Extent,
  from: number,
  to: number,
  nextId: () => string
): OoxmlElement {
  const before = turnOverhang(extentEmu, from);
  const after = turnOverhang(extentEmu, to);
  const follow = (node: OoxmlNode): OoxmlNode => {
    if (!isElement(node) || node.namespaceUri !== WP_NAMESPACE_URI) return node;
    if (WRAPS_WITH_EFFECT.has(node.localName))
      return { ...node, children: node.children.map(follow) } as OoxmlElement;
    if (node.localName !== 'effectExtent') return node;
    const rest = holdsOverhang(node.attributes, before)
      ? withMoreEffect(node.attributes, -before.x, -before.y)
      : node.attributes;
    return { ...node, attributes: withMoreEffect(rest, after.x, after.y) } as OoxmlElement;
  };
  const updated = { ...anchor, children: anchor.children.map(follow) } as OoxmlElement;
  const own = (localName: string) => (child: OoxmlNode) =>
    isElement(child) && child.namespaceUri === WP_NAMESPACE_URI && child.localName === localName;
  const at = updated.children.findIndex(own('extent'));
  const extent = updated.children[at] as OoxmlElement | undefined;
  if (!extent || to % 180 === 0 || updated.children.some(own('effectExtent'))) return updated;
  const created = {
    ...extent,
    id: nextId(),
    kind: extent.kind === 'generic' ? 'generic' : 'drawingEffectExtent',
    localName: 'effectExtent',
    attributes: withMoreEffect(
      ['l', 't', 'r', 'b'].map((side) => attr(side, '0')),
      after.x,
      after.y
    ),
    children: [],
  } as unknown as OoxmlElement;
  const children = [...updated.children];
  children.splice(at + 1, 0, created);
  return { ...updated, children } as OoxmlElement;
}

/**
 * `anchor` with its picture turned or flipped by `action` from `current`. A picture without
 * `a:xfrm` gets one at `extentEmu`, the size of its `wp:extent` (CT_PositiveSize2D, 20.4.2.7).
 */
export function withPictureTransform(
  part: OoxmlPart,
  anchor: OoxmlElement,
  current: DrawingTransform,
  extentEmu: Readonly<{ cx: number; cy: number }>,
  action: PictureTurn,
  nextId: () => string
): OoxmlElement {
  const spPr = editTarget(part, anchor, 'transformDrawing');
  if (!spPr) return anchor;
  const rotation = Math.round(degreesAfter(current.rotationDegrees, action) * 60_000);
  const flipH = current.flipHorizontal !== (action === 'flipH');
  const flipV = current.flipVertical !== (action === 'flipV');
  const turned = (attributes: readonly OoxmlAttribute[]) =>
    setSchemaAttribute(
      setSchemaAttribute(
        setSchemaAttribute(attributes, 'rot', rotation === 0 ? undefined : String(rotation)),
        'flipH',
        flipH ? '1' : undefined
      ),
      'flipV',
      flipV ? '1' : undefined
    );
  const xfrm = transformOf(spPr);
  if (xfrm)
    return rebuildToAnchor(anchor, xfrm, {
      ...xfrm,
      attributes: turned(xfrm.attributes),
    } as OoxmlElement);
  // `a:xfrm` is the first child of CT_ShapeProperties. It holds `a:off` (CT_Point2D, 20.1.7.4)
  // and `a:ext` (CT_PositiveSize2D, 20.1.7.3).
  const name = drawingMlNameIn(part, spPr);
  const off = createdIn(spPr, name, nextId(), 'pictureTransformOffset', 'off', [
    attr('x', '0'),
    attr('y', '0'),
  ]);
  const ext = createdIn(spPr, name, nextId(), 'pictureTransformExtent', 'ext', [
    attr('cx', String(extentEmu.cx)),
    attr('cy', String(extentEmu.cy)),
  ]);
  const created = createdIn(spPr, name, nextId(), 'pictureTransform', 'xfrm', turned([]), [
    off,
    ext,
  ]);
  return rebuildToAnchor(anchor, spPr, {
    ...spPr,
    children: [created, ...spPr.children],
  } as OoxmlElement);
}
