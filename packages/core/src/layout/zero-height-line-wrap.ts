// Top-and-bottom wrapping around a floating object with no height.
//
// A floating DrawingML object (`wp:anchor`, CT_Anchor, ECMA-376 Part 1, 20.4.2.3) whose
// `wp:extent` (CT_PositiveSize2D, 20.4.2.7) has no height, such as a horizontal line, and whose
// `wp:effectExtent` (CT_EffectExtent, 20.4.2.6) adds nothing above or below it, keeps no text off
// its band under `wp:wrapTopAndBottom` (CT_WrapTopBottom, 20.4.2.20): text lines flow across it
// in every compatibility mode. A legacy VML shape with no height and `w10:wrap`
// `type="topAndBottom"` (CT_Wrap, Part 4, 19.3.2.6) does the same in modes 11 and 12 and in a
// document without a declared mode; mode 14 and modern modes keep text off it
// (`zeroHeightLegacyShapesWrap`). A stroked horizontal `v:line` (CT_Line, Part 4, 19.1.2.12)
// also keeps text off part of its stroke, and a thick one does so in every mode
// (`strokedLineWrap`).
//
// Layout gives an object that text flows across no wrap: it paints in front of the text and
// leaves the flow alone. The projection the editor reads keeps its authored wrap. A part over
// the drawing scan budget has no atom map (`drawingAtomIdentities`), so its objects keep their
// wrap.

import type { OoxmlNode, OoxmlPackage } from '@docx-editor.dev/core/store';
import type { DrawingProjection } from '../store/package/drawing-projection.ts';
import { children, named, VML } from '../store/package/legacy-vml-values.ts';
import { settingsPartOf } from '../store/package/note-properties.ts';
import { compatibilityProfileFromSettings } from './compatibility/compatibility-profile.ts';

const EMU_PER_POINT = 12_700;

/** Whether a VML shape with no height keeps text off its top-and-bottom band in `pkg`. */
export function zeroHeightLegacyShapesWrap(pkg: OoxmlPackage): boolean {
  const settings = settingsPartOf(pkg);
  return compatibilityProfileFromSettings(settings?.root ?? null).has('zeroHeightLegacyShapesWrap');
}

function leavesFlow(
  projection: DrawingProjection,
  atom: OoxmlNode | undefined,
  legacyShapesWrap: boolean
): boolean {
  if (
    projection.kind !== 'anchored' ||
    projection.wrap !== 'topAndBottom' ||
    projection.extentEmu.cy !== 0
  )
    return false;
  // A VML shape is a `w:pict` run child; a DrawingML object is a `w:drawing`. Inside
  // `mc:AlternateContent` the projected branch decides.
  const source = projectedNode(atom, projection.drawingNodeId);
  if (!source || source.kind === 'textValue') return false;
  // Beneath `mc:Choice` the `w:drawing` is a generic node. An effect extent above or below
  // gives the object a band.
  if (source.kind === 'drawing' || source.localName === 'drawing')
    return projection.effectExtentEmu.top === 0 && projection.effectExtentEmu.bottom === 0;
  return source.localName === 'pict' && !legacyShapesWrap;
}

/** The node `id` in the run-level `atom`, within a few levels of markup compatibility wrappers. */
function projectedNode(atom: OoxmlNode | undefined, id: string, depth = 0): OoxmlNode | undefined {
  if (!atom || atom.id === id) return atom;
  if (depth > 3 || !('children' in atom)) return undefined;
  for (const child of atom.children) {
    const found = projectedNode(child, id, depth + 1);
    if (found) return found;
  }
  return undefined;
}

// With w10:wrap (CT_Wrap, ECMA-376 Part 4 §19.3.2.6), a horizontal
// v:shape (CT_Shape, §19.1.2.19) can have a positive height below one
// point. In mode 14 and later, clear at least one point below the
// top of the line. Only the layout copy gains clearance. Keep the paint
// extent, the stroke, and any authored distance below the shape.
function thinRuleWrap(
  projection: DrawingProjection,
  atom: OoxmlNode | undefined
): DrawingProjection | undefined {
  const wrap = projection.wrapGeometry;
  const height = projection.extentEmu.cy;
  const paths = projection.vectorShape?.subpathsEmu;
  if (
    projection.kind !== 'anchored' ||
    projection.wrap !== 'topAndBottom' ||
    !wrap ||
    height <= 0 ||
    height >= EMU_PER_POINT ||
    paths?.length !== 1 ||
    paths[0]?.length !== 2 ||
    paths[0][0]!.y !== paths[0][1]!.y
  )
    return undefined;
  const source = projectedNode(atom, projection.drawingNodeId);
  if (!source || source.kind === 'textValue' || source.localName !== 'pict') return undefined;
  return withClearanceBelow(projection, wrap, EMU_PER_POINT - height);
}

