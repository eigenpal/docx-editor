// The bounded field instructions an authoring lane may write.
//
// An instruction is caller data. It is written as `w:instrText` or `w:instr` text and never
// evaluated: the cached result stays empty until a host or the caller writes one. Only the
// first word names the field type, and only types that read the document itself are
// admitted: page numbers, references to bookmarks, notes and styles, sequence numbers, and
// dates. MERGEFIELD (ECMA-376 §17.16.5.35) is admitted too: it only names a data field, and a
// mail merge that a host runs outside this engine fills it in. The engine never reads a data
// source for it. Every other type refuses by omission. That includes types that fetch, embed, link,
// run or prompt: DDE, DDEAUTO, INCLUDETEXT, INCLUDEPICTURE, IMPORT, LINK, MACROBUTTON,
// AUTOTEXT. Those names also refuse as any bare-word argument, so a later reader that is less
// strict about the first word cannot find one there. A quoted argument refuses when its whole
// trimmed text is one of those names, or when it holds a URL scheme (`scheme://`); a quoted
// argument that only contains such a name among other words is admitted, as plain text. The
// quoted data field name of a MERGEFIELD is the one exception: it may be one of those names.

/** Field types an authoring lane may write. Each reads only the document. */
export const INERT_FIELD_KEYWORDS = [
  'PAGE',
  'NUMPAGES',
  'REF',
  'PAGEREF',
  'NOTEREF',
  'SEQ',
  'STYLEREF',
  'DATE',
  'TIME',
  'MERGEFIELD',
] as const;

/** One admitted field type. */
export type InertFieldKeyword = (typeof INERT_FIELD_KEYWORDS)[number];

/** The longest instruction an authoring lane writes, in UTF-16 units. */
export const MAX_AUTHORED_FIELD_INSTRUCTION_CHARS = 255;

/** Field types that fetch, embed, link, run, or prompt. They refuse as any word. */
const REFUSED_FIELD_WORDS: ReadonlySet<string> = new Set([
  'ADDIN',
  'ASK',
  'AUTOTEXT',
  'AUTOTEXTLIST',
  'DATABASE',
  'DDE',
  'DDEAUTO',
  'EMBED',
  'FILLIN',
  'GOTOBUTTON',
  'HYPERLINK',
  'IMPORT',
  'INCLUDE',
  'INCLUDEPICTURE',
  'INCLUDETEXT',
  'LINK',
  'MACROBUTTON',
  'OCX',
  'PRINT',
  'PRIVATE',
  'SUBSCRIBER',
]);

type Token = { readonly text: string; readonly kind: 'switch' | 'quoted' | 'word' };

/**
 * Whether MERGEFIELD arguments are a field name and its switches (§17.16.5.35): one bare word
 * or one non-empty quoted name, then any of `\b text`, `\f text`, `\m`, `\v`, and the
 * formatting switches (§17.16.4): `\@` and `\#` with a picture, a bare word or a quoted string,
 * and `\*` with a bare-word format.
 */
function mergeFieldArguments(args: readonly Token[]): boolean {
  const [name, ...switches] = args;
  if (!name || name.kind === 'switch') return false;
  if (name.kind === 'quoted' && name.text.slice(1, -1).trim() === '') return false;
  for (let index = 0; index < switches.length; index += 1) {
    const flag = switches[index]!;
    if (flag.kind !== 'switch') return false;
    const value = switches[index + 1];
    switch (flag.text.toLowerCase()) {
      case '\\m':
      case '\\v':
        continue;
      case '\\b':
      case '\\f':
      case '\\@':
      case '\\#':
        if (!value || value.kind === 'switch') return false;
        index += 1;
        continue;
      case '\\*':
        if (value?.kind !== 'word') return false;
        index += 1;
        continue;
      default:
        return false;
    }
  }
  return true;
}

