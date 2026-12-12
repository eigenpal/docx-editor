/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Read the two common files of Liang hyphenation patterns into `HyphenationPatternData`:
//
// - a TeX pattern file (`hyph-*.tex`): `\patterns{…}` and
//   `\hyphenation{…}` groups, with `%` comments;
// - a hyphen dictionary (`.dic`), as the libhyphen library reads it: a character set line, then
//   one pattern on each line, with optional `LEFTHYPHENMIN` and `RIGHTHYPHENMIN` lines.
//
// The engine applies standard Liang patterns only. A file feature that the engine cannot apply
// is refused with a `TypeError` that names it, so that no rule is dropped without notice.
// `scripts/hyphenation/generate-patterns.mjs` reads the workspace pattern files with the same parser.

import type { HyphenationPatternData } from './liang-hyphenator.ts';

/**
 * Options for {@link parseTexPatterns} and {@link parseHyphenDic}.
 *
 * @public
 */
export interface HyphenationParseOptions {
  /** The fewest letters before the first hyphen of a word. Overrides the value in the file. */
  readonly leftMin?: number;
  /** The fewest letters after the last hyphen of a word. Overrides the value in the file. */
  readonly rightMin?: number;
}

/** The longest file text that a parser reads, in characters. */
const MAX_TEXT = 4_000_000;
/** The largest letter count before or after a hyphen. */
const MAX_HYPHEN_MIN = 10;
/**
 * A Liang pattern: lowercase letters, single digits, and apostrophes, with a word edge (`.`)
 * only at its start or end. The engine compares patterns with the lowercase word.
 */
