// Deterministic DOM-free geometry for the bounded equation expression tree.

import type { EquationExpression, OmmlEquationProjection } from '@docx-editor.dev/core/store';
import { measureDisplayText, withFontFamily, type ResolvedRunStyle } from './run-style.ts';
import type { LayoutBox, TextMeasurer } from './semantic-records.ts';
import { equationDisplayText } from './equation-display-text.ts';
import { equationFormatKerningMinPt } from '../store/package/omml-run-format.ts';
import { equationRunPaint } from './equation-run-paint.ts';
import { equationInk } from './equation-ink.ts';
import { equationPaintBox } from './equation-paint-box.ts';
import { fitEquationLineExtent, type EquationTextBand } from './equation-line-extent.ts';
import { attachScripts, box, shifted } from './equation-scripts.ts';
import { layoutNary, shownNaryParts } from './equation-nary.ts';
import { layoutBorderBox } from './equation-border-box.ts';
import { displayFraction, layoutInlineFraction, stackPart } from './equation-fraction.ts';
import {
  layoutDelimiter,
  type EquationDelimiterGeometry,
  type EquationStretch,
} from './equation-delimiter.ts';
import { layoutMatrix, type EquationMatrixGeometry } from './equation-matrix.ts';
import { layoutRadical } from './equation-radical.ts';
import { equationArrayParts } from '../store/package/omml-equation-structures.ts';
import {
  accentGlyph,
  layoutAccent,
  layoutEquationArray,
  layoutFunction,
  layoutGroupCharacter,
  layoutLimit,
  layoutPhantom,
  layoutSlashedFraction,
  withoutRule,
} from './equation-structures.ts';
import { equationAtomSpaces, equationTextHasOperators } from './equation-spacing.ts';
import {
  argumentAtoms,
  collectLeaves,
  leavesOf,
  splitPieces,
  textSizePt,
  type ArgumentPieces,
} from './equation-argument-atoms.ts';

// Script and stack metrics in ems of the structure size, from the math constants of the
// default math face (2048 font units to the em).
/** Scripts, fraction parts, and limits draw at 73% of their base size. */
const SCRIPT_SCALE = 0.73;
/** A script inside a script, fraction part, or limit draws at 60%, at every deeper level too. */
const SCRIPT_SCRIPT_SCALE = 0.6;
/** The stroke of an upper or lower bar. */
const BAR_RULE_THICKNESS = 133 / 2048;
/** The gap between a bar and the ink of its body. */
const BAR_VERTICAL_GAP = 345 / 2048;
/** The space a bar reserves on its outer side. */
const BAR_EXTRA_SPACE = 133 / 2048;
/** The height of the math axis, where fraction rules and operators centre. */
const MATH_AXIS_HEIGHT = 585 / 2048;
const NARY_OPERATOR_SCALE = 1.25;
/** The synthetic face Core layout uses for every OMML equation. @internal */
export const EQUATION_FONT_FAMILY = 'Cambria Math';

// The atomic span keeps its math face. Normal-text children still need the
// paragraph face that supplied this memoized derivation.
const equationTextStyles = new WeakMap<ResolvedRunStyle, ResolvedRunStyle>();
const equationMathStyles = new WeakMap<ResolvedRunStyle, ResolvedRunStyle>();

/** Use the standard math face when installed while retaining the measurer's safe fallback stack. */
export function equationRunStyle(style: ResolvedRunStyle): ResolvedRunStyle {
  const cached = equationMathStyles.get(style);
  if (cached) return cached;
  const resolved = withFontFamily(style, EQUATION_FONT_FAMILY);
  if (resolved === style) return style;
  // The shared helper derives the face. Only equation context gets this wrapper
  // to retain its paragraph face, distinct from an ordinary explicit math style.
  // One immutable wrapper per source style preserves measurer cache identity.
  const derived = Object.freeze({ ...resolved });
  equationMathStyles.set(style, derived);
  equationTextStyles.set(derived, style);
  return derived;
}

/** The box and baseline that every equation geometry node has. @internal */
export interface EquationGeometryBase {
  readonly box: LayoutBox;
  /** Baseline measured from this node's top edge. */
  readonly baseline: number;
}

export interface EquationTextGeometry extends EquationGeometryBase {
  readonly kind: 'text' | 'fallback';
  readonly text: string;
  readonly fontSizePt: number;
  /** The same resolved face used by measurement and the trusted paint sink. */
  readonly runStyle?: ResolvedRunStyle;
  /** A delimiter character grown to the height of its arguments. */
  readonly stretch?: EquationStretch;
}

export interface EquationRowGeometry extends EquationGeometryBase {
  readonly kind: 'row';
  readonly items: readonly EquationGeometry[];
}

