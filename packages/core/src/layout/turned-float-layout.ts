// How a turned DrawingML object positions, wraps text, and paints.
//
// A floating object (`wp:anchor`, CT_Anchor, ECMA-376 Part 1, 20.4.2.3) has its size in
// `wp:extent` (CT_PositiveSize2D, 20.4.2.7) and its turn in the `a:xfrm/@rot` (CT_Transform2D,
// 20.1.7.6) of its shape (`wps:spPr`, CT_ShapeProperties, 20.4.2.35), group (`wpg:grpSpPr`,
// CT_GroupShapeProperties, 20.4.2.33), or picture (`pic:spPr` of `pic:pic`, 20.2.2.6). The
// object paints in its extent and then turns about the extent centre. In compatibility mode 11,
// 14, and 15 and later (`w:compatSetting`, CT_CompatSetting, 17.15.3.4), an object that turns
// at least 45° and less than 135°, or at least 225° and less than 315°, also lays out by its
// turned box: the box with the width and height of the extent swapped, about the same centre.
// Shapes, text boxes, pictures, and groups all follow this one rule.
//
// - An aligned position (`wp:align`, 20.4.2.1 and 20.4.2.2, in `wp:positionH` CT_PosH
//   20.4.2.10 and `wp:positionV` CT_PosV 20.4.2.11) aligns the turned box.
// - An offset position (`wp:posOffset`, 20.4.2.12) places the extent, which then turns about
//   its centre.
// - Square and top-and-bottom wrapping (`wp:wrapSquare` 20.4.2.17, `wp:wrapTopAndBottom`
//   20.4.2.20) keep text off the turned box, with the effect extent (`wp:effectExtent`,
//   CT_EffectExtent, 20.4.2.6) and the wrap distances as written.
//
// Any other turned floating object, and every one in mode 12 or without a declared mode,
// positions and wraps text by its unturned extent: only its paint turns.
//
// In every mode, a wrapping polygon (`wp:wrapPolygon`, CT_WrapPath, 20.4.2.16, of
// `wp:wrapTight` 20.4.2.19 and `wp:wrapThrough` 20.4.2.18) is drawn on the unturned extent and
// turns with the object about the extent centre.
//
// An object in line with the text (`wp:inline`, CT_Inline, 20.4.2.8) follows the same rule for its
// room on the line: its turned box in mode 11, 14, and 15 and later, and else its unturned extent.
// It paints turned about the centre of that room in every mode. Where the mode gives a turned
// object the room of its extent, layout marks every inline shape, group, and text box, and each
// turned picture. The mark of an upright one tells a table cell how to cut it.
//
// A legacy VML shape on the line (`rotation` in its `style`, Part 4, 19.1.2.19) has its own rule,
// at any angle (`legacyTurnedRoom`). A floating one keeps its own wrap (`float-wrap-input.ts`).
//
// The mark of a floating object needs its atom. An object
// inside a text box is not in the atom map, and a part over the drawing scan budget has no map
// (`drawingAtomIdentities`), so floating objects there keep the extent layout. The mark of an
// inline object needs only its projection.

import { quarterTurned } from '../store/package/drawing-group-transform.ts';
import {
  findGraphicData,
  groupTurn,
  type GroupTurn,
} from '../store/package/drawing-group-frame.ts';
import type { DrawingProjection } from '../store/package/drawing-projection.ts';
import type { OoxmlElement, OoxmlNode, OoxmlPart } from '../store/package/ooxml-tree.ts';
import { isElement } from '../store/package/drawing-projection-walk.ts';
import type { DrawingGeometry, DrawingPoint } from './drawing-geometry.ts';
import { drawingTurnDegrees, takesTurnedRoom } from './inline-picture-extent.ts';
import type { LayoutBox } from './semantic-records.ts';

const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const EMU_PER_POINT = 12_700;

/** The turn and flips a floating object lays out with (`DrawingProjection.layoutTurn`). */
export type FloatTurn = GroupTurn;

