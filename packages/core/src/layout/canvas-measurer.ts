import { isFontFamilyName } from '../store/package/font-family-name.ts';
import { fontFamilyStack } from './glyph-fallback-aliases.ts';
import { usesInstalledFamilies } from './installed-font-policy.ts';
import { isRunKerningEnabled, kernsText } from './run-kerning.ts';
// Browser/canvas-backed text measurement for the semantic layout lane.
//
// Layout itself stays DOM-free: this module is an optional adapter of the `TextMeasurer`
// port. The editor composition root creates a 2d canvas context (the only browser seam)
// and injects it here. SSR, tests under happy-dom (no real canvas), and non-browser
// runtimes keep the deterministic fixed measurer.
//
// Font shorthand construction mirrors `semantic-paint.ts` run-style semantics (family,
// point size, bold, italic, super/subscript shrink) so measured advances agree with the
// painted glyphs. Family names are file-derived: only the paint sink's allowlist is
// interpolated into the CSS font shorthand — never an unsanitized string.
//
// Line metrics come from canvas `fontBoundingBox*` (ascent + descent) when the host
// reports them, otherwise a bounded size×1.15 / 0.8 fallback. Paint consumes the
// layout-published line height as an explicit pixel value — never CSS `line-height:
// normal` — so this module must not mount a DOM probe or call `getBoundingClientRect`.
//
// The line box here does NOT match `shaped-measurer.ts` exactly, and it cannot. That matters
// more than it sounds: `resolveDefaultSurfaceMeasurer` hands this measurer to the surface as
// the WHOLE document's whenever a 2d context exists and no shaper was injected, so the
// residual below is the amount by which one file paginates differently with HarfBuzz loaded
// and without it.
//
// The single-spaced line box is ascent + descent + `hhea.lineGap`, which the shaped path
// reads straight out of the font. `TextMetrics` reports no leading at all — there is no
// `fontBoundingBoxLeading`, and the one place a browser sums the three is CSS `line-height:
// normal`, which this module may not reach for. Canvas cannot even say WHETHER a face has a
// gap, so "use the face box when it is already complete" is not implementable here.
//
// What the face box IS is a lower bound on the full line box, because the term it omits is
// non-negative. The height below is therefore the larger of that bound and the deterministic
// 1.15 em floor — a trade, not an agreement. Measured in Chromium with the face box read at
// `LINE_BOX_REFERENCE_PX`, error against ascent + descent + lineGap (`line-height: normal`):
//
//   face                face box alone     with the floor
//   Liberation Sans     -2.9%              0.0%
//   Liberation Serif    -3.5%              +0.1%
//   Carlito              0.0%              unchanged
//   Liberation Mono     +0.1%              +1.5%
//
// The floor is the better trade — worst case 3.5% down to 1.5%, and the two faces carrying
// Arial's and Times New Roman's gaps come onto that number — but it is not free: Liberation
// Mono is 1.1328 em, under the floor, so a Liberation Mono document paginates at 1.15 em per
// line here against the shaper's 1.1328. Closing that needs the gap from somewhere other
// than canvas.
//
// LAYOUT DOES NOT DEPEND ON ZOOM. Every number this module returns is a function of the run
// style and the installed face only:
//
// - The face box is read at `LINE_BOX_REFERENCE_PX` and scaled to the point size. Browsers
//   round `fontBoundingBox*` to whole pixels, so a box read at the painted size changed with
//   the zoom level (Carlito 11 pt: 17.33, 18.00, 17.60 and 18.00 px at 75/100/125/150%), and a
//   page break moved when the reader zoomed.
// - Advances and ink boxes are measured at `scale`, which the editor fixes at one value for
//   every zoom level (`MEASUREMENT_SCALE` in `editor/surface-measurement.ts`). Paint draws the
//   same text at the zoomed size with unhinted advances (`textRendering: geometricPrecision`
//   here and in `isolatePageFromHost`), which scale with the font size, so the painted
//   width follows the measured one at every zoom, as it does on the shaped path. Measured in
//   Chromium from 50% to 200%, painted lines differ from the laid-out width by under 0.1% on
//   average. A line paints with `white-space: pre` and visible overflow, so a hair of extra
//   width neither wraps nor clips.

