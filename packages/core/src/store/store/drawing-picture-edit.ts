// Edit the content of the picture a drawing shows: its image, its crop, and its turn and flips.
//
// The picture is a `pic:pic` (CT_Picture, ECMA-376 Part 1, 20.2.2.5) in `a:graphicData`:
// - the image is `a:blip/@r:embed` in its `pic:blipFill` (CT_BlipFillProperties, 20.2.2.1);
// - the crop is `a:srcRect` (CT_RelativeRect, 20.1.8.55) in the same `pic:blipFill`;
// - the turn and flips are on `a:xfrm` (CT_Transform2D, 20.1.7.6) in its `pic:spPr`
//   (CT_ShapeProperties, 20.2.2.6). `a:xfrm` is optional there, so a turn creates it.
//
// `mc:AlternateContent` (Part 3, 7.5) can hold the drawing, or the picture in its
// `a:graphicData`. The edit writes the picture in the `mc:Choice` that the page shows, and the
// copy of it in `mc:Fallback` (Part 3, 7.7), so an application that shows the fallback shows the
// same picture. A copy in the `a:graphicData` changes here, and `drawing-fallback-copy.ts`
// edits a copy of the whole drawing. A picture that itself comes from `mc:Fallback` stands in
// for an object the editor does not draw. An application that draws the object would never show
// the edit, so the edit refuses.

import { childrenWithoutImageVersions } from '../package/blip-versions.ts';
import { findGraphicData } from '../package/drawing-group-frame.ts';
import { quarterTurned } from '../package/drawing-group-transform.ts';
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
import { findDirectChild, parseDrawingPercentage } from '../package/drawing-shape-readers.ts';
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
/**
 * The box that layout gives a picture turned nearer a quarter turn, for the compatibility mode of
 * the document (`turned-float-layout.ts` in layout): `effect` for its extent, `box` for its
 * turned box, which is the extent with its sides swapped. `wp:effectExtent` holds what the
 * picture takes past that box.
 */
export type TurnRoom = 'effect' | 'box';
type PictureTurn = 'rotateCW' | 'rotateCCW' | 'flipH' | 'flipV';

/** The wrap elements that can hold a `wp:effectExtent` (20.4.2.17 and 20.4.2.20). */
const WRAPS_WITH_EFFECT = new Set(['wrapSquare', 'wrapTopAndBottom']);

const DML = { namespaceUri: DRAWINGML_MAIN_NAMESPACE_URI } as const;
const PIC = { namespaceUri: PIC_NAMESPACE_URI } as const;

const isPicture = (node: OoxmlElement): boolean =>
  node.kind === 'picture' ||
  (node.kind === 'generic' && node.namespaceUri === PIC_NAMESPACE_URI && node.localName === 'pic');

/** The `pic:pic` in `anchor` that the page shows, with its alternate content, or null. */
function shownPictureIn(part: OoxmlPart, anchor: OoxmlElement) {
  const data = findGraphicData(anchor);
  for (const child of data?.children ?? []) {
    if (!isElement(child)) continue;
    if (isPicture(child)) return { picture: child, alternate: null };
    if (!isMcAlternateContent(child)) continue;
    const { branch } = selectedRunLevelMcBranch(child, outerNamespaceScope(part, child.id));
    // A branch shows its first element (`selectCompatibilityBranch`).
    const children: readonly OoxmlNode[] = branch && isElement(branch) ? branch.children : [];
    const shown = children.find(isElement);
    if (shown && isPicture(shown)) return { picture: shown, alternate: child };
  }
  return null;
}

/** The one element that the `mc:Fallback` of `alternate` holds, or null. */
export function onlyFallbackElement(alternate: OoxmlElement): OoxmlElement | null {
  const fallback = alternate.children.find(isMcFallback);
  const elements = fallback && isElement(fallback) ? elementsOf(fallback) : [];
  return elements.length === 1 ? elements[0]! : null;
}

