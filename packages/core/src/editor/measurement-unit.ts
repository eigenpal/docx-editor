// The unit the editor chrome shows lengths in: dialogs, the header and footer distances, and
// the rulers. DOM-free and shared by both adapters.
//
// Display only. Every length stays in twips in the document, in commands, and in dialog field
// values; this module converts at the edge of a control.

/**
 * The unit the editor chrome shows lengths in: `'inch'` or `'cm'`. The rulers take the same
 * type as `RulerUnit`.
 * @public
 */
export type MeasurementUnit = 'inch' | 'cm';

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
 * `my-MM` (and a bare `my`); centimeters for every other locale.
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
 * `locale`: `1.27`, or `1,27` in German. Omitted, or not a valid language tag (`en_US`), the
 * browser's number format applies, like `formatInches`. For display text only: the `value` of a
 * `type="number"` input always takes a dot, so give it {@link twipsToMeasurement} instead.
 * @public
 */
export function formatMeasurement(twips: number, unit: MeasurementUnit, locale?: string): string {
  const value = twipsToMeasurement(twips, unit);
  // The rulers need several labels before first paint. These values already have
  // at most two decimal places. For ungrouped English labels, the number's string
  // is identical, except that it loses the sign of negative zero.
  if ((locale === 'en' || locale === 'en-US') && Math.abs(value) < 1000 && !Object.is(value, -0)) {
    return String(value);
  }
  // Latin digits, as in the number inputs beside this text: `ar` and `hi` would otherwise
  // format with native digits.
  const options: Intl.NumberFormatOptions = { maximumFractionDigits: 2, numberingSystem: 'latn' };
  try {
    return value.toLocaleString(locale, options);
  } catch {
    // `RangeError` for a malformed tag: the browser's format, not a broken dialog.
    return value.toLocaleString(undefined, options);
  }
}

/**
 * Plain JavaScript number syntax with an exponent, which a `type="number"` input can report
 * (`1e2`, `5E-1`). Read without a unit suffix only.
 */
const EXPONENT_NUMBER_TEXT = /^[+-]?(?:\d+\.?\d*|\.\d+)e[+-]?\d+$/i;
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
 * are the same length, and an unsuffixed exponent (`1e2`), which a `type="number"` input can
 * report, reads as JavaScript does. A single `,` is always the decimal separator, so `1,234`
 * is 1.234, not a thousands-separated number. A unit suffix overrides `unit`: `2 cm`, `1"`,
 * `1 in`, `10 mm`, and `36 pt` all work in either unit. Suffixes matter for a text input of
 * your own: the built-in fields are `type="number"` inputs, which accept digits only. Empty
 * text, more than one separator (`1,234.5`), and other text give `null`, so a field that is
 * cleared to retype can keep its last length. A negative length is returned as typed; the caller decides whether it
 * is allowed.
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
  if (EXPONENT_NUMBER_TEXT.test(trimmed)) return toTwips(Number(trimmed), unit);
  const match = MEASUREMENT_TEXT.exec(trimmed);
  if (match === null) return null;
  const [, sign = '', whole = '', fraction, suffix] = match;
  if (whole === '' && (fraction === undefined || fraction === '')) return null;
  const value = Number(`${sign}${whole === '' ? '0' : whole}.${fraction ?? ''}`.replace(/\.$/, ''));
  if (!Number.isFinite(value)) return null;
  const from = suffix === undefined ? unit : SUFFIX_UNIT[suffix.toLowerCase()];
  if (from === undefined) return null;
  return toTwips(value, from);
}

/** Whole twips, or `null` for a length past the number range (`1e400`, `9e307 in`). */
function toTwips(value: number, from: MeasurementUnit | 'mm' | 'pt'): number | null {
  const twips = Math.round(value * TWIPS_PER_UNIT[from]);
  // `+ 0` turns `-0` into `0`, so `-0` never reads as a hanging indent of nothing.
  return Number.isFinite(twips) ? twips + 0 : null;
}

/**
 * The i18n key of each unit's symbol, shown after a length field: `in` and `cm` in English.
 * Every length field shares them: the Paragraph and Page Setup dialogs and the header and
 * footer distances.
 * @public
 */
export const MEASUREMENT_UNIT_LABELS = {
  inch: 'units.inch',
  cm: 'units.cm',
} as const satisfies Record<MeasurementUnit, string>;
