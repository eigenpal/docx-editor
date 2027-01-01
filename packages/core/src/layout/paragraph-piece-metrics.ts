// A w:tab (CT_Empty, ECMA-376 Part 1 §17.3.3.32) advances the line according
// to its tab stop. Stop the forward scan when the following content settles the answer.
// The measured piece a broken line is assembled from, and the three pure readings taken over
// a piece run: where content still follows a tab, how wide the segment after one is, and
// where a `w:ptab` lands. Extracted from paragraph-flow so that module stays inside its line
// budget; it is the only consumer.

import { RIGHT_TO_LEFT_LETTER } from './rtl-letter.ts';
import { STARTS_WITH_BREAKING_SPACE, ZERO_WIDTH_SPACE } from './cjk-line-break.ts';
import { PAGE_BREAK_CHAR, type OoxmlProperty } from '@docx-editor.dev/core/store';
import type { FieldAwarePiece, PositionalTab } from './field-projection.ts';
import type { TabLeader } from './paragraph-tabs.ts';
import { measureInlineDrawing } from './drawing-layout.ts';
import { honorsEastAsiaHint, labelMarkMeetsLabel } from './east-asia-symbol-hint.ts';
import { layoutRuby } from './ruby-layout.ts';
import type { EquationSpanRecord } from './equation-layout.ts';
import { canChopPiece } from './layout-owned-piece.ts';
import { displayText, runStylesEqual, type ResolvedRunStyle } from './run-style.ts';
import { styleForFontSlot } from './script-itemization.ts';
import { isFormFieldPlaceholder, placeholderMeasureText } from './fixed-width-spaces.ts';
import * as lineEndSpaces from './line-end-whitespace.ts';
import { withoutLineEndWhitespace } from './trailing-spaces.ts';
import type { TextMeasurer } from './semantic-records.ts';
import type { ScanlineInterval } from './drawing-wrap.ts';
import { legacyCheckboxAdvancePt } from './field-pieces.ts';

/** One measurable piece of a paragraph: text carrying one property set. */
export interface Piece {
  readonly text: string;
  readonly props: readonly OoxmlProperty[];
  /** Resolved once here, so nothing downstream re-derives it. */
  readonly style: ResolvedRunStyle;
  readonly start: number;
  readonly end: number;
  /** Live PAGE/NUMPAGES projection — model range covers suppressed cached result (or zero-width if empty). */
  readonly projected?: boolean;
  /** When set, measure this instead of `text` (note-mark width reservation). */
  readonly measureText?: string;
  /** Width of an automatic note number after choosing a font. */
  readonly noteAdvancePt?: number;
  /** Note citation / mark navigation for paint. */
  readonly noteNav?: {
    readonly scopeId: string;
    readonly direction: 'to-note' | 'to-body';
  };
  /** Zero-width `w:ptab` destination metadata. */
  readonly positionalTab?: PositionalTab;
  readonly breakKind?: FieldAwarePiece['breakKind'];
  /** Sanitized hyperlink this piece belongs to. */
  readonly link?: import('./semantic-records.ts').SpanLinkRecord;
  /** Typed inline drawing occupying one UTF-16 model unit. */
  readonly inlineDrawing?: import('./drawing-layout.ts').InlineDrawingLayoutInput;
  /** Bounded OMML equation occupying one UTF-16 model unit. */
  readonly equation?: FieldAwarePiece['equation'];
  readonly ruby?: FieldAwarePiece['ruby'];
  /** With {@link equation}: the layout inputs that do not live on the shared projection. */
  readonly equationLayout?: FieldAwarePiece['equationLayout'];
  readonly unsupported?: FieldAwarePiece['unsupported'];
  /** A field result that lays out as one atom, such as a legacy form control. */
  readonly fieldAtom?: FieldAwarePiece['fieldAtom'];
  /**
   * The `w:rFonts` slot this piece's text resolves its face through, from
   * `applyEastAsiaFontSlots`. `style` stays the run's real resolution; every measurement
   * below resolves the face with `styleForFontSlot`, and the slot is republished on the
   * span so paint and hit-testing resolve the same one.
   */
  readonly fontSlot?: FieldAwarePiece['fontSlot'];
}

/**
 * The placeholder of an anchored drawing (`wp:anchor`, CT_Anchor, ECMA-376 Part 1 §20.4.2.3),
 * or of a hidden or unprojected one. It takes no room on its line, so a tab before it that
 * reaches the text edge keeps its line, as a tab at the paragraph end does.
 */
