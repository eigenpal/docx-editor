// Paragraph-wide boundary analysis. A formatting, revision, or font-slot seam is
// not a Unicode boundary: segment the visible text once, then map cuts to pieces.
import type { FieldAwarePiece } from './field-projection.ts';
import { segmentGraphemes } from './grapheme.ts';
import { isParagraphText, paragraphBreakText, paragraphWordCuts } from './paragraph-word-cuts.ts';
import { looseMarkWordCuts, paragraphWordBreaks } from './paragraph-word-breaks.ts';
import { pieceJoins } from './no-break-space-joins.ts';
import {
  CJK_NO_BREAK_AFTER,
  CJK_NO_BREAK_BEFORE,
  isIdeographicForLineBreak,
  lastCodePointOf,
  NO_BREAK_CHARACTER,
  isCombiningMark,
  marksContinue,
  stacksNext,
  wordBoundaries,
  ZERO_WIDTH_SPACE,
  type LineOpenDecision,
} from './cjk-line-break.ts';
import {
  eastAsianLanguage,
  eastAsiaIsKorean,
  kinsokuCharacters,
  koreanFinalMarkHangs,
  type CjkParagraphTypography,
} from './cjk-typography.ts';

export function isHangul(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x11ff) ||
    (cp >= 0x3130 && cp <= 0x318f) ||
    (cp >= 0xa960 && cp <= 0xa97f) ||
    (cp >= 0xac00 && cp <= 0xd7ff)
  );
}
export const isCjk = (cp: number): boolean => isIdeographicForLineBreak(cp) || isHangul(cp);
/**
 * Text in a Korean language (`w:lang` `w:eastAsia`), or with Hangul (`isHangul`) whatever its
 * language.
 */
export function koreanText(text: string, language: string): boolean {
  if (/^ko(?:-|$)/i.test(language)) return true;
  for (const character of text) if (isHangul(character.codePointAt(0)!)) return true;
  return false;
}
export const hasCjkText = (text: string): boolean =>
  /[\u1100-\u11ff\u2e80-\u318f\u31c0-\u9fff\ua960-\ua97f\uac00-\ud7ff\uf900-\ufaff\ufe30-\ufe4f\uff01-\uff9f\u{20000}-\u{323af}]/u.test(
    text
  );
const isFullwidthAlphanumeric = (cp: number): boolean =>
  (cp >= 0xff10 && cp <= 0xff19) ||
  (cp >= 0xff21 && cp <= 0xff3a) ||
  (cp >= 0xff41 && cp <= 0xff5a);
const isText = isParagraphText;

/**
 * Paragraph-wide break analysis, shared by line placement and the anchor-line probe.
 * `decision` takes the text placed before the candidate and the candidate itself, which the
 * per-piece analysis (`paragraph-word-breaks.ts`) passes to `lineOpenDecisionAt`; the East
 * Asian table ignores them.
 */
export interface CjkParagraphBreaks {
  boundaries(piece: FieldAwarePiece): readonly number[];
  decision(
    piece: FieldAwarePiece,
    offset: number,
    lastEmitted: string,
    candidate: string
  ): LineOpenDecision;
  cutAllowed(piece: FieldAwarePiece, candidateStart: number, index: number): boolean;
  /**
   * Whether a no-break space closes the seam at `offset`, from 0 to the piece's text length
   * (`no-break-space-joins.ts`). A space before such a seam is inside a word: it is no
   * line-end space, so it keeps its advance and does not hang, and more of the word follows
   * a candidate that ends there. In a group that opens its line the space hangs where
   * it does not fit, as a line-end space does. Under the rule that shrinks spaces at every
   * alignment, a candidate that ends there borrows no space: it would compress the line
   * before the whole group is known to fit.
   */
  joinedAt(piece: FieldAwarePiece, offset: number): boolean;
}

/** Whether a rule, kinsoku or not, protects the seam: the text on both sides is one group. */
export const protectsSeam = (decision: LineOpenDecision | undefined): boolean =>
  decision === 'forbidden' || decision === 'kinsoku';

/** Whether a protected seam joins the candidate ending at `boundary` to the next piece. */
export function protectedSeamAfter(
  breaks: CjkParagraphBreaks | null,
  pieces: readonly FieldAwarePiece[],
  pieceIndex: number,
  boundary: number,
  candidate: string
): boolean {
  const next = pieces[pieceIndex + 1];
  return (
    boundary === pieces[pieceIndex]!.text.length &&
    next !== undefined &&
    protectsSeam(breaks?.decision(next, 0, candidate, next.text))
  );
}

