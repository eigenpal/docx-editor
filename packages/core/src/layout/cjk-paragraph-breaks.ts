// Paragraph-wide boundary analysis. A formatting, revision, or font-slot seam is
// not a Unicode boundary: segment the visible text once, then map cuts to pieces.
import type { FieldAwarePiece } from './field-projection.ts';
import {
  honorsEastAsiaHint,
  labelMarkMeetsLabel,
  labelMarkParts,
} from './east-asia-symbol-hint.ts';
import { markOpensAfterSpace } from './closing-mark-language.ts';
import { segmentGraphemes } from './grapheme.ts';
import { isParagraphText, paragraphBreakText, paragraphWordCuts } from './paragraph-word-cuts.ts';
import { looseMarkWordCuts, paragraphWordBreaks } from './paragraph-word-breaks.ts';
import { pieceJoins } from './no-break-space-joins.ts';
import { spacesBeforeClosingMarks, type SpacesBeforeMark } from './spaces-before-closing-mark.ts';
import {
  CJK_NO_BREAK_AFTER,
  CJK_NO_BREAK_BEFORE,
  isIdeographicForLineBreak,
  lastCodePointOf,
  marksContinue,
  stacksNext,
  wordBoundaries,
  ZERO_WIDTH_SPACE,
  type LineOpenDecision,
} from './cjk-line-break.ts';
import {
  eastAsianLanguage,
  eastAsiaIsKorean,
  isKorean,
  kinsokuCharacters,
  koreanFinalMarkHangs,
  type CjkParagraphTypography,
} from './cjk-typography.ts';
import {
  BARRIER,
  COMBINING,
  EAST_ASIAN,
  GLUE,
  HANGUL,
  INLINE_SPACE,
  isHangul,
  lineBreakClass,
  MARKED_PUNCTUATION,
  PUNCTUATION,
  SPACE_END,
  SPACE_START,
} from './line-break-class.ts';

