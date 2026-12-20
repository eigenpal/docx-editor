// Paint reuse for a sheet that only moved to another place in the sheet stack.
//
// An edit near the start of a long document can add or remove one sheet. Every later sheet
// then has a new index and a new top, but the same body blocks and the same notes. Paint
// matches a retained sheet by index, so without this each later sheet, with its footnote
// area, is built again on every such edit.

import { mapNoteAreaBoxes } from '../layout/note-area-boxes.ts';
import {
  type BlockFragmentRecord,
  type LayoutBox,
  type NoteAreaRecord,
  type PageRecord,
} from '../layout/semantic-records.ts';
import { updatePageFrame } from './semantic-page-frame.ts';
import { reconcilePageChangeBars, type ChangeBarsMode } from './semantic-paint-change-bars.ts';
import { replaceHeaderFooterLayer } from './semantic-paint-hf-adopt.ts';
import type { HeaderFooterLayerPainter } from './semantic-paint-hf-layer.ts';
import { sameDataWithin } from './semantic-paint-record-equality.ts';
import {
  hasPicture,
  movedPageBodies,
  retainPageTargets,
  type RetainedPage,
} from './semantic-paint-retained.ts';
import type { ResolvedRevisionMarkup } from '../contracts/revision-markup.ts';
import type { RevisionStyleContext } from './revision-presentation.ts';

/** Objects one comparison of the remaining page fields may visit. */
const COMPARE_BUDGET = 20_000;

/** The paint context of the blocks and furniture of one sheet. */
export function sheetContext<T extends object>(options: T, page: PageRecord) {
  return {
    ...options,
    paintInstance: `p${page.index}`,
    tabLeaderOriginXPt: page.contentBox.x - page.box.x,
  };
}

// Match the translation that remapPage applied. Subtracting the origin of
// each sheet independently can introduce two different rounding errors.
function shifted(box: LayoutBox, delta: number): LayoutBox {
  return { ...box, y: box.y + delta };
}

function sameBox(a: LayoutBox, b: LayoutBox, delta: number): boolean {
  return sameDataWithin(shifted(a, delta), b, 8) || sameDataWithin(a, shifted(b, -delta), 8);
}

function sameArea(
  a: NoteAreaRecord | undefined,
  b: NoteAreaRecord | undefined,
  delta: number
): boolean {
  if (!a || !b) return a === b;
  // Note fragments are relative to their note box. Only the boxes move with the sheet.
  return (
    sameDataWithin(
      mapNoteAreaBoxes(a, (box) => shifted(box, delta)),
      b,
      COMPARE_BUDGET
    ) ||
    sameDataWithin(
      a,
      mapNoteAreaBoxes(b, (box) => shifted(box, -delta)),
      COMPARE_BUDGET
    )
  );
}

function notePictures(area: NoteAreaRecord | undefined): boolean {
  return !!area?.notes.some((note) => note.fragments.some(hasPicture));
}

/** Fields that `movedSheet` compares relative to the sheet, or decides by itself. */
const SHEET_FIELDS = new Set([
  'id',
  'index',
  'box',
  'contentBox',
  'fragments',
  'footnotes',
  'endnotes',
  'header',
  'footer',
  'pageFieldSource',
]);

/**
 * Whether `next` paints as `previous` moved to another index and top. The body blocks must
 * be the same records. Footnotes and endnotes (w:footnote and w:endnote, CT_FtnEdn,
 * ECMA-376 Part 1 §17.11.10 and §17.11.2) must hold the same notes at the same place on the
 * sheet. A header or footer (w:hdr and w:ftr, CT_HdrFtr, §§17.10.4, 17.10.3) can show the
 * page number (PAGE, §17.16.5.44), so it is always painted again.
 *
 * Refused: a sheet with a picture, a content control (w:sdt, CT_SdtBlock, §17.5.2.29) whose
 * boundary records name a sheet index, a body PAGE field, and a change of sheet parity when
 * facing pages (w:mirrorMargins, CT_OnOff, §17.15.1.57, or w:evenAndOddHeaders, §17.10.1)
 * place change bars by side.
 */
function movedSheet(previous: PageRecord, next: PageRecord, facingPages: boolean): boolean {
  if (
    previous.fragments !== next.fragments ||
    previous.hasBodyPageFields ||
    next.hasBodyPageFields ||
    previous.contentControls?.length ||
    next.contentControls?.length ||
    previous.anchoredDrawings?.length ||
    next.anchoredDrawings?.length ||
    (facingPages && (previous.index - next.index) % 2 !== 0) ||
    !previous.header !== !next.header ||
    !previous.footer !== !next.footer
  )
    return false;
  const delta = next.box.y - previous.box.y;
  if (
    !sameBox(previous.box, next.box, delta) ||
    !sameBox(previous.contentBox, next.contentBox, delta) ||
    !sameArea(previous.footnotes, next.footnotes, delta) ||
    !sameArea(previous.endnotes, next.endnotes, delta) ||
    next.fragments.some(hasPicture) ||
    notePictures(next.footnotes) ||
    notePictures(next.endnotes)
  )
    return false;
  const keys = new Set([...Object.keys(previous), ...Object.keys(next)]);
  for (const key of keys) {
    if (SHEET_FIELDS.has(key)) continue;
    const left = (previous as unknown as Record<string, unknown>)[key];
    const right = (next as unknown as Record<string, unknown>)[key];
    if (!sameDataWithin(left, right, COMPARE_BUDGET)) return false;
  }
  return true;
}