/**
 * Whether the spaces that end at `boundary` belong to a protected group: the first visible
 * character after them may not start a line. Spaces before a word that may wrap trail the line.
 */
export function spacesJoinProtectedGroup(
  breaks: CjkParagraphBreaks | null,
  pieces: readonly FieldAwarePiece[],
  pieceIndex: number,
  boundary: number
): boolean {
  let index = pieceIndex;
  let offset = boundary;
  // Bounded: a long run of spaces is not a group to fit.
  for (let steps = 0; steps < 256 && index < pieces.length; steps++) {
    const piece = pieces[index]!;
    if (offset >= piece.text.length) {
      index++;
      offset = 0;
    } else if (piece.text[offset] === ' ') offset++;
    else return protectsSeam(breaks?.decision(piece, offset, ' ', piece.text.slice(offset)));
  }
  return false;
}

// In a legacy mode (`w:compatSetting` `compatibilityMode` 14 or earlier, or none) with
// punctuation compression (`w:characterSpacingControl`), a hyphen-minus is no line-break
// opportunity before a following letter, digit, or symbol, whatever precedes it: `well-known`,
// `AB-12`, and the `-ABC` of `甲-ABC` stay together. A line may still open after it before
// East Asian text or a space. Mode 15 and `doNotCompress` break after the hyphen.
function gluesLegacyHyphen(policy: CjkParagraphTypography): boolean {
  return (
    !policy.characterWrap &&
    policy.settings?.legacyLineEndPunctuation === true &&
    policy.settings.compression !== 'doNotCompress'
  );
}

/**
 * Whether hyphens glue and the paragraph has a hyphen that is not before a space: the glue
 * can cross run seams, so such a paragraph needs paragraph-wide analysis.
 */
export function hasLegacyHyphenText(
  pieces: readonly FieldAwarePiece[],
  policy: CjkParagraphTypography
): boolean {
  return (
    gluesLegacyHyphen(policy) &&
    pieces.some((piece) => isText(piece) && /-(?!\s)/u.test(piece.text))
  );
}

/** Select the East Asian analysis, rather than the ordinary run-spanning word cuts. */
export function usesEastAsianParagraphBreaks(
  pieces: readonly FieldAwarePiece[],
  policy: CjkParagraphTypography
): boolean {
  return (
    policy.characterWrap ||
    pieces.some(
      (piece) =>
        /[\u1100-\u11ff\u2e80-\ud7ff\uf900-\uffef\u{20000}-\u{323af}]/u.test(piece.text) ||
        eastAsianLanguage(piece.props)
    )
  );
}

