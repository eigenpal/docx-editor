// `w:settings/w:autoHyphenation` (ECMA-376 Part 1, §17.15.1.10, `CT_OnOff`) hyphenates words
// at the end of a line, `w:doNotHyphenateCaps` (§17.15.1.37) keeps words in capitals whole,
// `w:hyphenationZone` (§17.15.1.53, `CT_TwipsMeasure`) and `w:consecutiveHyphenLimit`
// (§17.15.1.22, `CT_DecimalNumber`) limit where lines end with a hyphen, and
// `w:pPr/w:suppressAutoHyphens` (§17.3.1.34) turns hyphenation off for one paragraph. Line
// breaking reads these settings in `hyphenation/automatic-hyphen-break.ts`. Compatibility mode
// 15 does not read the zone (`hyphenationIgnoresZone`). In that mode an autofit column is also
// measured with hyphenation, so a long word does not widen its column. The autofit minimum
// estimates the points below, because it has no language.

import {
  readTwipsMeasure,
  WML_NAMESPACE_URI,
  type OoxmlElement,
  type OoxmlProperty,
} from '@docx-editor.dev/core/store';
import type { CompatibilityProfile } from './compatibility/compatibility-profile.ts';
import { hasCompatibilityRule } from './compatibility/compatibility-rules.ts';
import type { FieldAwarePiece } from './field-pieces.ts';
import { isParagraphText, paragraphBreakText } from './paragraph-word-cuts.ts';

/** The document hyphenation settings that line breaking and the autofit minimum read. @internal */
export interface AutoHyphenationSettings {
  /** `w:autoHyphenation` is on. */
  readonly autoHyphenation?: true;
  /** `w:doNotHyphenateCaps` is on: a word with no lowercase letter stays whole. */
  readonly doNotHyphenateCaps?: true;
  /**
   * `w:hyphenationZone` in points, when the document sets one. The default is 18 pt. 0 when the
   * compatibility mode does not read the zone.
   */
  readonly hyphenationZonePt?: number;
  /** `w:consecutiveHyphenLimit`, when the document sets a limit above 0. */
  readonly consecutiveHyphenLimit?: number;
  /**
   * The language of text whose `w:lang` (§17.3.2.20) names none at any level of the style
   * hierarchy, when the host sets one. The standard lets the application choose that language.
   */
  readonly defaultLanguage?: string;
}

/** Letters of the scripts that are hyphenated with a dictionary. */
const HYPHENATED_LETTER = /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}]/u;
const LETTER = /\p{L}/u;
/** A word continues through letters and combining marks, so text in NFD form stays one word. */
const WORD_CHAR = /[\p{L}\p{M}]/u;
const LOWERCASE = /\p{Ll}/u;

/** `ST_OnOff`: an absent value or anything but an explicit off is on (§17.17.4). */
function isOn(value: string | undefined): boolean {
  return value !== '0' && value !== 'false' && value !== 'off';
}

/**
 * The `w:val` of the last `w:` child `localName` of a settings root: `''` for a child with no
 * value, and undefined when there is no such child. @internal
 */
export function settingsValue(root: OoxmlElement | null, localName: string): string | undefined {
  let value: string | undefined;
  for (const child of root?.children ?? []) {
    if (
      child.kind === 'textValue' ||
      child.namespaceUri !== WML_NAMESPACE_URI ||
      child.localName !== localName
    )
      continue;
    value =
      child.attributes.find(
        (item) => item.namespaceUri === WML_NAMESPACE_URI && item.localName === 'val'
      )?.value ?? '';
  }
  return value;
}

/** Whether a settings root turns on the `w:` toggle `localName`. The last declaration wins. @internal */
export function settingsToggle(root: OoxmlElement | null, localName: string): boolean {
  const value = settingsValue(root, localName);
  return value !== undefined && isOn(value || undefined);
}

/** The largest hyphenation zone that is read, in twips (22 in). Larger values are clamped. */
export const MAX_HYPHENATION_ZONE_TWIPS = 31_680;