function elementChildren(node: OoxmlNode): readonly OoxmlElement[] {
  if (!('children' in node)) return [];
  return (node.children as readonly OoxmlNode[]).filter(isElement);
}

/**
 * The `wp:anchor` of a drawing atom: the one under the `w:drawing` itself, or the one under the
 * chosen branch of a run-level `mc:AlternateContent`. Bounded: an anchor sits at most three
 * levels down.
 */
function anchorOfAtom(atom: OoxmlNode, branchNodeId: string | null): OoxmlElement | null {
  let first: OoxmlElement | null = null;
  const search = (node: OoxmlNode, depth: number, inBranch: boolean): OoxmlElement | null => {
    for (const child of elementChildren(node)) {
      const branch = inBranch || child.id === branchNodeId;
      if (child.namespaceUri === WP && child.localName === 'anchor') {
        if (branch || branchNodeId === null) return child;
        first ??= child;
      } else if (depth > 0) {
        const found = search(child, depth - 1, branch);
        if (found) return found;
      }
    }
    return null;
  };
  return search(atom, 2, atom.id === branchNodeId) ?? first;
}

/**
 * The turn of the object a floating anchor holds: the `a:xfrm` of a shape's `spPr`, a group's
 * `grpSpPr`, or a picture's `pic:spPr`. Null for no transform or an invalid spelling.
 */
function anchorObjectTurn(anchor: OoxmlElement): FloatTurn | null {
  const data = findGraphicData(anchor);
  const object = data ? elementChildren(data)[0] : undefined;
  if (!object) return null;
  const properties = elementChildren(object).find(
    (child) => child.localName === 'spPr' || child.localName === 'grpSpPr'
  );
  const xfrm = properties
    ? elementChildren(properties).find(
        (child) => child.namespaceUri === A && child.localName === 'xfrm'
      )
    : undefined;
  return xfrm ? groupTurn(xfrm) : null;
}

/**
 * How an object with a turn lays out, and the turn of a floating one; null for a projection that
 * needs no mark: no turn, a floating legacy VML shape, or an inline object that takes its turned box.
 */
function turnLayoutOf(
  projection: DrawingProjection,
  atom: OoxmlNode | undefined,
  applies: boolean
): Partial<DrawingProjection> | null {
  if (projection.legacyVml) return legacyTurnedRoom(projection, applies);
  if (projection.kind === 'inline') {
    if (applies || (projection.picture && !drawingTurnDegrees(projection))) return null;
    return { turnLayout: 'extent' };
  }
  if (projection.kind !== 'anchored' || !atom) return null;
  const anchor = anchorOfAtom(atom, projection.compatibilityBranchNodeId);
  const turn = anchor ? anchorObjectTurn(anchor) : null;
  if (!turn || turn.rotationDegrees === 0) return null;
  return {
    turnLayout: applies && quarterTurned(turn.rotationDegrees) ? 'turned' : 'extent',
    layoutTurn: Object.freeze({ ...turn }),
  };
}

/** How far a box reaches from a centre point on each side, in EMU. */
type Reach = Readonly<{ left: number; right: number; top: number; bottom: number }>;

const boxReach = (width: number, height: number): Reach => ({
  left: width / 2,
  right: width / 2,
  top: height / 2,
  bottom: height / 2,
});

/**
 * How far the painted outline of a turned legacy shape reaches from the centre of its extent. A
 * shape reads its own path, with half its stroke: an oval or a rounded rectangle covers less than
 * its box does. A group reads the paths of its members, which can leave a part of its box empty.
 * A picture, a text box, or a placeholder covers its whole turned box.
 */