const elementsOf = (node: OoxmlElement): OoxmlElement[] =>
  (node.children as readonly OoxmlNode[]).filter(isElement);

/** The pictures in `anchor` that an edit writes: the one the page shows, then its copy. */
function writtenPictures(part: OoxmlPart, anchor: OoxmlElement): OoxmlElement[] {
  const shown = shownPictureIn(part, anchor);
  if (!shown) return [];
  const copy = shown.alternate && onlyFallbackElement(shown.alternate);
  return copy && isPicture(copy) && copy.id !== shown.picture.id && lookAlike(shown.picture, copy)
    ? [shown.picture, copy]
    : [shown.picture];
}

/**
 * Whether the drawing in `copy` shows the same view of its picture as the one in `anchor`: the
 * same crop, turn, and flips. A copy with another view is not a plain copy, for example one that
 * stores an image that is cut already. The same edit would then give a wrong picture. The image
 * itself is not compared, because a copy can store it in a format that more applications read.
 */
export function samePictureView(
  part: OoxmlPart,
  anchor: OoxmlElement,
  copy: OoxmlElement
): boolean {
  const shown = shownPictureIn(part, anchor)?.picture;
  const other = shownPictureIn(part, copy)?.picture;
  return !!shown && !!other && lookAlike(shown, other);
}

/** A full turn in the unit of `a:xfrm/@rot` (ST_Angle, Part 1, 20.1.10.3): 1/60000 of a degree. */
const FULL_TURN = 360 * 60_000;