export function isAnchorPlaceholder(
  piece: Pick<
    FieldAwarePiece,
    | 'projected'
    | 'text'
    | 'inlineDrawing'
    | 'equation'
    | 'ruby'
    | 'unsupported'
    | 'noteSeparator'
    | 'advance'
  >
): boolean {
  return (
    piece.projected === true &&
    piece.text === '\uFFFC' &&
    !piece.inlineDrawing &&
    !piece.equation &&
    !piece.ruby &&
    !piece.unsupported &&
    !piece.noteSeparator &&
    !piece.advance
  );
}

/**
 * Whether anything that occupies space still follows this tab on its own line.
 *
 * A TRAILING tab does not wrap — same rule as a trailing space. Header lines are
 * routinely authored as `LEFT<tab><tab><tab>RIGHT<tab><tab>`, and treating the last tabs
 * as wrappable opened a new line per tab: the header grew by several lines, and because a
 * header's flow height sets the body's effective top margin, the body was pushed down the
 * page. Stops at a hard break, which ends the line anyway, and skips further tabs and
 * spaces, which are themselves trimmed at the line end. When `pageBreaksIgnored` (a table
 * cell), a page break ends nothing and is skipped too.
 */
export function placeableContentSuffixes(
  pieces: readonly Piece[],
  pageBreaksIgnored = false
): (pieceIndex: number, boundary: number) => boolean {
  // w:tab (CT_Empty, ECMA-376 Part 1 §17.3.3.32) needs the following
  // content. Many paragraphs never ask, so build the suffix table on first use.
  //
  // Most questions are answered a few characters after the boundary: the space between two
  // words is followed by the next word. A bounded forward scan answers those without the
  // table, which holds one entry per character of the paragraph. A long run of spaces or tabs
  // exhausts the budget, and the table answers from then on, so no question costs more than
  // the budget plus one table lookup.
  let table: readonly Uint8Array[] | undefined;
  return (pieceIndex, boundary) => {
    if (table === undefined) {
      const scanned = scanForPlaceableContent(pieces, pieceIndex, boundary, pageBreaksIgnored);
      if (scanned !== undefined) return scanned;
      table = buildSuffixes(pieces, pageBreaksIgnored);
    }
    return table[pieceIndex]![boundary] === 1;
  };
}

/** Characters and pieces one forward scan may visit before the suffix table is built. */
const CONTENT_SCAN_BUDGET = 64;

/**
 * The answer {@link buildSuffixes} records at `boundary` of `pieces[pieceIndex]`, found by a
 * forward scan: the first character or piece that decides it, with the same rules. Undefined
 * when the budget runs out first.
 */
function scanForPlaceableContent(
  pieces: readonly Piece[],
  pieceIndex: number,
  boundary: number,
  pageBreaksIgnored: boolean
): boolean | undefined {
  // Match a lookup outside the suffix array even before the table exists.
  if (!Number.isInteger(boundary) || boundary < 0 || boundary > pieces[pieceIndex]!.text.length)
    return false;
  let budget = CONTENT_SCAN_BUDGET;
  let cursor = boundary;
  for (let index = pieceIndex; index < pieces.length; index += 1) {
    const piece = pieces[index]!;
    if (
      piece.inlineDrawing ||
      piece.equation ||
      piece.ruby ||
      piece.unsupported ||
      isFormFieldPlaceholder(piece)
    )
      return true;
    if (!isAnchorPlaceholder(piece)) {
      const text = piece.text;
      for (; cursor < text.length; cursor += 1) {
        if ((budget -= 1) < 0) return undefined;
        const ch = text[cursor]!;
        if (ch === PAGE_BREAK_CHAR && pageBreaksIgnored) continue;
        if (ch === '\n' || ch === PAGE_BREAK_CHAR) return false;
        if (ch !== '\t' && !lineEndSpaces.isCollapsibleLineEndWhitespace(ch)) return true;
      }
    }
    if ((budget -= 1) < 0) return undefined;
    cursor = 0;
  }
  return false;
}