function turnedOutlineReach(projection: DrawingProjection, degrees: number): Reach {
  const { cx, cy } = projection.extentEmu;
  const reach = { left: -Infinity, right: -Infinity, top: -Infinity, bottom: -Infinity };
  for (const component of projection.vectorShape?.components ?? []) {
    const stroke = component.strokeHex === null ? 0 : component.strokeWidthEmu / 2;
    for (const subpath of component.subpathsEmu) {
      for (const point of subpath) {
        reach.left = Math.max(reach.left, cx / 2 - point.x + stroke);
        reach.right = Math.max(reach.right, point.x - cx / 2 + stroke);
        reach.top = Math.max(reach.top, cy / 2 - point.y + stroke);
        reach.bottom = Math.max(reach.bottom, point.y - cy / 2 + stroke);
      }
    }
  }
  if (Number.isFinite(reach.left)) return reach;
  const box = turnedBoxSize(degrees, { width: cx, height: cy });
  return boxReach(box.width, box.height);
}

/**
 * The room a turned legacy VML shape takes on its line. ECMA-376 does not define it.
 *
 * The room holds the outline of the turned shape and its extent, both about the centre of the
 * extent. The extent counts with its sides swapped where `applies` and the shape turns nearer a
 * quarter turn. In mode 12 or without a declared mode the extent counts as written, and a shape
 * then paints farther right and down by the reach of its outline past the left and the top of the
 * extent, so it can reach past the room. A picture stays inside its room there.
 *
 * The room beside the extent goes to the effect extent. Where the sides are swapped, the line
 * already takes that box (`inlineEffectInsetsPt`). A placeholder paints upright, so it fills the
 * room instead.
 */
function legacyTurnedRoom(
  projection: DrawingProjection,
  applies: boolean
): Partial<DrawingProjection> | null {
  if (projection.kind !== 'inline') return null;
  const degrees = projection.placeholderTurnDegrees ?? drawingTurnDegrees(projection);
  if (!degrees) return null;
  const { cx, cy } = projection.extentEmu;
  const quarter = quarterTurned(degrees);
  const extent = applies && quarter ? boxReach(cy, cx) : boxReach(cx, cy);
  const outline = turnedOutlineReach(projection, degrees);
  const past = (side: keyof Reach) => Math.max(0, Math.round(outline[side] - extent[side]));
  const [left, right, top, bottom] = [past('left'), past('right'), past('top'), past('bottom')];
  if (projection.placeholderTurnDegrees !== undefined) {
    const width = extent.left + extent.right + left + right;
    const height = extent.top + extent.bottom + top + bottom;
    return { extentEmu: Object.freeze({ cx: Math.round(width), cy: Math.round(height) }) };
  }
  const shift = !applies && !projection.picture;
  const effect = projection.effectExtentEmu;
  return {
    ...(!applies && quarter ? { turnLayout: 'extent' as const } : {}),
    effectExtentEmu: Object.freeze({
      left: effect.left + left + (shift ? left : 0),
      right: effect.right + right - (shift ? left : 0),
      top: effect.top + top + (shift ? top : 0),
      bottom: effect.bottom + bottom - (shift ? top : 0),
    }),
  };
}

/**
 * Mark how each turned object lays out: by its turned box when `applies` (the document's
 * compatibility mode lays quarter-turned drawings out turned) and it turns nearer a quarter
 * turn, else by its extent. Other projections keep their identity.
 */
export function markTurnedDrawings(
  projections: ReadonlyMap<string, DrawingProjection>,
  atoms: ReadonlyMap<string, OoxmlNode> | null,
  applies: boolean
): ReadonlyMap<string, DrawingProjection> {
  let marked: Map<string, DrawingProjection> | null = null;
  for (const [atomId, projection] of projections) {
    const layout = turnLayoutOf(projection, atoms?.get(atomId), applies);
    if (!layout) continue;
    marked ??= new Map(projections);
    marked.set(atomId, Object.freeze({ ...projection, ...layout }));
  }
  return marked ?? projections;
}