import type { TextMeasurer } from './semantic-records.ts';
import { glyphSizeFactorOf, type ResolvedRunStyle } from './run-style.ts';
import { createFixedMeasurer } from './fixed-measurer.ts';
import { authoredLineBox, recordedLineBoxFamily } from './authored-line-boxes.ts';
import { segmentGraphemes } from './grapheme.ts';
import { withMeasuredFaceRefresh } from './measured-face-refresh-port.ts';
import { fontFamilyClassFromName } from '../store/package/font-family-class.ts';

/**
 * The stack used when a run names no font (or names one the sink refuses).
 *
 * Paint only sets `font-family` when `w:rFonts` supplies a validated name, so an unstyled
 * run inherits the surrounding face. Measuring one stack and painting another drifts every
 * advance; this is the standard Latin fallback the canvas path measures against.
 */
export const DEFAULT_CANVAS_FONT_STACK = 'Calibri, Carlito, Helvetica, Arial, sans-serif';

const SERIF_FALLBACK_STACK = '"Times New Roman", "Liberation Serif", Tinos, serif';
const MONO_FALLBACK_STACK = '"Courier New", "Liberation Mono", Cousine, monospace';
/**
 * Serif Hangul faces: Batang, then the faces macOS and Linux install. The glyphs that a serif
 * Korean face lacks draw in Batang, not in a Gothic face.
 */
const SERIF_HANGUL_FALLBACK_STACK = 'Batang, AppleMyungjo, "Noto Serif CJK KR", serif';

/**
 * The stack a declared family falls through to when no face for it is installed, or when its
 * face lacks a glyph: one of the family's own class when its name states one ("… Serif",
 * "… Mono"), else `base`. A missing serif family set in the sans-serif default changed the
 * look of every line it drew. Paint and the canvas measurer both build their stack here, so
 * they keep falling back to the same face. The class decides alone, not `base`: paint never
 * sees a host's own base, so a classed family taking that base in one path and the class
 * stack in the other would draw with a face the layout did not measure.
 *
 * `serifHangulFace` tells the families that the document's font table records as serif faces
 * of a Korean character set. Those fall back to serif Hangul faces.
 */
export function fallbackStackForFamily(
  family: string | null,
  base: string = DEFAULT_CANVAS_FONT_STACK,
  serifHangulFace?: (family: string) => boolean
): string {
  if (!family) return base;
  if (serifHangulFace?.(family)) return SERIF_HANGUL_FALLBACK_STACK;
  const kind = fontFamilyClassFromName(family);
  return kind === 'serif' ? SERIF_FALLBACK_STACK : kind === 'mono' ? MONO_FALLBACK_STACK : base;
}

/**
 * Declared family (case-folded) → the METRIC-COMPATIBLE face this stack falls through to
 * when the declared one is not installed.
 *
 * Only families whose substitute actually appears in {@link DEFAULT_CANVAS_FONT_STACK}
 * belong here, because only those are what the browser will really pick: a run declaring
 * `Times New Roman` is measured against `"Times New Roman", ${DEFAULT_CANVAS_FONT_STACK}`,
 * which names no serif substitute, so an installed Liberation Serif never gets used and
 * must not be claimed. Carlito is Calibri's metric twin — identical advance widths — so a
 * Calibri run on a host with Carlito wraps and paginates on the same advance widths, in
 * both measurement and paint (the paint sink trails the same stack).
 *
 * The compatibility notice reads this to avoid warning about a substitution that costs no
 * fidelity. `packages/core/src/layout/__tests__/canvas-measurer.test.ts` pins every entry
 * against the stack so the two cannot drift.
 */
