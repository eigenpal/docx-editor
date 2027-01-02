// Resolved paragraph spacing and borders for semantic layout (task 7.3).
//
// Twips and eighth-points leave here as POINTS. Layout places from these numbers; paint
// only draws them. Unrecognised or hostile values are dropped or clamped rather than
// guessed — a wrong before-spacing moves every subsequent page break.

import {
  readTwipsMeasure,
  twips,
  twipsToPoints,
  type OoxmlElement,
  type OoxmlNode,
} from '@docx-editor.dev/core/store';
import type { OoxmlProperty } from '../store/store/tree-op-types.ts';
import { borderStrokeWidthPt } from './border-metrics.ts';
import { gridLineBox } from './line-grid.ts';

/** Only an explicitly formatted paragraph mark can enlarge a non-empty final line. */
export function paragraphHasDirectMarkFormatting(paragraph: OoxmlNode): boolean {
  if (!('children' in paragraph)) return false;
  const pPr = paragraph.children.find((child) => child.kind === 'paragraphProperties');
  return (
    pPr !== undefined &&
    'children' in pPr &&
    pPr.children.some((child) => child.kind === 'runProperties' && child.children.length > 0)
  );
}

/**
 * Whether a paragraph must start a new page (`w:pageBreakBefore`).
 *
 * LAST WINS, like every other toggle read off the cascade (`paragraphKeeps` does the same
 * for `w:keepNext`). An any-wins `.some()` cannot be switched off: a Chapter or Heading style
 * carries `w:pageBreakBefore`, and files carry `w:val="0"` on the one instance whose author
 * unchecked the box — that paragraph still broke, so the document grew a blank page and every
 * page number after it was wrong.
 *
 * An absent `w:val` is on (§17.17.4), and the off vocabulary is the whole of it — `off` is a
 * spelling too, which {@link isOn} beside this already accepts.
 */
export function paragraphBreaksBefore(props: readonly OoxmlProperty[]): boolean {
  let breaks = false;
  for (const property of props) {
    if (property.localName !== 'pageBreakBefore') continue;
    const val = property.attributes?.val;
    breaks = val === undefined || isOn(val);
  }
  return breaks;
}

/**
 * Soft ceiling matching the spike's resolved-style limit (31_680 twips ≈ 22"). Beyond
 * that an attacker-authored spacing would push pagination into pathological page counts.
 */
export const MAX_PARAGRAPH_SPACING_PT = 31_680 / 20;

/** Soft ceiling on border width (96 eighths = 12pt). Common UIs top out well below this. */
export const MAX_BORDER_WIDTH_PT = 12;

/** Soft ceiling on border-to-text gap (`w:space`, already in points). */
export const MAX_BORDER_SPACE_PT = 3168;

/**
 * A paragraph's resolved space before and after, in points.
 *
 * Already collapsed against `w:contextualSpacing`, so adjacent same-style paragraphs that suppress
 * their gap arrive here with it removed rather than leaving that to whoever stacks them.
 */
export interface ParagraphSpacing {
  /** `w:spacing/@before`, in points. */
  readonly before: number;
  /** `w:spacing/@after`, in points. */
  readonly after: number;
}

/**
 * The gap substituted when `w:beforeAutospacing` / `w:afterAutospacing` is on
 * (ECMA-376 §17.3.1.33, the `w:spacing` clause both attributes belong to).
 *
 * The attribute means "the consumer decides", and the authored `@before` / `@after` beside it
 * is IGNORED rather than used as the value. The answer is HTML's default `<p>` margin,
 * 14pt, which is what a document round-tripped through an HTML filter carries — and this
 * one is everywhere, because files store it as `w:before="100" w:beforeAutospacing="1"`.
 * Reading only the literal 100 twips lays every such paragraph out 9pt tight, which moves page
 * breaks.
 */
export const AUTO_PARAGRAPH_SPACING_PT = 14;

/**
 * Where a paragraph sits, for the contexts in which auto spacing resolves to 0
 * instead of {@link AUTO_PARAGRAPH_SPACING_PT}.
 *
 * This resolves the interior list-item value. Body layout restores each outer list margin
 * in `resolveListAutoSpacing`, where neighboring blocks are available. A caller that says
 * nothing gets the body answer.
 *
 * A TABLE CELL is not such a context. Measured on a captured control at 10pt, where the
 * line pitch is 11.52pt: there are 26.16pt between two paragraphs in the body with
 * auto spacing on, and the SAME 26.16pt between two paragraphs inside a cell. With an empty
 * paragraph between them it is 52.32, exactly twice. Reading it as 0 in a cell lays every
 * such paragraph 13.92pt tight, which is enough to pull a signature block back onto the
 * previous page. See `.cache/pdf/claude-autospacing/`.
 */
