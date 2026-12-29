// The word that a tab opens a line with (`w:tab`, Tab Character, CT_Empty, ECMA-376 Part 1,
// 17.3.3.32), beside floating objects and where the word is wider than the line. The standard
// states where a tab advances to (17.3.1.37, CT_TabStop) and that text wraps around a square
// object (`wp:wrapSquare`, CT_WrapSquare, 20.4.2.17) or a floating table (`w:tblpPr`, CT_TblPPr,
// 17.4.57). It does not state which of the two moves, so these are layout rules.

import {
  nextPassageAfterX,
  snapXToAvailableInterval,
  type ExclusionZone,
} from './drawing-exclusion.ts';
import type { ScanlineInterval } from './drawing-wrap.ts';
import type { FieldAwarePiece } from './field-pieces.ts';
import type { Piece, WordAfterTab } from './paragraph-piece-metrics.ts';
import {
  leftStopKeepsTab,
  tabPlacement,
  type TabContext,
  type TabPlacement,
} from './paragraph-tab-flow.ts';
import { growLineMetrics, lineBandText, runLineBox, type PendingLine } from './pending-line.ts';
import { displayText } from './run-style.ts';
import { styleForFontSlot } from './script-itemization.ts';
import type { TextMeasurer } from './semantic-records.ts';

const TOLERANCE_PT = 0.001;

/** An oversized opening word can use the remaining measure after authored leading tabs. */
export function wordFollowsOnlyTabs(line: PendingLine, wordStart: number): boolean {
  if (wordStart <= 0 || line.drawings.length > 0) return false;
  for (let index = 0; index < wordStart; index += 1) {
    const span = line.spans[index]!;
    if (span.text !== '\t' || span.projected || span.fieldAtom || span.noteNav) return false;
  }
  return true;
}

/** Whether the passages beside the floats leave the whole measure from `left` to `right`. */
export function coversLine(
  passages: readonly ScanlineInterval[],
  left: number,
  right: number
): boolean {
  return passages.some(
    (passage) => passage.start <= left + TOLERANCE_PT && passage.end >= right - TOLERANCE_PT
  );
}

/**
 * The first usable x at or after `x`. Null when no passage is left on the line.
 *
 * Layout measures `lead`, the first-line indent of an empty line, from the start of the line's
 * usable segment, so a float that covers the origin of the indent moves the indent along with
 * its edge. Without it, the first line would open flush with the other lines beside the float.
 */
export function openingPenX(
  x: number,
  lead: number,
  passages: readonly ScanlineInterval[]
): number | null {
  const snap = snapXToAvailableInterval(x, passages);
  if (!snap) return null;
  if (snap.x <= x + TOLERANCE_PT || lead <= 0) return snap.x;
  const indented = snapXToAvailableInterval(snap.x + lead, passages);
  return indented ? indented.x : snap.x;
}

/**
 * Whether a tab of `width` from the pen ends past the passage the pen is in, with no passage
 * to its right on this line: a floating object's wrap zone (`wp:wrapSquare`, CT_WrapSquare,
 * ECMA-376 Part 1, 20.4.2.17) covers the stop and reaches the line end. The tab character
 * (`w:tab`, CT_Empty, 17.3.3.32) then opens the next line. A passage to the right keeps it.
 * Beside only a frame, a table, or page furniture, the tab keeps its line. Only a left stop
 * closes the line here. A center or right stop, also one of a positional tab (`w:ptab`,
 * CT_PTab, 17.3.3.23), keeps it. A right positional tab ends its text at the end of the
 * passage (`stopInPassage`).
 */
export function tabStopPastLastPassage(
  width: number,
  penX: number,
  zones: readonly ExclusionZone[],
  passages: readonly ScanlineInterval[],
  room: () => number
): boolean {
  if (!zones.some((zone) => zone.sourceKind === undefined)) return false;
  return width > room() + 0.5 && !nextPassageAfterX(penX, passages);
}