export const METRIC_COMPATIBLE_FALLBACK_FAMILIES: ReadonlyMap<string, string> = new Map([
  ['calibri', 'Carlito'],
]);

/**
 * Default width-cache capacity before least-recently-used eviction.
 *
 * Sized past the working set of a several-hundred-page document: the canvas path carries
 * whole cold opens (fonts still resolving) and the per-run fallback of the shaped
 * measurer, and a cap under the distinct-string count made every full pass re-measure
 * what the previous one had just evicted.
 */
export const DEFAULT_MAX_CANVAS_WIDTH_CACHE_ENTRIES = 65536;
/** Default line-metrics cache capacity (one entry per distinct font shorthand). */
export const DEFAULT_MAX_CANVAS_METRICS_CACHE_ENTRIES = 256;

/**
 * The canvas font size, in CSS pixels, at which the face box is read.
 *
 * The face box is the single line height that `w:spacing` (`CT_Spacing`, ECMA-376 Part 1
 * §17.3.1.33) multiplies for `w:lineRule="auto"`, at the run size `w:sz` (`CT_HpsMeasure`,
 * §17.3.2.38) gives in half-points. Neither depends on the zoom level, so the line box must not.
 *
 * Browsers report `fontBoundingBoxAscent` and `fontBoundingBoxDescent` in whole pixels. Read
 * at the painted size, that rounding is a different share of the em at each size, so the line
 * box changed with the zoom level. One fixed size gives every size and zoom level the same
 * ratio, so the line box follows the face and the point size alone, as on the shaped path.
 *
 * 1024 px is half the 2048-unit em of most TrueType faces, so an even `hhea` value reads back
 * exactly, and any other value is off by less than one pixel in 1024. The size must stay
 * small: some browsers read a canvas font above 2000 px as 2000 px.
 */
const LINE_BOX_REFERENCE_PX = 1024;

/**
 * The size and the text that identify what a face measures now; see `facePrints`. The text has
 * kerned Latin pairs, digits, and one or two characters of other scripts and of the symbol
 * private-use range, so a face that covers only one of them still moves the answer.
 */
const FACE_PRINT_PX = 64;
const LATIN_PRINT = 'AVA To Wa fi 0123 .,\u00E9';
const FACE_PRINT_SAMPLE =
  LATIN_PRINT + '\u03A9\u0416\u05D0\u0639\u0915\u0E01\u3042\u4E2D\uD55C\uF021\uF0A1';

/** Above this many samples a face load invalidates every cached measurement. */
const MAX_FACE_PRINTS = 512;
// Cover short runs without letting one font consume the whole probe budget.
const MAX_SINGLE_GLYPHS = 16;

interface BoundedLruCache<K, V> {
  get(key: K): V | undefined;
  set(key: K, value: V): void;
  clear(): void;
  readonly size: number;
  readonly evictions: number;
}

/** Finite positive cache capacity: undefined → fallback; invalid explicit → 1; else floor. */
function normalizeCacheCapacity(raw: number | undefined, fallback: number): number {
  if (raw === undefined) return Math.max(1, Math.floor(fallback));
  if (!(Number.isFinite(raw) && raw > 0)) return 1;
  return Math.max(1, Math.floor(raw));
}

interface LruEntry<K, V> {
  readonly key: K;
  value: V;
  older: LruEntry<K, V> | null;
  newer: LruEntry<K, V> | null;
}

/**
 * A bounded least-recently-used cache. A linked list beside the map holds the recency order,
 * so a hit relinks one entry instead of deleting and re-inserting its key.
 */