/**
 * The marked projections each part laid out with, so a reader that holds only the part (the
 * header and footer wrap of body text) sees the same turned layout. A drawing context sets
 * them when it marks a part; a new context for the part, after a mode change, replaces them.
 *
 * The last writer wins. Two layouts of one part object with different settings (for example
 * two compatibility modes at the same time) share one entry, and the header wrap reads the
 * marks of the layout that ran last. This is safe in one layout pass, because the pass marks
 * each part before it lays out body text. The part is the WeakMap key, so an entry goes away
 * with its part. An edit makes a new part object, and the context that lays it out marks it.
 */
const markedByPart = new WeakMap<OoxmlPart, ReadonlyMap<string, DrawingProjection>>();

/** Remember the marked projections of `part` (see {@link markedDrawingsOf}). */
export function rememberMarkedDrawings(
  part: OoxmlPart,
  projections: ReadonlyMap<string, DrawingProjection>
): void {
  markedByPart.set(part, projections);
}

/** The marked projections `part` last laid out with, if a drawing context marked it. */
export function markedDrawingsOf(
  part: OoxmlPart
): ReadonlyMap<string, DrawingProjection> | undefined {
  return markedByPart.get(part);
}

/** Whether a projection is a floating picture with a turn, which paints in its turned box. */
function paintsInTurnedBox(projection: DrawingProjection): boolean {
  return Boolean(projection.layoutTurn && projection.picture && projection.kind === 'anchored');
}

/** The turned box of an extent box: the width and height swapped about the same centre. */
export function turnedLayoutBox(box: LayoutBox): LayoutBox {
  return {
    x: box.x + (box.width - box.height) / 2,
    y: box.y + (box.height - box.width) / 2,
    width: box.height,
    height: box.width,
  };
}

/** The size of the box a float positions by: its extent, or its turned box. */
export function layoutBoxSize(
  projection: DrawingProjection,
  extent: Readonly<{ width: number; height: number }>
): { readonly width: number; readonly height: number } {
  return projection.turnLayout === 'turned'
    ? { width: extent.height, height: extent.width }
    : { width: extent.width, height: extent.height };
}

/**
 * How far below the top of the extent the box a float lays out by ends. A turned box keeps the
 * extent centre, so it ends half the two heights below the extent top.
 */
export function layoutBoxBottomBelowExtentTop(
  projection: DrawingProjection,
  extent: Readonly<{ width: number; height: number }>
): number {
  return (extent.height + layoutBoxSize(projection, extent).height) / 2;
}

/**
 * The leading edge, on one axis, of the box a float positions by. An aligned position aligns
 * that box (`place` takes its size). An offset places the extent, and the box keeps the extent
 * centre. Null when the position cannot resolve.
 */
export function layoutBoxEdge(
  place: (size: number) => number | null,
  aligned: boolean,
  extentSize: number,
  boxSize: number
): number | null {
  if (aligned) return place(boxSize);
  const extentEdge = place(extentSize);
  return extentEdge === null ? null : extentEdge + (extentSize - boxSize) / 2;
}

/**
 * A picture with a turn paints in the box its turned extent covers, about the extent centre: the
 * picture keeps its size and only turns. Null for a projection that paints in its extent box. An
 * inline picture at a right angle does where its room on the line is already the turned box
 * (`inlinePictureExtent`).
 */
export function turnedPicturePaintBox(
  projection: DrawingProjection,
  extentBox: LayoutBox
): LayoutBox | null {
  const degrees = paintsInTurnedBox(projection)
    ? projection.layoutTurn!.rotationDegrees
    : inlinePictureTilt(projection);
  if (degrees === null) return null;
  const { width, height } = turnedBoxSize(degrees, extentBox);
  return {
    x: extentBox.x + (extentBox.width - width) / 2,
    y: extentBox.y + (extentBox.height - height) / 2,
    width,
    height,
  };
}

/**
 * The painted area of a picture whose geometry is built in its turned box. The effect extent
 * (`wp:effectExtent`, 20.4.2.6) starts at the box the picture lays out by. Where that is the
 * extent, the effect extent already holds the turned box, so the area is the larger of the two on
 * each side.
 */
