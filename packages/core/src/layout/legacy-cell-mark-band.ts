// The band that an empty table cell mark clears beside a legacy VML shape.
//
// A `v:oval` (CT_Oval, ECMA-376 Part 4, §19.1.2.13) with a `w10:wrap` of `square` (CT_Wrap,
// §19.3.2.6) keeps 9 pt beside it unless its style names the distance. Its outline does not
// lower the mark. The shared projection states neither: it leaves an unnamed distance at zero
// and grows the shape by its outline. This band applies to the mark of a cell paragraph that
// holds only anchored objects, so text beside legacy shapes keeps the projected band.

import type { OoxmlNode } from '@docx-editor.dev/core/store';
import { isLegacyVmlAtom } from '../store/package/legacy-vml-projection.ts';
import { legacyLineReach } from '../store/package/legacy-vml-shapes.ts';
import { children, named, styleOf, VML } from '../store/package/legacy-vml-values.ts';
import { walkDrawingAtoms } from './drawing-inline-walk.ts';
import type { WrapExclusionInput } from './drawing-wrap.ts';

const SIDE_DISTANCE_PT = 9;
const CLOSED_SHAPES: ReadonlySet<string> = new Set(['oval', 'rect', 'roundrect']);

/** `input` as the empty mark of a cell reads it. A DrawingML object keeps its own band. */
export function legacyCellMarkBand(
  paragraph: OoxmlNode,
  atomId: string,
  input: WrapExclusionInput
): WrapExclusionInput {
  if (paragraph.kind === 'textValue') return input;
  let band = input;
  walkDrawingAtoms(paragraph, (node) => {
    if (node.id !== atomId || node.kind === 'textValue' || !isLegacyVmlAtom(node)) return;
    const shape = children(node).find((child) => !named(child, VML, 'shapetype'));
    if (!shape || shape.namespaceUri !== VML || !CLOSED_SHAPES.has(shape.localName)) return;
    // A text box already projects its 9 pt default and its authored size.
    if (children(shape).some((child) => named(child, VML, 'textbox'))) return;
    const style = styleOf(shape);
    const outline = 2 * (legacyLineReach(shape, true) ?? 0);
    const { contentBounds: box, wrapDistances: distances } = input;
    band = Object.freeze({
      ...input,
      contentBounds: { ...box, height: Math.max(0, box.height - outline) },
      wrapDistances: {
        ...distances,
        left: style?.has('mso-wrap-distance-left') ? distances.left : SIDE_DISTANCE_PT,
        right: style?.has('mso-wrap-distance-right') ? distances.right : SIDE_DISTANCE_PT,
      },
    });
  });
  return band;
}