export interface ParagraphAutoSpacingContext {
  /** The paragraph participates in numbering (`w:numPr`), i.e. it is a list item. */
  readonly inList?: boolean;
  /**
   * The paragraph lives in a table cell. Kept because callers describe position with it and
   * list resolution reads it; it does NOT zero auto spacing.
   */
  readonly inTableCell?: boolean;
  /** Section grid pitch in points; no grid uses the fixed 12pt line unit. */
  readonly lineUnitPt?: number;
  /**
   * `w:doNotUseHTMLParagraphAutoSpacing` is on (§17.15.3, "Use Fixed Paragraph Spacing for
   * HTML Auto Setting"): `w:beforeAutospacing` / `w:afterAutospacing` have no effect, and each
   * side keeps its authored measurement, in a list, a table cell or at a story edge alike.
   * Captured references put 5pt on each side for `w:before="100"` and 15pt for `"300"`.
   */
  readonly fixedAutoSpacing?: boolean;
}

/**
 * Resolved line spacing (`w:spacing/@line` + `@lineRule`, ECMA-376 17.3.1.33).
 *
 * `auto` is the interesting one: `@line` is 240ths of a line, so 240 is single, 360 is
 * one-and-a-half, 480 is double — and the common Normal style is 259, i.e.
 * 1.08. A document laid out at a flat single spacing is ~8% tight on EVERY line, which
 * moves every page break, so this is not a cosmetic detail.
 *
 * `exact` fixes the line box at `@line` twips and lets tall glyphs clip.
 * `atLeast` uses it as a floor.
 */
export type LineSpacingRule = 'auto' | 'exact' | 'atLeast';

/**
 * Resolved line spacing: the rule, and the value it applies.
 *
 * `value` means different things per rule — 240ths of a line under `auto`, points under `exact`
 * and `atLeast` — which is why the two travel together and neither is useful alone.
 */
export interface ParagraphLineSpacing {
  readonly rule: LineSpacingRule;
  /** `auto`: the 240ths-of-a-line multiplier numerator. Otherwise points. */
  readonly value: number;
  /** Legacy noExtraLineSpacing: retain the natural baseline within an exact-height box. */
  readonly preserveExactBaseline?: true;
  /** A wrap band tests only the line's content, not the extra an `auto` multiple adds. @internal */
  readonly wrapsContentOnly?: true;
  /**
   * DrawingML shape text: an `auto` line keeps its descent at the bottom of the box, so the
   * space a multiple adds or removes is above the glyphs, never below them.
   *
   * @internal
   */
  readonly descentAnchored?: true;
  /**
   * Active section line-grid pitch in points (`w:docGrid/@w:linePitch`). Present only when
   * the paragraph snaps to the grid; only with `auto`. See `line-grid.ts`.
   */
  readonly gridPitch?: number;
}

/** The document-level line rules a style cascade turns on for every paragraph it resolves. */
export function cascadeLineSpacingFlags(
  cascade:
    { readonly preserveExactLineBaseline?: true; readonly drawingTextLines?: true } | undefined
): Pick<ParagraphLineSpacing, 'preserveExactBaseline' | 'descentAnchored'> {
  return {
    ...(cascade?.preserveExactLineBaseline ? { preserveExactBaseline: true as const } : {}),
    ...(cascade?.drawingTextLines ? { descentAnchored: true as const } : {}),
  };
}

/** Single spacing: what a paragraph that says nothing gets. */
export const SINGLE_LINE_SPACING: ParagraphLineSpacing = Object.freeze({
  rule: 'auto' as const,
  value: 240,
});

/**
 * The usual Format > Paragraph dialog tops out at 132pt exact/atLeast and "Multiple 132". The
 * ceilings here are wider than the UI but bounded: `@line` is attacker-controlled and
 * becomes a line height, and an unbounded one paginates a short document into millions of
 * sheets.
 */
const MAX_LINE_SPACING_MULTIPLE = 132;
const MAX_LINE_SPACING_PT = 132 * 12;
/**
 * The least `auto` value, one 240th of a line, as `w:line="1"` gives. A line keeps a positive
 * height, so every line still moves the flow down the page.
 */
const MIN_LINE_SPACING_VALUE = 1;

/**
 * One resolved `w:pBdr` edge: its style, colour, thickness and gap.
 *
 * `widthPt` and `spacePt` are already converted and CLAMPED — both come from a file, and an
 * unbounded border width becomes a layout dimension.
 */