/** The paint context that `take` reads beyond the sheet frame. */
interface MoveContext {
  readonly scale: number;
  readonly ariaHidden: boolean;
  readonly changeBars: ChangeBarsMode;
  readonly changeBarsToggle: boolean;
  readonly revisionMarkup?: ResolvedRevisionMarkup;
  readonly facingPages?: boolean;
  readonly revisionStyles?: RevisionStyleContext;
}

/** Retained sheets that pages of a new layout take over at another index. */
export interface MovedSheets {
  /** Claimed sheets. No other page may adopt one or take its blocks. */
  readonly claimed: ReadonlyMap<RetainedPage, PageRecord>;
  /** A full paint collects sheet matches while it indexes the blocks that can move. */
  readonly visit?: (page: PageRecord) => void;
  /**
   * The retained sheet of `page`, moved into place, or undefined to paint it. `painter` gives
   * the header and footer painter of a sheet context.
   */
  take<T extends MoveContext>(
    page: PageRecord,
    options: T,
    painter: (context: ReturnType<typeof sheetContext<T>>) => HeaderFooterLayerPainter
  ): RetainedPage | undefined;
}

interface PreviousPaint {
  readonly pages: readonly RetainedPage[];
  readonly visible: readonly RetainedPage[] | undefined;
}

interface MoveOptions {
  readonly materialize?: ReadonlySet<number>;
  readonly facingPages?: boolean;
}

/**
 * Reserve both kinds of move before painting a page. A viewport checks its
 * visible sheets first and may skip the block search. A full paint checks
 * sheets during that search. Only the completed plan exposes the matches.
 */
export function pageMoves(
  previous: PreviousPaint,
  next: { readonly pages: readonly PageRecord[] },
  options: MoveOptions,
  chromeChanged: boolean
) {
  const sheets = chromeChanged ? undefined : movedSheets(previous, next, options);
  const bodies = movedPageBodies(
    previous.visible ?? previous.pages,
    next.pages,
    options.materialize,
    sheets
  );
  return { sheets: sheets?.claimed.size ? sheets : undefined, bodies };
}

function movedSheets(
  previous: PreviousPaint,
  next: { readonly pages: readonly PageRecord[] },
  options: MoveOptions
): MovedSheets | undefined {
  // The common case keeps every sheet at its index.
  if (previous.pages.length === next.pages.length) return undefined;
  // The block list finds a candidate. `movedSheet` then compares every other paint input, so
  // a sheet that holds only notes, with an empty block list, can move too.
  const sources = new Map<readonly BlockFragmentRecord[], RetainedPage | null>();
  for (const entry of previous.visible ?? previous.pages) {
    if (!entry.materialized || !entry.content) continue;
    const fragments = entry.record.fragments;
    sources.set(fragments, sources.has(fragments) ? null : entry);
  }
  if (!sources.size) return undefined;
  const claimed = new Map<RetainedPage, PageRecord>();
  const found = new Map<PageRecord, RetainedPage>();
  function visit(page: PageRecord): void {
    const source = sources.get(page.fragments);
    if (!source) return;
    // Keep an unchanged sheet at its index. If two targets share its blocks,
    // do not move the sheet to either one, regardless of visit order.
    const other = claimed.get(source);
    if (other || source.record.index === page.index) {
      if (other) {
        found.delete(other);
        claimed.delete(source);
      }
      sources.delete(page.fragments);
      return;
    }
    if (!movedSheet(source.record, page, options.facingPages === true)) {
      sources.delete(page.fragments);
      return;
    }
    claimed.set(source, page);
    found.set(page, source);
  }
  if (options.materialize) {
    for (const index of options.materialize) {
      const page = next.pages[index];
      if (page?.index === index) visit(page);
    }
    if (!found.size) return undefined;
  }
  return {
    claimed,
    ...(!options.materialize && { visit }),
    take(page, options, painter) {
      const source = found.get(page);
      if (!source) return undefined;
      // A header or footer can show the page number, so it is painted for the new index.
      // When the layer cannot be replaced in place, the page is painted again.
      const repaint = !!(page.header || page.footer);
      const element = source.element;
      if (
        repaint &&
        !replaceHeaderFooterLayer(
          element.ownerDocument,
          element,
          page,
          painter(sheetContext(options, page)),
          true
        )
      )
        return undefined;
      element.dataset.pageIndex = String(page.index);
      updatePageFrame(element, page, options, options, source.record.box);
      // Change bars also mark header and footer lines. Their signature leaves the overlay in
      // place when nothing moved.
      reconcilePageChangeBars(
        element.ownerDocument,
        element,
        page,
        options.scale,
        options.changeBars,
        options.changeBarsToggle,
        options.revisionMarkup,
        options.facingPages,
        options.revisionStyles
      );
      const moved = { ...source, record: page };
      // Field and text box queries of a new header or footer start again.
      return repaint ? moved : retainPageTargets(source, moved);
    },
  };
}
