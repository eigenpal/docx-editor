// Spaces beside a no-break space, as paragraph-wide break analysis reads them.
//
// ECMA-376 Part 1 does not define line breaking for run text (§17.3.3.31 `t`, `CT_Text`;
// §17.3.2.25 `r`, `CT_R`). It names one no-break character, the non-breaking hyphen
// (§17.3.3.18 `noBreakHyphen`), and says only that it is not a line breaking position. The
// rule here is the compatibility rule `noBreakSpaceJoinsSpaces`: from compatibility mode 14
// (§17.15.3.4 `compatSetting`), a run of spaces (U+0020) that touches a no-break space
// (U+00A0) offers no line-break opportunity, on either side of the no-break space. The words
// around the group then wrap as one word:
//
//   "alpha beta ~gamma"   wraps as "alpha" | "beta ~gamma", never as "alpha beta" | "~gamma"
//   "alpha~  beta gamma"  wraps as "alpha~  beta" | "gamma"
//
// The spaces keep their advances, and a justified line still stretches them. A group wider
// than its line is cut by character, as any word wider than its line is; spaces at the cut
// hang at the line end. Formatting does not matter: the space and the no-break space may be
// in different runs. Only U+00A0 joins; the figure space (U+2007) and the narrow no-break
// space (U+202F) leave a space beside them breakable. A tab, a line break, an inline
// picture, and an equation keep their break opportunities. The text of a field result joins
// the text around it. Spaces after the no-break space that end the paragraph or stand
// before a line break hang, as after a word.

/** U+00A0 NO-BREAK SPACE. */
export const NO_BREAK_SPACE = '\u00a0';

/** A line break or a page break: the spaces before it end their line. */
const LINE_END = /[\n\f]/u;

/** Characters whose own break opportunity a joined space never takes away. */
const KEEPS_ITS_BREAK = /[\t\n\f\ufffc]/u;

/**
 * The cut positions in `text` that a no-break space closes, or null when there is none. A
 * position `p` is the seam between `text[p - 1]` and `text[p]`. For each run of spaces
 * that touches U+00A0, every position from the start of the run to its end is closed: the
 * seam before the first space, the seams between the spaces, and the seam after the last.
 * The text start and end stay open, and so does a seam beside a tab, a line break, or an
 * inline object (U+FFFC). Spaces after U+00A0 that end the text or stand before a line break
 * close nothing: they are line-end spaces and hang.
 *
 * One pass over the text. The result holds at most one entry per space.
 */
export function noBreakSpaceJoins(text: string): ReadonlySet<number> | null {
  if (!text.includes(NO_BREAK_SPACE)) return null;
  let joins: Set<number> | null = null;
  for (let index = 0; index < text.length; index++) {
    if (text[index] !== ' ') continue;
    const from = index;
    while (index < text.length && text[index] === ' ') index++;
    // `index` is now the first code unit after the run.
    if (text[from - 1] !== NO_BREAK_SPACE && text[index] !== NO_BREAK_SPACE) continue;
    // Spaces that end the text or a line are line-end spaces: they hang, as after a word.
    if (text[index] === undefined || LINE_END.test(text[index]!)) continue;
    for (let at = from; at <= index; at++) {
      if (at === 0 || at === text.length) continue;
      if (at === from && KEEPS_ITS_BREAK.test(text[at - 1]!)) continue;
      if (at === index && KEEPS_ITS_BREAK.test(text[at]!)) continue;
      (joins ??= new Set()).add(at);
    }
  }
  return joins;
}

/**
 * The seams inside each joined group. A group is the text between two break opportunities
 * that holds a joined space: it ends at a space no join closes, at a tab, a line break, or
 * an inline object, and at the text edges. One pass over the text and one over each group.
 */
function joinedGroupSeams(text: string, joins: ReadonlySet<number>): ReadonlySet<number> {
  const seams = new Set<number>();
  let start = 0;
  let joined = false;
  for (let index = 0; index <= text.length; index++) {
    if (joins.has(index)) joined = true;
    const ends =
      index === text.length ||
      KEEPS_ITS_BREAK.test(text[index]!) ||
      (text[index] === ' ' && !joins.has(index) && !joins.has(index + 1));
    if (!ends) continue;
    if (joined) for (let at = start + 1; at < index; at++) seams.add(at);
    start = index + 1;
    joined = false;
  }
  return seams;
}

/** What the join analysis reads of a layout piece. */
interface JoinPiece {
  readonly text: string;
  readonly inlineDrawing?: unknown;
  readonly equation?: unknown;
}

/** The closed seams of a paragraph, addressed by piece and offset. */
export interface PieceJoins<Piece> {
  /**
   * Whether a no-break space closes the seam at `offset` of the piece, from 0 to its text
   * length. Offset 0 is the seam with the text before the piece, and the text length is the
   * seam with the text after it.
   */
  at(piece: Piece, offset: number): boolean;
  /**
   * Whether the seam at `offset` is inside a joined group: the words that joined spaces hold
   * together. The paragraph analysis for East Asian text forbids every cut beside a
   * non-breaking character. Inside a joined group these seams must stay cuttable, or a
   * group wider than its line has no legal cut and runs past the margin.
   */
  inGroup(piece: Piece, offset: number): boolean;
}

/**
 * `noBreakSpaceJoins` over the text of all `pieces`, or null when nothing joins. The text of
 * a field result joins the text around it, as the same text in a run does. An inline picture
 * or an equation is one U+FFFC, and a skipped piece (a hidden run) adds nothing. Every other
 * piece joins by the text it lays out.
 */
export function pieceJoins<Piece extends JoinPiece>(
  pieces: readonly Piece[],
  skip: (piece: Piece) => boolean = () => false
): PieceJoins<Piece> | null {
  const starts = new Map<Piece, number>();
  const strings: string[] = [];
  let total = 0;
  for (const piece of pieces) {
    starts.set(piece, total);
    const text = skip(piece)
      ? ''
      : piece.inlineDrawing || piece.equation
        ? '\ufffc'.repeat(Math.min(piece.text.length, 1))
        : piece.text;
    strings.push(text);
    total += text.length;
  }
  const text = strings.join('');
  const joins = noBreakSpaceJoins(text);
  if (!joins) return null;
  // Only the analysis for East Asian text asks about groups.
  let group: ReadonlySet<number> | undefined;
  const seam = (piece: Piece, offset: number) => (starts.get(piece) ?? NaN) + offset;
  return {
    at: (piece, offset) => !skip(piece) && joins.has(seam(piece, offset)),
    inGroup: (piece, offset) =>
      !skip(piece) && (group ??= joinedGroupSeams(text, joins)).has(seam(piece, offset)),
  };
}
