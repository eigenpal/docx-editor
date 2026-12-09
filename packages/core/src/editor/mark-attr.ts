// `setMarkAttr`: the run property each value-typed mark writes, and the values it accepts.
//
// Split out of `docx-editor-support.ts`, which re-exports every name here.

import { fontFamilyName } from '../store/package/font-family-name.ts';

/**
 * `ST_HighlightColor` names accepted by `setMarkAttr` for the `highlight` mark — the
 * same closed enumeration the paint lane maps to swatches (semantic-paint.ts's
 * `HIGHLIGHT` map). A Set, not an object literal, because the value is caller input:
 * membership must not answer `constructor` or `__proto__` from the prototype chain.
 */
export const HIGHLIGHT_NAMES: ReadonlySet<string> = new Set([
  // `none` is part of the enumeration: "No Color". The read lane reports it as
  // "no highlight" (run-style maps it to null), so writing it clears the swatch.
  'none',
  'black',
  'blue',
  'cyan',
  'darkBlue',
  'darkCyan',
  'darkGray',
  'darkGreen',
  'darkMagenta',
  'darkRed',
  'darkYellow',
  'green',
  'lightGray',
  'magenta',
  'red',
  'yellow',
  'white',
]);

const HEX_COLOR_VALUE = /^[0-9A-Fa-f]{6}$/;

/** A language tag: a primary subtag of 2 to 8 letters, then up to four subtags. @internal */
export const LANGUAGE_TAG = /^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8}){0,4}$/;

export type ResolvedMarkAttr =
  | {
      readonly ok: true;
      readonly localName: string;
      readonly attributes: Record<string, string>;
    }
  | {
      readonly ok: false;
      readonly code: 'unsupported' | 'invalidArgs';
      readonly reason: string;
    };

/**
 * Resolve a `setMarkAttr` command to the run property it writes, refusing invalid
 * values with a typed reason. One resolver serves `classifyCommand` and `exec`, so the
 * dry run can never disagree with the real one about what is accepted.
 *
 * Spellings are the ones the ENGINE READS back (`resolveRunStyle`): `w:rFonts` is read
 * as `ascii ?? hAnsi`, so a family write sets both; `w:sz` is half-points; `w:color`
 * and `w:highlight` are `val`-carrying elements.
 */
export function resolveMarkAttr(command: { mark: string; value: unknown }): ResolvedMarkAttr {
  const { mark, value } = command;
  switch (mark) {
    case 'fontFamily': {
      // The same shape the font list and the CSS sink accept (semantic-paint.ts's
      // `FONT_NAME`), so every listed name is selectable and an invalid name never
      // reaches the tree. No quote, backslash, or control character; at most 64.
      if (typeof value !== 'string' || fontFamilyName(value) === null) {
        return {
          ok: false,
          code: 'invalidArgs',
          reason: 'fontFamily requires a family name of 1-64 letters, digits, or [ -.+_,;]',
        };
      }
      return { ok: true, localName: 'rFonts', attributes: { ascii: value, hAnsi: value } };
    }
    case 'fontSize': {
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 2 || value > 3276) {
        return {
          ok: false,
          code: 'invalidArgs',
          reason: 'fontSize requires an integer half-point value between 2 and 3276',
        };
      }
      return { ok: true, localName: 'sz', attributes: { val: String(value) } };
    }
    case 'color': {
      // `auto` is ST_HexColor's other member — "Automatic". The read lane
      // already treats it as "no colour" (run-style's hexColor), so it round-trips.
      if (typeof value !== 'string' || (value !== 'auto' && !HEX_COLOR_VALUE.test(value))) {
        return {
          ok: false,
          code: 'invalidArgs',
          reason: "color requires a six-digit hex value like FF0000, or 'auto'",
        };
      }
      return { ok: true, localName: 'color', attributes: { val: value } };
    }
    case 'highlight': {
      if (typeof value !== 'string' || !HIGHLIGHT_NAMES.has(value)) {
        return {
          ok: false,
          code: 'invalidArgs',
          reason: 'highlight requires an ST_HighlightColor name (yellow, cyan, ...)',
        };
      }
      return { ok: true, localName: 'highlight', attributes: { val: value } };
    }
    case 'language': {
      // `w:lang/@w:val` (`CT_Language`, ECMA-376 Part 1, §17.3.2.20) names the language of
      // Latin text as an `ST_Lang` tag (§22.9.2.6), such as `de-DE`. Only a well-formed tag is
      // written. `w:lang` is additive in the store: the write keeps `w:eastAsia` and `w:bidi`.
      if (typeof value !== 'string' || !LANGUAGE_TAG.test(value)) {
        return {
          ok: false,
          code: 'invalidArgs',
          reason: 'language requires a language tag such as en-US or de-DE',
        };
      }
      return { ok: true, localName: 'lang', attributes: { val: value } };
    }
    default:
      return {
        ok: false,
        code: 'unsupported',
        reason: `mark '${mark}' is not supported by setMarkAttr`,
      };
  }
}
