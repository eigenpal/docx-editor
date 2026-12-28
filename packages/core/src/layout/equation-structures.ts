// Geometry of the OMML structures that place their parts with no rule of their own: equation
// arrays (ECMA-376 Part 1, 22.1.2.34), function apply (22.1.2.39), lower and upper limits
// (22.1.2.54, 22.1.2.56), accents (22.1.2.1), group characters (22.1.2.41), phantoms
// (22.1.2.81), and fractions of type skw, lin, and noBar (22.1.2.118). Each one is a row whose
// items sit at their own places, so paint, ink, and line extents need no new node kind.

import type {
  EquationFractionGeometry,
  EquationGeometry,
  EquationRowGeometry,
  EquationTextGeometry,
} from './equation-layout.ts';
import { equationInk, presetEquationInk } from './equation-ink.ts';
import { box, shifted } from './equation-scripts.ts';
import type { TextMeasurer } from './semantic-records.ts';

// Metrics in ems of the structure size, from the default math face (2048 font units to the em).
/** The space between a function name and its argument: a thin space. */
const FUNCTION_SPACE = 1 / 6;
/** The least ink gap between a base and a limit, an accent, or a group character. */
const STACK_GAP = 140 / 2048;
/** The baseline pitch of an equation array, as one matrix row with single spacing. */
const ARRAY_LINE_HEIGHT = 2401 / 2048;
/** The numerator rise and denominator drop of a skewed fraction. */
const SKEWED_NUMERATOR_RISE = 700 / 2048;
const SKEWED_DENOMINATOR_DROP = 200 / 2048;

/** A part to place, with the baseline offset it takes from the structure baseline. */
interface Placement {
  readonly node: EquationGeometry;
  readonly x: number;
  /** The part baseline, in points below the structure baseline. */
  readonly baselineY: number;
}

/**
 * A row whose items sit at their own places. The box holds every item; the baseline is the
 * structure baseline. Items keep their measured ink.
 */
function placed(parts: readonly Placement[], width?: number): EquationRowGeometry {
  let top = 0;
  let bottom = 0;
  let right = width ?? 0;
  for (const part of parts) {
    top = Math.min(top, part.baselineY - part.node.baseline);
    bottom = Math.max(bottom, part.baselineY - part.node.baseline + part.node.box.height);
    if (width === undefined) right = Math.max(right, part.x + part.node.box.width);
  }
  return Object.freeze({
    kind: 'row',
    items: Object.freeze(
      parts.map((part) => shifted(part.node, part.x, part.baselineY - part.node.baseline - top))
    ),
    box: box(0, 0, right, bottom - top),
    baseline: -top,
  });
}

/** A function name and its argument, with a thin space between them. */
export function layoutFunction(
  name: EquationGeometry,
  argument: EquationGeometry,
  em: number
): EquationRowGeometry {
  return placed([
    { node: name, x: 0, baselineY: 0 },
    { node: argument, x: name.box.width + FUNCTION_SPACE * em, baselineY: 0 },
  ]);
}

/**
 * A part centred on `base`, above or below it. Ink, not font boxes, keeps the gap, so a short
 * glyph sits close to the base. `base` keeps the structure baseline.
 */
function stacked(
  base: EquationGeometry,
  part: EquationGeometry,
  position: 'top' | 'bottom',
  em: number,
  measurer: TextMeasurer
): { readonly base: Placement; readonly part: Placement; readonly width: number } {
  const width = Math.max(base.box.width, part.box.width);
  const baseInk = equationInk(base, measurer);
  const partInk = equationInk(part, measurer);
  const gap = STACK_GAP * em;
  const baselineY =
    position === 'top'
      ? -(baseInk.ascent + gap + partInk.descent)
      : baseInk.descent + gap + partInk.ascent;
  return {
    base: { node: base, x: (width - base.box.width) / 2, baselineY: 0 },
    part: { node: part, x: (width - part.box.width) / 2, baselineY },
    width,
  };
}

/** A limit centred below or above its base (`m:limLow`, `m:limUpp`). */
export function layoutLimit(
  base: EquationGeometry,
  limit: EquationGeometry,
  position: 'lower' | 'upper',
  em: number,
  measurer: TextMeasurer
): EquationRowGeometry {
  const stack = stacked(base, limit, position === 'upper' ? 'top' : 'bottom', em, measurer);
  return placed([stack.base, stack.part], stack.width);
}