export interface ParagraphBorderEdge {
  /**
   * Authored `ST_Border` value (`single`, `dashed`, …). `none` marks a paragraph edge that
   * keeps its `w:space` and draws no rule; its `widthPt` is 0.
   */
  readonly val: string;
  /** RRGGBB, or null when auto/missing (paint defaults to black). */
  readonly color: string | null;
  /** Border thickness in points (`w:sz` is eighths of a point). */
  readonly widthPt: number;
  /** Gap from text to the rule, in points (`w:space`). */
  readonly spacePt: number;
  /**
   * `w:shadow` — layout offsets a drop shadow behind the rule.
   *
   * Present only when authored true, so an edge that says nothing keeps the shape earlier
   * fixtures assert. Resolved and carried; drawing it is deferred.
   */
  readonly shadow?: true;
}

/** The six `CT_PBdr` children, in schema order (ECMA-376 §17.3.1.24). */
export const PARAGRAPH_BORDER_SIDES = ['top', 'left', 'bottom', 'right', 'between', 'bar'] as const;

/**
 * Which of the six `CT_PBdr` edges.
 *
 * Four are physical box edges; `between` and `bar` are group-relative, drawn only where
 * consecutive paragraphs share a border definition.
 */
export type ParagraphBorderSide = (typeof PARAGRAPH_BORDER_SIDES)[number];

/**
 * A paragraph's resolved `w:pBdr` (ECMA-376 §17.3.1.24).
 *
 * `top`/`left`/`bottom`/`right` are the four physical edges of the box. The other two are
 * group-relative: `between` draws at a boundary INSIDE a run of consecutive paragraphs whose
 * border settings are identical, and `bar` is the vertical change-bar rule beside the
 * paragraph, drawn whether or not the paragraph groups with its neighbours.
 */
export interface ParagraphBorders {
  readonly top?: ParagraphBorderEdge;
  readonly left?: ParagraphBorderEdge;
  readonly bottom?: ParagraphBorderEdge;
  readonly right?: ParagraphBorderEdge;
  readonly between?: ParagraphBorderEdge;
  readonly bar?: ParagraphBorderEdge;
}

/** A paragraph that declares no `w:pBdr` at all, shared so the common case allocates nothing. */
const NO_PARAGRAPH_BORDERS: ParagraphBorders = Object.freeze({});

const HEX_COLOR = /^[0-9A-Fa-f]{6}$/;

/** `nil`/`none` suppress a border; anything else with a recognised thickness paints. */
const NO_BORDER = new Set(['nil', 'none']);

function integer(raw: string | undefined, allowNegative = false): number | null {
  if (raw === undefined) return null;
  // Up to 9 digits so oversized authored values reach the clamp rather than being dropped
  // as "non-numeric"; beyond that is garbage, not a measurement.
  if (!(allowNegative ? /^-?\d{1,9}$/ : /^\d{1,9}$/).test(raw)) return null;
  return Number(raw);
}

function clampNonNegative(value: number, max: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return value > max ? max : value;
}

/** Authored twips attribute to clamped spacing points, through the one conversion pair. */
function spacingPoints(raw: string | undefined): number {
  const authored = readTwipsMeasure(raw);
  if (authored === null) return 0;
  return clampNonNegative(twipsToPoints(twips(authored)), MAX_PARAGRAPH_SPACING_PT);
}

/** `ST_OnOff` carried as an attribute value: anything but an explicit off is on (§17.17.4). */
function isOn(raw: string): boolean {
  return raw !== '0' && raw !== 'false' && raw !== 'off';
}

function hexColor(raw: string | undefined): string | null {
  if (raw === undefined || raw === 'auto') return null;
  return HEX_COLOR.test(raw) ? raw.toUpperCase() : null;
}

function childNamed(node: OoxmlElement, localName: string): OoxmlElement | undefined {
  for (let index = 0; index < node.children.length; index += 1) {
    const child = node.children[index]!;
    if (child.kind !== 'textValue' && child.localName === localName) return child;
  }
  return undefined;
}

/**
 * Fold every entry of one `w:pPr` element name in a FLATTENED CASCADE into one attribute bag.
 *
 * A cascaded property list carries one entry per level — `w:docDefaults`, then each style in
 * the `basedOn` chain, then the paragraph's own `w:pPr` — in that order, LOWEST PRECEDENCE
 * FIRST. `Array.prototype.find` therefore answers the document's defaults and never the
 * paragraph's own formatting, which is the wrong end of the list: read that way, a paragraph
 * that had just been given 24pt of space before still reported the 8pt its `w:docDefaults`
 * set.
 *
 * Attributes merge INDEPENDENTLY, the rule {@link paragraphSpacing} and
 * {@link paragraphLineSpacing} already follow: `w:spacing` carries the line rule, the space
 * before and the space after in one element, and a style that states `w:before` alone must
 * leave the `w:after` an earlier level set in place.
 *
 * Returns null when no level states the element at all — not the same as one stating it with
 * no attributes.
 */