export function cjkParagraphBreaks(
  pieces: readonly FieldAwarePiece[],
  policy: CjkParagraphTypography
): CjkParagraphBreaks | null {
  const joinsNoBreakSpaces = policy.settings?.noBreakSpaceJoinsSpaces === true;
  if (!usesEastAsianParagraphBreaks(pieces, policy) && !hasLegacyHyphenText(pieces, policy)) {
    // A run that opens with a dash needs the text before it; any other paragraph without
    // East Asian text has no paragraph-wide analysis.
    const holdsMarks = policy.settings?.spaceBreaksBeforeClosingMark !== true;
    const cuts =
      paragraphWordCuts(pieces, undefined, joinsNoBreakSpaces) ??
      (holdsMarks ? null : looseMarkWordCuts());
    return cuts ? paragraphWordBreaks(cuts, holdsMarks) : null;
  }
  // Layout-owned atoms form barriers. Their display characters have no one-to-one
  // model mapping and must not become inter-character placement candidates.
  const { text, starts } = paragraphBreakText(pieces);
  const clusters = segmentGraphemes(text);
  const decisions = new Map<number, LineOpenDecision>([
    [0, 'opens'],
    [text.length, 'opens'],
  ]);
  const latinCuts = new Set(wordBoundaries(text, false));
  // A space beside a no-break space is no opportunity (`no-break-space-joins.ts`).
  const joins = joinsNoBreakSpaces ? pieceJoins(pieces) : null;
  // Numeric expressions and full-width alphabetic words are units, even when
  // runs split a decimal separator or currency sign from its digits.
  const numeric = new Set<number>();
  const figures =
    /[＄￥￡￦＋－$£¥+\-]?[0-9０-９]+(?:[．，：／.,:/][0-9０-９]+)*(?:[％%‰])?|[Ａ-Ｚａ-ｚ]+/gu;
  for (const match of text.matchAll(figures)) {
    if (!/[０-９Ａ-Ｚａ-ｚ]/u.test(match[0])) continue;
    for (let index = match.index + 1; index < match.index + match[0].length; index++)
      numeric.add(index);
  }
  let pieceIndex = 0;
  let leftPieceIndex = 0;
  const hasKorean = clusters.some((cluster) => isHangul(cluster.text.codePointAt(0)!));
  // Hyphen glue (`gluesLegacyHyphen`) skips a Korean run (`w:lang` `w:eastAsia` Korean) in a
  // paragraph with East Asian text: such runs wrap Latin words by character in these modes,
  // which this analysis does not model, so their ordinary hyphen breaks stay closer to that
  // layout.
  const glueHyphens = gluesLegacyHyphen(policy);
  const eastAsianText = clusters.some((cluster) => isCjk(cluster.text.codePointAt(0)!));
  const detectedLanguage = hasKorean
    ? 'ko-kr'
    : /[\u3040-\u30ff\uff66-\uff9f]/u.test(text)
      ? 'ja-jp'
      : 'zh-cn';
  // Under word wrapping (`w:wordWrap`, ECMA-376 §17.3.1.45), Hangul breaks like a Latin letter,
  // so a Korean word keeps its punctuation, digits, and Latin letters. Ideographs and full-width forms still open East Asian boundaries.
  const opensEastAsian = (cp: number) => isCjk(cp) && (policy.characterWrap || !isHangul(cp));
  // Carry script context through punctuation, but never across a Latin word or space. Kinsoku
  // reads the script (`eastAsianContext`); a break after the punctuation reads `breakContext`.
  const eastAsianContext: boolean[] = [];
  const breakContext: boolean[] = [];
  let context = false;
  let breaking = false;
  for (const cluster of clusters) {
    const cp = cluster.text.codePointAt(0)!;
    if (!/^[\p{P}\p{S}\p{M}]+$/u.test(cluster.text)) {
      context = isCjk(cp);
      breaking = opensEastAsian(cp);
    }
    eastAsianContext.push(context || isCjk(cp));
    breakContext.push(breaking || opensEastAsian(cp));
  }
  const languages = pieces.map((piece) => eastAsianLanguage(piece.props));
  // Korean runs keep Latin words whole under character wrapping (`koreanWordWrap`).
  const koreanRuns = policy.koreanWordWrap
    ? pieces.map((piece) => eastAsiaIsKorean(piece.props))
    : undefined;
  let lastPieceIndex = 0;
  // The paragraph's last cluster before trailing whitespace.
  let lastVisible = clusters.length - 1;
  while (lastVisible > 0 && /^\s+$/u.test(clusters[lastVisible]!.text)) lastVisible--;
  const tables = new Map<string, ReturnType<typeof kinsokuCharacters>>();
  const tableFor = (language: string) => {
    let table = tables.get(language);
    if (!table) {
      table = kinsokuCharacters(language, policy.settings);
      tables.set(language, table);
    }
    return table;
  };
  for (let index = 1; index < clusters.length; index++) {
    const left = clusters[index - 1]!;
    const right = clusters[index]!;
    const at = right.utf16From;
    while (pieceIndex + 1 < pieces.length && starts.get(pieces[pieceIndex + 1]!)! <= at)
      pieceIndex++;
    while (
      leftPieceIndex + 1 < pieces.length &&
      starts.get(pieces[leftPieceIndex + 1]!)! <= left.utf16From
    )
      leftPieceIndex++;
    const before = lastCodePointOf(left.text)!;
    const beforeBase = left.text.codePointAt(0)!;
    const after = right.text.codePointAt(0)!;
    // A space that joins a no-break space is inside a word, as a letter is: no line opens
    // beside it, across the edge of a field result too, and a group wider than its line may
    // still be cut there and beside its no-break spaces.
    const seamPiece = pieces[pieceIndex]!;
    const seamOffset = at - starts.get(seamPiece)!;
    const joined = joins?.at(seamPiece, seamOffset) === true;
    if (/[\t\n\f\ufffc]/u.test(left.text + right.text) && !joined) {
      decisions.set(at, 'opens');
      continue;
    }
    // UAX #14 LB7: no break before a zero-width space; the break comes after it. Nor after
    // a Khmer coeng or Myanmar virama before a letter, which it stacks under its base, nor
    // before a combining mark such as a Myanmar spacing vowel.
    if (
      right.text === ZERO_WIDTH_SPACE ||
      stacksNext(before, after) ||
      (isCombiningMark(after) && marksContinue(before))
    ) {
      decisions.set(at, 'forbidden');
      continue;
    }
    if (joined) {
      decisions.set(at, 'continues');
      continue;
    }
    // Glue is independent of language and kinsoku. Neither character wrapping
    // nor emergency chopping may separate a non-breaking character's neighbours. A group
    // that joined spaces hold together still needs its cuts when it is wider than its line.
    if (NO_BREAK_CHARACTER.test(left.text + right.text)) {
      decisions.set(at, joins?.inGroup(seamPiece, seamOffset) ? 'continues' : 'forbidden');
      continue;
    }
    let forbidden = false;
    if (policy.kinsoku) {
      const language =
        languages[pieceIndex] ??
        (policy.settings &&
        (isCjk(after) || (eastAsianContext[index - 1] && /^[\p{P}\p{S}]+$/u.test(right.text)))
          ? detectedLanguage
          : undefined);
      const previousLanguage =
        languages[leftPieceIndex] ??
        (policy.settings &&
        (isCjk(beforeBase) || (isCjk(after) && /^[\p{P}\p{S}]+$/u.test(left.text)))
          ? detectedLanguage
          : undefined);
      if (language || previousLanguage) {
        // Korean overflow punctuation wraps by itself. At the paragraph end only 。 and 、
        // do; any other final mark stays with its character and hangs.
        const koreanOverflowMark =
          language !== undefined &&
          /^ko(?:-|$)/.test(language) &&
          (policy.hangingPunctuation ?? policy.overflowPunctuation) &&
          /^[\p{Pe}\p{Pf}\p{Po}]$/u.test(right.text) &&
          (index < lastVisible ||
            '。、'.includes(right.text) ||
            !koreanFinalMarkHangs(policy.settings));
        forbidden =
          (!koreanOverflowMark &&
            (language
              ? tableFor(language).before.includes(String.fromCodePoint(after))
              : CJK_NO_BREAK_BEFORE.has(after))) ||
          (previousLanguage
            ? tableFor(previousLanguage).after.includes(String.fromCodePoint(before))
            : CJK_NO_BREAK_AFTER.has(before) ||
              // Latin punctuation after East Asian text, in a run with no declared language,
              // also takes the no-line-end set (`w:kinsoku`, ECMA-376 Part 1, 17.3.1.16) of
              // the next run's language: the `[` run of `不平等` `[` `3]` stays with `3]`.
              (eastAsianContext[index - 1]! &&
                !isCjk(before) &&
                language !== undefined &&
                tableFor(language).after.includes(String.fromCodePoint(before))));
      } else {
        forbidden = CJK_NO_BREAK_BEFORE.has(after) || CJK_NO_BREAK_AFTER.has(before);
        // ASCII/scientific punctuation participates only beside East Asian text.
        // A Latin paragraph containing ℃ retains its ordinary word boundaries.
        if (eastAsianContext[index - 1] || isCjk(after)) {
          const inferred = isHangul(before) || isHangul(after) ? 'ko-kr' : 'ja-jp';
          const table = tableFor(inferred);
          // East Asian text on either side applies the no-line-end set (`w:kinsoku`,
          // ECMA-376 Part 1, 17.3.1.16), as a declared East Asian language does: the `[` of
          // `不平等[3]` stays with `3]`.
          forbidden ||=
            (eastAsianContext[index - 1]! && table.before.includes(String.fromCodePoint(after))) ||
            table.after.includes(String.fromCodePoint(before));
        }
      }
    }
    if (forbidden) {
      decisions.set(at, 'kinsoku');
      continue;
    }
    if (
      glueHyphens &&
      left.text === '-' &&
      !/^\s/u.test(right.text) &&
      !isCjk(after) &&
      !(eastAsianText && eastAsiaIsKorean(pieces[leftPieceIndex]!.props))
    ) {
      decisions.set(at, 'continues');
      continue;
    }
    // Figure/letter groups move as words. Like an oversized Latin word, an
    // extremely long group can still use emergency chopping at safe boundaries.
    if (numeric.has(at)) {
      decisions.set(at, 'continues');
      continue;
    }
    const eastAsian =
      (opensEastAsian(beforeBase) && !isFullwidthAlphanumeric(beforeBase)) ||
      (opensEastAsian(after) && !isFullwidthAlphanumeric(after)) ||
      (breakContext[index - 1]! && /^[\p{P}\p{S}]+$/u.test(left.text));
    // Character wrapping opens every boundary, inside Latin words too, except in Korean text:
    // there, with a Korean paragraph mark and Korean runs on both sides, only Hangul
    // syllables wrap one by one and other words stay whole.
    // The left side is the run holding the boundary's previous code unit: a combining mark in
    // its own run belongs to the left cluster but sets the left run.
    while (lastPieceIndex + 1 < pieces.length && starts.get(pieces[lastPieceIndex + 1]!)! <= at - 1)
      lastPieceIndex++;
    const hangulPair = isHangul(beforeBase) && isHangul(after);
    const wrapCharacters =
      policy.characterWrap &&
      (hangulPair || !(koreanRuns?.[lastPieceIndex] && koreanRuns[pieceIndex]));
    const opens =
      latinCuts.has(at) ||
      /\s$/u.test(left.text) ||
      /^\s/u.test(right.text) ||
      eastAsian ||
      wrapCharacters;
    decisions.set(at, opens ? 'opens' : 'continues');
  }
  // Where Latin marks hang at every alignment, the mark stays in its word's candidate.
  const heldMarks = holdSpacesBeforeKinsokuMarks(
    clusters,
    decisions,
    policy.settings?.legacyLineEndPunctuation !== true
  );
  const boundaries = new Map<FieldAwarePiece, readonly number[]>();
  for (const piece of pieces) {
    const start = starts.get(piece)!;
    if (!isText(piece)) {
      boundaries.set(piece, wordBoundaries(piece.text, false));
      continue;
    }
    const cuts: number[] = [];
    // Walk each piece once; decisions are O(1), including cluster-interior vetoes.
    for (let offset = 1; offset < piece.text.length; offset++) {
      const decision = decisions.get(start + offset);
      // A joined space still ends its candidate, so a justified line stretches it.
      const kept =
        numeric.has(start + offset) ||
        heldMarks.has(start + offset) ||
        (joins?.at(piece, offset) && latinCuts.has(start + offset));
      if (decision === 'opens' || (kept && decision === 'continues')) cuts.push(offset);
    }
    cuts.push(piece.text.length);
    boundaries.set(piece, cuts);
  }
  return {
    boundaries: (piece) => boundaries.get(piece)!,
    decision: (piece, offset) =>
      isText(piece)
        ? (decisions.get(starts.get(piece)! + offset) ?? 'forbidden')
        : joins?.at(piece, offset)
          ? 'continues'
          : 'opens',
    // The chop asks only about a group wider than its whole line, which kinsoku cannot hold.
    cutAllowed: (piece, candidateStart, index) =>
      decisions.get(starts.get(piece)! + candidateStart + index) !== 'forbidden' &&
      decisions.has(starts.get(piece)! + candidateStart + index),
    joinedAt: (piece, offset) => joins?.at(piece, offset) === true,
  };
}

