// Geometry of an `m:nary` (ISO/IEC 29500-1 22.1.2.70): an operator with limits and a body.

import type { EquationExpression } from '@docx-editor.dev/core/store';
import type {
  EquationGeometry,
  EquationNaryGeometry,
  EquationTextGeometry,
} from './equation-layout.ts';
import { equationInk, isInvisibleEquationText } from './equation-ink.ts';
import { attachScripts, box, naryLimitsBeside, shifted } from './equation-scripts.ts';
import type { TextMeasurer } from './semantic-records.ts';

type NaryExpression = Extract<EquationExpression, { readonly kind: 'nary' }>;

// Limit and script offsets of a grown operator, in ems of the structure size, from the math
// constants of the default math face (2048 font units to the em).
/** The least rise of the upper limit baseline above the operator ink. */
const UPPER_LIMIT_BASELINE_RISE_MIN = 500 / 2048;
/** The least ink gap between the operator and the upper limit. */
const UPPER_LIMIT_GAP_MIN = 133 / 2048;
/** The least drop of the lower limit baseline below the operator ink. */
const LOWER_LIMIT_BASELINE_DROP_MIN = 1240 / 2048;
/** The least ink gap between the operator and the lower limit. */
const LOWER_LIMIT_GAP_MIN = 133 / 2048;
/** How far a superscript baseline may sit below the top of the operator ink. */
const SUPERSCRIPT_BASELINE_DROP_MAX = 460 / 2048;
/** The least superscript baseline rise. */
const SUPERSCRIPT_SHIFT_UP = 750 / 2048;
/** The least gap between the superscript ink and the baseline. */
const SUPERSCRIPT_BOTTOM_MIN = 239 / 2048;
/** The least drop of the subscript baseline below the bottom of the operator ink. */
const SUBSCRIPT_BASELINE_DROP_MIN = 320 / 2048;
/** The least subscript baseline drop. */
const SUBSCRIPT_SHIFT_DOWN = 418 / 2048;
/** How high the top of a subscript's ink may reach above the baseline. */
const SUBSCRIPT_TOP_MAX = 760 / 2048;
/** The least ink gap between a superscript and a subscript of one base. */
const SUB_SUPERSCRIPT_GAP_MIN = 300 / 2048;
/** How high a superscript bottom may rise to open the gap above a subscript. */
const SUPERSCRIPT_BOTTOM_MAX_WITH_SUBSCRIPT = 765 / 2048;

/** The share of the operand height that a grown operator must cover. */
const GROWN_COVERAGE = 0.91;

/**
 * The heights, in ems of the operator size, that a grown operator takes: the ink heights of
 * the larger glyph variants of the default math face. `narrow` operators keep a narrower
 * shape as they grow, as integrals do. An `extensible` operator grows past its largest
 * height to any operand height.
 */
interface GrownHeights {
  readonly heights: readonly number[];
  readonly narrow?: true;
  readonly extensible?: true;
}

const LARGE: GrownHeights = Object.freeze({ heights: [2311, 3910, 5910, 8590].map(em) });
const LARGE_SHORT: GrownHeights = Object.freeze({ heights: [2310, 3910].map(em) });
const SMALL: GrownHeights = Object.freeze({ heights: [2330, 3930].map(em) });
const INTEGRAL: GrownHeights = Object.freeze({
  heights: [2768, 4405, 6582, 9459].map(em),
  narrow: true,
  extensible: true,
});
const MULTIPLE_INTEGRAL: GrownHeights = Object.freeze({
  heights: [2768, 4405, 6582].map(em),
  narrow: true,
});

function em(units: number): number {
  return units / 2048;
}