/**
 * The hyphenation settings of a settings root, with only the values that are set. With
 * `compatibility`, a mode that does not read the zone gives a zone of 0.
 */
export function autoHyphenationFromSettings(
  root: OoxmlElement | null,
  compatibility?: CompatibilityProfile,
  defaultLanguage?: string | null
): AutoHyphenationSettings {
  if (!settingsToggle(root, 'autoHyphenation')) return {};
  const zone = compatibility?.has('hyphenationIgnoresZone')
    ? 0
    : readTwipsMeasure(settingsValue(root, 'hyphenationZone'));
  const limit = Number(settingsValue(root, 'consecutiveHyphenLimit'));
  return {
    autoHyphenation: true,
    ...(settingsToggle(root, 'doNotHyphenateCaps') ? { doNotHyphenateCaps: true as const } : {}),
    ...(zone !== null && zone >= 0
      ? { hyphenationZonePt: Math.min(zone, MAX_HYPHENATION_ZONE_TWIPS) / 20 }
      : {}),
    ...(Number.isSafeInteger(limit) && limit > 0 ? { consecutiveHyphenLimit: limit } : {}),
    ...(defaultLanguage ? { defaultLanguage } : {}),
  };
}

/** Whether cascaded paragraph properties turn off automatic hyphenation. The last one wins. */
export function paragraphSuppressesAutoHyphens(props: readonly OoxmlProperty[]): boolean {
  let suppressed = false;
  for (const prop of props)
    if (prop.localName === 'suppressAutoHyphens') suppressed = isOn(prop.attributes?.val);
  return suppressed;
}

/** Vowels of the hyphenated scripts, compared on the lowercase base letter. */
const VOWELS = new Set('aeiouyаеиоуыэюяіїєαεηιουω');
/** A hyphenated word keeps at least this many letters before its first point and after its last. */
const LEADING_LETTERS = 2;
const TRAILING_LETTERS = 3;

function isVowel(char: string): boolean {
  const lower = char.toLowerCase();
  return VOWELS.has(lower) || (lower > '\u007f' && VOWELS.has(lower.normalize('NFD').charAt(0)));
}

/**
 * Syllable points of the word `text[start, end)`: each consonant cluster between two vowel
 * groups breaks before its last consonant, as in `cus-tom` and `char-ac-ter`. A word with one
 * vowel group stays whole.
 */
function syllablePoints(text: string, start: number, end: number, points: number[]): void {
  let groupEnd = -1;
  for (let index = start; index < end; index++) {
    if (!isVowel(text[index]!)) continue;
    const point = index - 1;
    if (
      groupEnd >= 0 &&
      point >= groupEnd &&
      LETTER.test(text[point]!) &&
      point >= start + LEADING_LETTERS &&
      point <= end - TRAILING_LETTERS
    )
      points.push(point);
    while (index + 1 < end && isVowel(text[index + 1]!)) index++;
    groupEnd = index + 1;
  }
}

/** Break opportunities of a text run, and which of them are hyphenation points. @internal */
export interface HyphenationCuts {
  readonly cuts: readonly number[];
  /** The cuts where a fragment ends with a hyphen. */
  readonly hyphens: ReadonlySet<number>;
}

/**
 * Estimated hyphenation points of `text`, as offsets in it. A dictionary chooses the real
 * points. The editor has no dictionary, so it estimates them for each word of Latin, Greek or
 * Cyrillic letters: a word breaks between syllables, never inside a vowel group, and keeps
 * two letters before its first point and three after its last. With `keepCapitals`, a word
 * with no lowercase letter stays whole.
 */