export function turnedPicturePaintBounds(
  projection: DrawingProjection,
  geometry: Pick<DrawingGeometry, 'contentBounds' | 'paintBounds' | 'effectInsets'>,
  extent: Readonly<{ anchorX: number; anchorY: number; extentWidth: number; extentHeight: number }>
): LayoutBox {
  if (projection.turnLayout === 'turned') return geometry.paintBounds;
  const { contentBounds: box, effectInsets: effect } = geometry;
  const x = Math.min(box.x, extent.anchorX - effect.left);
  const y = Math.min(box.y, extent.anchorY - effect.top);
  const right = Math.max(box.x + box.width, extent.anchorX + extent.extentWidth + effect.right);
  const bottom = Math.max(box.y + box.height, extent.anchorY + extent.extentHeight + effect.bottom);
  return Object.freeze({ x, y, width: right - x, height: bottom - y });
}

/**
 * The turn of an inline picture (`CT_Inline`, 20.4.2.8) from its box on the line, or null where it
 * fills that box. Nearer a quarter turn the box is already the turned one (`inlinePictureExtent`),
 * unless layout marked the picture to keep its extent.
 */
function inlinePictureTilt(projection: DrawingProjection): number | null {
  if (projection.kind !== 'inline' || !projection.picture || projection.groupPicture) return null;
  const degrees = projection.picture.transform.rotationDegrees;
  const tilt = takesTurnedRoom(projection, degrees) ? degrees - 90 : degrees;
  return tilt % 180 === 0 ? null : tilt;
}

/** The size of the upright box around a box that turns `degrees` about its centre. */
export function turnedBoxSize(
  degrees: number,
  size: Readonly<{ width: number; height: number }>
): { readonly width: number; readonly height: number } {
  // A quarter turn swaps the sides exactly: the cosine of 90° is not exactly 0 in floating point.
  const quarter = ((degrees % 180) + 180) % 180;
  const radians = (degrees * Math.PI) / 180;
  const cos = quarter === 90 ? 0 : quarter === 0 ? 1 : Math.abs(Math.cos(radians));
  const sin = quarter === 90 ? 1 : quarter === 0 ? 0 : Math.abs(Math.sin(radians));
  return {
    width: size.width * cos + size.height * sin,
    height: size.width * sin + size.height * cos,
  };
}

/**
 * The extent box of a float from the box its geometry was built in: a turned picture's
 * geometry is built in its paint box, about the same centre (`turnedPicturePaintBox`).
 */
export function floatExtentSize(
  projection: DrawingProjection,
  contentBounds: Readonly<{ width: number; height: number }>
): { readonly width: number; readonly height: number } {
  if (paintsInTurnedBox(projection)) {
    return {
      width: projection.extentEmu.cx / EMU_PER_POINT,
      height: projection.extentEmu.cy / EMU_PER_POINT,
    };
  }
  return { width: contentBounds.width, height: contentBounds.height };
}

/**
 * A wrapping polygon in page points, drawn on the unturned `extentBox`, turned with the float
 * about the extent centre: flips first, then the clockwise turn, as `a:xfrm` applies them.
 */
export function turnPolygonWithFloat(
  points: readonly DrawingPoint[],
  extentBox: LayoutBox,
  turn: FloatTurn
): readonly DrawingPoint[] {
  const cx = extentBox.x + extentBox.width / 2;
  const cy = extentBox.y + extentBox.height / 2;
  const radians = (turn.rotationDegrees * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  return Object.freeze(
    points.map((point) => {
      const x = (point.x - cx) * (turn.flipH ? -1 : 1);
      const y = (point.y - cy) * (turn.flipV ? -1 : 1);
      return Object.freeze({ x: cx + x * cos - y * sin, y: cy + x * sin + y * cos });
    })
  );
}
