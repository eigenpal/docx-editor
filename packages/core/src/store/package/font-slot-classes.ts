// The w:rFonts slot and shaping script of each code point. Layout itemizes text with it, and
// the equation lane picks the face of a math run with it, so both read one table.

/**
 * Which `w:rFonts` slot a character resolves its face through.
 *
 * OOXML gives a run up to four faces and picks between them by SCRIPT, so one run of mixed Latin
 * and CJK text uses two different fonts without saying so anywhere in its properties.
 */
export type FontSlot = 'ascii' | 'hAnsi' | 'eastAsia' | 'cs';

/** The slot and the shaping script of one strong code point. */
export interface FontSlotClass {
  readonly slot: FontSlot;
  readonly script:
    | 'Zyyy'
    | 'Latn'
    | 'Grek'
    | 'Cyrl'
    | 'Hani'
    | 'Hebr'
    | 'Arab'
    | 'Deva'
    | 'Beng'
    | 'Guru'
    | 'Gujr'
    | 'Orya'
    | 'Taml'
    | 'Telu'
    | 'Knda'
    | 'Mlym'
    | 'Sinh'
    | 'Thai'
    | 'Laoo'
    | 'Tibt'
    | 'Mymr'
    | 'Khmr';
}

const inRange = (value: number, from: number, to: number): boolean => value >= from && value <= to;

// Punctuation that takes the hAnsi face without an East Asian hint, even beside Han text.
const HANSI_PUNCTUATION: ReadonlySet<number> = new Set([
  0x00b7, // middle dot
  0x2013, // en dash
  0x2014, // em dash
  0x2018, // left single quotation mark
  0x2019, // right single quotation mark
  0x201a, // single low-9 quotation mark
  0x201c, // left double quotation mark
  0x201d, // right double quotation mark
  0x201e, // double low-9 quotation mark
  0x2026, // horizontal ellipsis
]);
const isHAnsiPunctuation = (codePoint: number): boolean => HANSI_PUNCTUATION.has(codePoint);

/**
 * Explicit, deterministic Unicode-range policy for the `w:rFonts` slot of one code point.
 * Common and inherited characters return null; they take the slot of a strong neighbour.
 * Scripts outside the policy return undefined.
 */