function buildSuffixes(
  pieces: readonly Piece[],
  pageBreaksIgnored: boolean
): readonly Uint8Array[] {
  const suffixes = new Array<Uint8Array>(pieces.length);
  let follows = false;
  for (let pieceIndex = pieces.length - 1; pieceIndex >= 0; pieceIndex -= 1) {
    const piece = pieces[pieceIndex]!;
    const suffix = new Uint8Array(piece.text.length + 1);
    suffix[piece.text.length] = follows ? 1 : 0;
    // An inline picture, equation, unsupported atom, or empty text form field takes room.
    if (
      piece.inlineDrawing ||
      piece.equation ||
      piece.ruby ||
      piece.unsupported ||
      isFormFieldPlaceholder(piece)
    ) {
      suffix.fill(1);
    } else if (isAnchorPlaceholder(piece)) {
      suffix.fill(follows ? 1 : 0);
    } else {
      for (let cursor = piece.text.length - 1; cursor >= 0; cursor -= 1) {
        const ch = piece.text[cursor]!;
        if (ch === PAGE_BREAK_CHAR && pageBreaksIgnored) suffix[cursor] = suffix[cursor + 1]!;
        else if (ch === '\n' || ch === PAGE_BREAK_CHAR) suffix[cursor] = 0;
        else if (ch !== '\t' && !lineEndSpaces.isCollapsibleLineEndWhitespace(ch))
          suffix[cursor] = 1;
        else suffix[cursor] = suffix[cursor + 1]!;
      }
    }
    suffixes[pieceIndex] = suffix;
    follows = suffix[0] === 1;
  }
  return suffixes;
}

/**
 * Whether a piece is one optional hyphen (`w:softHyphen`): layout gives it the text U+00AD and no
 * advance. A literal U+00AD in `w:t` is a visible hyphen and no break, so it does not match.
 */
const isOptionalHyphenPiece = (piece: Piece): boolean =>
  piece.text === '\u00ad' && piece.measureText === '';

/** Where the line breaker may end a line inside or before a piece. */
export interface TabWordBreaks {
  /** Candidate break offsets inside the piece, as the line breaker lists them. */
  boundaries(piece: Piece): readonly number[];
  /** Whether a line may open at `offset` of the piece, after the text `before`. */
  opensAt(piece: Piece, offset: number, before: string): boolean;
  /**
   * Whether a no-break space closes the seam at `offset` (`no-break-space-joins.ts`): a
   * space before that seam is inside the word.
   */
  joinedAt(piece: Piece, offset: number): boolean;
}

// A w:tab (CT_Empty, ECMA-376 Part 1 §17.3.3.32) aligns a FORMTEXT
// result (§17.16.5.22) between w:fldChar delimiters (CT_FldChar, §17.16.18).
// Use the same placeholder advances as line layout. Measuring the literal
// en spaces can move the tab too far right and wrap the field by itself.
function tabMeasureText(piece: Piece, text: string, style: ResolvedRunStyle): string {
  return displayText(placeholderMeasureText(piece, text), style);
}

/** The word right after a tab: its width, and whether every piece of it may be chopped. */
export interface WordAfterTab {
  readonly width: number;
  readonly choppable: boolean;
  /** The visible text of the word, piece by piece. */
  readonly parts: readonly { readonly piece: Piece; readonly text: string }[];
}

/**
 * The word right after a tab: its text up to the first break opportunity. That is a breaking
 * space, a zero-width space, another tab, a line break, a break the line breaker takes (`breaks`:
 * after a dash, between ideographs, at a seam of pieces), or an optional hyphen (kept, with the
 * width of the hyphen that a break there shows). No-break spaces belong to the word, and so does
 * a space that joins one (`joinedAt`). A picture or
 * an equation ends it. `choppable` is false when a piece of the word cannot be chopped, for
 * example a page number.
 */
