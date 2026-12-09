// The Review > Language picker: the choices it lists and how it names them.
//
// The picker sets `w:lang/@w:val` (`CT_Language`, ECMA-376 Part 1, §17.3.2.20) on the selected
// text through the `review.language` slot, the way the font picker sets `w:rFonts`. A value is
// an `ST_Lang` tag (§22.9.2.6). Hyphenation and proofing read it, so text in German hyphenates
// with German patterns. Both adapters build their rows from these helpers.

import { supportsHyphenationLanguage } from '../layout/hyphenation/hyphenation-languages.ts';
import { LANGUAGE_TAG } from './mark-attr.ts';

/**
 * The languages the picker lists, in this order. The current language of the selection is
 * added when it is not one of them, so the picker always shows it.
 *
 * @public
 */
export const LANGUAGE_CHOICES: readonly string[] = Object.freeze([
  'en-US',
  'en-GB',
  'de-DE',
  'de-AT',
  'de-CH',
  'da-DK',
  'nb-NO',
  'nn-NO',
  'sv-SE',
  'fi-FI',
  'is-IS',
  'fr-FR',
  'es-ES',
  'it-IT',
  'nl-NL',
  'pl-PL',
  'pt-BR',
  'pt-PT',
  'cs-CZ',
  'ja-JP',
  'zh-CN',
]);

/**
 * One language a host offers in the picker: an `ST_Lang` tag and, optionally, its own label.
 * Without a label the picker names the language in the UI locale.
 *
 * @public
 */
export interface LanguageOption {
  readonly tag: string;
  readonly label?: string;
}

/** The longest label a host option may show; longer labels are cut. */
const MAX_LANGUAGE_LABEL = 128;
// Control characters, which a label never shows.
const CONTROL_CHARACTERS = /[\u0000-\u001F\u007F-\u009F]/g;

/**
 * Normalize a host `languages` list (tags, or `{ tag, label }` options): drop malformed tags and
 * duplicates (tags compare without case), with a console warning for each, and keep the order.
 * `undefined` stays `undefined`, so the picker shows {@link LANGUAGE_CHOICES}.
 *
 * @public
 */
export function normalizeLanguageOptions(
  languages: ReadonlyArray<string | LanguageOption> | undefined
): readonly LanguageOption[] | undefined {
  if (languages === undefined) return undefined;
  const seen = new Set<string>();
  const options: LanguageOption[] = [];
  for (const entry of languages) {
    const tag = typeof entry === 'string' ? entry : entry?.tag;
    if (typeof tag !== 'string' || !LANGUAGE_TAG.test(tag)) {
      console.warn(`[DocxEditor] Ignored language that is not a language tag: "${String(tag)}"`);
      continue;
    }
    if (seen.has(tag.toLowerCase())) {
      console.warn(`[DocxEditor] Duplicate language tag in languages: "${tag}"`);
      continue;
    }
    seen.add(tag.toLowerCase());
    const raw = typeof entry === 'string' ? undefined : entry.label;
    const label =
      typeof raw === 'string'
        ? raw.replace(CONTROL_CHARACTERS, '').trim().slice(0, MAX_LANGUAGE_LABEL)
        : '';
    options.push(label ? { tag, label } : { tag });
  }
  return options;
}

/** One row of the language picker. @public */
export interface LanguageChoice {
  /** The `ST_Lang` tag the row sets, such as `de-DE`. */
  readonly tag: string;
  /** The language name in the UI locale, or the tag when the runtime has no name for it. */
  readonly label: string;
  /** Whether the installed hyphenation provider hyphenates text in this language. */
  readonly hyphenates: boolean;
  /** Whether the selection is in this language. */
  readonly selected: boolean;
}

/**
 * The name of a language tag in `locale`, such as `Deutsch (Österreich)` for `de-AT` in `de`.
 * Falls back to the tag when `Intl.DisplayNames` is missing or does not know it.
 *
 * @public
 */
export function languageDisplayName(tag: string, locale: string): string {
  try {
    const names = new Intl.DisplayNames([locale, 'en'], { type: 'language', fallback: 'code' });
    return names.of(tag) ?? tag;
  } catch {
    return tag;
  }
}

/**
 * The rows of the language picker for a selection in language `current` (null when the
 * selection states none or mixes languages), named in `locale`. `options` is the host list from
 * {@link normalizeLanguageOptions}; without it the rows are {@link LANGUAGE_CHOICES}.
 *
 * @public
 */
export function languageChoices(
  current: string | null | undefined,
  locale: string,
  options?: readonly LanguageOption[]
): readonly LanguageChoice[] {
  const known = current && LANGUAGE_TAG.test(current) ? current : null;
  const sameTag = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const offered: readonly LanguageOption[] = options ?? LANGUAGE_CHOICES.map((tag) => ({ tag }));
  const rows =
    known && !offered.some((option) => sameTag(option.tag, known))
      ? [...offered, { tag: known }]
      : offered;
  return rows.map(({ tag, label }) => ({
    tag,
    label: label ?? languageDisplayName(tag, locale),
    hyphenates: supportsHyphenationLanguage(tag),
    selected: known !== null && sameTag(tag, known),
  }));
}