export function cascadedParagraphAttributes(
  props: readonly OoxmlProperty[],
  localName: string
): Readonly<Record<string, string>> | null {
  let merged: Record<string, string> | null = null;
  for (const property of props) {
    if (property.localName !== localName) continue;
    merged = { ...(merged ?? {}), ...(property.attributes ?? {}) };
  }
  return merged;
}

/**
 * Which sides of a paragraph's spacing came from `w:beforeAutospacing` / `w:afterAutospacing`
 * rather than an authored measurement.
 *
 * Callers that know a paragraph sits at a container edge need this: the auto value is
 * suppressed there, an authored one is not. With `fixedAutoSpacing`
 * (`w:doNotUseHTMLParagraphAutoSpacing`) nothing is substituted, so neither side is.
 */
export function paragraphAutoSpacingSides(
  props: readonly OoxmlProperty[],
  context?: Pick<ParagraphAutoSpacingContext, 'fixedAutoSpacing'>
): {
  readonly before: boolean;
  readonly after: boolean;
} {
  if (context?.fixedAutoSpacing === true) return { before: false, after: false };
  let before = false;
  let after = false;
  for (const property of props) {
    if (property.localName !== 'spacing') continue;
    const authoredBefore = property.attributes?.beforeAutospacing;
    const authoredAfter = property.attributes?.afterAutospacing;
    if (authoredBefore !== undefined) before = isOn(authoredBefore);
    if (authoredAfter !== undefined) after = isOn(authoredAfter);
  }
  return { before, after };
}

/**
 * Resolve `w:spacing` before/after from flat paragraph properties.
 *
 * Line spacing (`w:line` / `w:lineRule`) is a separate concern — it changes measured line
 * height, not the gap between paragraphs — and is not resolved here.
 *
 * `w:beforeAutospacing` / `w:afterAutospacing` REPLACE the authored measurement on their own
 * side rather than adding to it; see {@link AUTO_PARAGRAPH_SPACING_PT}. With
 * {@link ParagraphAutoSpacingContext.fixedAutoSpacing} they are ignored instead.
 */
export function paragraphSpacing(
  props: readonly OoxmlProperty[],
  context?: ParagraphAutoSpacingContext
): ParagraphSpacing {
  let before = 0;
  let after = 0;
  let beforeLines: number | null = null;
  let afterLines: number | null = null;
  let beforeAuto = false;
  let afterAuto = false;
  for (const property of props) {
    if (property.localName !== 'spacing') continue;
    // Merged PER ATTRIBUTE, not per element. `w:spacing` is one element carrying
    // independent attributes, and a later entry in the cascade overrides only what it
    // actually states: a style that sets `w:before` alone must not erase the `w:after`
    // that `w:docDefaults` set, which is exactly the shape the standard Heading styles have.
    const authoredBefore = property.attributes?.before;
    const authoredAfter = property.attributes?.after;
    if (authoredBefore !== undefined) before = spacingPoints(authoredBefore);
    if (authoredAfter !== undefined) after = spacingPoints(authoredAfter);
    if (property.attributes?.beforeLines !== undefined)
      beforeLines = integer(property.attributes.beforeLines, true);
    if (property.attributes?.afterLines !== undefined)
      afterLines = integer(property.attributes.afterLines, true);
    // The autospacing flags merge per attribute too, and independently of the measurement
    // beside them: a style may turn auto spacing OFF while leaving the `@before` it inherited
    // in place, and that paragraph must then use the measurement, not 0.
    const authoredBeforeAuto = property.attributes?.beforeAutospacing;
    const authoredAfterAuto = property.attributes?.afterAutospacing;
    if (authoredBeforeAuto !== undefined) beforeAuto = isOn(authoredBeforeAuto);
    if (authoredAfterAuto !== undefined) afterAuto = isOn(authoredAfterAuto);
  }
  // ECMA-376 Part 1, §17.3.1.33 says a specified `w:beforeLines`/`w:afterLines` makes a
  // consumer ignore `w:before`/`w:after`. Layout applies that only to a positive value: zero
  // (the schema default) means "no line units", so the twips measurement applies. The last
  // value in the cascade still decides, so a direct `w:afterLines="0"` cancels a style's line
  // units and the inherited or direct `w:after` applies. Documents carry exactly that pair when
  // a paragraph sets its spacing in points over a style that set it in lines.
  // `hidden-paragraph-mark.ts` reads the same rule (a positive value only).
  //
  // Layout uses a fixed 12pt line unit for paragraph margins without a document grid,
  // independently of the font size and the paragraph's line-spacing rule.
  if (beforeLines !== null && beforeLines > 0)
    before = clampNonNegative(
      (beforeLines * (context?.lineUnitPt ?? 12)) / 100,
      MAX_PARAGRAPH_SPACING_PT
    );
  if (afterLines !== null && afterLines > 0)
    after = clampNonNegative(
      (afterLines * (context?.lineUnitPt ?? 12)) / 100,
      MAX_PARAGRAPH_SPACING_PT
    );
  if (context?.fixedAutoSpacing !== true) {
    const auto = context?.inList ? 0 : AUTO_PARAGRAPH_SPACING_PT;
    if (beforeAuto) before = auto;
    if (afterAuto) after = auto;
  }
  return { before, after };
}

