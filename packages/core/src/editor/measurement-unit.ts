// The unit the editor chrome shows lengths in: dialogs, the header and footer distances, and
// the rulers. DOM-free and shared by both adapters.
//
// Display only. Every length stays in twips in the document, in commands, and in dialog field
// values; this module converts at the edge of a control.

import type { RulerUnit } from './ruler-ticks.ts';

/**
 * The unit the editor chrome shows lengths in: `'inch'` or `'cm'`. The same type the rulers
 * take as `RulerUnit`.
 * @public
 */
export type MeasurementUnit = RulerUnit;

const TWIPS_PER_INCH = 1440;
/** Exact: an inch is 2.54 cm, so one centimeter is 566.93 twips. 720 twips is 1.27 cm. */
const TWIPS_PER_UNIT: Readonly<Record<MeasurementUnit | 'mm' | 'pt', number>> = {
  inch: TWIPS_PER_INCH,
  cm: TWIPS_PER_INCH / 2.54,
  mm: TWIPS_PER_INCH / 25.4,
  pt: 20,
};

/**
 * Regions that write lengths in inches: the United States, Liberia, and Myanmar. A bare `en`
 * counts too, because `en` and no locale at all were inches before this setting existed.
 */
const INCH_REGIONS = new Set(['us', 'lr', 'mm']);
const INCH_LANGUAGES_WITHOUT_REGION = new Set(['en', 'my']);

/**
 * The unit a locale expects: inches for `en-US` (and a bare `en` or no locale), `en-LR`, and
 * `my-MM`; centimeters for every other locale.
 *
 * @example
 * ```ts
 * defaultMeasurementUnit('en-US'); // 'inch'
 * defaultMeasurementUnit('de-DE'); // 'cm'
 * defaultMeasurementUnit(undefined); // 'inch'
 * ```
 * @public
 */
export function defaultMeasurementUnit(locale?: string): MeasurementUnit {
  const tags = (locale ?? '').trim().toLowerCase().split(/[-_]/);
  const language = tags[0] ?? '';
  if (language === '') return 'inch';
  // The region is the first two-letter or three-digit subtag after the language. A script
  // subtag (`zh-Hant-TW`) has four letters and is skipped.
  const region = tags.slice(1).find((tag) => /^(?:[a-z]{2}|\d{3})$/.test(tag));
  if (region === undefined) return INCH_LANGUAGES_WITHOUT_REGION.has(language) ? 'inch' : 'cm';
  return INCH_REGIONS.has(region) ? 'inch' : 'cm';
}

/**
 * A twips length in `unit`, rounded to two decimals, for a number field.
 * @public
 */
export function twipsToMeasurement(twips: number, unit: MeasurementUnit): number {
  return Math.round((twips / TWIPS_PER_UNIT[unit]) * 100) / 100;
}

/**
 * A length in `unit` as whole twips: `measurementToTwips(2, 'cm')` is 1134.
 * @public
 */
export function measurementToTwips(value: number, unit: MeasurementUnit): number {
  return Math.round(value * TWIPS_PER_UNIT[unit]);
}

/**
 * A twips length in `unit` as display text, without the unit symbol, in the number format of
 * `locale` (the browser's when omitted, like `formatInches`): `1.27`, or `1,27` in German.
 * @public
 */
export function formatMeasurement(twips: number, unit: MeasurementUnit, locale?: string): string {
  return twipsToMeasurement(twips, unit).toLocaleString(locale, { maximumFractionDigits: 2 });
}

/** A number, an optional decimal part after `.` or `,`, and an optional unit suffix. */
const MEASUREMENT_TEXT = /^([+-]?)(\d*)(?:[.,](\d*))?\s*(in|inch|inches|"|″|cm|mm|pt)?$/i;
const SUFFIX_UNIT: Readonly<Record<string, MeasurementUnit | 'mm' | 'pt'>> = {
  in: 'inch',
  inch: 'inch',
  inches: 'inch',
  '"': 'inch',
  '″': 'inch',
  cm: 'cm',
  mm: 'mm',
  pt: 'pt',
};

/**
 * Typed text as whole twips, or `null` when it is not a length.
 *
 * The text is a number in `unit`. Either `.` or `,` separates the decimals, so `1,5` and `1.5`
 * are the same length. A unit suffix overrides `unit`: `2 cm`, `1"`, `1 in`, `10 mm`, and
 * `36 pt` all work in either unit. Empty text, thousands separators, and other text give
 * `null`. A negative length is returned as typed; the caller decides whether it is allowed.
 *
 * @example
 * ```ts
 * parseMeasurement('2', 'cm'); // 1134
 * parseMeasurement('1,27', 'cm'); // 720
 * parseMeasurement('0.5"', 'cm'); // 720
 * parseMeasurement('', 'inch'); // null
 * ```
 * @public
 */
export function parseMeasurement(text: string, unit: MeasurementUnit): number | null {
  const trimmed = text.trim();
  // A field holds a short number; anything longer is not one, and the cap bounds the match.
  if (trimmed.length === 0 || trimmed.length > 32) return null;
  const match = MEASUREMENT_TEXT.exec(trimmed);
  if (match === null) return null;
  const [, sign = '', whole = '', fraction, suffix] = match;
  if (whole === '' && (fraction === undefined || fraction === '')) return null;
  const value = Number(`${sign}${whole === '' ? '0' : whole}.${fraction ?? ''}`.replace(/\.$/, ''));
  if (!Number.isFinite(value)) return null;
  const from = suffix === undefined ? unit : SUFFIX_UNIT[suffix.toLowerCase()];
  if (from === undefined) return null;
  // `+ 0` turns `-0` into `0`, so `-0` never reads as a hanging indent of nothing.
  return Math.round(value * TWIPS_PER_UNIT[from]) + 0;
}

/**
 * The i18n key of each unit's symbol, shown after a length field: `in` and `cm` in English.
 * @public
 */
export const MEASUREMENT_UNIT_LABELS = {
  inch: 'dialogs.paragraph.unitInches',
  cm: 'dialogs.paragraph.unitCentimeters',
} as const satisfies Record<MeasurementUnit, string>;
