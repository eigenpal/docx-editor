// Unicode grapheme segmentation for semantic positions (interactive-paginated-editing 3.3).
// The default boundary splits common standalone characters directly. It needs Intl.Segmenter for
// all other text and throws without it.

/**
 * One user-perceived character, and the UTF-16 range that encodes it.
 *
 * The unit a caret moves by. An emoji with a skin-tone modifier is ONE segment spanning several
 * UTF-16 code units, so stepping by code unit would put the caret inside it.
 */
export interface GraphemeSegment {
  readonly index: number;
  readonly text: string;
  readonly utf16From: number;
  readonly utf16To: number;
}

/**
 * The replaceable segmentation strategy.
 *
 * An explicit seam rather than a direct `Intl.Segmenter` call, so tests can install a
 * deterministic boundary and a runtime without `Intl.Segmenter` can be given one.
 */
export interface GraphemeBoundary {
  segment(text: string): readonly GraphemeSegment[];
}

/** Invariant locale for deterministic cross-runtime grapheme boundaries. */
export const GRAPHEME_SEGMENTER_LOCALE = 'und' as const;

type IntlSegmenterCtor = new (
  locales?: string | string[],
  options?: { granularity: 'grapheme' }
) => { segment(input: string): Iterable<{ segment: string; index: number }> };

/**
 * Whether this runtime provides `Intl.Segmenter`. The default boundary splits common standalone
 * characters directly. It needs `Intl.Segmenter` for all other text and throws without it.
 */
export function isIntlSegmenterAvailable(): boolean {
  return typeof (Intl as unknown as { Segmenter?: IntlSegmenterCtor }).Segmenter === 'function';
}

function requireIntlSegmenter(): IntlSegmenterCtor {
  const Seg = (Intl as unknown as { Segmenter?: IntlSegmenterCtor }).Segmenter;
  if (typeof Seg !== 'function') {
    throw new Error(
      `Intl.Segmenter is required for deterministic grapheme segmentation (locale: ${GRAPHEME_SEGMENTER_LOCALE})`
    );
  }
  return Seg;
}

/**
 * UTF-16 units that never join a neighbor from this list, so each one is a whole character.
 *
 * Unicode Standard Annex #29 joins units only for CRLF, combining and spacing marks, joiners,
 * prepended signs, regional indicators, Hangul jamo, and surrogate pairs. The ranges leave these
 * out. They also leave out unassigned code points, which a later Unicode version can make marks.
 *
 * One unit outside the ranges sends the whole text to the platform. So Thai with vowel or tone
 * marks, Arabic with vowel marks, Hebrew with points, and Devanagari still need `Intl.Segmenter`.
 *
 * Layout reads these characters to choose a font slot (`w:rFonts`, CT_Fonts, ECMA-376 Part 1
 * §17.3.2.26) and to break lines.
 */
