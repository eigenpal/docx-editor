// Body lines that a breaking page- or margin-positioned table covers.
//
// Before compatibility mode 15, such a table (`w:tblpPr`, `CT_TblPPr`, ECMA-376 Part 1 §17.4.57,
// with `w:vertAnchor` `page` or `margin`, `ST_VAnchor`, §17.18.100) can start above the body
// cursor. The lines its leading part covers move below that part, and the lines above it stay.
// The table then keeps the first page only for the rows that the moved lines leave room for,
// and for one row at least.
//
// The page being filled already holds the lines, so they move once, as they were broken. No
// wrap zone and no further layout pass is involved. That is right only where nothing on the
// page depends on the place of a line, so every other page keeps its lines and the table opens
// the next page (`pinnedBreakAtCursor` in `table-pinned-break.ts`).
//
// Limits, each keeping the lines: a table with a text passage beside it; a page with a floating
// object, a text frame, a wrap zone, or a footnote citation; a continued sheet; an inline table
// that the band covers or that follows the first covered line; and a first covered paragraph
// with borders or shading. `semantic-layout.ts` tests the page state, this module the fragments.

import { fragmentCitesFootnote } from './note-area-fit.ts';
import { copyLineHangingPunctuation } from './line-hanging-punctuation.ts';
import { translateParagraphFragment } from './paragraph-frame.ts';
import { lineBoxForWrap } from './pending-line.ts';
import { floatingBandSpaceAfter } from './table-band-space-after.ts';
import type { BlockFragmentRecord, ParagraphFragmentRecord } from './semantic-records.ts';

/** Vertical overlap that counts as touching, as for the other wrap bands. */
const TOUCH_PT = 0.01;
/** Twips round line and page heights, so lines may end this far below the body bottom. */
const FIT_PT = 0.05;

/** The band a table's leading part takes from the text, text distances included. */
export interface CoveredBand {
  readonly top: number;
  readonly bottom: number;
}

export interface MovedLines {
  readonly fragments: BlockFragmentRecord[];
  /** How far the first covered line and the lines after it moved down. */
  readonly dy: number;
}

/** Whether a paragraph is plain body text, which nothing else on the page follows. */
function isBodyText(fragment: ParagraphFragmentRecord): boolean {
  return !fragment.outOfFlow && !fragment.clipToBox && !fragment.positionedFrame;
}

/** The first line of `fragment` that `band` covers, or -1. */
function firstCoveredLine(
  fragment: ParagraphFragmentRecord,
  band: CoveredBand,
  compatibilityMode: number | undefined
): number {
  const last = fragment.lines.length - 1;
  return fragment.lines.findIndex((line, index) => {
    const box = lineBoxForWrap(line);
    // The last line clears a table band together with its space after (`w:spacing`, §17.3.1.33).
    const after =
      index === last && fragment.paragraphEnd
        ? floatingBandSpaceAfter(compatibilityMode, fragment.spacing.after)
        : 0;
    return box.y < band.bottom - TOUCH_PT && box.y + box.height + after > band.top + TOUCH_PT;
  });
}

/** `fragment` with the lines from `from` on moved down by `dy`. */
function moveLinesFrom(
  fragment: ParagraphFragmentRecord,
  from: number,
  dy: number
): ParagraphFragmentRecord {
  const moved = translateParagraphFragment(fragment, 0, dy);
  const lines = fragment.lines.map((line, index) =>
    index < from ? line : copyLineHangingPunctuation(line, moved.lines[index]!)
  );
  if (from === 0) return { ...moved, lines };
  // The paragraph keeps its top and its marker, and grows around the gap.
  return { ...fragment, box: { ...fragment.box, height: fragment.box.height + dy }, lines };
}

/**
 * Moves the first line that `band` covers, and every line after it, so that this line starts at
 * the band's bottom. `undefined` when the lines then end below `pageBottom`, or when the page
 * holds content that cannot move this way (see the module comment).
 */
export function moveCoveredLines(
  fragments: readonly BlockFragmentRecord[],
  band: CoveredBand,
  pageBottom: number,
  { compatibilityMode }: { readonly compatibilityMode?: number }
): MovedLines | undefined {
  const result: BlockFragmentRecord[] = [];
  let dy: number | undefined;
  for (const fragment of fragments) {
    if (fragmentCitesFootnote(fragment)) return undefined;
    if (fragment.kind === 'table') {
      if (
        dy !== undefined ||
        fragment.positioned ||
        fragment.floatingWrap ||
        fragment.box.y + fragment.box.height > band.top + TOUCH_PT
      )
        return undefined;
      result.push(fragment);
      continue;
    }
    if (!isBodyText(fragment)) return undefined;
    let from = 0;
    if (dy === undefined) {
      from = firstCoveredLine(fragment, band, compatibilityMode);
      if (from >= 0) {
        if (fragment.borders || fragment.bottomBorder || fragment.shadingBox) return undefined;
        dy = band.bottom - fragment.lines[from]!.box.y;
      }
    }
    const placed = dy === undefined ? fragment : moveLinesFrom(fragment, from, dy);
    result.push(placed);
    const last = placed.lines.at(-1)?.box;
    if (last && last.y + last.height > pageBottom + FIT_PT) return undefined;
  }
  return dy === undefined ? undefined : { fragments: result, dy };
}