/**
 * The clearance below a stroked line of `strokeWidthEmu`, in whole points, or null when text
 * flows across the line. The standard gives no clearance. The weight rounds to whole points,
 * halves up, and text clears half of that, rounded up, and at least one point. Where legacy
 * shapes do not wrap, text clears one point less, and a line that rounds below two points
 * keeps no text off.
 */
function strokedLineClearancePt(strokeWidthEmu: number, legacyShapesWrap: boolean): number | null {
  const weight = Math.floor(strokeWidthEmu / EMU_PER_POINT + 0.5);
  const clearance = Math.max(1, Math.ceil(weight / 2));
  if (legacyShapesWrap) return clearance;
  return weight < 2 ? null : clearance - 1;
}

// A horizontal v:line (CT_Line, ECMA-376 Part 4 §19.1.2.12) has no height,
// but its v:stroke (CT_Stroke, §19.1.2.21) has a weight. With w10:wrap
// (CT_Wrap, §19.3.2.6) type="topAndBottom", text below clears part of that
// weight. Only the layout copy gains clearance, added to any authored
// distance below the line. The band still starts at the line.
function strokedLineWrap(
  projection: DrawingProjection,
  atom: OoxmlNode | undefined,
  legacyShapesWrap: boolean
): DrawingProjection | undefined {
  const wrap = projection.wrapGeometry;
  const stroke = projection.vectorShape;
  if (
    projection.kind !== 'anchored' ||
    projection.wrap !== 'topAndBottom' ||
    projection.extentEmu.cy !== 0 ||
    projection.hidden ||
    !wrap ||
    !stroke?.strokeHex ||
    stroke.strokeWidthEmu <= 0
  )
    return undefined;
  const clearance = strokedLineClearancePt(stroke.strokeWidthEmu, legacyShapesWrap);
  if (clearance === null) return undefined;
  const source = projectedNode(atom, projection.drawingNodeId);
  if (!source || source.kind === 'textValue' || source.localName !== 'pict') return undefined;
  if (!children(source).some((child) => named(child, VML, 'line'))) return undefined;
  return withClearanceBelow(projection, wrap, clearance * EMU_PER_POINT);
}

/** A layout copy of `projection` with `clearanceEmu` more wrap distance below it. */
function withClearanceBelow(
  projection: DrawingProjection,
  wrap: NonNullable<DrawingProjection['wrapGeometry']>,
  clearanceEmu: number
): DrawingProjection {
  const distances = wrap.distancesEmu;
  const distancesEmu = Object.freeze({ ...distances, bottom: distances.bottom + clearanceEmu });
  return Object.freeze({ ...projection, wrapGeometry: Object.freeze({ ...wrap, distancesEmu }) });
}

/** Apply top-and-bottom clearance to zero-height objects and thin horizontal rules. */
export function unwrapZeroHeightObjects(
  projections: ReadonlyMap<string, DrawingProjection>,
  atoms: ReadonlyMap<string, OoxmlNode> | null,
  legacyShapesWrap: boolean
): ReadonlyMap<string, DrawingProjection> {
  if (!atoms) return projections;
  let marked: Map<string, DrawingProjection> | null = null;
  for (const [atomId, projection] of projections) {
    const atom = atoms.get(atomId);
    const adjusted =
      strokedLineWrap(projection, atom, legacyShapesWrap) ??
      (leavesFlow(projection, atom, legacyShapesWrap)
        ? Object.freeze({ ...projection, wrap: 'inFront' as const })
        : legacyShapesWrap
          ? thinRuleWrap(projection, atom)
          : undefined);
    if (!adjusted) continue;
    marked ??= new Map(projections);
    marked.set(atomId, adjusted);
  }
  return marked ?? projections;
}