/** The operators that grow. Another operator keeps its size, as it has no larger glyphs. */
const GROWN_HEIGHTS: ReadonlyMap<string, GrownHeights> = new Map([
  ['∑', LARGE],
  ['∏', LARGE],
  ['∐', LARGE],
  ['⨇', LARGE_SHORT],
  ['⨈', LARGE_SHORT],
  ['∫', INTEGRAL],
  ...['∬', '∭', '∮', '∯', '∰', '∱', '∲', '∳'].map(
    (operator) => [operator, MULTIPLE_INTEGRAL] as const
  ),
  ...['⋀', '⋁', '⋂', '⋃', '⨀', '⨁', '⨂', '⨃', '⨄', '⨅', '⨆', '⨉'].map(
    (operator) => [operator, SMALL] as const
  ),
]);

/**
 * The parts that draw, with the content of a hidden limit moved. `m:subHide` (22.1.2.113) and
 * `m:supHide` (22.1.2.115) say that a limit does not appear, so an empty hidden limit takes no
 * space. The subclauses leave content in a hidden limit open. This layout draws it
 * at the next place that shows, in source order: the upper limit, then the body.
 */
export function shownNaryParts(expression: NaryExpression): {
  readonly body: EquationExpression;
  readonly lower?: EquationExpression;
  readonly upper?: EquationExpression;
} {
  const { body, lowerLimit: lower, upperLimit: upper } = expression;
  const hideLower = expression.lowerLimitHidden === true;
  const hideUpper = expression.upperLimitHidden === true;
  if (!hideLower && !hideUpper) {
    return { body, ...(lower ? { lower } : {}), ...(upper ? { upper } : {}) };
  }
  const moved = hideLower ? lower : undefined;
  if (hideUpper) {
    return { body: join([moved, upper, body])!, ...(!hideLower && lower ? { lower } : {}) };
  }
  const shownUpper = join([moved, upper]);
  return { body, ...(shownUpper ? { upper: shownUpper } : {}) };
}

/** The parts in one row, in order, with the items of each row part in place of the part. */
function join(parts: readonly (EquationExpression | undefined)[]): EquationExpression | undefined {
  const present = parts.filter((part): part is EquationExpression => part !== undefined);
  if (present.length <= 1) return present[0];
  return Object.freeze({
    kind: 'row',
    items: Object.freeze(present.flatMap((part) => (part.kind === 'row' ? part.items : [part]))),
  });
}

/** The laid-out parts of one n-ary structure. */
export interface NaryParts {
  /** The operator at its own size. */
  readonly operator: EquationTextGeometry;
  /** The operator drawn `factor` times as large. */
  readonly operatorAt: (factor: number) => EquationTextGeometry;
  /** The font size, in points, that the operator glyph has in text. */
  readonly operatorSizePt: number;
  readonly body: EquationGeometry;
  readonly lower?: EquationGeometry;
  readonly upper?: EquationGeometry;
}

/** Sizes, in points, of one n-ary structure. */
export interface NaryMetrics {
  /** The structure size, which sizes the limit offsets. */
  readonly em: number;
  /** The height of the math axis above the baseline. */
  readonly axis: number;
  /** The gap between the operator and the body, and between a limit and the operator. */
  readonly gap: number;
  readonly display: boolean;
}

/**
 * Lay out an operator, its limits, and its body. With `m:grow` (22.1.2.43) the operator grows
 * vertically to the height of its operand ink, centred on the math axis, and the limits keep
 * their clearances from its ink.
 */
export function layoutNary(
  expression: NaryExpression,
  parts: NaryParts,
  metrics: NaryMetrics,
  measurer: TextMeasurer
): EquationNaryGeometry {
  const beside = naryLimitsBeside(expression, metrics.display);
  const grown = expression.grow
    ? grownOperator(expression.operator, parts, metrics.axis, measurer)
    : null;
  if (grown) return placeGrown(grown, parts, metrics, beside, measurer);
  return beside ? placeBeside(parts, metrics, measurer) : placeStacked(parts, metrics, measurer);
}

/**
 * The operator grown to the operand height, or null when it keeps its own size. The operator
 * takes the smallest larger height that covers the operand ink, or its largest height. An
 * integral also grows past its largest height, and keeps a narrow shape: it widens by the
 * square root of the growth.
 */