export function measureWordAfterTab(
  pieces: readonly Piece[],
  pieceIndex: number,
  offsetInPiece: number,
  measurer: TextMeasurer,
  breaks: TabWordBreaks,
  pageBreaksIgnored = false
): WordAfterTab {
  let width = 0;
  let word = '';
  let choppable = true;
  const parts: { piece: Piece; text: string }[] = [];
  const result = (): WordAfterTab => ({ width, choppable, parts });
  for (let index = pieceIndex; index < pieces.length; index += 1) {
    const piece = pieces[index]!;
    if (piece.unsupported || piece.inlineDrawing || piece.equation || piece.ruby) return result();
    if (isAnchorPlaceholder(piece)) continue;
    const style = styleForFontSlot(piece.style, piece.fontSlot);
    if (isOptionalHyphenPiece(piece)) {
      if (word) width += measurer.measure('-', style);
      return result();
    }
    const from = index === pieceIndex ? offsetInPiece : 0;
    if (index > pieceIndex && word && breaks.opensAt(piece, 0, word)) return result();
    const inner = breaks
      .boundaries(piece)
      .find(
        (at) =>
          at > from &&
          at < piece.text.length &&
          breaks.opensAt(piece, at, word + piece.text.slice(from, at))
      );
    let to = from;
    let ended = false;
    while (to < piece.text.length) {
      const ch = piece.text[to]!;
      if (
        to === inner ||
        ch === '\t' ||
        ch === '\n' ||
        ch === ZERO_WIDTH_SPACE ||
        (ch === PAGE_BREAK_CHAR && !pageBreaksIgnored) ||
        (STARTS_WITH_BREAKING_SPACE.test(ch) && !breaks.joinedAt(piece, to + 1))
      ) {
        ended = true;
        break;
      }
      to += 1;
    }
    const slice = piece.text.slice(from, to);
    const visible = pageBreaksIgnored ? slice.replaceAll(PAGE_BREAK_CHAR, '') : slice;
    if (visible) {
      width +=
        piece.noteAdvancePt ?? measurer.measure(tabMeasureText(piece, visible, style), style);
      if (!canChopPiece(piece)) choppable = false;
      parts.push({ piece, text: visible });
    }
    if (ended) return result();
    word += slice;
  }
  return result();
}

/** The part of the text after a tab that stays on the tab's line. */
export interface TabSegmentOnLine {
  /** The advance from the segment start to the end of the last visible character on the line. */
  readonly width: number;
  /** The advance from the segment start to the end of the line, with the spaces that hang there. */
  readonly advance: number;
  /** Whether the line ends inside the segment: a later word opens the next line. */
  readonly wraps: boolean;
}

/**
 * The part of the text after a tab that fits in `room`, as the line breaker fills a line: whole
 * words, at the breaks it takes (`breaks`), where the spaces that end a line hang and need no
 * room. The segment ends at the next tab or break.
 *
 * Returns null where this walk cannot tell what the line keeps: no visible text fits before the
 * word that wraps, or the segment holds a picture, an equation, or an optional hyphen.
 *
 * With `keepsLabels`, a symbol stays with its label where the segment has an earlier line end. See
 * {@link opensHintedLabel}.
 */
export function measureTabSegmentOnLine(
  pieces: readonly Piece[],
  pieceIndex: number,
  offsetInPiece: number,
  measurer: TextMeasurer,
  breaks: TabWordBreaks,
  room: number,
  pageBreaksIgnored = false,
  keepsLabels = false
): TabSegmentOnLine | null {
  let pen = 0;
  let ink = 0;
  // The ink and the advance before the open word: where the line ends when that word does not
  // fit. The advance keeps the spaces that hang at the end of the line.
  let inkBeforeWord: number | undefined;
  let penBeforeWord = 0;
  let last = '\t';
  let lastPiece: Piece | undefined;
  for (let index = pieceIndex; index < pieces.length; index += 1) {
    const piece = pieces[index]!;
    if (piece.unsupported || piece.inlineDrawing || piece.equation || piece.ruby) return null;
    if (isAnchorPlaceholder(piece)) continue;
    if (isOptionalHyphenPiece(piece)) return null;
    if (piece.text === PAGE_BREAK_CHAR && pageBreaksIgnored) continue;
    const style = styleForFontSlot(piece.style, piece.fontSlot);
    const measure = (text: string) => measurer.measure(tabMeasureText(piece, text, style), style);
    let consumed = index === pieceIndex ? offsetInPiece : 0;
    for (const boundary of breaks.boundaries(piece)) {
      if (boundary <= consumed) continue;
      const candidate = piece.text.slice(consumed, boundary);
      const first = candidate[0]!;
      if (first === '\t' || first === '\n' || first === PAGE_BREAK_CHAR)
        return { width: ink, advance: pen, wraps: false };
      if (
        last !== '\t' &&
        breaks.opensAt(piece, consumed, last) &&
        !(keepsLabels && inkBeforeWord && opensHintedLabel(lastPiece, last, candidate))
      ) {
        inkBeforeWord = ink;
        penBeforeWord = pen;
      }
      const visible = lineEndSpaces.wordInkWidth(candidate, measure);
      const width = piece.noteAdvancePt ?? measure(piece.measureText ?? candidate);
      const spaces = lineEndSpaces.isCollapsibleLineEndWhitespace(candidate);
      const inkWidth = spaces ? 0 : (visible ?? width);
      if (pen + inkWidth > room + 0.001)
        // No visible text stays before the wrap: the stop has nothing to align on this line.
        return inkBeforeWord !== undefined && inkBeforeWord > 0
          ? { width: inkBeforeWord, advance: penBeforeWord, wraps: true }
          : null;
      pen += width;
      if (!spaces) ink = pen - (width - inkWidth);
      last = candidate;
      lastPiece = piece;
      consumed = boundary;
    }
  }
  return { width: ink, advance: pen, wraps: false };
}