/** The line box of a tab together with the word after it: the taller of the two sets the band. */
function tabWordLineBox(
  tab: { readonly height: number; readonly baseline: number },
  word: WordAfterTab,
  measurer: TextMeasurer
): { readonly height: number; readonly baseline: number } {
  const box = { height: tab.height, baseline: tab.baseline };
  for (const { piece, text } of word.parts) {
    const style = styleForFontSlot(piece.style, piece.fontSlot);
    const band = lineBandText(piece, displayText(text, style));
    growLineMetrics(box, runLineBox(measurer.lineMetrics(style, band), style));
  }
  return box;
}

/**
 * Whether a line that opens with a tab keeps its height beside floats that narrow it. It does
 * when the word after the tab fits whole: after the tab in the same passage, or in a later
 * passage of the line. Otherwise the line moves down, so that the tab and the word stay together.
 *
 * `chops` says whether a line that no float narrows cuts the word after the tab. A word that is
 * not cut there and does not fit there gains nothing below the float, so the tab stays. A
 * center or right stop (`ST_TabJc`, 17.18.84) keeps its line unless the word is wider than a
 * whole line: only a line that no float narrows can cut that word.
 */
function tabWordFitsBeside(
  context: TabContext,
  word: WordAfterTab,
  line: { readonly origin: number; readonly lead: number; readonly room: number },
  chops: boolean,
  passages: readonly ScanlineInterval[]
): boolean {
  const pen = openingPenX(line.origin, line.lead, passages);
  if (pen === null) return false;
  const width = word.width - TOLERANCE_PT;
  const at = passages.findIndex((passage) => pen <= passage.end);
  if (passages.some((passage, index) => index > at && width <= passage.end - passage.start))
    return true;
  if (leftStopKeepsTab(context, pen)) return true;
  const placed = tabPlacement(context, pen, pen, 0);
  if (placed.destination.alignment !== 'left')
    return placed.destination.alignment === 'decimal' || !chops || width <= line.room;
  if (pen + placed.width + width <= passages[at]!.end) return true;
  return !chops && tabPlacement(context, line.origin, line.origin, 0).width + width > line.room;
}

/** Whether a piece holds only `w:tab` characters: no text, object, break or `w:ptab`. */
const isOrdinaryTabPiece = (piece: Piece): boolean =>
  !piece.positionalTab && /^\t*$/.test(piece.text);

/**
 * Whether a piece holds only authored `w:tab` characters and plain spaces (`w:t`, CT_Text,
 * 17.3.3.31). A field result, a note mark, or an empty piece that stands for an object does not
 * count.
 */
const isTabOrSpacePiece = (piece: Piece): boolean =>
  piece.text !== '' &&
  !/[^\t ]/.test(piece.text) &&
  !(piece.positionalTab || piece.projected || piece.fieldAtom || piece.noteNav);

/**
 * Whether a passage on the right of a floating table (`w:tblpPr`, CT_TblPPr, 17.4.57) holds a
 * paragraph of tabs only. The line takes its first-line indent (`w:ind`, CT_Ind, 17.3.1.12)
 * again from the edge of the passage, and the tab needs room after it. A passage as wide as the
 * indent leaves none. A blank paragraph has no tab to hold, so equality fits there
 * (`clearBlockedEmptyLine`). The standard gives no minimum: mode-15 controls measure it.
 * Without an indent, any passage that text can use keeps the line.
 */
function tabAloneFitsBeside(
  line: { readonly origin: number; readonly lead: number },
  passages: readonly ScanlineInterval[]
): boolean {
  return passages.some(
    (passage) =>
      passage.start <= line.origin + TOLERANCE_PT ||
      passage.end - passage.start > line.lead + TOLERANCE_PT
  );
}

/**
 * Whether the paragraph's tabs come before a floating drawing (`wp:anchor`, CT_Anchor, ECMA-376
 * Part 1, 20.4.2.3). The drawing takes no room on the line, so the tab wraps the drawings of
 * earlier paragraphs (`wp:wrapSquare`, CT_WrapSquare, 20.4.2.17) as text does.
 */
