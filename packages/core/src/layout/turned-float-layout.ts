// How a turned floating DrawingML shape positions and wraps text.
//
// A floating shape or text box (`wp:anchor`, ECMA-376 Part 1, 20.4.2.3) has its size in
// `wp:extent` (20.4.2.7) and its turn in `a:xfrm/@rot` (20.1.7.6). The shape paints in its
// extent and then turns about the extent centre. In compatibility mode 11, 14, and 15 and later
// (`w:compatSetting`, 17.15.3.4), a shape that turns between 45° and 135°, or between 225° and
// 315°, also lays out by its turned box: the box with the width and height of the extent swapped,
// about the same centre.
//
// - An aligned position (`wp:align`, 20.4.2.1 and 20.4.2.2) aligns the turned box.
// - An offset position (`wp:posOffset`) places the extent, which then turns about its centre.
// - Square and other wrapping (`wp:wrapSquare`, 20.4.2.17) keeps text off the turned box, with
//   the wrap distances as written.
//
// Any other turned floating DrawingML shape, and every one in mode 12 or without a declared
// mode, positions and wraps text by its unturned extent: only its paint turns.
//
// Legacy VML shapes and pictures keep their own rules.

import { quarterTurned } from '../store/package/drawing-group-transform.ts';
import type { DrawingProjection } from '../store/package/drawing-projection.ts';
import type { OoxmlNode } from '../store/package/ooxml-tree.ts';
import { isLegacyVmlAtom } from '../store/package/legacy-vml-projection.ts';
import type { LayoutBox } from './semantic-records.ts';

/** The clockwise turn of a floating DrawingML shape or text box, in degrees; 0 for none. */
function shapeTurnDegrees(projection: DrawingProjection): number {
  return (
    projection.textboxStory?.legacyFrame?.rotationDegrees ||
    projection.vectorShape?.rotationDegrees ||
    0
  );
}

/**
 * How a floating DrawingML shape or text box with a turn lays out, or null for a projection
 * that keeps its own rules: no turn, inline, a picture, or a legacy VML shape.
 */
function turnLayoutOf(
  projection: DrawingProjection,
  atom: OoxmlNode | undefined,
  applies: boolean
): 'turned' | 'extent' | null {
  if (projection.kind !== 'anchored' || projection.picture || projection.legacyGraphic) {
    return null;
  }
  if (!atom || isLegacyVmlAtom(atom)) return null;
  const turn = shapeTurnDegrees(projection);
  if (turn === 0) return null;
  return applies && quarterTurned(turn) ? 'turned' : 'extent';
}

/**
 * Mark how each turned floating DrawingML shape lays out: by its turned box when `applies` (the
 * document's compatibility mode lays quarter-turned floats out turned) and it turns nearer a
 * quarter turn, else by its extent. Other projections keep their identity.
 */
export function markTurnedFloats(
  projections: ReadonlyMap<string, DrawingProjection>,
  atoms: ReadonlyMap<string, OoxmlNode> | null,
  applies: boolean
): ReadonlyMap<string, DrawingProjection> {
  if (!atoms) return projections;
  let marked: Map<string, DrawingProjection> | null = null;
  for (const [atomId, projection] of projections) {
    const turnLayout = turnLayoutOf(projection, atoms.get(atomId), applies);
    if (!turnLayout) continue;
    marked ??= new Map(projections);
    marked.set(atomId, Object.freeze({ ...projection, turnLayout }));
  }
  return marked ?? projections;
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