/** The passages beside the floating objects of a line, from the one that holds the pen at a tab. */
export interface PassagesAtTab {
  /** The end of the passage at the pen. */
  readonly end: number;
  /** The room from the pen to `end`. */
  readonly room: number;
  /**
   * The later passages of the line that hold text, up to `right`. None for a pen that is not in a
   * passage.
   */
  readonly later: (right: number) => readonly ScanlineInterval[];
}

/**
 * Where a right positional tab (`w:ptab`, `CT_PTab`, ECMA-376 Part 1 §17.3.3.23) with its stated
 * position at `positionPt` ends its text in a later passage beside a floating object
 * (`wp:wrapSquare`, `CT_WrapSquare`, §20.4.2.17). That is the end of the first later passage that
 * holds a word of it, or the stated position when it comes first. When that passage does not hold
 * the whole text, `prefixWidth` is the width of the words that fit there. They end at the stop, and
 * the other words go on in the next passage or on the next line.
 *
 * Undefined keeps the text in the passage at the pen: when a word of it fits there, when no
 * passage holds a word, and when a part of the text fits but `onLine` cannot measure that part. An
 * inline picture (`wp:inline`, `CT_Inline`, §20.4.2.8) that opens the text counts as its first
 * word, and so does other content that no line end divides (`leadingWidth`).
 *
 * Text that another tab ends (`endsAtTab`: `w:tab`, `CT_Empty`, §17.3.3.32, or `w:ptab`) ends at
 * the stated position, also when it fits at the pen. So does a tab with an ordinary `w:tab`
 * directly after it (`endsAtOrdinaryTab`), but not one with a `w:ptab` directly after it. The last
 * passage must reach that position and hold the whole text. If it does not, the rules above apply.
 * The standard states only the position of the tab, so these are layout rules.
 */
export function stopInLaterPassage(
  positionPt: number,
  passages: PassagesAtTab,
  text: {
    readonly segment: {
      readonly width: number;
      readonly inkWidth: number;
      readonly leadingWidth?: number;
      readonly endsAtTab?: boolean;
      readonly endsAtOrdinaryTab?: boolean;
    };
    readonly onLine: (room: number) => TabSegmentOnLine | null;
    readonly wordAfter: () => WordAfterTab;
  }
): { readonly positionPt: number; readonly prefixWidth?: number } | undefined {
  if (positionPt <= passages.end + 0.001) return undefined;
  const { width, inkWidth, leadingWidth = 0, endsAtTab, endsAtOrdinaryTab } = text.segment;
  let read: readonly ScanlineInterval[] | undefined;
  const later = () => (read ??= passages.later(positionPt));
  if (inkWidth > 0 ? endsAtTab : width === 0 && endsAtOrdinaryTab) {
    const last = later().at(-1);
    if (last && last.end >= positionPt - 0.001 && width <= last.end - last.start + 0.001)
      return { positionPt };
  }
  if (inkWidth <= passages.room + 0.001) return undefined;
  // `onLine` is also null for text that it cannot measure, such as a picture. There, only a first
  // word or a leading picture wider than the room shows that nothing fits.
  const holdsNoWord = (room: number) =>
    leadingWidth > room + 0.001 ||
    (text.onLine(room) === null &&
      (text.wordAfter().width > room + 0.001 || text.onLine(Number.POSITIVE_INFINITY) !== null));
  if (!holdsNoWord(passages.room)) return undefined;
  for (const { start, end } of later()) {
    const room = end - start;
    if (width <= room + 0.001) return { positionPt: end };
    if (holdsNoWord(room)) continue;
    const kept = text.onLine(room);
    return kept === null ? undefined : { positionPt: end, prefixWidth: kept.width };
  }
  return undefined;
}