const endsWithFloatingDrawing = (pieces: readonly FieldAwarePiece[]): boolean =>
  pieces[0]?.anchoredAtom === undefined && pieces.at(-1)?.anchoredAtom !== undefined;

/**
 * Move an empty line below the floats that keep the word after its tab out of it
 * (`tabWordFitsBeside`). Floats are tested against the box of the tab and the word together.
 * `chopsWord` says whether the tab lets the word be cut.
 *
 * Without a word, only the first line of a paragraph without visible content moves, and only
 * below floating tables (`tabAloneFitsBeside`). With a first-line indent, the paragraph holds
 * tabs only. Without one, it can also hold plain spaces, and it moves where the tables leave no
 * passage, as a blank paragraph does. A hanging first line stays. When floating drawings end the
 * paragraph (`endsWithFloatingDrawing`), the line also moves below the drawings of other
 * paragraphs that leave no room for a paragraph mark. Returns whether the line moved.
 */
export function clearLineForTabWord(
  context: TabContext,
  word: WordAfterTab,
  line: { readonly origin: number; readonly lead: number; readonly room: number },
  chopsWord: boolean,
  on: {
    /** The pieces of the paragraph while its first line is open, otherwise null. */
    readonly pieces: readonly FieldAwarePiece[] | null;
    readonly tabBox: ReturnType<TextMeasurer['lineMetrics']>;
    readonly measurer: TextMeasurer;
    readonly probe: {
      readonly setMetrics: (box: ReturnType<TextMeasurer['lineMetrics']>) => void;
      readonly height: () => number;
    };
    readonly skip: (
      height: number,
      holds: (passages: readonly ScanlineInterval[]) => boolean,
      tablesOnly?: boolean,
      earlierDrawings?: boolean
    ) => boolean;
  }
): boolean {
  if (word.width <= 0) {
    if (line.lead < 0) return false;
    // The check stops at the first piece with other content, so a text line reads little here.
    const { pieces } = on;
    if (!pieces?.length) return false;
    const blank = line.lead > 0 ? isOrdinaryTabPiece : isTabOrSpacePiece;
    const drawing = endsWithFloatingDrawing(pieces);
    if (!pieces.every((piece) => blank(piece) || (drawing && piece.anchoredAtom))) return false;
    on.probe.setMetrics(on.tabBox);
    if (!drawing)
      return on.skip(on.probe.height(), (passages) => tabAloneFitsBeside(line, passages), true);
    const style = styleForFontSlot(pieces[0]!.style, pieces[0]!.fontSlot);
    const mark = on.measurer.measure('¶', style) - TOLERANCE_PT;
    return on.skip(
      on.probe.height(),
      (passages) =>
        tabAloneFitsBeside(
          line,
          passages.filter((passage) => passage.end - passage.start >= mark)
        ),
      true,
      true
    );
  }
  on.probe.setMetrics(tabWordLineBox(on.tabBox, word, on.measurer));
  const moved = on.skip(on.probe.height(), (passages) =>
    tabWordFitsBeside(context, word, line, chopsWord && word.choppable, passages)
  );
  on.probe.setMetrics(on.tabBox);
  return moved;
}

/**
 * The placement of a tab that opens a line at a center or right stop, before a word wider than
 * the line. No part of the line can hold the word for the stop to align, so the tab takes no
 * width: the word starts where the tab does and is cut at the line end. `room` is the room from
 * the pen at `penX`. Text that may run further, to the bound of its stop, uses that room first.
 */
export function tabBeforeWideWord(
  placed: TabPlacement,
  wordAfter: () => WordAfterTab,
  penX: number,
  room: number
): TabPlacement {
  const { alignment, bound = penX } = placed.destination;
  if (alignment !== 'center' && alignment !== 'right') return placed;
  const word = wordAfter();
  if (!word.choppable || word.width <= Math.max(room, bound - penX) + TOLERANCE_PT) return placed;
  return { destination: { ...placed.destination, segmentRight: 0 }, width: 0 };
}