function lookAlike(one: OoxmlElement, other: OoxmlElement): boolean {
  const left = viewOf(one);
  const right = viewOf(other);
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

/** The crop, turn, and flips of `picture` as numbers, so another notation of one value is equal. */
function viewOf(picture: OoxmlElement): number[] {
  const blipFill = blipFillOf(picture);
  const crop = blipFill && srcRectOf(blipFill);
  const properties = shapePropertiesOf(picture);
  const xfrm = properties && transformOf(properties);
  const read = (node: OoxmlElement | null | undefined, name: string) =>
    node ? schemaAttributeValue(node.attributes, name) : undefined;
  const flag = (name: string) => (/^(1|true)$/.test(read(xfrm, name) ?? '') ? 1 : 0);
  const turn = Number(read(xfrm, 'rot') ?? 0) || 0;
  return [
    ...['l', 't', 'r', 'b'].map((side) => parseDrawingPercentage(read(crop, side)) ?? 0),
    ((turn % FULL_TURN) + FULL_TURN) % FULL_TURN,
    flag('flipH'),
    flag('flipV'),
  ];
}

/**
 * Whether `node` is in a `mc:Fallback` that the page shows, of an alternate in its own paragraph.
 * The copy of a picture in a `mc:Fallback` that the page does not show is no stand-in.
 */
function inShownFallback(part: OoxmlPart, node: OoxmlElement): boolean {
  for (let at = parentNodeOf(part, node.id); at && at.kind !== 'paragraph';) {
    const parent = parentNodeOf(part, at.id);
    if (isMcFallback(at) && parent && isMcAlternateContent(parent)) {
      const scope = outerNamespaceScope(part, parent.id);
      if (selectedRunLevelMcBranch(parent, scope).branch?.id === at.id) return true;
    }
    at = parent;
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
const srcRectOf = (blipFill: OoxmlElement) =>
  findDirectChild(blipFill.children, {
    typedKind: 'pictureSrcRect',
    ...DML,
    localName: 'srcRect',
  });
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

/**
 * The elements that `op` writes: that of the shown picture, then that of its copy. Empty when the
 * shown picture has none to write.
 */
function editTargets(part: OoxmlPart, anchor: OoxmlElement, op: PictureContentOp): OoxmlElement[] {
  const [shown, ...copies] = writtenPictures(part, anchor);
  const target = shown && !inShownFallback(part, shown) ? targetIn(shown, op) : null;
  if (!target) return [];
  return [target, ...copies.map((copy) => targetIn(copy, op)).filter((each) => each !== null)];
}

/** The element of `picture` that `op` writes, or null when it has none to write. */
function targetIn(picture: OoxmlElement, op: PictureContentOp): OoxmlElement | null {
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
  return editTargets(part, anchor, op).length > 0;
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
  return editTargets(part, anchor, 'replaceDrawingResource').reduce((edited, blip) => {
    const embedded = setRelationshipAttribute(blip.attributes, 'embed', relationshipId);
    return rebuildToAnchor(edited, blip, {
      ...blip,
      attributes: setRelationshipAttribute(embedded, 'link', undefined),
      children: childrenWithoutImageVersions(blip),
    } as OoxmlElement);
  }, anchor);
}

/** `anchor` with `crop`, in 1/1000 of a percent, as the source rectangle of its picture. */
export function withPictureCrop(
  part: OoxmlPart,
  anchor: OoxmlElement,
  crop: SourceCrop,
  nextId: () => string
): OoxmlElement {
  return editTargets(part, anchor, 'cropDrawing').reduce(
    (edited, blipFill) => withCropIn(part, edited, blipFill, crop, nextId),
    anchor
  );
}

function withCropIn(
  part: OoxmlPart,
  anchor: OoxmlElement,
  blipFill: OoxmlElement,
  crop: SourceCrop,
  nextId: () => string
): OoxmlElement {
  const srcRect = srcRectOf(blipFill);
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
  return writtenPictures(part, anchor).reduce(
    (edited, picture) => withExtentIn(edited, picture, cx, cy),
    anchor
  );
}

function withExtentIn(
  anchor: OoxmlElement,
  picture: OoxmlElement,
  cx: number,
  cy: number
): OoxmlElement {
  const spPr = shapePropertiesOf(picture);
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

/** How far a picture that turns about its centre reaches past the box that layout gives it. */
function overhangPastLayout(extent: Extent, rotationDegrees: number, room: TurnRoom | undefined) {
  return room === 'box' && quarterTurned(rotationDegrees)
    ? turnOverhang({ cx: extent.cy, cy: extent.cx }, rotationDegrees - 90)
    : turnOverhang(extent, rotationDegrees);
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
 * turn, does not tell whether its sides count the turn. They do where `room` is `effect`.
 */
export function withTurnedEffectExtent(
  anchor: OoxmlElement,
  rotationDegrees: number,
  from: Extent,
  to: Extent,
  room?: TurnRoom
): OoxmlElement {
  const before = overhangPastLayout(from, rotationDegrees, room);
  const after = overhangPastLayout(to, rotationDegrees, room);
  const x = after.x - before.x;
  const y = after.y - before.y;
  if (Math.round(x) === 0 && Math.round(y) === 0) return anchor;
  const untold = room === 'effect' && Math.round(before.x + before.y) === 0;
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
 * CT_Anchor, 20.4.2.3). Where `room` is `effect`, a square gets sides of 0, so that a resize finds
 * the element. A picture that stays in its turned box needs none.
 */
export function withTurnRoom(
  anchor: OoxmlElement,
  extentEmu: Extent,
  from: number,
  to: number,
  room: TurnRoom,
  nextId: () => string
): OoxmlElement {
  const before = overhangPastLayout(extentEmu, from, room);
  const after = overhangPastLayout(extentEmu, to, room);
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
  const none = to % (room === 'box' ? 90 : 180) === 0;
  if (!extent || none || updated.children.some(own('effectExtent'))) return updated;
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
  return editTargets(part, anchor, 'transformDrawing').reduce(
    (edited, spPr) => withTransformIn(part, edited, spPr, current, extentEmu, action, nextId),
    anchor
  );
}

function withTransformIn(
  part: OoxmlPart,
  anchor: OoxmlElement,
  spPr: OoxmlElement,
  current: DrawingTransform,
  extentEmu: Readonly<{ cx: number; cy: number }>,
  action: PictureTurn,
  nextId: () => string
): OoxmlElement {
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