/**
 * Whether one manual line break directly precedes the piece: `w:br` (`CT_Br`, ECMA-376 Part 1
 * §17.3.3.1) or `w:cr` (`CT_Empty`, §17.3.3.4). Such a break ends one passage, so a right
 * positional tab after it does not end its text in the first of several passages. A second
 * break ends the later passage too, and a break that clears the object (`ST_BrClear`, §17.18.3)
 * ends the whole line. The tab then starts in the first passage of its line. The placeholder of
 * a floating object (`wp:anchor`, `CT_Anchor`, §20.4.2.3) takes no room, so it does not count.
 */
export function followsSingleLineBreak(
  pieces: readonly (Piece & Pick<FieldAwarePiece, 'breakClear'>)[],
  pieceIndex: number
): boolean {
  const indexBefore = (index: number): number => {
    let before = index - 1;
    while (before >= 0 && isAnchorPlaceholder(pieces[before]!)) before -= 1;
    return before;
  };
  const breakIndex = indexBefore(pieceIndex);
  const previous = pieces[breakIndex];
  if (previous?.breakKind !== 'line') return false;
  if (pieces[indexBefore(breakIndex)]?.breakKind === 'line') return false;
  return previous.breakClear !== 'all' && previous.breakClear !== 'right';
}

/**
 * Whether `candidate` is the label of a symbol that ends `before`, in a run `marked` with
 * `w:rFonts` `w:hint="eastAsia"` (CT_Fonts, ECMA-376 Part 1 §17.3.2.26; ST_Hint, §17.18.41). A
 * line can end between the two, but a tab does not align the symbol without its label.
 */
function opensHintedLabel(marked: Piece | undefined, before: string, candidate: string): boolean {
  return (
    marked !== undefined &&
    labelMarkMeetsLabel(before + candidate, before.length) &&
    honorsEastAsiaHint(marked)
  );
}

/**
 * The text after a tab, up to the next tab or break: its width, and where a decimal stop
 * aligns it. An ignored page break adds no width and does not end the segment.
 *
 * `inkWidth` is the width without the spaces that end the segment. A center or right stop
 * aligns that part: the spaces follow the aligned text and take no part in its position.
 *
 * `endsAtTab` tells whether another tab ends the segment, not a break or the paragraph end.
 * `endsAtOrdinaryTab` is true when that tab is a `w:tab` (`CT_Empty`, §17.3.3.32), not a `w:ptab`
 * (`CT_PTab`, §17.3.3.23), and absent otherwise.
 *
 * `decimalOffset` is where a decimal stop aligns the text: the advance before the first decimal
 * character (`.`), as `ST_TabJc` (17.18.84) states. The standard does not say where a number
 * without one aligns. The layout rule: the stop aligns the first `.` or the end of the first
 * number, whichever comes first. A number is a run of the digits 0 to 9 and the commas between
 * and after them, so `12a.5` aligns after `12` and `1,234.5` at its `.`. Text with neither
 * aligns its whole width.
 *
 * `rtlDecimalOffset` reads only the first `.`, measured from the segment's LEADING (right) edge,
 * for a right-to-left paragraph, whose stops count from the right margin. Digits keep
 * left-to-right order there, so the point's left edge still sits on the stop and the text after
 * it lies on the leading side; a point after a right-to-left letter reads the other way.
 *
 * `leadingWidth` is the advance to the end of the first item, with the spaces before it, when
 * no line end divides that item: an inline picture (`wp:inline`, `CT_Inline`, §20.4.2.8), an
 * equation, inline unsupported content, a check box, or the placeholder of a form field. It is
 * absent when text opens the segment.
 */