const STANDALONE_UNITS = [
  '\\u0000-\\u000c\\u000e-\\u02ff', // Latin and controls, less the carriage return
  '\\u0370-\\u0377\\u037a-\\u037f\\u0384-\\u038a\\u038c\\u038e-\\u03a1\\u03a3-\\u03ff', // Greek
  '\\u0400-\\u0482\\u048a-\\u052f', // Cyrillic, less the marks
  '\\u05be\\u05d0-\\u05ea', // Hebrew letters, less the points
  '\\u060c-\\u060f\\u061b-\\u064a\\u0660-\\u066f\\u0671-\\u06d5', // Arabic, less the vowel marks
  '\\u0e01-\\u0e30\\u0e32\\u0e3f-\\u0e46\\u0e4f-\\u0e5b', // Thai, less the vowel and tone marks
  '\\u1e00-\\u1eff', // Latin with precomposed accents
  // Greek with precomposed accents
  '\\u1f00-\\u1f15\\u1f18-\\u1f1d\\u1f20-\\u1f45\\u1f48-\\u1f4d\\u1f50-\\u1f57\\u1f59\\u1f5b\\u1f5d',
  '\\u1f5f-\\u1f7d\\u1f80-\\u1fb4\\u1fb6-\\u1fc4\\u1fc6-\\u1fd3\\u1fd6-\\u1fdb\\u1fdd-\\u1fef',
  '\\u1ff2-\\u1ff4\\u1ff6-\\u1ffe',
  // Punctuation, currency, and symbols, less the joiners and the combining marks for symbols
  '\\u2000-\\u200b\\u200e-\\u2064\\u2066-\\u2071\\u2074-\\u208e\\u2090-\\u209c\\u20a0-\\u20c1',
  '\\u2100-\\u218b\\u2190-\\u2429\\u2440-\\u244a\\u2460-\\u2b73\\u2b76-\\u2bff',
  // Kana, Bopomofo, compatibility jamo, and Han, less the tone and sound marks
  '\\u3000-\\u3029\\u3030-\\u303f\\u3041-\\u3096\\u309b-\\u30ff\\u3105-\\u312f\\u3131-\\u318e',
  '\\u3190-\\u31e5\\u31ef-\\u321e\\u3220-\\u9fff',
  '\\uac00-\\ud7a3', // Hangul syllables, less the jamo
  '\\ue000-\\uf8ff', // Private use, which symbol faces take
  '\\uf900-\\ufa6d\\ufa70-\\ufad9\\ufb00-\\ufb06', // Compatibility Han and Latin ligatures
  '\\ufe30-\\ufe52\\ufe54-\\ufe66\\ufe68-\\ufe6b\\uff01-\\uff9d\\uffe0-\\uffe6', // Width variants
  '\\ufffc\\ufffd', // Object and replacement characters
];
const STANDALONE_TEXT = new RegExp(`^[${STANDALONE_UNITS.join('')}]*$`);

function createIntlBoundary(): GraphemeBoundary {
  let segmenter: InstanceType<IntlSegmenterCtor> | undefined;
  return {
    segment(text: string): readonly GraphemeSegment[] {
      const out: GraphemeSegment[] = [];
      // Check the entire string first: a mark that follows can join the preceding letter.
      if (STANDALONE_TEXT.test(text)) {
        for (let index = 0; index < text.length; index += 1) {
          out.push({ index, text: text[index]!, utf16From: index, utf16To: index + 1 });
        }
        return out;
      }
      segmenter ??= new (requireIntlSegmenter())(GRAPHEME_SEGMENTER_LOCALE, {
        granularity: 'grapheme',
      });
      let index = 0;
      for (const part of segmenter.segment(text)) {
        const utf16From = part.index;
        const utf16To = utf16From + part.segment.length;
        out.push({ index, text: part.segment, utf16From, utf16To });
        index += 1;
      }
      return out;
    },
  };
}

/**
 * The default boundary, over `Intl.Segmenter` at the invariant `und` locale.
 *
 * Locale-invariant on purpose: grapheme boundaries must not vary with the user's locale, or the
 * same document would paginate differently for different readers.
 */
export const intlGraphemeBoundary: GraphemeBoundary = createIntlBoundary();

let activeBoundary: GraphemeBoundary = intlGraphemeBoundary;
/**
 * Bumped whenever the boundary implementation changes.
 *
 * Any cache whose value depends on segmentation must include this in its key, not
 * just clear its own entries. `horizontal-boundary.ts` keyed its geometry-trust
 * watermark on `(text, lineStart, metricsPort)` and independent review proved that
 * still stale: warmed under a per-code-unit boundary, `'ab<CJK>'` reported trusted
 * and KEPT reporting trusted after installing a grouping boundary, publishing
 * `navigable: true` for an edge whose advance is unprovable.
 */
let boundaryEpoch = 0;

/** Current boundary generation, for callers that cache segmentation-derived answers. */
export function graphemeBoundaryEpoch(): number {
  return boundaryEpoch;
}