function createBoundedLruCache<K, V>(capacity: number): BoundedLruCache<K, V> {
  const entries = new Map<K, LruEntry<K, V>>();
  let oldest: LruEntry<K, V> | null = null;
  let newest: LruEntry<K, V> | null = null;
  let evictions = 0;
  const unlink = (entry: LruEntry<K, V>): void => {
    if (entry.older) entry.older.newer = entry.newer;
    else oldest = entry.newer;
    if (entry.newer) entry.newer.older = entry.older;
    else newest = entry.older;
    entry.older = null;
    entry.newer = null;
  };
  const append = (entry: LruEntry<K, V>): void => {
    entry.older = newest;
    entry.newer = null;
    if (newest) newest.newer = entry;
    else oldest = entry;
    newest = entry;
  };
  return {
    get(key) {
      const entry = entries.get(key);
      if (entry === undefined) return undefined;
      if (entry !== newest) {
        unlink(entry);
        append(entry);
      }
      return entry.value;
    },
    set(key, value) {
      const existing = entries.get(key);
      if (existing) {
        existing.value = value;
        if (existing !== newest) {
          unlink(existing);
          append(existing);
        }
        return;
      }
      const entry: LruEntry<K, V> = { key, value, older: null, newer: null };
      entries.set(key, entry);
      append(entry);
      while (entries.size > capacity && oldest) {
        const evicted: LruEntry<K, V> = oldest;
        unlink(evicted);
        entries.delete(evicted.key);
        evictions += 1;
      }
    },
    clear() {
      entries.clear();
      oldest = null;
      newest = null;
    },
    get size() {
      return entries.size;
    },
    get evictions() {
      return evictions;
    },
  };
}

/**
 * The canvas text-metrics surface the editor injects.
 *
 * Structural subset of `CanvasRenderingContext2D` — declared here so the layout lane stays
 * off the DOM lib. Hosts pass a real 2d context; tests pass a controllable mock.
 */
export interface CanvasTextMetrics {
  readonly width: number;
  readonly actualBoundingBoxLeft?: number;
  readonly actualBoundingBoxRight?: number;
  readonly actualBoundingBoxAscent?: number;
  readonly actualBoundingBoxDescent?: number;
  readonly fontBoundingBoxAscent?: number;
  readonly fontBoundingBoxDescent?: number;
}

/**
 * The slice of a 2D canvas context measurement needs.
 *
 * A structural subset rather than `CanvasRenderingContext2D`, so layout stays DOM-free and a test
 * can supply a deterministic stub.
 */
export interface CanvasTextContext {
  font: string;
  /** Optional browser kerning control; older contexts retain their native behavior. */
  fontKerning?: 'auto' | 'normal' | 'none';
  /** Optional glyph advance control; older contexts retain their native behavior. */
  textRendering?: 'auto' | 'optimizeSpeed' | 'optimizeLegibility' | 'geometricPrecision';
  textAlign?: 'left' | 'right' | 'center' | 'start' | 'end';
  direction?: 'ltr' | 'rtl' | 'inherit';
  textBaseline?: 'top' | 'hanging' | 'middle' | 'alphabetic' | 'ideographic' | 'bottom';
  measureText(text: string): CanvasTextMetrics;
}

/**
 * How the canvas measurer resolves fonts, scales, and bounds its caches. Every field optional.
 *
 * Layout never creates a canvas itself: without a `context` this measurer does not exist and the
 * surface falls back to fixed metrics.
 */
