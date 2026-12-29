// The ADVANCE field: its instruction grammar, and the marker it leaves for line layout.
//
// ADVANCE (ECMA-376 Part 1, 17.16.5.2) moves the text that follows it on its line. The field is
// a complex field (`w:fldChar`, `CT_FldChar`, 17.16.18, with its code in `w:instrText`,
// `CT_Text`, 17.16.23) or a simple field (`w:fldSimple`, `CT_SimpleField`, 17.16.19). Its value
// is "None", so a saved result never displays.
//
// The instruction is file data. The parse is one bounded pass over at most
// MAX_ADVANCE_INSTRUCTION_CHARS characters, it never backtracks, and every value it returns is
// clamped. Layout uses the values only as geometry, never as a count or an allocation size.

/** What one well-formed ADVANCE field does to the rest of its line, in whole points. */
export interface AdvanceFieldSpec {
  /**
   * `\d` minus `\u`: how far the text after the field moves down. Negative moves it up. The
   * move lasts to the end of the line. The line box grows as for a `w:position` offset.
   */
  readonly dropPt: number;
  /** `\r` minus `\l`: how far the pen moves right. Negative moves it left. */
  readonly rightPt: number;
  /** `\x`: the pen position, measured from the left edge of the column or table cell. */
  readonly columnXPt?: number;
  /** The field is a lone `\d` or `\u` of zero points: it moves nothing, but its run can size the line. */
  readonly zeroDrop?: true;
}

/** The text of the zero-width piece that marks an ADVANCE field for line layout. */
export const ADVANCE_MARKER_TEXT = '￼';

/**
 * Longest instruction parsed. An ADVANCE instruction holds a few short switches, so anything
 * near this length is not one. A longer instruction is not modeled.
 */
export const MAX_ADVANCE_INSTRUCTION_CHARS = 256;

/**
 * Largest switch value modeled, in points: 22 inches, the largest page side. A value above it
 * moves text off any page. A larger value can also make the field an error, which moves
 * nothing, so the parse refuses the whole field.
 */
export const MAX_ADVANCE_PT = 1584;

const SWITCH_LETTERS = new Set(['d', 'u', 'l', 'r', 'x', 'y']);
/** A non-negative decimal number: digits with an optional fraction, or a bare fraction. */
const NUMBER = /^(?:\d{1,8}(?:\.\d{0,8})?|\.\d{1,8})$/;

interface Token {
  readonly value: string;
  readonly quoted: boolean;
}

/** One bounded pass. A double quote opens a token that runs to the next quote or the end. */
function tokenize(raw: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i]!;
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i += 1;
      continue;
    }
    let j = i + 1;
    if (ch === '"') {
      while (j < raw.length && raw[j] !== '"') j += 1;
      tokens.push({ value: raw.slice(i + 1, j), quoted: true });
      i = j + 1;
      continue;
    }
    while (j < raw.length && !' \t\n\r"'.includes(raw[j]!)) j += 1;
    tokens.push({ value: raw.slice(i, j), quoted: false });
    i = j;
  }
  return tokens;
}

/** A switch argument in whole points (the fraction is dropped), or null when it is not one. */
function wholePoints(token: Token | undefined): number | null {
  if (!token || token.quoted || !NUMBER.test(token.value)) return null;
  const points = Math.trunc(Number(token.value));
  return points <= MAX_ADVANCE_PT ? points : null;
}

/**
 * Parse an ADVANCE instruction, or return null when it is not one or when this parse does not
 * model it. Null keeps the field as any other field: the text after it does not move.
 *
 * - The field name and the switch letters are case-insensitive (17.16.1).
 * - An argument is an unquoted non-negative number. It can follow its switch with or without
 *   white space (`\d72`, `\d 72`). The fraction is dropped: the standard gives whole points.
 * - A negative, quoted, missing, or too large argument refuses the whole field.
 * - `\y` moves nothing. The standard ignores it in tables, text boxes, notes, headers, and
 *   footers, and it does not move body text either.
 * - An unknown switch is skipped, with the argument after it.
 * - These forms are not modeled and refuse the field: a repeated switch, more than one of
 *   `\l`, `\r`, and `\x`, and any token that is not a switch.
 */
export function parseAdvanceInstruction(raw: string): AdvanceFieldSpec | null {
  if (raw.length === 0 || raw.length > MAX_ADVANCE_INSTRUCTION_CHARS) return null;
  const tokens = tokenize(raw);
  const name = tokens[0];
  if (!name || name.quoted || name.value.toUpperCase() !== 'ADVANCE') return null;
  const values = new Map<string, number>();
  for (let i = 1; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    if (token.quoted || token.value.length < 2 || token.value[0] !== '\\') return null;
    const letter = token.value[1]!.toLowerCase();
    const attached = token.value.slice(2);
    if (!SWITCH_LETTERS.has(letter)) {
      // An unknown switch: skip its argument, attached or as the next token.
      const next = tokens[i + 1];
      if (attached.length === 0 && next && (next.quoted || next.value[0] !== '\\')) i += 1;
      continue;
    }
    if (values.has(letter)) return null;
    const points = attached.length > 0 ? wholePoints({ value: attached, quoted: false }) : null;
    const value = attached.length > 0 ? points : wholePoints(tokens[(i += 1)]);
    if (value === null) return null;
    values.set(letter, value);
  }
  const horizontal = ['l', 'r', 'x'].filter((letter) => values.has(letter));
  if (horizontal.length > 1) return null;
  const columnX = values.get('x');
  const zeroDrop = values.size === 1 && (values.get('d') ?? values.get('u')) === 0;
  return {
    dropPt: (values.get('d') ?? 0) - (values.get('u') ?? 0),
    rightPt: (values.get('r') ?? 0) - (values.get('l') ?? 0),
    ...(columnX === undefined ? {} : { columnXPt: columnX }),
    ...(zeroDrop ? { zeroDrop } : {}),
  };
}