/** Test hook: replace the grapheme boundary without changing call sites. */
let memoText: string | null = null;
let memoSegments: readonly GraphemeSegment[] | null = null;

/**
 * Secondary memo slot.
 *
 * ONE entry is not enough. Two different texts are interleaved on the hot path — a
 * paragraph's full text and the text of a painted slice within it — so a single slot
 * thrashes and every call is a full `Intl.Segmenter` pass. That is the same shape as
 * the round-3 defect (a token evicting the paragraph), and review measured it again
 * in `toDisplayPages`: segmented characters grew at exponent 2.00, reaching 3,202x
 * the paragraph length.
 *
 * Two slots with a move-to-front swap, not a Map: the keys are file-derived strings
 * of unbounded size, so a growing cache would trade a freeze for a leak.
 */
let memoText2: string | null = null;
let memoSegments2: readonly GraphemeSegment[] | null = null;

/**
 * Split text into graphemes through the active boundary.
 *
 * Memoized on the last texts seen, because paragraph layout asks about the same string
 * repeatedly and a full segmentation pass per call made layout quadratic in paragraph length.
 */
export function segmentGraphemes(text: string): readonly GraphemeSegment[] {
  if (memoText === text && memoSegments) return memoSegments;
  if (memoText2 === text && memoSegments2) {
    // Promote, so the two live texts stay resident whichever order they arrive in.
    const segments = memoSegments2;
    memoText2 = memoText;
    memoSegments2 = memoSegments;
    memoText = text;
    memoSegments = segments;
    return segments;
  }
  const segments = activeBoundary.segment(text);
  memoText2 = memoText;
  memoSegments2 = memoSegments;
  memoText = text;
  memoSegments = segments;
  return segments;
}

/**
 * Install a different segmentation strategy, invalidating the memo.
 *
 * For tests and for runtimes lacking `Intl.Segmenter`. Call {@link resetGraphemeBoundary} to
 * restore the default.
 */
export function setGraphemeBoundary(boundary: GraphemeBoundary): void {
  activeBoundary = boundary;
  clearGraphemeMemo();
}

/** Restore the default `Intl.Segmenter` boundary and clear the memo. */
export function resetGraphemeBoundary(): void {
  activeBoundary = intlGraphemeBoundary;
  clearGraphemeMemo();
}

/** Whether the default boundary is active, so callers may assume its Unicode grapheme rules. */
export function isDefaultGraphemeBoundary(): boolean {
  return activeBoundary === intlGraphemeBoundary;
}

/**
 * Single-entry memo at the source.
 *
 * Segmentation is a full `Intl.Segmenter` pass over the whole paragraph, and
 * several layout probes call it once per character — `utf16AtGraphemeBoundary`,
 * the boundary tests, `semanticHorizontalBoundaries`. Memoizing each caller
 * separately kept missing one, so the memo lives here where every caller
 * benefits. One entry, not a Map: the keys are file-derived strings of unbounded
 * size, and a growing cache would trade a freeze for a leak.
 *
 * Safe to cache because segmentation is a pure function of the text and the
 * active boundary implementation; `setGraphemeBoundary` clears it.
 */
/**
 * Drop every memo — required whenever the boundary implementation changes.
 *
 * This used to clear only `memoText`/`memoSegments`, leaving the utf16->grapheme
 * index below alive across `setGraphemeBoundary` and `resetGraphemeBoundary`.
 * Independent review proved the consequence: with a one-grapheme-per-string
 * boundary installed, `utf16OffsetToGrapheme('wxyz', 3)` returns 0, and after
 * `resetGraphemeBoundary()` it still returned 0 instead of 3 — a wrong
 * utf16<->grapheme mapping, i.e. wrong caret and selection offsets, and a cache
 * able to mask a regression in the very boundary under test.
 */