/** Whether `text` names a refused field type, also when combining marks are added to it. */
function refusedWord(text: string): boolean {
  return REFUSED_FIELD_WORDS.has(text.normalize('NFD').replace(/\p{M}/gu, '').toUpperCase());
}

/** Types whose first argument names a bookmark. */
const BOOKMARK_TYPES: ReadonlySet<string> = new Set(['REF', 'PAGEREF', 'NOTEREF']);

// One token at the start of the rest: a switch, a quoted string, or a bare word. A quoted
// string holds no quote or backslash, and the whole instruction holds no control character
// (checked first); a bare word holds letters with their combining marks, digits, and `_ . : -` only.
const TOKEN = /^(?:(\\[A-Za-z*#@!])|"([^"\\]{0,128})"|([\p{L}\p{M}\p{N}_.:-]{1,128}))(?= |$)/u;

/** C0 and C1 controls, and the line and paragraph separators. */
const CONTROL = /[\p{Cc}\u2028\u2029]/u;

/**
 * The normalized instruction, or `null` when the instruction is not one this lane writes.
 *
 * The first word must be an admitted type. Arguments are switches, quoted strings, and bare
 * words separated by spaces. PAGE and NUMPAGES take no switches, because the page update
 * computes only their plain form. REF, PAGEREF, and NOTEREF need a bookmark name, SEQ a
 * sequence name, and STYLEREF a style name. MERGEFIELD needs a data field name and takes only
 * its own switches and the formatting switches. A refused field type in any word refuses, and so
 * does a quoted string that holds a URL scheme.
 */
export function inertFieldInstruction(instruction: unknown): string | null {
  if (typeof instruction !== 'string') return null;
  if (instruction.length > MAX_AUTHORED_FIELD_INSTRUCTION_CHARS) return null;
  if (CONTROL.test(instruction)) return null;
  let rest = instruction.trim();
  const words: Token[] = [];
  while (rest) {
    const match = TOKEN.exec(rest);
    if (!match) return null;
    const [whole, flag, quoted, word] = match;
    if (flag !== undefined) words.push({ text: flag, kind: 'switch' });
    else if (quoted !== undefined) {
      if (/[a-z][a-z0-9+.-]*:\/\//i.test(quoted)) return null;
      // A quoted MERGEFIELD name is a data field name (§17.16.5.35), never a field type, so a
      // column called "Link" can be named. Every other quoted refused name refuses.
      const mergeFieldName =
        words.length === 1 && words[0]!.kind === 'word' && /^MERGEFIELD$/i.test(words[0]!.text);
      if (!mergeFieldName && refusedWord(quoted.trim())) return null;
      words.push({ text: whole, kind: 'quoted' });
    } else {
      if (refusedWord(word!)) return null;
      words.push({ text: word!, kind: 'word' });
    }
    rest = rest.slice(whole.length).replace(/^ +/, '');
  }
  const [first, ...args] = words;
  if (!first || first.kind !== 'word') return null;
  const keyword = first.text.toUpperCase();
  if (!(INERT_FIELD_KEYWORDS as readonly string[]).includes(keyword)) return null;
  if ((keyword === 'PAGE' || keyword === 'NUMPAGES') && args.length > 0) return null;
  const subject = args[0];
  if (BOOKMARK_TYPES.has(keyword) && subject?.kind !== 'word') return null;
  if (keyword === 'SEQ' && subject?.kind !== 'word') return null;
  if (keyword === 'STYLEREF' && subject?.kind !== 'word' && subject?.kind !== 'quoted') return null;
  if (keyword === 'MERGEFIELD' && !mergeFieldArguments(args)) return null;
  return [keyword, ...args.map((arg) => arg.text)].join(' ');
}

/** The admitted type an instruction names, or `null`. */
export function inertFieldKeyword(instruction: string): InertFieldKeyword | null {
  const normalized = inertFieldInstruction(instruction);
  return normalized === null ? null : (normalized.split(' ')[0] as InertFieldKeyword);
}