export function measureFollowingTabSegment(
  pieces: readonly Piece[],
  pieceIndex: number,
  offsetInPiece: number,
  measurer: TextMeasurer,
  pageBreaksIgnored: boolean,
  /**
   * The paragraph's cached equation layouter, so an inline equation (`m:oMath`, ECMA-376 Part 1,
   * 22.1.2.77) measures the same width that it takes when it is placed on the line.
   */
  equationLayoutOf: (piece: Piece) => EquationSpanRecord | null
): {
  width: number;
  inkWidth: number;
  decimalOffset: number;
  rtlDecimalOffset: number;
  endsAtTab: boolean;
  endsAtOrdinaryTab?: boolean;
  leadingWidth?: number;
} {
  let width = 0;
  let inkWidth = 0;
  let leadingWidth: number | undefined;
  let decimalOffset = 0;
  let sawDecimal = false;
  // The first number before the first `.`: whether the walk is inside it, and the advance to its
  // end once a character that is not part of it follows.
  let inNumber = false;
  let numberEnd: number | undefined;
  let afterRightToLeftLetter = false;
  // The last visible character, while only ignored page breaks follow it; `broken` once one
  // has. Without a break between them, a piece boundary ends the lookback as before.
  let carried: { piece: Piece; char: string; end: number; broken: boolean } | undefined;
  let endsAtTab = false;
  let endsAtOrdinaryTab: boolean | undefined;
  const result = () => ({
    width,
    endsAtTab,
    endsAtOrdinaryTab,
    inkWidth,
    leadingWidth,
    decimalOffset: numberEnd ?? (sawDecimal ? decimalOffset : width),
    rtlDecimalOffset:
      !sawDecimal || afterRightToLeftLetter
        ? sawDecimal
          ? decimalOffset
          : width
        : width - decimalOffset,
  });
  for (let index = pieceIndex; index < pieces.length; index += 1) {
    const piece = pieces[index]!;
    // Both the whole segment and its fitting prefix align w:tab (CT_Empty,
    // ECMA-376 Part 1 §17.3.3.32) to its stop (CT_TabStop, §17.3.1.37).
    // wp:anchor (CT_Anchor, §20.4.2.3) contributes no inline advance.
    if (isAnchorPlaceholder(piece)) continue;
    const style = styleForFontSlot(piece.style, piece.fontSlot);
    // An inline picture, equation, or placeholder advances the segment by its own width. So
    // does a legacy check box (`FORMCHECKBOX`, §17.16.5.20): it takes the advance the line
    // gives it, not the width of its placeholder glyph.
    const atomWidth = piece.unsupported
      ? piece.unsupported.width
      : piece.inlineDrawing
        ? measureInlineDrawing(piece.inlineDrawing.projection).totalWidth
        : piece.equation
          ? equationLayoutOf(piece)!.geometry.box.width
          : piece.ruby
            ? layoutRuby(piece.ruby, measurer).geometry.box.width
            : piece.fieldAtom?.formControl?.kind === 'checkbox'
              ? legacyCheckboxAdvancePt(measurer, piece.style)
              : undefined;
    if (atomWidth !== undefined) {
      if (inNumber && numberEnd === undefined && !sawDecimal) numberEnd = width;
      width += atomWidth;
      // Block unsupported content takes a line of its own, so it is no item of this line.
      if (inkWidth === 0 && !leadingWidth && piece.unsupported?.display !== 'block')
        leadingWidth = width;
      inkWidth = width;
      if (!sawDecimal) decimalOffset = width;
      continue;
    }
    const from = index === pieceIndex ? offsetInPiece : 0;
    let to = from;
    while (to < piece.text.length) {
      const ch = piece.text[to]!;
      if (ch === '\t' || ch === '\n' || (ch === PAGE_BREAK_CHAR && !pageBreaksIgnored)) break;
      to += 1;
    }
    // Measure each piece's slice whole, so a joining script (Arabic) measures as shaped
    // and not as a sum of isolated letters.
    const visibleSlice = (end: number) => {
      const slice = piece.text.slice(from, end);
      return pageBreaksIgnored ? slice.replaceAll(PAGE_BREAK_CHAR, '') : slice;
    };
    const measure = (end: number) =>
      end > from ? measurer.measure(tabMeasureText(piece, visibleSlice(end), style), style) : 0;
    const segmentWidth = piece.noteAdvancePt ?? measure(to);
    if (!sawDecimal) {
      const dot = piece.text.indexOf('.', from);
      if (numberEnd === undefined) {
        const end = firstNumberEnd(piece.text, from, dot !== -1 && dot < to ? dot : to, inNumber);
        if (end === undefined) inNumber = true;
        else if (end !== null) numberEnd = width + measure(end);
      }
      if (dot !== -1 && dot < to) {
        sawDecimal = true;
        const preceding =
          visibleSlice(dot).at(-1) ??
          (carried?.broken && carried.end === piece.start && oneShapedItem(carried.piece, piece)
            ? carried.char
            : undefined);
        afterRightToLeftLetter = preceding !== undefined && RIGHT_TO_LEFT_LETTER.test(preceding);
        // Decimal point itself sits ON the stop — offset is the advance before it.
        decimalOffset += measure(dot);
      } else {
        decimalOffset += segmentWidth;
      }
    }
    if (inkWidth === 0 && !leadingWidth && isFormFieldPlaceholder(piece))
      leadingWidth = width + segmentWidth;
    const ink = withoutLineEndWhitespace(visibleSlice(to));
    if (ink.length > 0)
      inkWidth =
        width +
        (ink.length === to - from
          ? segmentWidth
          : measurer.measure(tabMeasureText(piece, ink, style), style));
    width += segmentWidth;
    if (to < piece.text.length) {
      endsAtTab = piece.text[to] === '\t';
      if (endsAtTab && !piece.positionalTab) endsAtOrdinaryTab = true;
      return result();
    }
    const tail = visibleSlice(to).at(-1);
    if (tail !== undefined) carried = { piece, char: tail, end: piece.end, broken: false };
    else if (carried?.end === piece.start && pageBreaksIgnored && piece.text === PAGE_BREAK_CHAR)
      carried = { ...carried, end: piece.end, broken: true };
    else carried = undefined;
  }
  return result();
}