export interface CanvasMeasurerOptions {
  /**
   * CSS pixels per layout point at which advances and ink boxes are measured. Defaults to 1.
   *
   * Advances are converted back to points, so the value sets the measuring precision, not the
   * result's unit. Use one value for the life of a layout and not the zoom level: the editor
   * measures at 96/72 at every zoom, so line breaks do not move when the reader zooms. The
   * line box does not depend on this value.
   */
  readonly scale?: number;
  readonly fallbackFamily?: string;
  /**
   * The engine-minted family a document-embedded face was registered under, if any.
   *
   * Paint prefers this alias over the declared family, so measurement has to as well: a
   * document whose face is embedded rather than installed would otherwise be measured
   * against the fallback and painted with the embedded glyphs, and every advance, wrap
   * point and page break would be taken from a font the reader never sees.
   */
  readonly fontAlias?: (family: string) => string | undefined;
  /**
   * Whether the document's font table records a family as a serif Korean face. Paint takes
   * the same lookup, so the glyphs that such a face lacks measure in the face they paint in.
   * @internal
   */
  readonly serifHangulFace?: (family: string) => boolean;
  /**
   * Injected 2d text context from the editor/browser seam.
   *
   * `undefined` or `null` makes {@link tryCreateCanvasMeasurer} return null so the surface
   * falls back to the fixed measurer. Layout never creates a canvas element itself.
   */
  readonly context?: CanvasTextContext | null;
  /**
   * Unique `(font, text)` width entries retained before LRU eviction.
   *
   * Long editing sessions measure many transient paragraph states; bounding this cache keeps
   * memory predictable without changing layout output.
   */
  readonly maxWidthEntries?: number;
  /** Distinct font-shorthand line metrics retained before LRU eviction. */
  readonly maxMetricsEntries?: number;
}

/**
 * The measurer a surface ended up with, plus the identity its cache keys must include.
 *
 * The `producer` string is load-bearing: the same canvas measuring against document-embedded
 * faces produces DIFFERENT advances, so the two must not share a cache key space or a document
 * would keep its pre-font pagination after the font arrived.
 */
export interface ResolvedSurfaceMeasurer {
  readonly measurer: TextMeasurer;
  /**
   * Cache-invalidation identity when the caller did not supply `producer`.
   *
   * `canvas-measurer+embedded` is the canvas measurer resolving document-embedded faces:
   * the same canvas, different advances, so it must not share a cache key space.
   */
  readonly producer: 'canvas-measurer' | 'canvas-measurer+embedded' | 'fixed-measurer';
}

/**
 * Whether an injected canvas text context is usable for measurement.
 *
 * Availability is decided by the editor seam (which alone may create a canvas). Layout
 * never probes `document` — a missing context is simply "unavailable".
 */
export function isCanvasMeasurementAvailable(
  context: CanvasTextContext | null | undefined = null
): boolean {
  return context != null && typeof context.measureText === 'function';
}

/**
 * Build a canvas-backed measurer, or `null` when no 2d context was injected.
 *
 * Prefer {@link resolveDefaultSurfaceMeasurer} at the editor surface: that keeps the
 * fixed fallback for SSR/tests in one place.
 */