export function classifyFontSlot(codePoint: number): FontSlotClass | null | undefined {
  // MS-OI29500 2.1.88: curly quotes, low quotes, en and em dashes, the ellipsis and the
  // middle dot use hAnsi without an East Asian hint. They keep the Common script, but never
  // inherit a neighbouring Han font slot.
  // eastAsiaRunsOfSegments applies an explicit hint before this default classification.
  if (isHAnsiPunctuation(codePoint)) {
    return { slot: 'hAnsi', script: 'Zyyy' };
  }
  // Full-width forms draw in the East Asian face, letters and digits included. The letters
  // keep their Latin script for shaping; the rest are punctuation, symbols and digits.
  if (inRange(codePoint, 0xff21, 0xff3a) || inRange(codePoint, 0xff41, 0xff5a)) {
    return { slot: 'eastAsia', script: 'Latn' };
  }
  if (inRange(codePoint, 0xff01, 0xff65) || inRange(codePoint, 0xffe0, 0xffe6)) {
    return { slot: 'eastAsia', script: 'Zyyy' };
  }
  if (inRange(codePoint, 0x0590, 0x05ff) || inRange(codePoint, 0xfb1d, 0xfb4f)) {
    return { slot: 'cs', script: 'Hebr' };
  }
  if (
    inRange(codePoint, 0x0600, 0x06ff) ||
    inRange(codePoint, 0x0750, 0x077f) ||
    inRange(codePoint, 0x0870, 0x089f) ||
    inRange(codePoint, 0x08a0, 0x08ff) ||
    inRange(codePoint, 0xfb50, 0xfdff) ||
    inRange(codePoint, 0xfe70, 0xfeff) ||
    inRange(codePoint, 0x1ee00, 0x1eeff)
  ) {
    return { slot: 'cs', script: 'Arab' };
  }
  if (
    inRange(codePoint, 0x1100, 0x11ff) ||
    inRange(codePoint, 0x2e80, 0x303f) ||
    inRange(codePoint, 0x3040, 0x30ff) ||
    inRange(codePoint, 0x3100, 0x318f) ||
    inRange(codePoint, 0x31f0, 0x31ff) ||
    inRange(codePoint, 0x3400, 0x4dbf) ||
    inRange(codePoint, 0x4e00, 0x9fff) ||
    inRange(codePoint, 0xac00, 0xd7af) ||
    inRange(codePoint, 0xf900, 0xfaff) ||
    inRange(codePoint, 0xff66, 0xff9d) ||
    inRange(codePoint, 0xffa0, 0xffdc) ||
    inRange(codePoint, 0x20000, 0x3134f)
  ) {
    return { slot: 'eastAsia', script: 'Hani' };
  }
  // The Brahmic blocks and the Southeast Asian scripts. Each one shapes with its own script
  // rules (reordering, conjuncts, mark placement), so a run of it must reach the shaper with
  // its own script, never the paragraph default.
  // The danda and double danda (U+0964, U+0965) are Common: Bengali, Gurmukhi, Tamil and the
  // other Indic scripts use them too. They take the script of the text beside them.
  if (codePoint === 0x0964 || codePoint === 0x0965) return null;
  const complex = complexScriptOf(codePoint);
  if (complex) return { slot: 'cs', script: complex };
  if (inRange(codePoint, 0x0370, 0x03ff) || inRange(codePoint, 0x1f00, 0x1fff)) {
    return { slot: 'hAnsi', script: 'Grek' };
  }
  if (
    inRange(codePoint, 0x0400, 0x052f) ||
    inRange(codePoint, 0x1c80, 0x1c8f) ||
    inRange(codePoint, 0x2de0, 0x2dff) ||
    inRange(codePoint, 0xa640, 0xa69f)
  ) {
    return { slot: 'hAnsi', script: 'Cyrl' };
  }
  if (
    inRange(codePoint, 0x0300, 0x036f) ||
    inRange(codePoint, 0x1ab0, 0x1aff) ||
    inRange(codePoint, 0x1dc0, 0x1dff) ||
    inRange(codePoint, 0x20d0, 0x20ff) ||
    inRange(codePoint, 0x2000, 0x206f) ||
    inRange(codePoint, 0xfe20, 0xfe2f) ||
    codePoint <= 0x002f ||
    inRange(codePoint, 0x003a, 0x0040) ||
    inRange(codePoint, 0x005b, 0x0060) ||
    inRange(codePoint, 0x007b, 0x00bf)
  ) {
    return null;
  }
  if (
    codePoint === 0x1680 ||
    inRange(codePoint, 0x2000, 0x2bff) ||
    inRange(codePoint, 0xfe00, 0xfe0f) ||
    inRange(codePoint, 0xff00, 0xff65) ||
    inRange(codePoint, 0xff9e, 0xff9f) ||
    inRange(codePoint, 0xffdd, 0xffff) ||
    inRange(codePoint, 0x1f000, 0x1faff) ||
    inRange(codePoint, 0xe0100, 0xe01ef)
  ) {
    return null;
  }
  if (codePoint <= 0x007f) return { slot: 'ascii', script: 'Latn' };
  if (
    inRange(codePoint, 0x00c0, 0x02af) ||
    inRange(codePoint, 0x1d00, 0x1d7f) ||
    inRange(codePoint, 0x1d80, 0x1dbf) ||
    inRange(codePoint, 0x1e00, 0x1eff) ||
    inRange(codePoint, 0x2c60, 0x2c7f) ||
    inRange(codePoint, 0xa720, 0xa7ff) ||
    inRange(codePoint, 0xab30, 0xab6f)
  ) {
    return { slot: 'hAnsi', script: 'Latn' };
  }
  return undefined;
}