/**
 * Resolve `w:line` / `w:lineRule` from flat paragraph properties.
 *
 * Merged per attribute for the same reason as before/after: `w:spacing` is one element
 * carrying independent attributes, and a style that states only `@line` must not reset the
 * rule an earlier entry in the cascade set.
 *
 * A `w:spacing` (`CT_Spacing`, 17.3.1.33) that states `w:line="0"` together with
 * `w:lineRule="auto"` (`ST_LineSpacingRule`, 17.18.48) takes no visible height. The clauses do
 * not state this; it is measured. It resolves to one 240th of a line, never to zero.
 * A zero whose own element states no `auto` rule is not measured and stays single spacing.
 */
export function paragraphLineSpacing(props: readonly OoxmlProperty[]): ParagraphLineSpacing {
  let rule: LineSpacingRule | undefined;
  let line: number | undefined;
  let statesZeroAuto = false;
  for (const property of props) {
    if (property.localName !== 'spacing') continue;
    const authoredRule = property.attributes?.lineRule;
    if (authoredRule === 'auto' || authoredRule === 'exact' || authoredRule === 'atLeast') {
      rule = authoredRule;
    }
    const authoredLine = property.attributes?.line;
    if (authoredLine !== undefined) {
      const twips = readTwipsMeasure(authoredLine);
      if (twips !== null) {
        line = twips;
        statesZeroAuto = twips === 0 && authoredRule === 'auto';
      }
    }
  }
  if (line === undefined) return SINGLE_LINE_SPACING;
  // A negative `@line` (17.3.1.33 leaves it undefined) is an exact line height of its
  // magnitude in twentieths of a point, under every rule.
  if (line < 0) return { rule: 'exact', value: Math.min(-line / 20, MAX_LINE_SPACING_PT) };
  // Absent `@lineRule` with a present `@line` defaults to `auto` (17.3.1.33).
  const effective = rule ?? 'auto';
  if (effective === 'auto') {
    if (statesZeroAuto) return { rule: 'auto', value: MIN_LINE_SPACING_VALUE };
    const multiple = line / 240;
    if (!(multiple > 0)) return SINGLE_LINE_SPACING;
    return { rule: 'auto', value: Math.min(multiple, MAX_LINE_SPACING_MULTIPLE) * 240 };
  }
  // A negative or zero exact/atLeast is not a line box to draw; fall back rather
  // than paginate into a zero-height column.
  const points = line / 20;
  if (!(points > 0)) return SINGLE_LINE_SPACING;
  return { rule: effective, value: Math.min(points, MAX_LINE_SPACING_PT) };
}

/**
 * Apply resolved line spacing to a line's natural (glyph-derived) box.
 *
 * `auto` places its extra BELOW the line — the last line's multiple spacing still separates
 * it from the next paragraph. Putting that delta above inverted cover-page rhythm:
 * `w:line="460"` on "between" opened a large gap above the word and almost none before
 * "MERIDIAN".
 *
 * `atLeast` does the OPPOSITE: the box grows upward and the glyphs sit on its floor. A
 * captured control settles it — Times New Roman 12 pt at `w:line="360" w:lineRule="atLeast"`
 * puts the baseline at 15.36 pt, which is `18 - descent` snapped to the device
 * grid, where treating it like `auto` leaves the baseline at 11.28 and the text 4.08 pt too
 * high. `w:line="240" atLeast` is below the natural line, falls through to the natural
 * height, and is unaffected. See `.cache/pdf/claude-linerule/`.
 *
 * Exact-height boxes place their baseline at 80% of the height; the legacy
 * noExtraLineSpacing switch instead preserves the face baseline within the box.
 *
 * An `auto` or `atLeast` line of a snapping paragraph under an active line grid takes whole
 * pitches instead ({@link gridLineBox}); `trailing` then names the box below the glyphs.
 */