export function tryCreateCanvasMeasurer(options: CanvasMeasurerOptions = {}): TextMeasurer | null {
  const scale = options.scale ?? 1;
  if (!(scale > 0) || !Number.isFinite(scale)) return null;
  const fallbackFamily = options.fallbackFamily ?? DEFAULT_CANVAS_FONT_STACK;
  const context = options.context ?? null;
  if (!isCanvasMeasurementAvailable(context)) return null;
  // Narrowed by the guard above.
  const ctx = context!;
  // Paint draws unhinted advances (`isolatePageFromHost`). Hinted canvas advances, rounded to
  // whole pixels for a web font on Chromium for Linux, would measure other widths.
  if ('textRendering' in ctx) ctx.textRendering = 'geometricPrecision';

  const widthCache = createBoundedLruCache<string, number>(
    normalizeCacheCapacity(options.maxWidthEntries, DEFAULT_MAX_CANVAS_WIDTH_CACHE_ENTRIES)
  );
  const metricsCache = createBoundedLruCache<string, { height: number; baseline: number }>(
    normalizeCacheCapacity(options.maxMetricsEntries, DEFAULT_MAX_CANVAS_METRICS_CACHE_ENTRIES)
  );

  const fontAlias = options.fontAlias;
  // Whether the browser resolves a recorded family: the advance of a sample changes from the
  // generic face's when it does. Only recorded family names reach the probe.
  const familyProbes = new Map<string, boolean>();
  const browserHasFamily = (family: string): boolean => {
    const known = familyProbes.get(family);
    if (known !== undefined) return known;
    const sample = 'The quick brown fox 0123';
    let resolved = false;
    for (const generic of ['monospace', 'serif']) {
      ctx.font = `32px ${generic}`;
      const base = ctx.measureText(sample).width;
      ctx.font = `32px "${family}", ${generic}`;
      if (ctx.measureText(sample).width !== base) {
        resolved = true;
        break;
      }
    }
    familyProbes.set(family, resolved);
    return resolved;
  };

  const fontOf = (
    style: ResolvedRunStyle,
    text = '',
    sizePx: number = style.fontSizePt * glyphSizeFactorOf(style) * scale
  ): string => {
    // Re-validated at the sink: a font name is file-derived and this builds a CSS font
    // shorthand, so a name that could close the string is refused rather than escaped.
    // The alias is engine-minted, never file-derived, and is validated on the same rule
    // so one code path cannot become the hole the other closed.
    const declared =
      style.fontFamily && isFontFamilyName(style.fontFamily) ? style.fontFamily : null;
    const aliased = declared ? fontAlias?.(declared) : undefined;
    const alias = aliased && isFontFamilyName(aliased) ? aliased : null;
    const stack = fallbackStackForFamily(declared, fallbackFamily, options.serifHangulFace);
    // The same list as paint, with the glyph fallback faces behind the alias.
    const family = declared
      ? fontFamilyStack(fontAlias, alias, declared, stack, style, text)
      : fallbackFamily;
    const weight = style.bold ? 'bold' : 'normal';
    const slant = style.italic ? 'italic' : 'normal';
    const variant = style.smallCaps ? 'small-caps' : 'normal';
    return `${slant} ${variant} ${weight} ${sizePx}px ${family}`;
  };

  // What each face measured when its first width or line box was cached. The browser answers
  // from the faces it has at that moment. A face that the page loads later (a host
  // `@font-face` rule that the first use of the family starts to fetch) changes the answer,
  // and the cached values then describe the fallback face. `refresh` finds that.
  const facePrints = new Map<string, Map<string, string>>();
  let printCount = 0;
  let facesBeyondPrints = false;
  const printOf = (face: string, sample: string): string => {
    ctx.font = face;
    if ('fontKerning' in ctx) ctx.fontKerning = 'normal';
    const metrics = ctx.measureText(sample);
    return `${metrics.width}|${metrics.fontBoundingBoxAscent}|${metrics.fontBoundingBoxDescent}`;
  };
  // Take the sample before the caller sets its font and kerning for the real measurement.
  const addPrint = (face: string, prints: Map<string, string>, sample: string) => {
    if (printCount === MAX_FACE_PRINTS) {
      facesBeyondPrints = true;
      return;
    }
    prints.set(sample, printOf(face, sample));
    printCount++;
  };
  // w:rFonts (CT_Fonts, ECMA-376 Part 1 §17.3.2.26) selects faces by script.
  // The mixed sample can load many fallback faces just to measure a checkbox.
  // Probe the non-ASCII characters in use, including a w:sym (CT_Sym, §17.3.3.30).
  // A face with many distinct characters also gets the mixed sample. Keep the
  // earlier probes until refresh because a host face can load between runs.
  const noteFace = (style: ResolvedRunStyle, text = ''): void => {
    if (facesBeyondPrints) return;
    const face = fontOf(style, text, FACE_PRINT_PX);
    let prints = facePrints.get(face);
    if (!prints) {
      prints = new Map();
      facePrints.set(face, prints);
      addPrint(face, prints, LATIN_PRINT);
    }
    if (!text || prints.has(FACE_PRINT_SAMPLE) || !/[\u0080-\uffff]/.test(text)) return;
    for (const char of text) {
      if (char.charCodeAt(0) < 128 || prints.has(char)) continue;
      // The Latin sample occupies the first entry.
      const sample = prints.size > MAX_SINGLE_GLYPHS ? FACE_PRINT_SAMPLE : char;
      addPrint(face, prints, sample);
      if (facesBeyondPrints || sample === FACE_PRINT_SAMPLE) return;
    }
  };
  const faceChanged = (): boolean => {
    if (facesBeyondPrints) return true;
    for (const [face, prints] of facePrints) {
      for (const [sample, print] of prints) {
        if (printOf(face, sample) !== print) return true;
      }
    }
    return false;
  };
  const refresh = (): boolean => {
    if (!faceChanged()) return false;
    widthCache.clear();
    metricsCache.clear();
    familyProbes.clear();
    facePrints.clear();
    printCount = 0;
    facesBeyondPrints = false;
    return true;
  };

  /** Painted pixels back to layout units, then the properties layout applies itself. */
  const scaled = (width: number, text: string, style: ResolvedRunStyle): number =>
    (width / scale) * (style.horizontalScalePercent / 100) + text.length * style.characterSpacingPt;

  const canvas: TextMeasurer = {
    measure(text, style) {
      if (text.length === 0) return 0;
      const font = fontOf(style, text);
      const kerns = kernsText(style, text);
      const key = `${font}\0${kerns}\0${text}`;
      const cached = widthCache.get(key);
      if (cached !== undefined) return scaled(cached, text, style);
      noteFace(style, text);
      ctx.font = font;
      if ('fontKerning' in ctx) ctx.fontKerning = kerns ? 'normal' : 'none';
      const width = ctx.measureText(text).width;
      widthCache.set(key, width);
      return scaled(width, text, style);
    },
    inkBounds(text, style) {
      if (
        !text ||
        text.length > 2 ||
        style.shaping?.direction === 'rtl' ||
        segmentGraphemes(text).length !== 1
      )
        return undefined;
      ctx.font = fontOf(style, text);
      if ('fontKerning' in ctx) ctx.fontKerning = isRunKerningEnabled(style) ? 'normal' : 'none';
      // Canvas bearings are relative to textAlign. Paint uses a left glyph origin.
      const alignment = ctx.textAlign;
      const direction = ctx.direction;
      let metrics: CanvasTextMetrics;
      try {
        if (alignment !== undefined) ctx.textAlign = 'left';
        if (direction !== undefined) ctx.direction = 'ltr';
        metrics = ctx.measureText(text);
      } finally {
        if (alignment !== undefined) ctx.textAlign = alignment;
        if (direction !== undefined) ctx.direction = direction;
      }
      const left = metrics.actualBoundingBoxLeft;
      const right = metrics.actualBoundingBoxRight;
      if (
        left === undefined ||
        right === undefined ||
        !Number.isFinite(left) ||
        !Number.isFinite(right)
      )
        return undefined;
      const factor = style.horizontalScalePercent / (100 * scale);
      return { left: -left * factor, right: right * factor };
    },
    textOutline(text, style) {
      if (!text || style.shaping?.direction === 'rtl') return undefined;
      ctx.font = fontOf(style, text);
      if ('fontKerning' in ctx) ctx.fontKerning = isRunKerningEnabled(style) ? 'normal' : 'none';
      const alignment = ctx.textAlign;
      const baseline = ctx.textBaseline;
      let metrics: CanvasTextMetrics;
      try {
        if (alignment !== undefined) ctx.textAlign = 'left';
        if (baseline !== undefined) ctx.textBaseline = 'alphabetic';
        metrics = ctx.measureText(text);
      } finally {
        if (alignment !== undefined) ctx.textAlign = alignment;
        if (baseline !== undefined) ctx.textBaseline = baseline;
      }
      const edges = [
        -(metrics.actualBoundingBoxLeft ?? NaN),
        -(metrics.actualBoundingBoxAscent ?? NaN),
        metrics.actualBoundingBoxRight ?? NaN,
        metrics.actualBoundingBoxDescent ?? NaN,
      ].map((value) => value / scale);
      if (edges.some((value) => !Number.isFinite(value))) return undefined;
      const [left, top, right, bottom] = edges as [number, number, number, number];
      if (!(right > left) || !(bottom > top)) return undefined;
      // Canvas knows the ink box but not the outlines; paint draws the text itself.
      return { path: null, ink: { left, top, right, bottom } };
    },
    lineMetrics(style) {
      const size = style.fontSizePt * glyphSizeFactorOf(style);
      // The same face has another line box under `w:noLeading`, so the option joins the key.
      const key = style.noLeading ? `${fontOf(style)}|no-leading` : fontOf(style);
      const cached = metricsCache.get(key);
      if (cached) return cached;
      noteFace(style);
      // A recorded family the browser has no face for keeps its authored box on the face it
      // falls back to. A face the browser has keeps its own box.
      const recorded = recordedLineBoxFamily(style.fontFamily);
      // With `localFonts: 'off'` no installed face draws, so the authored box applies.
      const installed =
        !!recorded && usesInstalledFamilies(fontAlias) && browserHasFamily(recorded.family);
      const authored = recorded && !installed && authoredLineBox(style);
      if (authored) {
        metricsCache.set(key, authored);
        return authored;
      }

      // Deterministic fallback: same 1.15 / 0.8 ratios the pre-canvas path used when the
      // host could not report font bounding boxes.
      let height = size * 1.15;
      let baseline = size * 0.8;

      // Read at the reference size, not the painted one: see `LINE_BOX_REFERENCE_PX`.
      ctx.font = fontOf(style, '', LINE_BOX_REFERENCE_PX);
      if ('fontKerning' in ctx) ctx.fontKerning = isRunKerningEnabled(style) ? 'normal' : 'none';
      const metrics = ctx.measureText('Hxg');
      const ascent = metrics.fontBoundingBoxAscent;
      const descent = metrics.fontBoundingBoxDescent;
      const unit = size / LINE_BOX_REFERENCE_PX;
      if (typeof ascent === 'number' && Number.isFinite(ascent) && ascent > 0) {
        baseline = ascent * unit;
        if (typeof descent === 'number' && Number.isFinite(descent) && descent >= 0) {
          // Canvas reports the face box (ascent + descent) and no leading, so it is a LOWER
          // BOUND on the full ascent + descent + `hhea.lineGap`: short by the gap for a face
          // that carries one, exact for a face that does not. Take the larger of it and the
          // deterministic 1.15 em floor, which is the gap-inclusive ratio for the gapped faces.
          // See the module header for the measured error per face.
          const box = (ascent + descent) * unit;
          // The floor stands in for the leading. `w:noLeading` (CT_OnOff, ECMA-376 Part 4
          // §14.8.3.29) never outputs it, so the face box is the whole line there.
          if (box > 0) height = style.noLeading ? box : Math.max(box, height);
        }
      }
      if (!(height > 0)) height = size * 1.15;
      const result = { height, baseline };
      metricsCache.set(key, result);
      return result;
    },
  };
  return withMeasuredFaceRefresh(canvas, refresh);
}

/**
 * The surface's default measurer: canvas when a 2d context was injected, otherwise fixed.
 *
 * Host-supplied and shaping measurers override this entirely — call only when the options
 * did not already name one. The editor seam is responsible for creating the canvas context.
 */
export function resolveDefaultSurfaceMeasurer(
  scale = 1,
  options: CanvasMeasurerOptions = {}
): ResolvedSurfaceMeasurer {
  const canvas = tryCreateCanvasMeasurer({ ...options, scale: options.scale ?? scale });
  // The producer folds into every layout cache key. Registering embedded faces changes
  // every advance in the document while no content changes to say so, so a measurer that
  // resolves aliases must not share a key space with one that does not.
  if (canvas) {
    return {
      measurer: canvas,
      producer: options.fontAlias ? 'canvas-measurer+embedded' : 'canvas-measurer',
    };
  }
  return { measurer: createFixedMeasurer(), producer: 'fixed-measurer' };
}