function grownOperator(
  operator: string,
  parts: NaryParts,
  axis: number,
  measurer: TextMeasurer
): EquationTextGeometry | null {
  const family = GROWN_HEIGHTS.get(operator);
  if (!family) return null;
  const ink = equationInk(parts.operator, measurer);
  const bodyInk = equationInk(parts.body, measurer);
  if (ink.fromFontBox || bodyInk.fromFontBox) return null;
  const natural = ink.ascent + ink.descent;
  // The operand height counts evenly above and below the math axis, where the grown operator
  // centres, and the operator may fall a little short of it.
  const target = 2 * Math.max(bodyInk.ascent - axis, bodyInk.descent + axis) * GROWN_COVERAGE;
  if (!(natural > 0) || target <= natural) return null;
  const heights = family.heights
    .map((height) => height * parts.operatorSizePt)
    .filter((height) => height > natural);
  const height =
    heights.find((candidate) => candidate >= target) ??
    (family.extensible ? target : heights[heights.length - 1]);
  if (height === undefined) return null;
  const growth = height / natural;
  const scaled = parts.operatorAt(family.narrow ? Math.sqrt(growth) : growth);
  const scaledInk = equationInk(scaled, measurer);
  const stretch = height / (scaledInk.ascent + scaledInk.descent);
  // A narrow operator, or a size rounded down, makes up the rest of the height vertically.
  return stretch > 1 + 1e-6
    ? Object.freeze({
        ...scaled,
        stretch: Object.freeze({ scale: stretch, originY: scaled.baseline }),
      })
    : scaled;
}

/** The part holds no visible text, such as a limit with an empty `m:t`. */
function drawsNothing(node: EquationGeometry): boolean {
  if (node.kind === 'row') return node.items.every(drawsNothing);
  return node.kind === 'text' && (node.text === '' || isInvisibleEquationText(node.text));
}

/** One part placed with its baseline at `rise` points above the structure baseline. */
interface Placed {
  readonly node: EquationGeometry;
  readonly x: number;
  readonly rise: number;
}

function assemble(
  placed: readonly Placed[],
  inkTop: number,
  inkBottom: number,
  width: number,
  slots: { readonly operator: Placed; readonly body: Placed; lower?: Placed; upper?: Placed }
): EquationNaryGeometry {
  let ascent = inkTop;
  let descent = -inkBottom;
  for (const { node, rise } of placed) {
    ascent = Math.max(ascent, rise + node.baseline);
    descent = Math.max(descent, node.box.height - node.baseline - rise);
  }
  const at = <T extends EquationGeometry>({ node, x, rise }: Placed): T =>
    shifted(node as T, x, ascent - rise - node.baseline);
  return Object.freeze({
    kind: 'nary',
    operator: at<EquationTextGeometry>(slots.operator),
    body: at(slots.body),
    ...(slots.lower ? { lowerLimit: at(slots.lower) } : {}),
    ...(slots.upper ? { upperLimit: at(slots.upper) } : {}),
    box: box(0, 0, width, ascent + descent),
    baseline: ascent,
  });
}

/** Stacked limits centred over and under an operator whose ink spans `[inkBottom, inkTop]`. */
function stackedLimitPlacement(
  operatorWidth: number,
  inkTop: number,
  inkBottom: number,
  lower: EquationGeometry | undefined,
  upper: EquationGeometry | undefined,
  lowerInk: ReturnType<typeof equationInk> | null,
  upperInk: ReturnType<typeof equationInk> | null,
  em: number
) {
  // The limits keep a gap from the ink, and their baselines keep a least distance from it.
  const upperRise =
    inkTop +
    Math.max(
      UPPER_LIMIT_BASELINE_RISE_MIN * em,
      UPPER_LIMIT_GAP_MIN * em + (upperInk?.descent ?? 0)
    );
  const lowerRise =
    inkBottom -
    Math.max(
      LOWER_LIMIT_BASELINE_DROP_MIN * em,
      LOWER_LIMIT_GAP_MIN * em + (lowerInk?.ascent ?? 0)
    );
  const width = Math.max(operatorWidth, lower?.box.width ?? 0, upper?.box.width ?? 0);
  return {
    width,
    operatorX: (width - operatorWidth) / 2,
    lowerX: (width - (lower?.box.width ?? 0)) / 2,
    upperX: (width - (upper?.box.width ?? 0)) / 2,
    lowerRise,
    upperRise,
  };
}