export function applyLineSpacing(
  spacing: ParagraphLineSpacing,
  naturalHeight: number,
  naturalBaseline: number
): { height: number; baseline: number; trailing?: number } {
  if (spacing.gridPitch !== undefined && spacing.gridPitch > 0 && spacing.rule !== 'exact') {
    return gridLineBox(
      { ...spacing, gridPitch: spacing.gridPitch },
      naturalHeight,
      naturalBaseline
    );
  }
  const height =
    spacing.rule === 'auto'
      ? naturalHeight * (spacing.value / 240)
      : spacing.rule === 'exact'
        ? spacing.value
        : Math.max(naturalHeight, spacing.value);
  // Exact-height lines use a fixed 80/20 baseline split, independent of the face.
  // Legacy noExtraLineSpacing retains the natural baseline (clamped to the box).
  if (spacing.rule === 'exact') {
    return {
      height,
      baseline: spacing.preserveExactBaseline
        ? Math.max(0, Math.min(naturalBaseline, height))
        : height * 0.8,
    };
  }
  const delta = height - naturalHeight;
  if (spacing.rule === 'auto' && spacing.descentAnchored) {
    return { height, baseline: naturalBaseline + delta };
  }
  if (delta < 0) {
    // A multiple below single scales the baseline with the line instead of keeping the
    // natural baseline and cutting the descent: measured against expected renders of
    // documents under 0.8x spacing, every body line then lands within 0.3pt.
    const baseline =
      spacing.rule === 'auto' ? naturalBaseline * (spacing.value / 240) : naturalBaseline;
    return { height, baseline: Math.max(0, Math.min(baseline, height)) };
  }
  // atLeast: grow the box UPWARD, so the glyph band keeps its depth below the baseline. The
  // growth is above the band, so none of it may hang below the bottom text margin.
  if (spacing.rule === 'atLeast') return { height, baseline: naturalBaseline + delta, trailing: 0 };
  // auto: grow the box downward; baseline stays put.
  return { height, baseline: naturalBaseline };
}

/**
 * `w:contextualSpacing` (17.3.1.9): drop before/after between paragraphs of the SAME
 * style. The built-in `ListParagraph` sets it, so every list authored with it gets a
 * paragraph gap between items without this.
 */
export function paragraphContextualSpacing(props: readonly OoxmlProperty[]): boolean {
  let value = false;
  for (const property of props) {
    if (property.localName !== 'contextualSpacing') continue;
    const raw = property.attributes?.val;
    value = raw === undefined || isOn(raw);
  }
  return value;
}

/**
 * One `CT_Border` element — `w:pBdr` edges and `w:pgBorders` edges are the SAME complex type.
 *
 * Shared so a page border reads `w:sz` (eighths of a point), `w:space` (points) and `w:color`
 * through exactly one parser: two readers of one schema type is two places for the eighths to
 * be forgotten. `nil` / `none` suppress the edge and return undefined.
 */
export function borderEdgeOf(node: OoxmlElement | undefined): ParagraphBorderEdge | undefined {
  return borderEdgeFromAttributes(borderAttributesOf(node));
}

function borderAttributesOf(
  node: OoxmlElement | undefined
): Readonly<Record<string, string>> | undefined {
  return (
    node &&
    Object.fromEntries(node.attributes.map((attribute) => [attribute.localName, attribute.value]))
  );
}

/** `w:space` of one `CT_Border`, in points. */
function borderSpacePt(attributes: Readonly<Record<string, string>> | undefined): number {
  return clampNonNegative(integer(attributes?.space) ?? 0, MAX_BORDER_SPACE_PT);
}

/** Shared CT_Border reader for tree edges and flattened character properties. @internal */
export function borderEdgeFromAttributes(
  attributes: Readonly<Record<string, string>> | undefined
): ParagraphBorderEdge | undefined {
  const val = attributes?.val;
  if (!val || NO_BORDER.has(val)) return undefined;

  // `w:sz` is eighths of a point. Missing size yields a hairline so a border that declares
  // a style but no thickness still paints — matching the default of ½pt for bare edges.
  const eighths = integer(attributes?.sz);
  const widthPt =
    eighths === null ? 0.5 : clampNonNegative(eighths / 8, MAX_BORDER_WIDTH_PT) || 0.5;

  const spacePt = borderSpacePt(attributes);

  const shadow = attributes?.shadow;
  const hasShadow =
    shadow !== undefined && shadow !== '0' && shadow !== 'false' && shadow !== 'off';

  return {
    val,
    color: hexColor(attributes?.color),
    widthPt,
    spacePt,
    ...(hasShadow ? { shadow: true as const } : {}),
  };
}

