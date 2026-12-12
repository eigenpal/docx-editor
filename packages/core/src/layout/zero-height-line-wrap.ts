// Top-and-bottom wrapping around a floating object with no height.
//
// A floating DrawingML object (`wp:anchor`, CT_Anchor, ECMA-376 Part 1, 20.4.2.3) whose
// `wp:extent` (CT_PositiveSize2D, 20.4.2.7) has no height, such as a horizontal line, and whose
// `wp:effectExtent` (CT_EffectExtent, 20.4.2.6) adds nothing above or below it, keeps no text off
// its band under `wp:wrapTopAndBottom` (CT_WrapTopBottom, 20.4.2.20): text lines flow across it
// in every compatibility mode. A legacy VML shape with no height (`v:line`, Part 4,
// 19.1.2.12, with `w10:wrap` `type="topAndBottom"`, Part 4, 19.3.2.6) does the same in modes 11
// and 12 and in a document without a declared mode; mode 14 and modern modes keep text off it
// (`zeroHeightLegacyShapesWrap`).
//
// Layout gives such an object no wrap: it paints in front of the text and leaves the flow alone.
// The projection the editor reads keeps its authored wrap. A part over the drawing scan budget
// has no atom map (`drawingAtomIdentities`), so its objects keep their wrap.

import type { OoxmlNode, OoxmlPackage } from '@docx-editor.dev/core/store';
import type { DrawingProjection } from '../store/package/drawing-projection.ts';
import { settingsPartOf } from '../store/package/note-properties.ts';
import { compatibilityProfileFromSettings } from './compatibility/compatibility-profile.ts';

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

/** The projections with each top-and-bottom object of no height laid out without wrap. */
export function unwrapZeroHeightObjects(
  projections: ReadonlyMap<string, DrawingProjection>,
  atoms: ReadonlyMap<string, OoxmlNode> | null,
  legacyShapesWrap: boolean
): ReadonlyMap<string, DrawingProjection> {
  if (!atoms) return projections;
  let marked: Map<string, DrawingProjection> | null = null;
  for (const [atomId, projection] of projections) {
    if (!leavesFlow(projection, atoms.get(atomId), legacyShapesWrap)) continue;
    marked ??= new Map(projections);
    marked.set(atomId, Object.freeze({ ...projection, wrap: 'inFront' }));
  }
  return marked ?? projections;
}