/**
 * Limits to the right of an operator whose ink spans `[inkBottom, inkTop]`, as the scripts of
 * a large operator: the upper limit hangs from the top of the ink and the lower limit from its
 * bottom, so tall operators spread their limits apart (`m:limLoc` subSup, ST_LimLoc,
 * 22.1.2.53). The limits keep the least script shifts and an ink gap between them.
 */
function besideLimitPlacement(
  operatorWidth: number,
  inkTop: number,
  inkBottom: number,
  lower: EquationGeometry | undefined,
  upper: EquationGeometry | undefined,
  lowerInk: ReturnType<typeof equationInk> | null,
  upperInk: ReturnType<typeof equationInk> | null,
  em: number,
  keepUnderTop: boolean
) {
  // The upper limit baseline sits a fixed drop below the top of the operator ink. Beside an
  // operator at its own size it sits lower when the limit's own ink would reach past that top.
  // A font box says nothing about ink.
  const upperTop = upperInk && !upperInk.fromFontBox ? upperInk.ascent : 0;
  const drop = SUPERSCRIPT_BASELINE_DROP_MAX * em;
  let upperRise = Math.max(
    keepUnderTop ? Math.min(inkTop - drop, inkTop - upperTop) : inkTop - drop,
    SUPERSCRIPT_SHIFT_UP * em,
    (upperInk?.descent ?? 0) + SUPERSCRIPT_BOTTOM_MIN * em
  );
  let lowerDrop = Math.max(
    SUBSCRIPT_BASELINE_DROP_MIN * em - inkBottom,
    SUBSCRIPT_SHIFT_DOWN * em,
    (lowerInk?.ascent ?? 0) - SUBSCRIPT_TOP_MAX * em
  );
  if (upperInk && lowerInk) {
    // The upper limit rises first, up to a limit, and the lower limit drops for the rest.
    const upperBottom = upperRise - upperInk.descent;
    const missing = SUB_SUPERSCRIPT_GAP_MIN * em - (upperBottom - (lowerInk.ascent - lowerDrop));
    if (missing > 0) {
      const raised = Math.min(
        missing,
        Math.max(0, SUPERSCRIPT_BOTTOM_MAX_WITH_SUBSCRIPT * em - upperBottom)
      );
      upperRise += raised;
      lowerDrop += missing - raised;
    }
  }
  const scriptX = operatorWidth + Math.max(0.4, em * 0.04);
  return {
    width:
      lower || upper
        ? scriptX + Math.max(lower?.box.width ?? 0, upper?.box.width ?? 0)
        : operatorWidth,
    lowerX: scriptX,
    upperX: scriptX,
    lowerRise: -lowerDrop,
    upperRise,
  };
}