/**
 * The spacing form of a combining accent mark. A combining mark drawn alone sits on no base,
 * so the accent draws its spacing twin. Other characters draw as they are.
 */
const SPACING_ACCENTS: Readonly<Record<string, string>> = Object.freeze({
  '\u0300': '\u0060',
  '\u0301': '\u00b4',
  '\u0302': '\u02c6',
  '\u0303': '\u02dc',
  '\u0304': '\u00af',
  '\u0305': '\u203e',
  '\u0306': '\u02d8',
  '\u0307': '\u02d9',
  '\u0308': '\u00a8',
  '\u030a': '\u02da',
  '\u030c': '\u02c7',
  '\u20d0': '\u21bc',
  '\u20d1': '\u21c0',
  '\u20d6': '\u2190',
  '\u20d7': '\u2192',
  '\u20e1': '\u2194',
});

/** Accents that span their base: arrows and lines. */
const SPANNING_ACCENTS = new Set(['\u0305', '\u20d0', '\u20d1', '\u20d6', '\u20d7', '\u20e1']);

/** The character that an accent draws for the accent character `character`. */
export function accentGlyph(character: string): string {
  return Object.hasOwn(SPACING_ACCENTS, character) ? SPACING_ACCENTS[character]! : character;
}

/** `glyph` widened to `width`. A glyph that is already as wide keeps its size. */
function widened(glyph: EquationTextGeometry, width: number): EquationTextGeometry {
  if (!(glyph.box.width > 0) || width <= glyph.box.width) return glyph;
  return Object.freeze({
    ...glyph,
    box: box(glyph.box.x, glyph.box.y, width, glyph.box.height),
    stretch: Object.freeze({
      scale: 1,
      originY: glyph.baseline,
      horizontalScale: width / glyph.box.width,
    }),
  });
}

/** An accent character centred above its base (`m:acc`). */
export function layoutAccent(
  base: EquationGeometry,
  character: string,
  glyph: EquationTextGeometry,
  em: number,
  measurer: TextMeasurer
): EquationRowGeometry {
  const mark = SPANNING_ACCENTS.has(character) ? widened(glyph, base.box.width) : glyph;
  const stack = stacked(base, mark, 'top', em, measurer);
  return placed([stack.base, stack.part], stack.width);
}

/**
 * A group character stretched across its base (`m:groupChr`). The character sits above or
 * below the base (`m:pos`). With `m:vertJc`, the part on the side it names keeps the
 * structure baseline: the base when the character is on the other side, else the character.
 */
export function layoutGroupCharacter(
  base: EquationGeometry,
  glyph: EquationTextGeometry,
  position: 'top' | 'bottom',
  verticalJustification: 'top' | 'bottom',
  em: number,
  measurer: TextMeasurer
): EquationRowGeometry {
  const stack = stacked(base, widened(glyph, base.box.width), position, em, measurer);
  if (position !== verticalJustification) return placed([stack.base, stack.part], stack.width);
  const offset = stack.part.baselineY;
  return placed(
    [
      { ...stack.base, baselineY: -offset },
      { ...stack.part, baselineY: 0 },
    ],
    stack.width
  );
}

/**
 * A phantom (`m:phant`): the space of its body, drawn only when `show` is on. Zero width,
 * ascent, or descent takes that extent away from the space; the body still draws past it.
 * `m:transp` changes only spacing that this layout does not model.
 */
export function layoutPhantom(
  body: EquationGeometry,
  flags: {
    readonly show: boolean;
    readonly zeroWidth: boolean;
    readonly zeroAscent: boolean;
    readonly zeroDescent: boolean;
  },
  measurer: TextMeasurer
): EquationRowGeometry {
  const ascent = flags.zeroAscent ? 0 : body.baseline;
  const descent = flags.zeroDescent ? 0 : body.box.height - body.baseline;
  const geometry: EquationRowGeometry = Object.freeze({
    kind: 'row',
    items: flags.show
      ? Object.freeze([shifted(body, 0, ascent - body.baseline)])
      : Object.freeze([]),
    box: box(0, 0, flags.zeroWidth ? 0 : body.box.width, ascent + descent),
    baseline: ascent,
  });
  // The phantom stands for the ink of its body, hidden or not, less the zeroed extents. A
  // radical or delimiter around it then grows to that height (22.1.2.81, 22.1.2.96).
  const ink = equationInk(body, measurer);
  presetEquationInk(geometry, {
    ascent: flags.zeroAscent ? 0 : ink.ascent,
    descent: flags.zeroDescent ? 0 : ink.descent,
    ...(ink.fromFontBox ? { fromFontBox: true as const } : {}),
  });
  return geometry;
}