export function hyphenationPoints(text: string, keepCapitals = false): number[] {
  const points: number[] = [];
  for (let start = 0; start < text.length;) {
    if (!LETTER.test(text[start]!)) {
      start++;
      continue;
    }
    let end = start;
    let lower = false;
    let hyphenated = true;
    for (; end < text.length && WORD_CHAR.test(text[end]!); end++) {
      lower ||= LOWERCASE.test(text[end]!);
      hyphenated &&= !LETTER.test(text[end]!) || HYPHENATED_LETTER.test(text[end]!);
    }
    if (hyphenated && (lower || !keepCapitals)) syllablePoints(text, start, end, points);
    start = end;
  }
  return points;
}

/**
 * Merge hyphenation `points` of one piece (offsets in it) into its break `boundaries`. A point
 * at the piece end is a hyphen at a run seam; a point that is already a boundary adds nothing.
 */
export function withHyphenationPoints(
  boundaries: readonly number[],
  points: readonly number[]
): HyphenationCuts {
  const existing = new Set(boundaries);
  const hyphens = new Set(points.filter((point) => point > 0 && !existing.has(point)));
  const seam = boundaries.at(-1);
  if (seam !== undefined && points.includes(seam)) hyphens.add(seam);
  const cuts = [...existing, ...hyphens].sort((a, b) => a - b);
  return { cuts: [...new Set(cuts)], hyphens };
}

/**
 * `text` with the letters of `w:caps` and `w:smallCaps` runs in capitals, at the same offsets,
 * so `w:doNotHyphenateCaps` keeps those words whole too.
 */
function withShownCapitals(
  text: string,
  pieces: readonly FieldAwarePiece[],
  starts: ReadonlyMap<FieldAwarePiece, number>,
  skip: (piece: FieldAwarePiece) => boolean
): string {
  let units: string[] | undefined;
  for (const piece of pieces) {
    if (!piece.style.caps && !piece.style.smallCaps) continue;
    if (skip(piece) || !isParagraphText(piece)) continue;
    units ??= text.split('');
    const start = starts.get(piece)!;
    for (let index = start; index < start + piece.text.length; index++) {
      const upper = units[index]!.toUpperCase();
      if (upper.length === 1) units[index] = upper;
    }
  }
  return units?.join('') ?? text;
}

/** Hyphenation points of each piece, read over the paragraph text so a word can span runs. */
export function paragraphHyphenation(
  pieces: readonly FieldAwarePiece[],
  skip: (piece: FieldAwarePiece) => boolean,
  keepCapitals: boolean
): (piece: FieldAwarePiece, boundaries: readonly number[]) => HyphenationCuts {
  const read = paragraphBreakText(pieces, skip);
  const { starts } = read;
  const text = keepCapitals ? withShownCapitals(read.text, pieces, starts, skip) : read.text;
  const points = hyphenationPoints(text, keepCapitals);
  return (piece, boundaries) => {
    if (skip(piece) || !isParagraphText(piece)) return { cuts: boundaries, hyphens: new Set() };
    const start = starts.get(piece)!;
    const end = start + piece.text.length;
    const local = points.filter((point) => point > start && point <= end);
    return withHyphenationPoints(
      boundaries,
      local.map((point) => point - start)
    );
  };
}

/**
 * Hyphenation points for an autofit minimum, or `undefined` when the paragraph keeps its words
 * whole: hyphenation is off, the mode is legacy, or the paragraph suppresses it.
 */
export function autofitHyphenation(
  pieces: readonly FieldAwarePiece[],
  props: readonly OoxmlProperty[],
  settings: AutoHyphenationSettings | undefined,
  { compatibilityMode }: { readonly compatibilityMode?: number }
): ReturnType<typeof paragraphHyphenation> | undefined {
  if (settings?.autoHyphenation !== true) return undefined;
  if (!hasCompatibilityRule(compatibilityMode, 'autofitMinimumHyphenatesWords')) return undefined;
  if (paragraphSuppressesAutoHyphens(props)) return undefined;
  const hidden = (piece: FieldAwarePiece) => piece.style.hidden === true;
  return paragraphHyphenation(pieces, hidden, settings.doNotHyphenateCaps === true);
}