function clearGraphemeMemo(): void {
  boundaryEpoch += 1;
  memoText = null;
  memoSegments = null;
  memoText2 = null;
  memoSegments2 = null;
  indexedText = null;
  indexedOffsets = null;
}

/** How many user-perceived characters the text holds. */
export function graphemeCount(text: string): number {
  return segmentGraphemes(text).length;
}

/**
 * Single-entry memo of the utf16 -> grapheme index for one text.
 *
 * `utf16OffsetToGrapheme` is called once per character during paragraph layout,
 * and it previously ran a full `Intl.Segmenter` pass AND a linear scan on every
 * call, making layout quadratic in paragraph length. Independent review measured
 * a single 20,000-character paragraph — a ~20 KB .docx, no capsule, no crafted
 * markup — freezing the main thread for 117 seconds on open: 600 chars 132 ms,
 * 2,400 chars 1.85 s, 10,000 chars 29.1 s.
 *
 * The hot loop asks about the same text repeatedly, so one cached entry collapses
 * the segmentation to once per text and the scan to an O(1) array read. One entry
 * rather than a Map, because the keys here are file-derived strings of unbounded
 * size and an unbounded cache would just trade a freeze for a leak.
 */
let indexedText: string | null = null;
let indexedOffsets: Int32Array | null = null;

function graphemeIndexFor(text: string): Int32Array | null {
  if (indexedText === text) return indexedOffsets;
  const segments = segmentGraphemes(text);
  // When each UTF-16 unit is a separate grapheme, every offset maps to itself.
  // Cache that result too. Rechecking the entire paragraph per character is quadratic.
  if (isDefaultGraphemeBoundary() && segments.length === text.length) {
    indexedText = text;
    indexedOffsets = null;
    return null;
  }
  // offsets[i] is the grapheme index containing utf16 offset i; one extra slot
  // holds the end position, so a clamped offset never reads out of range.
  const offsets = new Int32Array(text.length + 1);
  for (const seg of segments) {
    for (let i = seg.utf16From; i < seg.utf16To && i < text.length; i += 1) {
      offsets[i] = seg.index;
    }
  }
  offsets[text.length] = segments.length;
  indexedText = text;
  indexedOffsets = offsets;
  return offsets;
}

/**
 * The grapheme index containing a UTF-16 offset. Clamps rather than throwing.
 *
 * Backed by a single-entry index cache: this runs once per character during paragraph layout, and
 * re-segmenting per call is what made a 20,000-character paragraph take minutes to open. One
 * entry rather than a map, because the keys are file-derived strings of unbounded size.
 */
export function utf16OffsetToGrapheme(text: string, utf16Offset: number): number {
  const clamped = Math.max(0, Math.min(utf16Offset, text.length));
  const offsets = graphemeIndexFor(text);
  return offsets ? offsets[clamped]! : clamped;
}

/** The UTF-16 offset a grapheme index starts at. Clamps rather than throwing. */
export function graphemeOffsetToUtf16(text: string, graphemeOffset: number): number {
  const segments = segmentGraphemes(text);
  if (segments.length === 0) return 0;
  const clamped = Math.max(0, Math.min(graphemeOffset, segments.length));
  if (clamped >= segments.length) return text.length;
  return segments[clamped]!.utf16From;
}

/** Whether a UTF-16 offset is a grapheme boundary of the text: never inside one character. */
export function isGraphemeBoundary(text: string, utf16Offset: number): boolean {
  if (utf16Offset <= 0 || utf16Offset >= text.length) return true;
  return graphemeOffsetToUtf16(text, utf16OffsetToGrapheme(text, utf16Offset)) === utf16Offset;
}

/** The UTF-16 offset where the grapheme before `utf16Offset` starts: one Backspace's reach. */
export function previousGraphemeBoundary(text: string, utf16Offset: number): number {
  const index = utf16OffsetToGrapheme(text, utf16Offset);
  const start = graphemeOffsetToUtf16(text, index);
  return start < utf16Offset ? start : graphemeOffsetToUtf16(text, Math.max(0, index - 1));
}

