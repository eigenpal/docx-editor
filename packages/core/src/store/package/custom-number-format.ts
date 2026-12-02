// The `w:format` attribute of a `w:numFmt` (CT_NumFmt; ECMA-376 Part 1, 17.9.17 for list
// levels, 17.11.17 and 17.11.18 for endnote and footnote marks). The engine reads it as a custom
// number format only when `w:val` is `custom` (ST_NumberFormat, 17.18.59).
//
// The format is file text. Readers keep it bounded, and the formatter uses it only as an
// exact-match lookup key: no regex reads it, and no width, loop bound, or allocation comes from it.

/**
 * Longest `w:format` a reader keeps. Every format the engine resolves is shorter. A longer one
 * shows the decimal number, as any other format the engine does not resolve does.
 */
export const MAX_CUSTOM_NUMBER_FORMAT_LENGTH = 64;

/**
 * The `w:format` value to keep for one `w:numFmt`: the authored text when `val` is `custom`,
 * else undefined. The engine reads the format only for `custom`: any other `val` keeps its own
 * number format, whatever `w:format` says. A format longer than
 * {@link MAX_CUSTOM_NUMBER_FORMAT_LENGTH} is not kept, so it shows the decimal number.
 */
export function customNumberFormatOf(
  val: string | undefined,
  format: string | undefined
): string | undefined {
  if (val !== 'custom' || format === undefined) return undefined;
  return format.length > MAX_CUSTOM_NUMBER_FORMAT_LENGTH ? undefined : format;
}