/**
 * One `w:pBdr` edge (CT_PBdr, ECMA-376 Part 1 §17.3.1.24).
 *
 * ST_Border (§17.18.2) gives `nil` and `none` the same meaning, but in measured layouts a `none`
 * edge keeps its `w:space` (CT_Border) without a rule, and a `nil` edge keeps nothing. This
 * applies to the edges that take flow height: `top` (§17.3.1.42), `bottom` (§17.3.1.7) and
 * `between` (§17.3.1.5). Page, character and table borders do not follow this rule, so it stays
 * out of `borderEdgeFromAttributes`.
 */
function paragraphEdgeOf(
  node: OoxmlElement | undefined,
  side: ParagraphBorderSide
): ParagraphBorderEdge | undefined {
  const attributes = borderAttributesOf(node);
  const edge = borderEdgeFromAttributes(attributes);
  if (edge || attributes?.val !== 'none') return edge;
  if (side !== 'top' && side !== 'bottom' && side !== 'between') return undefined;
  const spacePt = borderSpacePt(attributes);
  return spacePt > 0 ? { val: 'none', color: null, widthPt: 0, spacePt } : undefined;
}

/** Whether a resolved edge draws a rule. A `none` edge only keeps its space. */
export function drawsParagraphBorder(edge: ParagraphBorderEdge | undefined): boolean {
  return edge !== undefined && edge.val !== 'none';
}

/** Whether any edge of a paragraph draws a rule. */
export function drawsParagraphBorders(borders: ParagraphBorders): boolean {
  return PARAGRAPH_BORDER_SIDES.some((side) => drawsParagraphBorder(borders[side]));
}

/** The edges that draw a rule. Returns the same object when every edge does. */
export function drawnParagraphBorders(borders: ParagraphBorders): ParagraphBorders {
  if (PARAGRAPH_BORDER_SIDES.every((side) => !borders[side] || drawsParagraphBorder(borders[side])))
    return borders;
  return Object.fromEntries(
    Object.entries(borders).filter(([, edge]) => drawsParagraphBorder(edge))
  );
}

/**
 * Every edge of one `w:pBdr` element.
 *
 * `w:start`/`w:end` are the logical-direction synonyms some files use instead of
 * `w:left`/`w:right`; the physical name wins when a file states both, because that is the
 * one the transitional schema (§17.3.1.24) actually declares.
 */
function bordersOfElement(pBdr: OoxmlElement): ParagraphBorders {
  const top = paragraphEdgeOf(childNamed(pBdr, 'top'), 'top');
  const left = paragraphEdgeOf(childNamed(pBdr, 'left') ?? childNamed(pBdr, 'start'), 'left');
  const bottom = paragraphEdgeOf(childNamed(pBdr, 'bottom'), 'bottom');
  const right = paragraphEdgeOf(childNamed(pBdr, 'right') ?? childNamed(pBdr, 'end'), 'right');
  const between = paragraphEdgeOf(childNamed(pBdr, 'between'), 'between');
  const bar = paragraphEdgeOf(childNamed(pBdr, 'bar'), 'bar');
  return {
    ...(top ? { top } : {}),
    ...(left ? { left } : {}),
    ...(bottom ? { bottom } : {}),
    ...(right ? { right } : {}),
    ...(between ? { between } : {}),
    ...(bar ? { bar } : {}),
  };
}

/**
 * Resolve `w:pBdr` from the paragraph-properties node.
 *
 * Nested — every edge is a child of `pBdr`, not an attribute — so this reads the typed tree
 * rather than the flattened `OoxmlProperty[]` bag `propertiesOf` builds for leaf props.
 */
export function paragraphBorders(pPr: OoxmlNode | undefined): ParagraphBorders {
  if (!pPr || pPr.kind === 'textValue') return {};
  const pBdr = childNamed(pPr, 'pBdr');
  if (!pBdr) return {};
  return bordersOfElement(pBdr);
}

/** The element one edge reads from: the physical name, else its logical alias. */
function edgeElementOf(pBdr: OoxmlElement, side: ParagraphBorderSide): OoxmlElement | undefined {
  if (side === 'left') return childNamed(pBdr, 'left') ?? childNamed(pBdr, 'start');
  if (side === 'right') return childNamed(pBdr, 'right') ?? childNamed(pBdr, 'end');
  return childNamed(pBdr, side);
}

/**
 * `w:pBdr` after the style cascade, folded EDGE BY EDGE.
 *
 * Each level overrides only the edges it states: a `basedOn` style that adds `w:left` keeps
 * its ancestor's top and bottom, and a paragraph's own `w:bottom` replaces only the bottom.
 * An absent edge inherits; `nil`/`none` turn an inherited rule off. A `none` edge replaces it
 * with its own `w:space` (`paragraphEdgeOf`).
 */