/** The UTF-16 offset where the grapheme at `utf16Offset` ends: one Delete's reach. */
export function nextGraphemeBoundary(text: string, utf16Offset: number): number {
  if (utf16Offset >= text.length) return text.length;
  return graphemeOffsetToUtf16(text, utf16OffsetToGrapheme(text, utf16Offset) + 1);
}

/** Whether a code point starts an emoji cluster: a pictograph or a flag half. */
const EMOJI_START = /^[\p{Extended_Pictographic}\p{Regional_Indicator}]/u;
/** Whether a cluster ends in a keycap mark, which makes a digit or a sign one emoji. */
const KEYCAP_END = /\u20E3$/u;

const isHighSurrogate = (unit: number) => unit >= 0xd800 && unit <= 0xdbff;
const isLowSurrogate = (unit: number) => unit >= 0xdc00 && unit <= 0xdfff;

/**
 * Whether the cluster `[start, end)` is one emoji: a pictograph or a flag half starts it, or a
 * keycap mark ends it. The first code point is read whole, also when `end` is inside it. A
 * skin-tone modifier after a letter does not make the letter an emoji.
 */
function isEmojiCluster(text: string, start: number, end: number): boolean {
  const first = text.codePointAt(start);
  if (first !== undefined && EMOJI_START.test(String.fromCodePoint(first))) return true;
  return KEYCAP_END.test(text.slice(Math.max(start, end - 1), end));
}

/**
 * The UTF-16 offset one Backspace deletes back to from `utf16Offset`.
 *
 * An emoji cluster goes whole: a pictograph with its modifiers, joiners, and selectors, a flag,
 * or a keycap. Any other cluster loses only its last code point, so a combining mark goes before
 * its base letter: a Devanagari vowel sign, a Thai vowel, a Hebrew point, or a decomposed accent.
 * The deletion never splits a surrogate pair, also under a replaced grapheme boundary.
 */
export function backspaceBoundary(text: string, utf16Offset: number): number {
  const offset = Math.max(0, Math.min(utf16Offset, text.length));
  const start = previousGraphemeBoundary(text, offset);
  if (start >= offset) return start;
  const boundary = isEmojiCluster(text, start, offset) ? start : offset - 1;
  const splitsPair =
    boundary > 0 &&
    isLowSurrogate(text.charCodeAt(boundary)) &&
    isHighSurrogate(text.charCodeAt(boundary - 1));
  return splitsPair ? boundary - 1 : boundary;
}

/** How many Backspace presses delete `[from, to)`, by {@link backspaceBoundary}. */
export function backspaceStepsBetween(text: string, from: number, to: number): number {
  let steps = 0;
  for (let offset = Math.min(to, text.length); offset > from; steps += 1) {
    offset = backspaceBoundary(text, offset);
  }
  return steps;
}

/** How many Delete presses delete `[from, to)`: one per grapheme cluster they reach. */
export function deleteStepsBetween(text: string, from: number, to: number): number {
  let steps = 0;
  const end = Math.min(to, text.length);
  for (let offset = Math.max(0, from); offset < end; steps += 1) {
    offset = nextGraphemeBoundary(text, offset);
  }
  return steps;
}

/**
 * The range one Backspace (`backward`) or Delete (`forward`) removes at `utf16Offset`. An emoji
 * goes whole either way. Delete takes a marked letter whole, and Backspace takes its last
 * combining mark only.
 */
export function characterReach(
  text: string,
  utf16Offset: number,
  direction: 'backward' | 'forward'
): { readonly start: number; readonly end: number } {
  return direction === 'backward'
    ? { start: backspaceBoundary(text, utf16Offset), end: utf16Offset }
    : { start: utf16Offset, end: nextGraphemeBoundary(text, utf16Offset) };
}