/** A fraction of type noBar: the stacked parts with no rule between them. */
export function withoutRule(fraction: EquationFractionGeometry): EquationFractionGeometry {
  return Object.freeze({
    ...fraction,
    bar: box(fraction.bar.x, fraction.bar.y + fraction.bar.height / 2, 0, 0),
  });
}

/**
 * A fraction of type lin or skw: the parts on one line around a slash. A linear fraction
 * keeps every part on the baseline. A skewed one raises the numerator and lowers the
 * denominator.
 */
export function layoutSlashedFraction(
  numerator: EquationGeometry,
  slash: EquationTextGeometry,
  denominator: EquationGeometry,
  type: 'lin' | 'skw',
  em: number
): EquationRowGeometry {
  const rise = type === 'skw' ? SKEWED_NUMERATOR_RISE * em : 0;
  const drop = type === 'skw' ? SKEWED_DENOMINATOR_DROP * em : 0;
  return placed([
    { node: numerator, x: 0, baselineY: -rise },
    { node: slash, x: numerator.box.width, baselineY: 0 },
    { node: denominator, x: numerator.box.width + slash.box.width, baselineY: drop },
  ]);
}

/**
 * Rows of an equation array (`m:eqArr`). Each row is a list of parts split at its ampersands.
 * In each row the odd ampersands are alignment points and the even ones are spacers, and each
 * row starts with an implied spacer (22.1.2.34). So every part before an alignment point is
 * set flush right in its column, and every part after one flush left. A row without an
 * ampersand is one part, so it sits flush right when another row has an alignment point. When
 * no row has an ampersand, the rows are centred. The structure baseline follows `m:baseJc`
 * (22.1.2.9).
 */
export function layoutEquationArray(
  rows: readonly (readonly EquationGeometry[])[],
  baseJustification: 'top' | 'center' | 'bottom',
  em: number,
  axis: number,
  measurer: TextMeasurer
): EquationRowGeometry {
  const columns = Math.max(...rows.map((row) => row.length));
  const widths: number[] = Array.from({ length: columns }, (_, column) =>
    Math.max(0, ...rows.map((row) => row[column]?.box.width ?? 0))
  );
  const starts: number[] = [];
  let x = 0;
  widths.forEach((width) => {
    starts.push(x);
    x += width;
  });
  const width = x;
  const pitch = ARRAY_LINE_HEIGHT * em;
  const baselines: number[] = [];
  rows.forEach((row, index) => {
    const ascent = Math.max(0, ...row.map((part) => part.baseline));
    if (index === 0) {
      baselines.push(ascent);
      return;
    }
    const previous = rows[index - 1]!;
    const descent = Math.max(0, ...previous.map((part) => part.box.height - part.baseline));
    baselines.push(baselines[index - 1]! + Math.max(pitch, descent + ascent));
  });
  const parts: Placement[] = [];
  let inkTop = Number.POSITIVE_INFINITY;
  let inkBottom = Number.NEGATIVE_INFINITY;
  rows.forEach((row, index) => {
    const rowWidth = row.reduce((sum, part) => sum + part.box.width, 0);
    row.forEach((part, column) => {
      const room = widths[column]! - part.box.width;
      const partX =
        columns === 1 ? (width - rowWidth) / 2 : starts[column]! + (column % 2 === 0 ? room : 0);
      parts.push({ node: part, x: partX, baselineY: baselines[index]! });
      const ink = equationInk(part, measurer);
      if (ink.ascent + ink.descent > 0) {
        inkTop = Math.min(inkTop, baselines[index]! - ink.ascent);
        inkBottom = Math.max(inkBottom, baselines[index]! + ink.descent);
      }
    });
  });
  const last = baselines.length - 1;
  const height =
    baselines[last]! + Math.max(0, ...rows[last]!.map((p) => p.box.height - p.baseline));
  if (!(inkTop <= inkBottom)) [inkTop, inkBottom] = [0, height];
  const baseline =
    baseJustification === 'top'
      ? baselines[0]!
      : baseJustification === 'bottom'
        ? baselines[last]!
        : Math.min(Math.max((inkTop + inkBottom) / 2 + axis, 0), height);
  return placed(
    parts.map((part) => ({ ...part, baselineY: part.baselineY - baseline })),
    width
  );
}