/**
 * A space before a mark that may not open a line (`w:kinsoku`, ECMA-376 Part 1, 17.3.1.16) is
 * no line-break opportunity either: the word, the space, and the mark move together, as
 * `mot :` does in a run with an East Asian language. A tab still breaks. As in Latin text, the
 * mark starts a candidate that continues the word (`lineOpenDecisionAt`), so a justified line
 * can shrink its spaces to hold the group, unless `markOpensCandidate` is false. Returns those
 * seams.
 */
function holdSpacesBeforeKinsokuMarks(
  clusters: readonly { readonly text: string; readonly utf16From: number }[],
  decisions: Map<number, LineOpenDecision>,
  markOpensCandidate: boolean
): ReadonlySet<number> {
  const held = new Set<number>();
  let mark: number | undefined;
  for (let index = clusters.length - 1; index > 0; index--) {
    const { text, utf16From } = clusters[index]!;
    if (!/^[^\S\t\n\f]+$/u.test(text)) {
      const space = /^[^\S\t\n\f]+$/u.test(clusters[index - 1]!.text);
      mark = space && decisions.get(utf16From) === 'kinsoku' ? utf16From : undefined;
      if (mark !== undefined && markOpensCandidate) {
        held.add(mark);
        decisions.set(mark, 'continues');
      }
    } else if (mark !== undefined && decisions.get(utf16From) === 'opens')
      decisions.set(utf16From, 'continues');
  }
  return held;
}
