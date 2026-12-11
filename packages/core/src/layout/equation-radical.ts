// Geometry of an `m:rad` (ISO/IEC 29500-1 22.1.2.88): a radicand under a radical sign, with
// an optional degree (`m:deg`, 22.1.2.26).

import type {
  EquationGeometry,
  EquationRadicalGeometry,
  EquationRuleColor,
  EquationTextGeometry,
} from './equation-layout.ts';
import { growToInk } from './equation-delimiter.ts';
import { equationInk } from './equation-ink.ts';
import { box, shifted } from './equation-scripts.ts';
import type { TextMeasurer } from './semantic-records.ts';

// Radical metrics in ems of the structure size. The rule takes the default rule thickness of
// the default math face (2048 font units to the em). The gaps and the space above the rule
// take the values that MathML Core gives a math face without its own radical constants
// (https://w3c.github.io/mathml-core/#layout-constants-mathconstants).
/** The stroke of the rule over the radicand. */
const RADICAL_RULE_THICKNESS = 133 / 2048;
/** The least ink gap between the radicand and the rule, inline: 1.25 rule thicknesses. */
const RADICAL_VERTICAL_GAP = 1.25 * RADICAL_RULE_THICKNESS;
/** The top of lowercase letters in the default math face. */
const LOWERCASE_HEIGHT = 976 / 2048;
/** The same gap in a display equation: one rule thickness and a quarter of the x-height. */
const RADICAL_DISPLAY_VERTICAL_GAP = RADICAL_RULE_THICKNESS + LOWERCASE_HEIGHT / 4;
/** The space that the structure keeps above the rule. */
const RADICAL_EXTRA_ASCENDER = RADICAL_RULE_THICKNESS;

/**
 * Lay out `radicand` under `sign`, with `degree` before the sign. Offsets are in ems of the
 * structure size `em`.
 *
 * The rule keeps its gap from the ink of the radicand, not from its font box. Math faces
 * place the radical sign differently, and some hang it below the baseline, so only the ink
 * of the sign places it. The sign grows until its ink reaches from the lowest ink of the
 * radicand to the top of the rule. A sign that is already taller widens the gap by half of
 * its extra height, so that the radicand stays centred in the sign. The top of the sign ink
 * meets the top of the rule.
 */
export function layoutRadical(
  sign: EquationTextGeometry,
  radicand: EquationGeometry,
  degree: EquationGeometry | undefined,
  em: number,
  display: boolean,
  color: EquationRuleColor,
  measurer: TextMeasurer
): EquationRadicalGeometry {
  const thickness = RADICAL_RULE_THICKNESS * em;
  const gap = (display ? RADICAL_DISPLAY_VERTICAL_GAP : RADICAL_VERTICAL_GAP) * em;
  // Heights above the radicand baseline.
  const ink = equationInk(radicand, measurer);
  const needed = ink.ascent + gap + thickness;
  const grown = growToInk(sign, needed, -ink.descent, measurer);
  const signInk = equationInk(grown, measurer);
  const extra = Math.max(0, signInk.ascent + signInk.descent - (needed + ink.descent)) / 2;
  const ruleTop = needed + extra;
  // Offsets from the radicand baseline, downward.
  const signBaseline = signInk.ascent - ruleTop;
  const top = Math.min(-radicand.baseline, -(ruleTop + RADICAL_EXTRA_ASCENDER * em));
  const bottom = Math.max(
    radicand.box.height - radicand.baseline,
    signBaseline + signInk.descent,
    degree ? degree.box.height - ruleTop : Number.NEGATIVE_INFINITY
  );
  const baseline = -top;
  const signX = degree ? Math.max(0, degree.box.width * 0.65) : 0;
  const radicandX = signX + grown.box.width;
  return Object.freeze({
    kind: 'radical',
    sign: shifted(grown, signX, baseline + signBaseline - grown.baseline),
    radicand: shifted(radicand, radicandX, baseline - radicand.baseline),
    // The degree hangs from the top of the rule.
    ...(degree ? { degree: shifted(degree, 0, baseline - ruleTop) } : {}),
    bar: box(radicandX, baseline - ruleTop, radicand.box.width, thickness),
    box: box(0, 0, radicandX + radicand.box.width, bottom - top),
    baseline,
    ...color,
  });
}