/** A digit that starts or continues the number a decimal stop aligns: `0` to `9` only. */
const NUMBER_DIGIT = /[0-9]/;

/**
 * Where the first number in `text[from, to)` ends: the offset of the first character after it
 * that is not a digit or a comma. `undefined` when the number reaches `to` (it can go on in the
 * next piece), and null when the slice holds no number. `inNumber` continues a number from the
 * piece before. An ignored page break inside a number does not end it.
 */
function firstNumberEnd(
  text: string,
  from: number,
  to: number,
  inNumber: boolean
): number | null | undefined {
  let open = inNumber;
  for (let index = from; index < to; index += 1) {
    const ch = text[index]!;
    if (NUMBER_DIGIT.test(ch)) open = true;
    else if (open && ch !== ',' && ch !== PAGE_BREAK_CHAR) return index;
  }
  return open ? undefined : null;
}

/**
 * Whether two pieces are the halves of one shaped item that an ignored page break split.
 *
 * The decimal rule reads the character before the point within its item. Bidi resolution
 * itemizes a cell's text as though its page breaks were absent, then splits an item at each
 * break into halves with one style, apart from the joining context each half reads. Pieces
 * that differ in anything else (a formatting change, a bidi level) were separate items
 * without the break too.
 */
function oneShapedItem(before: Piece, after: Piece): boolean {
  const shaping = after.style.shaping;
  if (!shaping || !before.style.shaping) return false;
  const { context } = before.style.shaping;
  return runStylesEqual(before.style, { ...after.style, shaping: { ...shaping, context } });
}

/**
 * Where a `w:ptab` sends the caret, in the same shape `nextTabDestination` answers with.
 *
 * ECMA-376 Part 1 §17.3.3.23 `ptab` (`CT_PTab`): the position is stated by `w:alignment`
 * against the reference `w:relativeTo` names, rather than looked up in `w:tabs`.
 *
 * ONLY `w:alignment` is honoured here; the reference is always the paragraph's own text
 * column (`indentLeft`..`rightEdge`), which is what `w:relativeTo="margin"` — the value
 * every generated contents field carries — means. `indent` differs from it only for
 * an indented paragraph and `leftMargin` only for a ptab pointing backwards, both of which
 * the clamp in `tabAdvanceWidth` already resolves to no advance. `positionalTabOf` still
 * validates the attribute so a hostile value cannot reach geometry if that changes.
 */
export function positionalTabDestination(
  positional: PositionalTab,
  indentLeft: number,
  rightEdge: number,
  marginExtent: { readonly left: number; readonly right: number } | undefined
): { positionPt: number; alignment: 'left' | 'center' | 'right' | 'decimal'; leader?: TabLeader } {
  // `indent` measures against the paragraph's own column; `margin` and `leftMargin` against
  // the containing one. They differ exactly when the paragraph is indented — which is where
  // reading `w:relativeTo` and then ignoring it put the page number short of the margin by
  // the width of the indent.
  const column =
    positional.relativeTo === 'indent' || !marginExtent
      ? { left: indentLeft, right: rightEdge }
      : marginExtent;
  const positionPt =
    positional.alignment === 'right'
      ? column.right
      : positional.alignment === 'center'
        ? (column.left + column.right) / 2
        : column.left;
  return {
    positionPt,
    alignment: positional.alignment,
    ...(positional.leader ? { leader: positional.leader } : {}),
  };
}