function placeGrown(
  operator: EquationTextGeometry,
  parts: NaryParts,
  metrics: NaryMetrics,
  beside: boolean,
  measurer: TextMeasurer
): EquationNaryGeometry {
  const { em, gap } = metrics;
  const ink = equationInk(operator, measurer);
  // The operator ink centres on the math axis.
  const rise = metrics.axis - (ink.ascent - ink.descent) / 2;
  const inkTop = rise + ink.ascent;
  const inkBottom = rise - ink.descent;
  const { lower, upper, body } = parts;
  const lowerInk = lower ? equationInk(lower, measurer) : null;
  const upperInk = upper ? equationInk(upper, measurer) : null;
  let operatorX = 0;
  let lowerX = 0;
  let upperX = 0;
  let lowerRise = 0;
  let upperRise = 0;
  let width: number;
  if (beside) {
    ({ width, lowerX, upperX, lowerRise, upperRise } = besideLimitPlacement(
      operator.box.width,
      inkTop,
      inkBottom,
      lower,
      upper,
      lowerInk,
      upperInk,
      em,
      false
    ));
  } else {
    ({ width, operatorX, lowerX, upperX, lowerRise, upperRise } = stackedLimitPlacement(
      operator.box.width,
      inkTop,
      inkBottom,
      lower,
      upper,
      lowerInk,
      upperInk,
      em
    ));
  }
  const slots = {
    operator: { node: operator, x: operatorX, rise },
    body: { node: body, x: width + gap, rise: 0 },
    ...(lower ? { lower: { node: lower, x: lowerX, rise: lowerRise } } : {}),
    ...(upper ? { upper: { node: upper, x: upperX, rise: upperRise } } : {}),
  };
  // The grown operator claims its ink, not its font box, which reaches far past the ink at a
  // large size.
  const { operator: _operator, ...others } = slots;
  return Object.freeze({
    ...assemble(Object.values(others), inkTop, inkBottom, width + gap + body.box.width, slots),
    grown: true as const,
  });
}

/**
 * Limits to the right of an operator at its own size. A display operator centres on the math
 * axis and places them from its ink, as a large operator does. An inline operator, or one without glyph ink, places them as
 * the subscript and superscript of a text base.
 */
function placeBeside(
  parts: NaryParts,
  metrics: NaryMetrics,
  measurer: TextMeasurer
): EquationNaryGeometry {
  const { operator, body, lower, upper } = parts;
  const opInk = metrics.display ? equationInk(operator, measurer) : null;
  if (opInk && !opInk.fromFontBox) {
    // The operator ink centres on the math axis, as it does with limits below and above.
    const rise = metrics.axis - (opInk.ascent - opInk.descent) / 2;
    const inkTop = rise + opInk.ascent;
    const inkBottom = rise - opInk.descent;
    // A limit without text, such as an empty `m:sup`, draws nothing, so it neither moves the
    // other limit nor makes the line taller. It stays in the structure, on its baseline.
    const drawnLower = lower && !drawsNothing(lower) ? lower : undefined;
    const drawnUpper = upper && !drawsNothing(upper) ? upper : undefined;
    const placement = besideLimitPlacement(
      operator.box.width,
      inkTop,
      inkBottom,
      drawnLower,
      drawnUpper,
      drawnLower ? equationInk(drawnLower, measurer) : null,
      drawnUpper ? equationInk(drawnUpper, measurer) : null,
      metrics.em,
      true
    );
    const lowerSlot = lower && {
      node: lower,
      x: placement.lowerX,
      rise: drawnLower ? placement.lowerRise : 0,
    };
    const upperSlot = upper && {
      node: upper,
      x: placement.upperX,
      rise: drawnUpper ? placement.upperRise : 0,
    };
    const bodySlot = { node: body, x: placement.width + metrics.gap, rise: 0 };
    // The operator claims its ink, as it does with limits below and above.
    const extents = [
      bodySlot,
      ...(lowerSlot ? [lowerSlot] : []),
      ...(upperSlot ? [upperSlot] : []),
    ];
    return assemble(extents, inkTop, inkBottom, placement.width + metrics.gap + body.box.width, {
      operator: { node: operator, x: 0, rise },
      body: bodySlot,
      ...(lowerSlot ? { lower: lowerSlot } : {}),
      ...(upperSlot ? { upper: upperSlot } : {}),
    });
  }
  const scripted = attachScripts(operator, lower, upper, metrics.em, measurer);
  const bodyX = scripted.box.width + metrics.gap;
  const top = Math.max(scripted.baseline, body.baseline);
  const bottom = Math.max(scripted.box.height - scripted.baseline, body.box.height - body.baseline);
  const y = top - scripted.baseline;
  const moved = <T extends EquationGeometry>(node: T) => shifted(node, node.box.x, node.box.y + y);
  return Object.freeze({
    kind: 'nary',
    operator: moved(scripted.base as EquationTextGeometry),
    body: shifted(body, bodyX, top - body.baseline),
    ...(scripted.subscript ? { lowerLimit: moved(scripted.subscript) } : {}),
    ...(scripted.superscript ? { upperLimit: moved(scripted.superscript) } : {}),
    box: box(0, 0, bodyX + body.box.width, top + bottom),
    baseline: top,
  });
}