export function cascadedParagraphBorders(
  paragraphPropertyNodes: readonly OoxmlNode[]
): ParagraphBorders {
  let borders: ParagraphBorders = NO_PARAGRAPH_BORDERS;
  for (let index = 0; index < paragraphPropertyNodes.length; index += 1) {
    const node = paragraphPropertyNodes[index]!;
    if (!node || node.kind === 'textValue') continue;
    const pBdr = childNamed(node, 'pBdr');
    if (!pBdr) continue;
    let next: { -readonly [Side in ParagraphBorderSide]?: ParagraphBorderEdge } | undefined;
    for (let at = 0; at < PARAGRAPH_BORDER_SIDES.length; at += 1) {
      const side = PARAGRAPH_BORDER_SIDES[at]!;
      const element = edgeElementOf(pBdr, side);
      if (!element) continue;
      next ??= { ...borders };
      const edge = paragraphEdgeOf(element, side);
      if (edge) next[side] = edge;
      else delete next[side];
    }
    if (next) borders = next;
  }
  return borders;
}

/**
 * Visual stroke thickness layout publishes for one edge (points).
 *
 * Compound `ST_Border` values (`double`, …) use the shared inflated band so a thin
 * `w:sz="3"` double still occupies a visible double-line box — matching table borders.
 */
export function paragraphBorderStrokeWidthPt(edge: ParagraphBorderEdge): number {
  return borderStrokeWidthPt(edge.val, edge.widthPt);
}

/**
 * Extent one border edge occupies away from the text it decorates: gap plus rule, in points.
 *
 * Vertically that is flow height — a top rule pushes the first line down, a bottom rule holds
 * the page open below the last one — so pagination has to see it. Horizontally it is
 * publish-only: left/right paragraph rules draw OUTSIDE the text column and never
 * re-break the lines, which is why adding a box to a paragraph does not reflow it.
 */
export function paragraphBorderExtentPt(edge: ParagraphBorderEdge | undefined): number {
  if (!edge) return 0;
  // A shadowed edge takes its own width once more: the box moves down by it under a shadowed
  // top rule, and the shadow band lies below a shadowed bottom rule.
  const stroke = paragraphBorderStrokeWidthPt(edge);
  return edge.spacePt + stroke + (edge.shadow ? stroke : 0);
}

/** Vertical extent a bottom border adds below the last line (gap + rule). */
export function bottomBorderExtentPt(edge: ParagraphBorderEdge | undefined): number {
  return paragraphBorderExtentPt(edge);
}

/**
 * Identity of a paragraph's border set, for the `w:between` group rule.
 *
 * Layout treats consecutive paragraphs with the same outer borders as ONE bordered block
 * (`paragraphBorderGroupKey` can leave out `w:between` and `w:bar`): the top rule draws above
 * the first, the bottom rule below the last, and each interior boundary gets `w:between` or
 * nothing (§17.3.1.24). That is why applying a box to three selected paragraphs draws one box and not
 * three.
 *
 * Empty string means "no borders", which never groups with anything.
 */
export function paragraphBordersFingerprint(borders: ParagraphBorders): string {
  const parts: string[] = [];
  for (const side of PARAGRAPH_BORDER_SIDES) {
    const edge = borders[side];
    if (!edge) continue;
    parts.push(
      `${side}:${edge.val},${edge.color ?? 'auto'},${edge.widthPt},${edge.spacePt},${edge.shadow ? 1 : 0}`
    );
  }
  return parts.join('|');
}

/**
 * Gap to insert before a paragraph once the previous paragraph's `after` is already in the
 * flow cursor — layout takes the larger of the two rather than summing them.
 */
export function collapsedSpaceBefore(before: number, previousAfter: number): number {
  return Math.max(before, previousAfter) - previousAfter;
}

/**
 * Applied before-spacing for placement (compatibility mode 15 and above).
 *
 * Adjacent before/after still collapse to the larger gap, but before is dropped entirely when
 * the paragraph naturally moves to the top of a page mid-section. An explicit page-break-before
 * paragraph, or the first paragraph of a document/section, retains before. Callers publish this
 * applied value on the fragment so shading, borders,
 * selection, and paint share one geometry.
 */
export function appliedSpaceBefore(
  before: number,
  previousAfter: number,
  atTopOfPage: boolean,
  preserveAtPageStart: boolean
): number {
  if (atTopOfPage && !preserveAtPageStart) return 0;
  return collapsedSpaceBefore(before, previousAfter);
}