export { isHangul };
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
const FULLWIDTH_ALPHANUMERIC = /[０-９Ａ-Ｚａ-ｚ]/u;
const isText = isParagraphText;
/** Decisions by UTF-16 offset in the paragraph text. */
type SeamDecisions = (LineOpenDecision | undefined)[];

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
  /**
   * Whether `offset` follows a space, after East Asian text, that leads to a full-width closing
   * mark (`spaces-before-closing-mark.ts`). `held` spaces keep their advance in the mark's group.
   */
  spacesBeforeMark(piece: FieldAwarePiece, offset: number): SpacesBeforeMark | undefined;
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
    // Use paragraph text only when a break depends on a neighboring run or space.
    const holdsMarks = policy.settings?.spaceBreaksBeforeClosingMark !== true;
    const cuts =
      paragraphWordCuts(pieces, undefined, policy.settings) ??
      (holdsMarks && policy.kinsoku ? null : looseMarkWordCuts());
    return cuts ? paragraphWordBreaks(cuts, holdsMarks, policy.kinsoku) : null;
  }
  // Layout-owned atoms form barriers. Their display characters have no one-to-one
  // model mapping and must not become inter-character placement candidates.
  const { text, starts } = paragraphBreakText(pieces);
  const clusters = segmentGraphemes(text);
  const classes = clusters.map((cluster) => lineBreakClass(cluster.text));
  // The decision at each UTF-16 offset. An offset inside a cluster has none.
  const decisions: SeamDecisions = new Array(text.length + 1);
  decisions[0] = decisions[text.length] = 'opens';
  const latinCuts = new Set(wordBoundaries(text, false, policy.settings?.breakAfterInitialHyphen));
  // A space beside a no-break space is no opportunity (`no-break-space-joins.ts`).
  const joins = joinsNoBreakSpaces ? pieceJoins(pieces) : null;
  // Numeric expressions and full-width alphabetic words are units, even when
  // runs split a decimal separator or currency sign from its digits.
  const numeric = new Set<number>();
  const figures =
    /[＄￥￡￦＋－$£¥+\-]?[0-9０-９]+(?:[．，：／.,:/][0-9０-９]+)*(?:[％%‰])?|[Ａ-Ｚａ-ｚ]+/gu;
  if (FULLWIDTH_ALPHANUMERIC.test(text))
    for (const match of text.matchAll(figures)) {
      if (!FULLWIDTH_ALPHANUMERIC.test(match[0])) continue;
      for (let index = match.index + 1; index < match.index + match[0].length; index++)
        numeric.add(index);
    }
  // Infinity ends the walk over the piece starts at the last piece.
  const pieceStarts = pieces.map((piece) => starts.get(piece)!);
  pieceStarts.push(Infinity);
  let pieceIndex = 0;
  let leftPieceIndex = 0;
  // Every flag that some cluster of the paragraph has.
  let present = 0;
  for (const flags of classes) present |= flags;
  // Hyphen glue (`gluesLegacyHyphen`) skips a Korean run (`w:lang` `w:eastAsia` Korean) in a
  // paragraph with East Asian text: such runs wrap Latin words by character in these modes,
  // which this analysis does not model, so their ordinary hyphen breaks stay closer to that
  // layout.
  const glueHyphens = gluesLegacyHyphen(policy);
  const eastAsianText = (present & EAST_ASIAN) !== 0;
  const detectedLanguage =
    (present & HANGUL) !== 0
      ? 'ko-kr'
      : /[\u3040-\u30ff\uff66-\uff9f]/u.test(text)
        ? 'ja-jp'
        : 'zh-cn';
  // Under word wrapping (`w:wordWrap`, ECMA-376 §17.3.1.45), Hangul breaks like a Latin letter,
  // so a Korean word keeps its punctuation, digits, and Latin letters. Ideographs and full-width forms still open East Asian boundaries.
  const opensEastAsian = (flags: number) =>
    (flags & EAST_ASIAN) !== 0 && (policy.characterWrap || (flags & HANGUL) === 0);
  // Carry script context through punctuation, but never across a Latin word or space. Kinsoku
  // reads the script (`eastAsianContext`); a break after the punctuation reads `breakContext`.
  // Both describe the cluster before the seam.
  let context = false;
  let breaking = false;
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
  // Neighboring clusters share a language, so the last table answers most seams
  // (`w:lang`, CT_Language, ECMA-376 Part 1, 17.3.2.20).
  let lastLanguage: string | undefined;
  let lastTable = { before: '', after: '' };
  const tableFor = (language: string) => {
    if (language === lastLanguage) return lastTable;
    lastLanguage = language;
    lastTable = tables.get(language) ?? kinsokuCharacters(language, policy.settings);
    tables.set(language, lastTable);
    return lastTable;
  };
  for (let index = 1; index < clusters.length; index++) {
    const left = clusters[index - 1]!;
    const right = clusters[index]!;
    const leftClass = classes[index - 1]!;
    const rightClass = classes[index]!;
    const at = right.utf16From;
    if ((leftClass & MARKED_PUNCTUATION) === 0) {
      context = (leftClass & EAST_ASIAN) !== 0;
      breaking = opensEastAsian(leftClass);
    }
    const eastAsianContext = context || (leftClass & EAST_ASIAN) !== 0;
    const breakContext = breaking || opensEastAsian(leftClass);
    while (pieceStarts[pieceIndex + 1]! <= at) pieceIndex++;
    while (pieceStarts[leftPieceIndex + 1]! <= left.utf16From) leftPieceIndex++;
    const before = lastCodePointOf(left.text)!;
    const beforeBase = left.text.codePointAt(0)!;
    const after = right.text.codePointAt(0)!;
    // A space that joins a no-break space is inside a word, as a letter is: no line opens
    // beside it, across the edge of a field result too, and a group wider than its line may
    // still be cut there and beside its no-break spaces.
    const joined = joins?.at(pieces[pieceIndex]!, at - pieceStarts[pieceIndex]!) === true;
    if (((leftClass | rightClass) & BARRIER) !== 0 && !joined) {
      decisions[at] = 'opens';
      continue;
    }
    // UAX #14 LB7: no break before a zero-width space; the break comes after it. Nor after
    // a Khmer coeng or Myanmar virama before a letter, which it stacks under its base, nor
    // before a combining mark such as a Myanmar spacing vowel.
    if (
      right.text === ZERO_WIDTH_SPACE ||
      stacksNext(before, after) ||
      ((rightClass & COMBINING) !== 0 && marksContinue(before))
    ) {
      decisions[at] = 'forbidden';
      continue;
    }
    if (joined) {
      decisions[at] = 'continues';
      continue;
    }
    // Glue is independent of language and kinsoku. Neither character wrapping
    // nor emergency chopping may separate a non-breaking character's neighbours. A group
    // that joined spaces hold together still needs its cuts when it is wider than its line.
    if (((leftClass | rightClass) & GLUE) !== 0) {
      decisions[at] = joins?.inGroup(pieces[pieceIndex]!, at - pieceStarts[pieceIndex]!)
        ? 'continues'
        : 'forbidden';
      continue;
    }
    let forbidden = false;
    if (policy.kinsoku) {
      const language =
        languages[pieceIndex] ??
        (policy.settings && (isCjk(after) || (eastAsianContext && (rightClass & PUNCTUATION) !== 0))
          ? detectedLanguage
          : undefined);
      const previousLanguage =
        languages[leftPieceIndex] ??
        (policy.settings && (isCjk(beforeBase) || (isCjk(after) && (leftClass & PUNCTUATION) !== 0))
          ? detectedLanguage
          : undefined);
      if (language || previousLanguage) {
        // Korean overflow punctuation wraps by itself. At the paragraph end only 。 and 、
        // do; any other final mark stays with its character and hangs.
        forbidden =
          ((language
            ? tableFor(language).before.includes(String.fromCodePoint(after))
            : CJK_NO_BREAK_BEFORE.has(after)) &&
            !(
              isKorean(language) &&
              (policy.hangingPunctuation ?? policy.overflowPunctuation) &&
              /^[\p{Pe}\p{Pf}\p{Po}]$/u.test(right.text) &&
              (index < lastVisible ||
                '。、'.includes(right.text) ||
                !koreanFinalMarkHangs(policy.settings))
            )) ||
          (previousLanguage
            ? tableFor(previousLanguage).after.includes(String.fromCodePoint(before))
            : CJK_NO_BREAK_AFTER.has(before) ||
              // Latin punctuation after East Asian text, in a run with no declared language,
              // also takes the no-line-end set (`w:kinsoku`, ECMA-376 Part 1, 17.3.1.16) of
              // the next run's language: the `[` run of `不平等` `[` `3]` stays with `3]`.
              (eastAsianContext &&
                !isCjk(before) &&
                language !== undefined &&
                tableFor(language).after.includes(String.fromCodePoint(before))));
      } else {
        forbidden = CJK_NO_BREAK_BEFORE.has(after) || CJK_NO_BREAK_AFTER.has(before);
        // ASCII/scientific punctuation participates only beside East Asian text.
        // A Latin paragraph containing ℃ retains its ordinary word boundaries.
        if (eastAsianContext || isCjk(after)) {
          const inferred = isHangul(before) || isHangul(after) ? 'ko-kr' : 'ja-jp';
          const table = tableFor(inferred);
          // East Asian text on either side applies the no-line-end set (`w:kinsoku`,
          // ECMA-376 Part 1, 17.3.1.16), as a declared East Asian language does: the `[` of
          // `不平等[3]` stays with `3]`.
          forbidden ||=
            (eastAsianContext && table.before.includes(String.fromCodePoint(after))) ||
            table.after.includes(String.fromCodePoint(before));
        }
      }
    }
    // A `w:lang/@w:val` in an East Asian language holds no mark against the run's `w:eastAsia`.
    if (
      forbidden &&
      !markOpensAfterSpace(pieces[pieceIndex]!, at - pieceStarts[pieceIndex]!, true)
    ) {
      decisions[at] = 'kinsoku';
      continue;
    }
    if (
      glueHyphens &&
      left.text === '-' &&
      (rightClass & SPACE_START) === 0 &&
      !isCjk(after) &&
      !(eastAsianText && eastAsiaIsKorean(pieces[leftPieceIndex]!.props))
    ) {
      decisions[at] = 'continues';
      continue;
    }
    // Figure/letter groups move as words. Like an oversized Latin word, an
    // extremely long group can still use emergency chopping at safe boundaries.
    if (numeric.has(at)) {
      decisions[at] = 'continues';
      continue;
    }
    const eastAsian =
      (opensEastAsian(leftClass) && !isFullwidthAlphanumeric(beforeBase)) ||
      (opensEastAsian(rightClass) && !isFullwidthAlphanumeric(after)) ||
      (breakContext && (leftClass & PUNCTUATION) !== 0);
    // Character wrapping opens every boundary, inside Latin words too, except in Korean text:
    // there, with a Korean paragraph mark and Korean runs on both sides, only Hangul
    // syllables wrap one by one and other words stay whole.
    // The left side is the run holding the boundary's previous code unit: a combining mark in
    // its own run belongs to the left cluster but sets the left run.
    while (pieceStarts[lastPieceIndex + 1]! <= at - 1) lastPieceIndex++;
    const hangulPair = (leftClass & rightClass & HANGUL) !== 0;
    const wrapCharacters =
      policy.characterWrap &&
      (hangulPair || !(koreanRuns?.[lastPieceIndex] && koreanRuns[pieceIndex]));
    const opens =
      latinCuts.has(at) ||
      (leftClass & SPACE_END) !== 0 ||
      (rightClass & SPACE_START) !== 0 ||
      eastAsian ||
      wrapCharacters ||
      // A hinted symbol before its label or between two labels (`east-asia-symbol-hint.ts`).
      (!policy.characterWrap &&
        ((labelMarkMeetsLabel(text, at) && honorsEastAsiaHint(pieces[leftPieceIndex]!)) ||
          (labelMarkParts(text, at) && honorsEastAsiaHint(pieces[pieceIndex]!))));
    decisions[at] = opens ? 'opens' : 'continues';
  }
  // Where Latin marks hang at every alignment, the mark stays in its word's candidate.
  const heldMarks = holdSpacesBeforeKinsokuMarks(
    clusters,
    classes,
    decisions,
    policy.settings?.legacyLineEndPunctuation !== true
  );
  let markPieceIndex = 0;
  const markSpaces =
    eastAsianText && text.includes(' ')
      ? spacesBeforeClosingMarks(
          clusters,
          classes,
          (offset) => decisions[offset] === 'opens',
          (offset) => {
            // Marks come in text order, so one walk over the pieces finds each language.
            while (pieceStarts[markPieceIndex + 1]! <= offset) markPieceIndex++;
            const language = languages[markPieceIndex];
            return language ? isKorean(language) : (present & HANGUL) !== 0;
          }
        )
      : undefined;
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
      const decision = decisions[start + offset];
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
        ? (decisions[starts.get(piece)! + offset] ?? 'forbidden')
        : joins?.at(piece, offset)
          ? 'continues'
          : 'opens',
    // The chop asks only about a group wider than its whole line, which kinsoku cannot hold.
    cutAllowed: (piece, candidateStart, index) => {
      const decision = decisions[starts.get(piece)! + candidateStart + index];
      return decision !== undefined && decision !== 'forbidden';
    },
    joinedAt: (piece, offset) => joins?.at(piece, offset) === true,
    spacesBeforeMark: (piece, offset) =>
      markSpaces && isText(piece) ? markSpaces.get(starts.get(piece)! + offset) : undefined,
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
  clusters: readonly { readonly utf16From: number }[],
  classes: readonly number[],
  decisions: SeamDecisions,
  markOpensCandidate: boolean
): ReadonlySet<number> {
  const held = new Set<number>();
  let mark: number | undefined;
  for (let index = clusters.length - 1; index > 0; index--) {
    const { utf16From } = clusters[index]!;
    if ((classes[index]! & INLINE_SPACE) === 0) {
      const space = (classes[index - 1]! & INLINE_SPACE) !== 0;
      mark = space && decisions[utf16From] === 'kinsoku' ? utf16From : undefined;
      if (mark !== undefined && markOpensCandidate) {
        held.add(mark);
        decisions[mark] = 'continues';
      }
    } else if (mark !== undefined && decisions[utf16From] === 'opens')
      decisions[utf16From] = 'continues';
  }
  return held;
}