/**
 * The color of a structure's rules, from its `m:ctrlPr` `w:color` (ISO/IEC 29500-1 22.1.2.23,
 * 17.3.2.6): six hex digits. Without it, the rules take the text color of the equation.
 */
export interface EquationRuleColor {
  readonly ruleColor?: string;
}

export interface EquationFractionGeometry extends EquationGeometryBase, EquationRuleColor {
  readonly kind: 'fraction';
  readonly numerator: EquationGeometry;
  readonly denominator: EquationGeometry;
  readonly bar: LayoutBox;
}

export interface EquationRadicalGeometry extends EquationGeometryBase, EquationRuleColor {
  readonly kind: 'radical';
  readonly sign: EquationTextGeometry;
  readonly radicand: EquationGeometry;
  readonly degree?: EquationGeometry;
  readonly bar: LayoutBox;
}

export interface EquationBarGeometry extends EquationGeometryBase, EquationRuleColor {
  readonly kind: 'bar';
  readonly body: EquationGeometry;
  readonly bar: LayoutBox;
}

/** A straight stroke between two points, relative to its node's box. */
export interface EquationDiagonal {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

export interface EquationBorderBoxGeometry extends EquationGeometryBase, EquationRuleColor {
  readonly kind: 'borderBox';
  readonly body: EquationGeometry;
  /** Edges and horizontal or vertical strikes, as filled rectangles. */
  readonly rules: readonly LayoutBox[];
  /** Diagonal strikes, stroked at {@link thickness}. */
  readonly diagonals: readonly EquationDiagonal[];
  readonly thickness: number;
}

export interface EquationScriptGeometry extends EquationGeometryBase {
  readonly kind: 'script';
  readonly base: EquationGeometry;
  readonly subscript?: EquationGeometry;
  readonly superscript?: EquationGeometry;
}

export interface EquationNaryGeometry extends EquationGeometryBase {
  readonly kind: 'nary';
  readonly operator: EquationTextGeometry;
  readonly body: EquationGeometry;
  readonly lowerLimit?: EquationGeometry;
  readonly upperLimit?: EquationGeometry;
  /**
   * The operator grew to the height of its operand (`m:grow`, ISO/IEC 29500-1 22.1.2.43). Its
   * glyph ink, not its font box, sets the extent of the structure.
   */
  readonly grown?: true;
}

export type EquationGeometry =
  | EquationTextGeometry
  | EquationRowGeometry
  | EquationFractionGeometry
  | EquationRadicalGeometry
  | EquationBarGeometry
  | EquationBorderBoxGeometry
  | EquationDelimiterGeometry
  | EquationMatrixGeometry
  | EquationScriptGeometry
  | EquationNaryGeometry;

/** Equation metadata carried by one atomic semantic span. */
export interface EquationSpanRecord {
  readonly sourceNodeId: string;
  readonly geometry: EquationGeometry;
  /**
   * The box that holds every painted part, relative to the top-left corner of `geometry.box`:
   * font boxes, glyph ink (italic overhang included), and rules. `geometry.box` is the extent
   * the equation claims on its line, which can be smaller. Draw frames around the equation
   * from this box. Absent on records that equation layout did not build; use `geometry.box` then.
   */
  readonly paintBox?: LayoutBox;
  readonly fallbackText: string;
  readonly truncated: boolean;
}

/**
 * Layout inputs that an equation piece carries beside its projection. An inline and a display
 * equation can share one projection, so these inputs also key the geometry cache.
 * @internal
 */
export interface EquationLayoutInput {
  /** The equation is a display equation (`m:oMathPara`). */
  readonly display?: boolean;
  /**
   * The font size, in points, of the text around the equation. A structure without a size in
   * its `m:ctrlPr` sizes its offsets and rules from it. Defaults to the size of the style.
   */
  readonly surroundingSizePt?: number;
  /**
   * The font family of the text around the equation, which normal text (`m:nor`) without a
   * run font uses; `null` for the default face. Defaults to the family that the style was
   * derived from.
   */
  readonly textFontFamily?: string | null;
}

interface EquationLayoutCache {
  readonly textStyle: ResolvedRunStyle;
  /** The size of the text around the equation: the structure size without `m:ctrlPr`. */
  readonly surroundingSizePt: number;
  /** The equation is a display equation, so its fractions keep the padded placement. */
  readonly display: boolean;
  /**
   * The size of the first atom, and that atom. Scripts and fractions after it take their
   * offsets from this size, not from their own (`laterStructureSizePt`).
   */
  leading?: { readonly sizePt: number; readonly first: EquationExpression };
  readonly formats: WeakMap<
    object,
    Map<boolean, { readonly style: ResolvedRunStyle; readonly cache: EquationLayoutCache }>
  >;
  readonly styles: Map<number, ResolvedRunStyle>;
  readonly metrics: Map<number, ReturnType<TextMeasurer['lineMetrics']>>;
  /** The faces of control characters, by their `m:ctrlPr` color and highlight. */
  readonly controlFaces: Map<string, FaceCache>;
}

/** A face and the cache of its sizes. */
interface FaceCache {
  readonly style: ResolvedRunStyle;
  readonly cache: EquationLayoutCache;
}

/** An empty cache for another face, with the equation-wide inputs of `cache`. */
function childCache(cache: EquationLayoutCache): EquationLayoutCache {
  return {
    textStyle: cache.textStyle,
    surroundingSizePt: cache.surroundingSizePt,
    display: cache.display,
    styles: new Map(),
    metrics: new Map(),
    formats: new WeakMap(),
    controlFaces: new Map(),
  };
}

/**
 * The face of a structure's control characters: `style` in the `m:ctrlPr` color and highlight
 * (22.1.2.23), or `style` itself without them. `none` takes the highlight away.
 */
function controlFace(
  expression: { readonly controlColor?: string; readonly controlHighlight?: string },
  style: ResolvedRunStyle,
  cache: EquationLayoutCache
): FaceCache {
  const color = expression.controlColor ?? style.color;
  const named = expression.controlHighlight;
  const highlight = named === undefined ? style.highlight : named === 'none' ? null : named;
  if (color === style.color && highlight === style.highlight) return { style, cache };
  const key = `${color ?? ''}|${highlight ?? ''}`;
  let face = cache.controlFaces.get(key);
  if (!face) {
    face = { style: Object.freeze({ ...style, color, highlight }), cache: childCache(cache) };
    cache.controlFaces.set(key, face);
  }
  return face;
}

/** The rule color of a structure, from its `m:ctrlPr`. */
function ruleColor(expression: { readonly controlColor?: string }): { ruleColor?: string } {
  return expression.controlColor === undefined ? {} : { ruleColor: expression.controlColor };
}

interface SharedEquationLayouts {
  readonly projections: WeakMap<OmmlEquationProjection, Map<string, EquationSpanRecord>>;
}

const MAX_PRODUCER_CACHES_PER_MEASURER = 4;
const MAX_STYLES_PER_PROJECTION = 8;
const sharedLayoutsByMeasurer = new WeakMap<TextMeasurer, Map<string, SharedEquationLayouts>>();

function geometryStyleToken(style: ResolvedRunStyle): string {
  const resolved = equationRunStyle(style);
  return [
    resolved.fontFamily ?? '',
    (equationTextStyles.get(style) ?? style).fontFamily ?? '',
    resolved.fontSizePt,
    resolved.bold ? 1 : 0,
    resolved.italic ? 1 : 0,
    resolved.verticalAlign,
    resolved.baselineShiftPt,
    resolved.caps ? 1 : 0,
    resolved.smallCaps ? 1 : 0,
    resolved.characterSpacingPt,
    resolved.horizontalScalePercent,
    resolved.kerningMinPt,
    resolved.ligatures?.standard ? 1 : 0,
    resolved.ligatures?.contextual ? 1 : 0,
    resolved.ligatures?.historical ? 1 : 0,
    resolved.ligatures?.discretionary ? 1 : 0,
    // Geometry carries the paint of its text runs, so a change of paint around the equation
    // needs new geometry.
    resolved.color ?? '',
    resolved.highlight ?? '',
    resolved.shading ?? '',
  ].join('|');
}

function sharedEquationLayouts(
  measurer: TextMeasurer,
  producer: string | undefined
): SharedEquationLayouts {
  if (producer === undefined) return { projections: new WeakMap() };
  let producers = sharedLayoutsByMeasurer.get(measurer);
  if (!producers) {
    producers = new Map();
    sharedLayoutsByMeasurer.set(measurer, producers);
  }
  const cached = producers.get(producer);
  if (cached) {
    producers.delete(producer);
    producers.set(producer, cached);
    return cached;
  }
  if (producers.size >= MAX_PRODUCER_CACHES_PER_MEASURER) {
    const oldest = producers.keys().next().value;
    if (oldest !== undefined) producers.delete(oldest);
  }
  const created = {
    projections: new WeakMap<OmmlEquationProjection, Map<string, EquationSpanRecord>>(),
  };
  producers.set(producer, created);
  return created;
}

/** The size factor of a script level below a structure drawn at `scale`. */
function scriptScale(scale: number): number {
  return scale >= 1 ? scale * SCRIPT_SCALE : Math.min(scale, SCRIPT_SCRIPT_SCALE);
}

// A reduced size rounds down to whole half points, the unit of authored run sizes.
function scaledSizePt(sizePt: number, scale: number): number {
  return scale < 1 ? Math.max(0.5, Math.floor(sizePt * scale * 2 + 1e-9) / 2) : sizePt * scale;
}

/**
 * The size that sizes the offsets and rules of one structure: its `m:ctrlPr` size, or the
 * size of the text around the equation, reduced to the structure's script level.
 */
function structureSizePt(
  expression: { readonly controlFontSizePt?: number },
  scale: number,
  cache: EquationLayoutCache
): number {
  return scaledSizePt(expression.controlFontSizePt ?? cache.surroundingSizePt, scale);
}

/**
 * The size that sizes the offsets of a script or fraction after the first atom of the
 * equation: the first atom's size, reduced to the structure's script level. Undefined for
 * the first atom itself and for an equation without a leading size.
 */
function laterStructureSizePt(
  expression: EquationExpression,
  scale: number,
  cache: EquationLayoutCache
): number | undefined {
  const leading = cache.leading;
  return leading && leading.first !== expression ? scaledSizePt(leading.sizePt, scale) : undefined;
}

function scaledStyle(
  style: ResolvedRunStyle,
  scale: number,
  cache: EquationLayoutCache
): ResolvedRunStyle {
  const cached = cache.styles.get(scale);
  if (cached) return cached;
  const resolved =
    scale === 1
      ? style
      : Object.freeze({
          ...style,
          fontSizePt: scaledSizePt(style.fontSizePt, scale),
          characterSpacingPt: style.characterSpacingPt * scale,
        });
  cache.styles.set(scale, resolved);
  return resolved;
}

function metricsAt(
  measurer: TextMeasurer,
  style: ResolvedRunStyle,
  scale: number,
  cache: EquationLayoutCache
): ReturnType<TextMeasurer['lineMetrics']> {
  const cached = cache.metrics.get(scale);
  if (cached) return cached;
  const metrics = measurer.lineMetrics(scaledStyle(style, scale, cache));
  cache.metrics.set(scale, metrics);
  return metrics;
}

function textGeometry(
  kind: 'text' | 'fallback',
  text: string,
  measurer: TextMeasurer,
  style: ResolvedRunStyle,
  scale: number,
  cache: EquationLayoutCache
): EquationTextGeometry {
  const resolved = scaledStyle(style, scale, cache);
  const metrics = metricsAt(measurer, style, scale, cache);
  return Object.freeze({
    kind,
    text,
    fontSizePt: resolved.fontSizePt,
    runStyle: resolved,
    box: box(0, 0, measureDisplayText(text, resolved, measurer), metrics.height),
    baseline: metrics.baseline,
  });
}

function rowGeometry(
  items: readonly EquationGeometry[],
  fallbackMetrics: { readonly height: number; readonly baseline: number },
  /** The space, in points, before each item. */
  spaces?: readonly number[]
): EquationRowGeometry {
  if (items.length === 0) {
    return Object.freeze({
      kind: 'row',
      items: Object.freeze([]),
      box: box(0, 0, 0, fallbackMetrics.height),
      baseline: fallbackMetrics.baseline,
    });
  }
  const baseline = Math.max(...items.map((child) => child.baseline));
  const descent = Math.max(...items.map((child) => child.box.height - child.baseline));
  let x = 0;
  const placed = items.map((child, index) => {
    x += spaces?.[index] ?? 0;
    const result = shifted(child, x, baseline - child.baseline);
    x += child.box.width;
    return result;
  });
  return Object.freeze({
    kind: 'row',
    items: Object.freeze(placed),
    box: box(0, 0, x, baseline + descent),
    baseline,
  });
}

type TextExpression = Extract<EquationExpression, { readonly kind: 'text' }>;

function layoutText(
  expression: TextExpression,
  measurer: TextMeasurer,
  style: ResolvedRunStyle,
  scale: number,
  cache: EquationLayoutCache,
  // A part of a split run shares the faces derived for the whole run.
  source: object = expression
): EquationGeometry {
  const authoredFamily = expression.format?.fontFamily;
  const textFace = authoredFamily && authoredFamily.trim().toLowerCase() !== 'cambria math';
  const digitParts =
    textFace &&
    !expression.format?.normalText &&
    (expression.format?.mathStyle ?? 'i') === 'i' &&
    (expression.format?.script ?? 'roman') === 'roman'
      ? expression.value.match(/(?:[0-9]\p{M}*)+|[^0-9]+/gu)
      : null;
  if (digitParts && digitParts.length > 1) {
    return rowGeometry(
      digitParts.map((value) =>
        layoutText({ ...expression, value }, measurer, style, scale, cache, source)
      ),
      metricsAt(measurer, style, scale, cache)
    );
  }
  const display = equationDisplayText(expression, authoredFamily ?? style.fontFamily);
  const familyStyle =
    authoredFamily && !display.mathematicalGlyphs
      ? withFontFamily(style, authoredFamily)
      : expression.format?.normalText
        ? cache.textStyle
        : style;
  const formatKey = expression.format ?? source;
  const digits = Boolean(textFace && display.mathStyle && !display.mathematicalGlyphs);
  let formats = cache.formats.get(formatKey);
  let formatted = formats?.get(digits);
  if (!formatted) {
    const kerningMinPt = equationFormatKerningMinPt(expression.format);
    const face = Object.freeze({
      ...familyStyle,
      ...(kerningMinPt === undefined ? {} : { kerningMinPt, kerningEnabled: kerningMinPt > 0 }),
      ...equationRunPaint(expression.format),
      fontSizePt: textSizePt(expression, familyStyle),
      // Mathematical alphanumeric glyphs already carry their style in this
      // regular face. Do not request a second italic or bold font program.
      bold:
        display.mathStyle === null
          ? (expression.format?.bold ?? familyStyle.bold)
          : !display.mathematicalGlyphs &&
            (digits && expression.format?.bold !== undefined
              ? expression.format.bold
              : display.mathStyle === 'b' || display.mathStyle === 'bi'),
      italic:
        display.mathStyle === null || digits
          ? (expression.format?.italic ??
            (digits
              ? display.mathStyle === 'i' || display.mathStyle === 'bi'
              : expression.format?.normalText
                ? false
                : familyStyle.italic))
          : !display.mathematicalGlyphs &&
            (display.mathStyle === 'i' || display.mathStyle === 'bi'),
    });
    formatted = { style: face, cache: childCache(cache) };
    if (!formats) {
      formats = new Map();
      cache.formats.set(formatKey, formats);
    }
    formats.set(digits, formatted);
  }
  return textGeometry('text', display.text, measurer, formatted.style, scale, formatted.cache);
}

/** The spacing of base-size leaves, with a callback that lays out their pieces. */
function argumentPieces(
  leaves: readonly EquationExpression[],
  measurer: TextMeasurer,
  style: ResolvedRunStyle,
  cache: EquationLayoutCache
): { spaces: readonly number[]; layout: () => ArgumentPieces<EquationGeometry> } {
  const { atoms, parts } = argumentAtoms(leaves, style.fontSizePt, (leaf) =>
    textSizePt(leaf, leaf.format?.normalText ? cache.textStyle : style)
  );
  const spaces = equationAtomSpaces(atoms);
  const layout = (): ArgumentPieces<EquationGeometry> => {
    const geometries: EquationGeometry[] = [];
    const counts: number[] = [];
    leaves.forEach((leaf, index) => {
      const textAtoms = parts[index];
      if (leaf.kind === 'text' && textAtoms) {
        for (const atom of textAtoms) {
          geometries.push(
            layoutText({ ...leaf, value: atom.text }, measurer, style, 1, cache, leaf)
          );
        }
        counts.push(textAtoms.length);
      } else {
        geometries.push(layoutExpression(leaf, measurer, style, 1, cache));
        counts.push(1);
      }
    });
    return { geometries, spaces, counts };
  };
  return { spaces, layout };
}

/**
 * Lay out one argument at its base size with the space between its atoms. Runs inside the
 * argument are one sequence, so an operator in its own run is spaced like one inside a
 * longer run.
 */
function layoutArgument(
  items: readonly EquationExpression[],
  measurer: TextMeasurer,
  style: ResolvedRunStyle,
  cache: EquationLayoutCache
): EquationGeometry {
  const leaves: EquationExpression[] = [];
  collectLeaves(items, leaves);
  const pieces = argumentPieces(leaves, measurer, style, cache);
  if (pieces.spaces.every((space) => space === 0)) {
    // Keep the source rows. A text item needs no second scan for operators.
    const plain = (item: EquationExpression) =>
      item.kind === 'text'
        ? layoutText(item, measurer, style, 1, cache)
        : layoutExpression(item, measurer, style, 1, cache);
    return items.length === 1
      ? plain(items[0]!)
      : rowGeometry(items.map(plain), metricsAt(measurer, style, 1, cache));
  }
  const { geometries, spaces } = pieces.layout();
  return rowGeometry(geometries, metricsAt(measurer, style, 1, cache), spaces);
}

/**
 * Lay out the parts of one array row at the base size. The row is one atom sequence, so the
 * space at an ampersand stays. Each part starts with the space before its first atom.
 */
function layoutArrayRow(
  parts: readonly (readonly EquationExpression[])[],
  measurer: TextMeasurer,
  style: ResolvedRunStyle,
  cache: EquationLayoutCache
): EquationGeometry[] {
  const partLeaves = parts.map(leavesOf);
  const pieces = argumentPieces(partLeaves.flat(), measurer, style, cache).layout();
  const metrics = metricsAt(measurer, style, 1, cache);
  return splitPieces(pieces, partLeaves).map((part) =>
    rowGeometry(part.geometries, metrics, part.spaces)
  );
}

function layoutExpression(
  expression: EquationExpression,
  measurer: TextMeasurer,
  style: ResolvedRunStyle,
  scale: number,
  cache: EquationLayoutCache
): EquationGeometry {
  switch (expression.kind) {
    case 'text': {
      // Operator spacing applies only at the base size, not in scripts, limits, or fractions.
      if (
        scale === 1 &&
        !expression.format?.normalText &&
        equationTextHasOperators(expression.value)
      ) {
        return layoutArgument([expression], measurer, style, cache);
      }
      return layoutText(expression, measurer, style, scale, cache);
    }
    case 'fallback':
      return textGeometry('fallback', expression.text || '…', measurer, style, scale, cache);
    case 'row': {
      if (scale === 1) return layoutArgument(expression.items, measurer, style, cache);
      return rowGeometry(
        expression.items.map((child) => layoutExpression(child, measurer, style, scale, cache)),
        metricsAt(measurer, style, scale, cache)
      );
    }
    case 'fraction': {
      const resolved = scaledStyle(style, scale, cache);
      if (expression.type === 'lin' || expression.type === 'skw') {
        // A linear fraction keeps its parts at its own size; a skewed one sets them smaller.
        const partScale = expression.type === 'lin' ? scale : scriptScale(scale);
        const control = controlFace(expression, style, cache);
        return layoutSlashedFraction(
          layoutExpression(expression.numerator, measurer, style, partScale, cache),
          textGeometry('text', '/', measurer, control.style, scale, control.cache),
          layoutExpression(expression.denominator, measurer, style, partScale, cache),
          expression.type,
          structureSizePt(expression, scale, cache)
        );
      }
      const parts = [expression.numerator, expression.denominator].map((part) =>
        layoutExpression(part, measurer, style, scriptScale(scale), cache)
      );
      const fraction: EquationFractionGeometry = cache.display
        ? Object.freeze({
            ...displayFraction(parts[0]!, parts[1]!, resolved.fontSizePt),
            ...ruleColor(expression),
          })
        : layoutInlineFraction(
            stackPart(parts[0]!),
            stackPart(parts[1]!),
            laterStructureSizePt(expression, scale, cache) ?? resolved.fontSizePt,
            ruleColor(expression),
            measurer
          );
      return expression.type === 'noBar' ? withoutRule(fraction) : fraction;
    }
    case 'radical': {
      const control = controlFace(expression, style, cache);
      return layoutRadical(
        textGeometry('text', '√', measurer, control.style, scale, control.cache),
        layoutExpression(expression.radicand, measurer, style, scale, cache),
        expression.degree
          ? layoutExpression(expression.degree, measurer, style, scale * 0.55, cache)
          : undefined,
        structureSizePt(expression, scale, cache),
        cache.display,
        ruleColor(expression),
        measurer
      );
    }
    case 'bar': {
      const body = layoutExpression(expression.body, measurer, style, scale, cache);
      // The rule takes the structure size, not the size of the runs inside it.
      const em = structureSizePt(expression, scale, cache);
      const thickness = BAR_RULE_THICKNESS * em;
      const gap = BAR_VERTICAL_GAP * em;
      // The rule keeps its gap from the body's ink, not from its font box, and reserves
      // one more rule thickness of space on its outer side. Offsets are from the body
      // baseline, downward.
      const ink = equationInk(body, measurer);
      const barTop =
        expression.position === 'top' ? -(ink.ascent + gap + thickness) : ink.descent + gap;
      const top = Math.min(
        -body.baseline,
        expression.position === 'top' ? barTop - BAR_EXTRA_SPACE * em : -body.baseline
      );
      const bottom = Math.max(
        body.box.height - body.baseline,
        expression.position === 'top' ? 0 : barTop + thickness + BAR_EXTRA_SPACE * em
      );
      return Object.freeze({
        kind: 'bar',
        body: shifted(body, 0, -body.baseline - top),
        bar: box(0, barTop - top, body.box.width, thickness),
        box: box(0, 0, body.box.width, bottom - top),
        baseline: -top,
        ...ruleColor(expression),
      });
    }
    case 'delimiter': {
      const control = controlFace(expression, style, cache);
      return layoutDelimiter(
        expression,
        expression.items.map((item) => layoutExpression(item, measurer, style, scale, cache)),
        (character) =>
          textGeometry('text', character, measurer, control.style, scale, control.cache),
        MATH_AXIS_HEIGHT * structureSizePt(expression, scale, cache),
        measurer
      );
    }
    case 'matrix': {
      // Cells stack by the typographic extents of their text, as fraction parts do.
      const em = structureSizePt(expression, scale, cache);
      return layoutMatrix(
        expression,
        expression.rows.map((cells) =>
          cells.map((cell) => stackPart(layoutExpression(cell, measurer, style, scale, cache)))
        ),
        em,
        MATH_AXIS_HEIGHT * em,
        measurer
      );
    }
    case 'borderBox':
      return Object.freeze({
        ...layoutBorderBox(
          expression,
          layoutExpression(expression.body, measurer, style, scale, cache),
          structureSizePt(expression, scale, cache),
          measurer
        ),
        ...ruleColor(expression),
      });
    case 'script': {
      const base = layoutExpression(expression.base, measurer, style, scale, cache);
      const subscript = expression.subscript
        ? layoutExpression(expression.subscript, measurer, style, scriptScale(scale), cache)
        : undefined;
      const superscript = expression.superscript
        ? layoutExpression(expression.superscript, measurer, style, scriptScale(scale), cache)
        : undefined;
      // Offsets take the structure size, not the size of the runs inside it. After the first
      // atom they take the first atom's size.
      const em =
        laterStructureSizePt(expression, scale, cache) ?? structureSizePt(expression, scale, cache);
      return attachScripts(base, subscript, superscript, em, measurer);
    }
    case 'equationArray': {
      const em = structureSizePt(expression, scale, cache);
      const row = (parts: readonly (readonly EquationExpression[])[]) =>
        scale === 1
          ? layoutArrayRow(parts, measurer, style, cache)
          : parts.map((items) =>
              rowGeometry(
                items.map((item) => layoutExpression(item, measurer, style, scale, cache)),
                metricsAt(measurer, style, scale, cache)
              )
            );
      return layoutEquationArray(
        expression.rows.map((source) => row(equationArrayParts(source))),
        expression.baseJustification,
        em,
        MATH_AXIS_HEIGHT * em,
        measurer
      );
    }
    case 'function':
      return layoutFunction(
        layoutExpression(expression.name, measurer, style, scale, cache),
        layoutExpression(expression.argument, measurer, style, scale, cache),
        structureSizePt(expression, scale, cache)
      );
    case 'limit':
      return layoutLimit(
        layoutExpression(expression.base, measurer, style, scale, cache),
        layoutExpression(expression.limit, measurer, style, scriptScale(scale), cache),
        expression.position,
        structureSizePt(expression, scale, cache),
        measurer
      );
    case 'accent': {
      const control = controlFace(expression, style, cache);
      return layoutAccent(
        layoutExpression(expression.base, measurer, style, scale, cache),
        expression.character,
        textGeometry(
          'text',
          accentGlyph(expression.character),
          measurer,
          control.style,
          scale,
          control.cache
        ),
        structureSizePt(expression, scale, cache),
        measurer
      );
    }
    case 'groupCharacter': {
      const control = controlFace(expression, style, cache);
      return layoutGroupCharacter(
        layoutExpression(expression.base, measurer, style, scale, cache),
        textGeometry('text', expression.character, measurer, control.style, scale, control.cache),
        expression.position,
        expression.verticalJustification,
        structureSizePt(expression, scale, cache),
        measurer
      );
    }
    case 'phantom':
      return layoutPhantom(
        layoutExpression(expression.body, measurer, style, scale, cache),
        expression,
        measurer
      );
    case 'nary': {
      const resolved = scaledStyle(style, scale, cache);
      const control = controlFace(expression, style, cache);
      // Display style is not modelled, so only a display operator draws enlarged.
      const operatorScale = cache.display ? scale * NARY_OPERATOR_SCALE : scale;
      const operatorAt = (factor: number) =>
        textGeometry(
          'text',
          expression.operator,
          measurer,
          control.style,
          operatorScale * factor,
          control.cache
        );
      const shown = shownNaryParts(expression);
      const limit = (part: EquationExpression | undefined) =>
        part ? layoutExpression(part, measurer, style, scriptScale(scale), cache) : undefined;
      const lower = limit(shown.lower);
      const upper = limit(shown.upper);
      return layoutNary(
        expression,
        {
          operator: operatorAt(1),
          operatorAt,
          operatorSizePt: scaledStyle(control.style, scale, control.cache).fontSizePt,
          body: layoutExpression(shown.body, measurer, style, scale, cache),
          ...(lower ? { lower } : {}),
          ...(upper ? { upper } : {}),
        },
        {
          em: structureSizePt(expression, scale, cache),
          axis: MATH_AXIS_HEIGHT * structureSizePt(expression, scale, cache),
          gap: Math.max(0.5, resolved.fontSizePt * 0.05),
          display: cache.display,
        },
        measurer
      );
    }
  }
}

/** The style of the text around the equation, which normal text without a run font uses. */
function surroundingTextStyle(style: ResolvedRunStyle, input: EquationLayoutInput) {
  const family = input.textFontFamily;
  // Layout pieces always set `textFontFamily`. Only direct `layoutEquation` and
  // `createEquationLayouter` callers omit it; they get the face the math style came from.
  if (family === undefined) return equationTextStyles.get(style) ?? style;
  return family === null
    ? Object.freeze({ ...style, fontFamily: null })
    : withFontFamily(style, family);
}

/** Compose one bounded OMML projection into paint-ready point geometry. */
export function layoutEquation(
  projection: OmmlEquationProjection,
  measurer: TextMeasurer,
  style: ResolvedRunStyle
): EquationSpanRecord {
  return layoutEquationWith(projection, measurer, style, {});
}

function layoutEquationWith(
  projection: OmmlEquationProjection,
  measurer: TextMeasurer,
  style: ResolvedRunStyle,
  input: EquationLayoutInput
): EquationSpanRecord {
  const mathStyle = equationRunStyle(style);
  const cache: EquationLayoutCache = {
    textStyle: surroundingTextStyle(style, input),
    surroundingSizePt: input.surroundingSizePt ?? style.fontSizePt,
    display: input.display === true,
    styles: new Map(),
    metrics: new Map(),
    formats: new WeakMap(),
    controlFaces: new Map(),
  };
  const leaves: EquationExpression[] = [];
  collectLeaves([projection.expression], leaves);
  const first = leaves[0];
  // A first structure leads with its own size: its `m:ctrlPr` size or the surrounding size.
  // This walk and the geometry walk in `fitEquationLineExtent` both flatten rows and skip
  // nothing, so they find the same first leaf.
  const firstControl = first && 'controlFontSizePt' in first ? first : {};
  const firstText = first?.kind === 'text' ? first : undefined;
  const leadingSizePt = firstText
    ? (firstText.format?.fontSizePt ?? firstText.fontSizePt ?? mathStyle.fontSizePt)
    : structureSizePt(firstControl, 1, cache);
  if (first) cache.leading = { sizePt: leadingSizePt, first };
  const root = layoutExpression(projection.expression, measurer, mathStyle, 1, cache);
  // The band is the font box of the first text atom, or of the structure size.
  const band = firstTextBand(root) ?? leadingBand(measurer, mathStyle, leadingSizePt, cache);
  const geometry = fitEquationLineExtent(root, band, leadingSizePt, measurer, cache.display);
  return Object.freeze({
    sourceNodeId: projection.sourceNodeId,
    geometry,
    paintBox: equationPaintBox(geometry, measurer),
    fallbackText: projection.fallbackText,
    truncated: projection.truncated,
  });
}

/** The font box of a text atom that opens the equation on its baseline, if one does. */
function firstTextBand(root: EquationGeometry): EquationTextBand | undefined {
  let node = root;
  let offset = 0;
  while (node.kind === 'row' && node.items[0]) {
    const item: EquationGeometry = node.items[0];
    offset += item.box.y + item.baseline - node.baseline;
    node = item;
  }
  return node.kind === 'text' && Math.abs(offset) < 1e-9
    ? { height: node.box.height, baseline: node.baseline }
    : undefined;
}

/** The font box of the math face at `sizePt`. */
function leadingBand(
  measurer: TextMeasurer,
  style: ResolvedRunStyle,
  sizePt: number,
  cache: EquationLayoutCache
): EquationTextBand {
  const metrics = metricsAt(measurer, style, sizePt / style.fontSizePt, cache);
  return { height: metrics.height, baseline: metrics.baseline };
}

/** Reuse equation geometry across paragraph breaks for one measurement producer. */
export function createEquationLayouter(
  measurer: TextMeasurer,
  producer?: string
): (
  projection: OmmlEquationProjection,
  style: ResolvedRunStyle,
  input?: EquationLayoutInput
) => EquationSpanRecord {
  const layouts = sharedEquationLayouts(measurer, producer);
  return (projection, style, input = {}) => {
    const token = [
      geometryStyleToken(style),
      input.display ? 'display' : 'inline',
      input.surroundingSizePt ?? '',
      input.textFontFamily === undefined ? '' : `${input.textFontFamily}`,
    ].join('|');
    let styles = layouts.projections.get(projection);
    const cached = styles?.get(token);
    if (cached && styles) {
      styles.delete(token);
      styles.set(token, cached);
      return cached;
    }
    const layout = layoutEquationWith(projection, measurer, style, input);
    if (!styles) {
      styles = new Map();
      layouts.projections.set(projection, styles);
    }
    if (styles.size >= MAX_STYLES_PER_PROJECTION) {
      const oldest = styles.keys().next().value;
      if (oldest !== undefined) styles.delete(oldest);
    }
    styles.set(token, layout);
    return layout;
  };
}