/**
 * Limits below and above an operator at its own size (`m:nary`, CT_Nary, ISO/IEC 29500-1
 * 22.1.2.70; `m:limLoc`, CT_LimLoc, ST_LimLoc, 22.1.2.53). Uses ink clearances when the
 * measurer reports glyph ink, and falls back to non-overlapping font boxes otherwise.
 */
function placeStacked(
  parts: NaryParts,
  metrics: NaryMetrics,
  measurer: TextMeasurer
): EquationNaryGeometry {
  const { operator, body, lower, upper } = parts;
  const { em, gap } = metrics;
  const opInk = equationInk(operator, measurer);
  if (!opInk.fromFontBox) {
    const rise = metrics.axis - (opInk.ascent - opInk.descent) / 2;
    const inkTop = rise + opInk.ascent;
    const inkBottom = rise - opInk.descent;
    const lowerInk = lower ? equationInk(lower, measurer) : null;
    const upperInk = upper ? equationInk(upper, measurer) : null;
    const { width, operatorX, lowerX, upperX, lowerRise, upperRise } = stackedLimitPlacement(
      operator.box.width,
      inkTop,
      inkBottom,
      lower,
      upper,
      lowerInk,
      upperInk,
      em
    );
    const slots = {
      operator: { node: operator, x: operatorX, rise },
      body: { node: body, x: width + gap, rise: 0 },
      ...(lower ? { lower: { node: lower, x: lowerX, rise: lowerRise } } : {}),
      ...(upper ? { upper: { node: upper, x: upperX, rise: upperRise } } : {}),
    };
    const { operator: _operator, ...others } = slots;
    return assemble(Object.values(others), inkTop, inkBottom, width + gap + body.box.width, slots);
  }
  const operatorWidth = Math.max(operator.box.width, lower?.box.width ?? 0, upper?.box.width ?? 0);
  const upperHeight = upper ? upper.box.height + gap : 0;
  const operatorY = upperHeight;
  const rawBaseline = operatorY + operator.baseline;
  const lowerY = operatorY + operator.box.height + (lower ? gap : 0);
  const bodyX = operatorWidth + gap;
  const bodyY = rawBaseline - body.baseline;
  const minTop = Math.min(0, operatorY, bodyY, lower ? lowerY : 0);
  const shiftY = -minTop;
  const baseline = rawBaseline + shiftY;
  const height =
    Math.max(
      operatorY + operator.box.height,
      lower ? lowerY + lower.box.height : 0,
      bodyY + body.box.height
    ) + shiftY;
  return Object.freeze({
    kind: 'nary',
    operator: shifted(operator, (operatorWidth - operator.box.width) / 2, operatorY + shiftY),
    body: shifted(body, bodyX, bodyY + shiftY),
    ...(lower
      ? { lowerLimit: shifted(lower, (operatorWidth - lower.box.width) / 2, lowerY + shiftY) }
      : {}),
    ...(upper ? { upperLimit: shifted(upper, (operatorWidth - upper.box.width) / 2, shiftY) } : {}),
    box: box(0, 0, bodyX + body.box.width, height),
    baseline,
  });
}