/**
 * Blocks whose text the shaper must take with its own script: under the Latin script the face's
 * script lookups and the script's shaping model do not run, and the advances differ. Latin,
 * Greek, Cyrillic and Han shape the same under the default script, and Hebrew and Arabic are
 * right-to-left, which itemizes a paragraph on its own.
 *
 * The slot table of `w:rFonts` (ECMA-376 Part 1, 17.3.2.26, `CT_Fonts`) does not list these
 * blocks. They all take the complex-script (`w:cs`) slot, as Devanagari, Bengali, Thai and Khmer
 * did before them.
 */
const COMPLEX_SCRIPT_BLOCKS: readonly (readonly [number, number, FontSlotClass['script']])[] = [
  [0x0900, 0x0963, 'Deva'],
  [0x0966, 0x097f, 'Deva'],
  [0x0980, 0x09ff, 'Beng'],
  [0x0a00, 0x0a7f, 'Guru'],
  [0x0a80, 0x0aff, 'Gujr'],
  [0x0b00, 0x0b7f, 'Orya'],
  [0x0b80, 0x0bff, 'Taml'],
  [0x0c00, 0x0c7f, 'Telu'],
  [0x0c80, 0x0cff, 'Knda'],
  [0x0d00, 0x0d7f, 'Mlym'],
  [0x0d80, 0x0dff, 'Sinh'],
  [0x0e00, 0x0e7f, 'Thai'],
  [0x0e80, 0x0eff, 'Laoo'],
  [0x0f00, 0x0fff, 'Tibt'],
  [0x1000, 0x109f, 'Mymr'],
  [0x1780, 0x17ff, 'Khmr'],
  [0x19e0, 0x19ff, 'Khmr'],
  [0xa8e0, 0xa8ff, 'Deva'],
  [0xa9e0, 0xa9ff, 'Mymr'],
  [0xaa60, 0xaa7f, 'Mymr'],
  [0x111e0, 0x111ff, 'Sinh'],
  [0x11fc0, 0x11fff, 'Taml'],
];

/** The script of a code point in a block that {@link COMPLEX_SCRIPT_BLOCKS} lists. */
function complexScriptOf(codePoint: number): FontSlotClass['script'] | undefined {
  for (const [from, to, script] of COMPLEX_SCRIPT_BLOCKS) {
    if (codePoint < from) return undefined;
    if (codePoint <= to) return script;
  }
  return undefined;
}

/** Every code point that {@link classifyFontSlot} puts in the eastAsia slot, and a few more. */
const EAST_ASIAN_TEXT = /[\u1100-\u11ff\u2e80-\ud7ff\ud840-\ud884\uf900-\ufaff\uff01-\uffe6]/;

/**
 * Whether a character of `text` can take the eastAsia slot by itself. Without one, and without
 * an East Asian hint, no character of a paragraph takes that slot: the others only inherit it.
 */
export function mayHoldEastAsianText(text: string): boolean {
  return EAST_ASIAN_TEXT.test(text);
}

/** Any character of a {@link COMPLEX_SCRIPT_BLOCKS} block, as one scan of a paragraph. */
const COMPLEX_SCRIPT_TEXT = new RegExp(
  `[${COMPLEX_SCRIPT_BLOCKS.map(
    ([from, to]) => `\\u{${from.toString(16)}}-\\u{${to.toString(16)}}`
  ).join('')}]`,
  'u'
);

/**
 * Whether `text` holds a character that the shaper must take with its own script.
 *
 * A left-to-right paragraph is split into script items only when this is true. Without items,
 * every run reaches the shaper with the default Latin script.
 */
export function hasComplexScriptText(text: string): boolean {
  return COMPLEX_SCRIPT_TEXT.test(text);
}

/**
 * The script of the first character of `text` that the shaper must take with its own script,
 * or undefined when `text` has none.
 *
 * The fallback for a run that reaches the shaper without a script item. A run that mixes two
 * such scripts shapes in the first one; script items split it correctly.
 */
export function complexScriptOfText(text: string): FontSlotClass['script'] | undefined {
  const match = COMPLEX_SCRIPT_TEXT.exec(text);
  return match ? complexScriptOf(match[0].codePointAt(0)!) : undefined;
}