const PATTERN = /^\.?[\p{L}\p{M}\d'’]+\.?$/u;
/** An exception word: letters, apostrophes, and hyphens. */
const EXCEPTION = /^[\p{L}\p{M}'’-]+$/u;
const LETTER = /[\p{L}\p{M}]/u;
/** A pattern may hold only an apostrophe, such as French `2'2`, which keeps it unbroken. */
const PATTERN_LETTER = /[\p{L}\p{M}'’]/u;

function checkedText(text: unknown, format: string): string {
  if (typeof text !== 'string') throw new TypeError(`${format}: the file text must be a string`);
  if (text.length > MAX_TEXT)
    throw new TypeError(`${format}: the file is longer than ${MAX_TEXT} characters`);
  // U+FFFD comes from text decoded with the wrong character set.
  if (text.includes('�'))
    throw new TypeError(
      `${format}: the text holds U+FFFD; decode the file with its own character set`
    );
  return text;
}

function hyphenMin(value: number | undefined, fallback: number, name: string): number {
  const result = value ?? fallback;
  if (!Number.isInteger(result) || result < 1 || result > MAX_HYPHEN_MIN)
    throw new TypeError(`${name} must be a whole number from 1 to ${MAX_HYPHEN_MIN}`);
  return result;
}

function checkWords(words: readonly string[], pattern: RegExp, kind: string, format: string) {
  for (const word of words)
    if (
      !pattern.test(word) ||
      !(pattern === PATTERN ? PATTERN_LETTER : LETTER).test(word) ||
      (pattern === PATTERN && word !== word.toLowerCase())
    )
      throw new TypeError(`${format}: unsupported ${kind} "${word.slice(0, 40)}"`);
}

/** The words of every TeX group that opens with `\command{`, without comments. */
function texGroups(source: string, command: string, format: string): string[] {
  const words: string[] = [];
  const opening = new RegExp(`\\\\${command}\\s*\\{`, 'g');
  for (const match of source.matchAll(opening)) {
    const start = match.index + match[0].length;
    const end = source.indexOf('}', start);
    if (end < 0) throw new TypeError(`${format}: a \\${command} group has no closing brace`);
    // A loop, not a spread: a large group would pass too many arguments to one call.
    for (const word of source.slice(start, end).split(/\s+/)) if (word) words.push(word);
  }
  return words;
}

/**
 * Read a TeX hyphenation pattern file, such as a `hyph-*.tex` file,
 * into pattern data for the `patterns` option of `hyphenationModule()` and
 * `installHyphenation()`.
 *
 * The file must be in UTF-8. The parser reads every `\patterns{…}` and `\hyphenation{…}` group
 * and ignores `%` comments and other TeX commands. It refuses uppercase patterns and patterns
 * with a hyphen or with a word edge (`.`) inside them, which the engine cannot apply. The letter counts come from the
 * `hyphenmins` `typesetting` entry of the file header, else from the TeX defaults: 2 before
 * and 3 after a hyphen. Options override both.
 *
 * @example
 * ```ts
 * const patterns = {
 *   sv: async () => parseTexPatterns(await (await fetch('/hyphenation/hyph-sv.tex')).text()),
 * };
 * const modules = [hyphenationModule({ licenseKey, patterns })];
 * ```
 *
 * @param text - The text of the file. You are responsible for its license.
 * @returns The pattern data.
 * @throws TypeError - When the file has no patterns, uses TeX character escapes (`^^`) of an
 * 8-bit encoding, or holds a pattern or an exception word that the engine cannot apply.
 * @public
 */
export function parseTexPatterns(
  text: string,
  options: HyphenationParseOptions = {}
): HyphenationPatternData {
  const format = 'TeX patterns';
  const source = checkedText(text, format)
    .split('\n')
    .map((line) => line.replace(/(?<!\\)%.*/, ''))
    .join('\n');
  if (source.includes('^^'))
    throw new TypeError(`${format}: the file uses ^^ escapes; use its UTF-8 version`);
  const patterns = texGroups(source, 'patterns', format);
  const exceptions = texGroups(source, 'hyphenation', format);
  if (patterns.length === 0) throw new TypeError(`${format}: the file has no \\patterns group`);
  checkWords(patterns, PATTERN, 'pattern', format);
  checkWords(exceptions, EXCEPTION, 'exception word', format);
  // The header is YAML in comments, so it is read from the original text.
  const typesetting = text.match(/typesetting:\s*%\s*left:\s*(\d+)\s*%\s*right:\s*(\d+)/);
  return Object.freeze({
    leftMin: hyphenMin(options.leftMin, Number(typesetting?.[1] ?? 2), 'leftMin'),
    rightMin: hyphenMin(options.rightMin, Number(typesetting?.[2] ?? 3), 'rightMin'),
    patterns: patterns.join(' '),
    exceptions: exceptions.join(' '),
  });
}

/** The character set names that libhyphen files use on their first line. */
const CHARSET = /^(UTF-?8|ISO[-_]?8859[-_]?\d{1,2}|KOI8-[RU]|(MICROSOFT-)?CP\d{3,4}|TIS-?620)$/i;

/** Hyphen dictionary keywords that the engine cannot apply. */
const UNSUPPORTED_DIC_KEYWORDS = new Set([
  'NEXTLEVEL',
  'NOHYPHEN',
  'COMPOUNDLEFTHYPHENMIN',
  'COMPOUNDRIGHTHYPHENMIN',
]);

/**
 * Read a hyphen dictionary (`hyph_*.dic`), the pattern file of the libhyphen library, into
 * pattern data for the `patterns` option of `hyphenationModule()` and `installHyphenation()`.
 *
 * Decode the file with the character set on its first line before you pass it, for example
 * with `new TextDecoder('iso-8859-1')` for `ISO8859-1`. The parser reads one pattern on each
 * line, and `LEFTHYPHENMIN` and `RIGHTHYPHENMIN` lines. Lines that start with `%` are comments.
 * Without those lines, the letter counts are 2 before and 2 after a hyphen. Options override
 * them.
 *
 * The first line must name the character set, such as `UTF-8` or `ISO8859-1`. The engine
 * applies standard, lowercase Liang patterns only, so the parser refuses non-standard patterns
 * with a replacement (`/`, such as `ssz/sz=,1,2`), a second pattern level (`NEXTLEVEL`),
 * `NOHYPHEN`, compound letter counts, unknown keywords, uppercase patterns, and patterns with
 * a hyphen or with a word edge (`.`) inside them.
 *
 * @example
 * ```ts
 * const patterns = {
 *   sv: async () => {
 *     const bytes = await (await fetch('/hyphenation/hyph_sv_SE.dic')).arrayBuffer();
 *     return parseHyphenDic(new TextDecoder('utf-8').decode(bytes));
 *   },
 * };
 * ```
 *
 * @param text - The decoded text of the file. You are responsible for its license.
 * @returns The pattern data.
 * @throws TypeError - When the file has no patterns, uses a feature that the engine cannot
 * apply, or was decoded with the wrong character set.
 * @public
 */
export function parseHyphenDic(
  text: string,
  options: HyphenationParseOptions = {}
): HyphenationPatternData {
  const format = 'Hyphen dictionary';
  const lines = checkedText(text, format).replace(/^﻿/, '').split(/\r?\n/);
  let leftMin: number | undefined;
  let rightMin: number | undefined;
  const patterns: string[] = [];
  // The first line names the character set of the file. A pattern there would be lost.
  if (!CHARSET.test(lines[0]!.trim()))
    throw new TypeError(`${format}: the first line must name the character set, such as UTF-8`);
  for (const raw of lines.slice(1)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('%')) continue;
    const [word, value] = line.split(/\s+/, 2);
    const keyword = word!.toUpperCase();
    if (UNSUPPORTED_DIC_KEYWORDS.has(keyword))
      throw new TypeError(`${format}: ${keyword} is not supported`);
    if (keyword === 'LEFTHYPHENMIN') leftMin = Number(value);
    else if (keyword === 'RIGHTHYPHENMIN') rightMin = Number(value);
    else if (/^[A-Z]{2,}$/.test(word!) || value !== undefined)
      throw new TypeError(`${format}: unknown line "${line.slice(0, 40)}"`);
    else if (line.includes('/'))
      throw new TypeError(
        `${format}: non-standard pattern "${line.slice(0, 40)}" is not supported`
      );
    else patterns.push(line);
  }
  if (patterns.length === 0) throw new TypeError(`${format}: the file has no patterns`);
  checkWords(patterns, PATTERN, 'pattern', format);
  return Object.freeze({
    leftMin: hyphenMin(options.leftMin, leftMin ?? 2, 'leftMin'),
    rightMin: hyphenMin(options.rightMin, rightMin ?? 2, 'rightMin'),
    patterns: patterns.join(' '),
    exceptions: '',
  });
}
