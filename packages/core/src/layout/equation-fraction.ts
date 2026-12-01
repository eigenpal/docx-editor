// Geometry of an `m:f` (ISO/IEC 29500-1 22.1.2.36): a numerator over a denominator.

import type { EquationFractionGeometry, EquationGeometry } from './equation-layout.ts';
import { EQUATION_DEFAULT_MATH_FONT } from '../store/package/omml-control-defaults.ts';
import { equationInk } from './equation-ink.ts';
import { box, shifted } from './equation-scripts.ts';
import type { TextMeasurer } from './semantic-records.ts';

// Stack metrics in ems of the structure size, from the math constants of the default math
// face (2048 font units to the em).
/** The height of the math axis, where fraction rules centre. */
const MATH_AXIS_HEIGHT = 585 / 2048;
/** The stroke of a fraction rule. */
const FRACTION_RULE_THICKNESS = 133 / 2048;
/** The least numerator baseline rise of an inline fraction. */
const FRACTION_NUMERATOR_SHIFT_UP = 1200 / 2048;
/** The least denominator baseline drop of an inline fraction. */
const FRACTION_DENOMINATOR_SHIFT_DOWN = 1030 / 2048;
/** The least ink gap between the numerator and the rule. */
const FRACTION_NUMERATOR_GAP_MIN = 133 / 2048;
/** The least ink gap between the rule and the denominator. */
const FRACTION_DENOMINATOR_GAP_MIN = 133 / 2048;

/** The typographic ascender and descender of the default math face, in ems. */
const MATH_FACE_TYPO_ASCENT = 1593 / 2048;
const MATH_FACE_TYPO_DESCENT = 455 / 2048;

/**
 * One part of a stacked structure, with its text boxes trimmed to the typographic ascender
 * and descender of the math face, without the line gap that its font box adds above. Text in
 * another face and other structures keep their boxes. Glyphs keep their baselines.
 */
export function stackPart(node: EquationGeometry): EquationGeometry {
  if (node.kind === 'text') {
    // The requested family, not the drawn face: a substitute keeps the trim, which only shrinks.
    if (
      node.runStyle?.fontFamily?.trim().toLowerCase() !== EQUATION_DEFAULT_MATH_FONT.toLowerCase()
    )
      return node;
    const ascent = Math.min(node.baseline, MATH_FACE_TYPO_ASCENT * node.fontSizePt);
    const descent = Math.min(
      node.box.height - node.baseline,
      MATH_FACE_TYPO_DESCENT * node.fontSizePt
    );
    return Object.freeze({
      ...node,
      box: box(node.box.x, node.box.y, node.box.width, ascent + descent),
      baseline: ascent,
    });
  }
  if (node.kind !== 'row' || node.items.length === 0) return node;
  const items = node.items.map(stackPart);
  const baseline = Math.max(...items.map((item) => item.baseline));
  const descent = Math.max(...items.map((item) => item.box.height - item.baseline));
  return Object.freeze({
    ...node,
    items: Object.freeze(items.map((item) => shifted(item, item.box.x, baseline - item.baseline))),
    box: box(node.box.x, node.box.y, node.box.width, baseline + descent),
    baseline,
  });
}

/**
 * A fraction in a display equation. Display style is not modelled yet: its parts take the
 * inline part size, and the fraction keeps the earlier padded placement, with full font boxes
 * for the parts and fixed gaps around the rule. The inline typographic trim would make a
 * display fraction shorter still, so it waits for display style.
 */
export function displayFraction(
  numerator: EquationGeometry,
  denominator: EquationGeometry,
  em: number
): EquationFractionGeometry {
  const pad = Math.max(0.75, em * 0.08);
  const gap = Math.max(0.75, em * 0.08);
  const thickness = Math.max(0.6, em * 0.055);
  const width = Math.max(numerator.box.width, denominator.box.width) + pad * 2;
  const barY = numerator.box.height + gap;
  const denominatorY = barY + thickness + gap;
  const height = denominatorY + denominator.box.height;
  return Object.freeze({
    kind: 'fraction',
    numerator: shifted(numerator, (width - numerator.box.width) / 2, 0),
    denominator: shifted(denominator, (width - denominator.box.width) / 2, denominatorY),
    bar: box(pad / 2, barY, width - pad, thickness),
    box: box(0, 0, width, height),
    baseline: Math.min(height, barY + thickness / 2 + em * 0.22),
  });
}

/**
 * A fraction in an inline equation. The rule is centred on the math axis. Each part sits at
 * least a fixed shift from the baseline, and further when its ink would come closer to the
 * rule than the minimum gap. The parts reach their typographic extents, and the rule spans the
 * wider part. `em` is the structure size.
 */
export function layoutInlineFraction(
  numerator: EquationGeometry,
  denominator: EquationGeometry,
  em: number,
  color: { readonly ruleColor?: string },
  measurer: TextMeasurer
): EquationFractionGeometry {
  const axis = MATH_AXIS_HEIGHT * em;
  const thickness = FRACTION_RULE_THICKNESS * em;
  const numeratorShift = Math.max(
    FRACTION_NUMERATOR_SHIFT_UP * em,
    axis +
      thickness / 2 +
      FRACTION_NUMERATOR_GAP_MIN * em +
      equationInk(numerator, measurer).descent
  );
  const denominatorShift = Math.max(
    FRACTION_DENOMINATOR_SHIFT_DOWN * em,
    FRACTION_DENOMINATOR_GAP_MIN * em +
      thickness / 2 -
      axis +
      equationInk(denominator, measurer).ascent
  );
  const baseline = Math.max(numeratorShift + numerator.baseline, axis + thickness / 2);
  const height =
    baseline +
    Math.max(
      denominatorShift + denominator.box.height - denominator.baseline,
      thickness / 2 - axis
    );
  const width = Math.max(numerator.box.width, denominator.box.width);
  return Object.freeze({
    kind: 'fraction',
    numerator: shifted(
      numerator,
      (width - numerator.box.width) / 2,
      baseline - numeratorShift - numerator.baseline
    ),
    denominator: shifted(
      denominator,
      (width - denominator.box.width) / 2,
      baseline + denominatorShift - denominator.baseline
    ),
    bar: box(0, baseline - axis - thickness / 2, width, thickness),
    box: box(0, 0, width, height),
    baseline,
    ...color,
  });
}
