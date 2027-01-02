// Reusing layout across a renumbering edit.
//
// Inserting a list item renumbers every later item of the list. When each new number is as
// wide as the old one ("[0003]" for "[0002]"), nothing a line break or a placement reads has
// moved: the marker occupies the same slot and the first line starts at the same place. Only
// the label differs. Keying those blocks on the marker TEXT made every later item a changed
// block, so a single Enter near the top of a long numbered list laid the rest of the list out
// again.
//
// For the editor's body lists, the layout keys therefore read the marker's measured GEOMETRY
// instead of its text, and the published records get their labels from the current list
// items afterwards. A number whose width moves still changes the key and is laid out again.

import { listItemNumberSource } from './cell-list-marker.ts';
import type { OoxmlElement } from '@docx-editor.dev/core/store';
import { carryPageOrder } from './document-order.ts';
import { framedTokenJoin } from './framed-token.ts';
import { numberedParagraphsOfBlock } from './list-block-paragraphs.ts';
import { rtlListMarkerPieces } from './list-marker-bidi.ts';
import { markerComplexStyle, markerComplexStyleFor } from './list-marker-complex-face.ts';
import { ltrListMarkerPieces } from './list-marker-script.ts';
import { listMarkerExtents, listMarkerWidth } from './list-marker-geometry.ts';
import { markerSizeOf, type MarkerFace, type MarkerSize } from './list-marker-sizes.ts';
import {
  changedMarkerPieces,
  listNumberChangeOf,
  sameListNumberChange,
} from './list-view-number.ts';
import { paragraphIsRtl } from './rtl-paragraph.ts';
import { carryPageLines } from './paragraph-lines.ts';
import { carryPagePlacedIds } from './paragraph-range-rects.ts';
import { carryPageTableContributions } from './table-caret-context.ts';
import type { ResolvedListItem } from './list-resolve.ts';
import type { StyleCascadeTable } from './style-cascade.ts';
import type {
  BlockFragmentRecord,
  ListMarkerRecord,
  ParagraphFragmentRecord,
  PageRecord,
  SemanticLayout,
  TextMeasurer,
  TableFragmentRecord,
} from './semantic-records.ts';

/**
 * Everything of a list item but its marker text, shared by each item its paragraph resolves to.
 */
export interface ListItemShape {
  /** The item's `cacheToken` without the marker text. */
  readonly token: string;
  /** The face that sizes the marker. Absent on an item that shows another number. */
  readonly face?: MarkerFace;
  /** The last geometry token, which a renumbered item takes again when its size is the same. */
  geometry?: { readonly size: MarkerSize; readonly token: string };
}

interface ItemKeys {
  readonly shape: ListItemShape;
  measurer?: TextMeasurer;
  token?: string;
}
const itemKeys = new WeakMap<ResolvedListItem, ItemKeys>();

/** Record the parts of `item`'s cache token that are not the marker text. */
export function rememberListItemShape(item: ResolvedListItem, shape: ListItemShape): void {
  itemKeys.set(item, { shape });
}

/** Give `to`, an item derived from `from` with other marker text, the shape of `from`. */
export function carryListItemShape(from: ResolvedListItem, to: ResolvedListItem): void {
  const shape = itemKeys.get(from)?.shape;
  // Its number can have two sides, each in a face of its own: measure it as it is.
  if (shape !== undefined) itemKeys.set(to, { shape: { token: shape.token } });
}

function sameSize(a: MarkerSize, b: MarkerSize): boolean {
  return a === b || (a.width === b.width && a.ascent === b.ascent && a.descent === b.descent);
}

/** The body blocks that a pass lays out, and the cascade that says which paragraphs number. */
export interface LaidOutListBlocks {
  readonly blocks: readonly OoxmlElement[];
  readonly styleCascade: StyleCascadeTable | undefined;
}

/** The items of `listItems` that the paragraphs of `laidOut` carry. */
function* laidOutItems(
  listItems: ReadonlyMap<string, ResolvedListItem>,
  { blocks, styleCascade }: LaidOutListBlocks
): Generator<ResolvedListItem, void> {
  for (const block of blocks) {
    // A paragraph that a hidden mark joined to the one before it numbers under its own id.
    const own = listItems.get(block.id);
    if (own) yield own;
    for (const paragraph of numberedParagraphsOfBlock(block, styleCascade)) {
      const item = paragraph.id === block.id ? undefined : listItems.get(paragraph.id);
      if (item) yield item;
    }
  }
}

/**
 * Key every item of `listItems` on its marker geometry under `measurer`.
 *
 * Called once per layout pass, before anything reads {@link listLayoutToken}, so a token
 * always describes the measurer of the pass that reads it. A picture marker keeps its text
 * token: its slot comes from the image, and nothing here relabels one.
 *
 * With `laidOut`, only the items of those blocks. A large open lays out a prefix of `w:body`
 * (`CT_Body`, ECMA-376 Part 1 §17.2.2) while the list walk covers all of it. Measuring a later
 * marker there used its `w:rFonts` face (`CT_Fonts`, §17.3.2.26) before the opening asked for
 * that face (`opening-font-scan.ts`), so the answer replaced a face that the layout had
 * measured, and every page laid out so far was laid out again.
 */
export function registerListGeometry(
  listItems: ReadonlyMap<string, ResolvedListItem> | undefined,
  measurer: TextMeasurer | undefined,
  laidOut?: LaidOutListBlocks
): void {
  if (!listItems?.size || !measurer) return;
  for (const item of laidOut ? laidOutItems(listItems, laidOut) : listItems.values()) {
    if (item.picBullet) continue;
    const keys = itemKeys.get(item);
    if (keys === undefined || keys.measurer === measurer) continue;
    const { shape } = keys;
    const measure = () => ({
      ...listMarkerExtents(item, measurer),
      width: listMarkerWidth(item, measurer),
    });
    const size = shape.face
      ? markerSizeOf(shape.face, item.markerText, measurer, measure)
      : measure();
    // The same string object when nothing moved, so a key that holds it compares at once.
    if (!shape.geometry || !sameSize(shape.geometry.size, size)) {
      const { width, ascent, descent } = size;
      shape.geometry = {
        size,
        token: framedTokenJoin([
          'geometry',
          shape.token,
          String(width),
          String(ascent),
          String(descent),
        ]),
      };
    }
    keys.measurer = measurer;
    keys.token = shape.geometry.token;
  }
}

/** The token layout keys read for `item`: its geometry when registered, else `cacheToken`. */
export function listLayoutToken(item: ResolvedListItem): string {
  return itemKeys.get(item)?.token ?? item.cacheToken;
}

/** The marker part of a block's flow key: its {@link listLayoutToken}, or none. */
export function markerFlowToken(item: ResolvedListItem | undefined): string | undefined {
  return item && listLayoutToken(item);
}

/** {@link listLayoutToken}, or `''` for a paragraph with no list item. */
export function listItemToken(item: ResolvedListItem | undefined): string {
  return item ? listLayoutToken(item) : '';
}

// Table styles (§17.7.6) can set w:lang (CT_Language, ECMA-376 Part 1 §17.3.2.20).
// A w:numFmt (CT_NumFmt, §17.9.17) of ordinal (ST_NumberFormat, §17.18.59) at
// any referenced level can therefore change width in the cell alone.
function hasOrdinalLevel(item: ResolvedListItem): boolean {
  return listItemNumberSource(item)?.levels.some((level) => level?.numFmt === 'ordinal') ?? false;
}

/** Keep the full label in table keys when the story width cannot predict the cell width. */
export function tableListItemToken(item: ResolvedListItem | undefined): string {
  return item && hasOrdinalLevel(item) ? item.cacheToken : listItemToken(item);
}

function relabeledMarker(
  marker: ListMarkerRecord,
  item: ResolvedListItem,
  measurer: TextMeasurer,
  props: ParagraphFragmentRecord['props']
): ListMarkerRecord {
  // tableListItemToken invalidates the cell when the number changes. Keep the
  // localized label and pieces that cellListItem measured for this revision.
  if (marker.style.languageLatin !== item.markerStyle.languageLatin && hasOrdinalLevel(item))
    return marker;
  const rtl = paragraphIsRtl(props);
  const change = listNumberChangeOf(item);
  if (
    marker.picture ||
    (marker.text === item.markerText &&
      marker.ordinal === item.ordinal &&
      sameListNumberChange(marker.change, change))
  ) {
    return marker;
  }
  const { ordinal: _ordinal, pieces: _pieces, change: _change, ...kept } = marker;
  // The mark's revisions ride only on a changed marker.
  const { markRevisions: _markRevisions, ...unchanged } = kept;
  const rest = change ? kept : unchanged;
  // Right-to-left pieces resolve at base level 1. Every other marker can still mix scripts.
  const nextPieces = change
    ? // The marker keeps its face, which a table style can set (17.7.6), so the pieces do too.
      changedMarkerPieces(
        change,
        item,
        marker.box,
        measurer,
        rtl,
        marker.style,
        rtl ? markerComplexStyleFor(item.numFmt, marker.style, props) : undefined
      )
    : rtl
      ? rtlListMarkerPieces(
          item.markerText,
          item.markerStyle,
          marker.box,
          measurer,
          markerComplexStyle(item)
        )
      : ltrListMarkerPieces(item.markerText, item.markerStyle, marker.box, measurer);
  return {
    ...rest,
    text: item.markerText,
    ...(item.ordinal === undefined ? {} : { ordinal: item.ordinal }),
    ...(change ? { change } : {}),
    ...(nextPieces ? { pieces: nextPieces } : {}),
  };
}

const tablesWithoutMarkers = new WeakSet<TableFragmentRecord>();

/** The caller proves no paragraph at any depth publishes a list marker. */
export function markTableWithoutListMarkers(table: TableFragmentRecord): void {
  tablesWithoutMarkers.add(table);
}

function relabeledBlocks(
  blocks: readonly BlockFragmentRecord[],
  listItems: ReadonlyMap<string, ResolvedListItem>,
  measurer: TextMeasurer
): readonly BlockFragmentRecord[] {
  let next: BlockFragmentRecord[] | null = null;
  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index]!;
    let replaced: BlockFragmentRecord = block;
    if (block.kind === 'paragraph') {
      const item = block.marker ? listItems.get(block.paragraphId) : undefined;
      const marker =
        item && block.marker ? relabeledMarker(block.marker, item, measurer, block.props) : null;
      if (marker && marker !== block.marker) replaced = { ...block, marker };
    } else if (!tablesWithoutMarkers.has(block)) {
      let rows: (typeof block.rows)[number][] | null = null;
      for (let rowIndex = 0; rowIndex < block.rows.length; rowIndex += 1) {
        const row = block.rows[rowIndex]!;
        let cells: (typeof row.cells)[number][] | null = null;
        for (let cellIndex = 0; cellIndex < row.cells.length; cellIndex += 1) {
          const cell = row.cells[cellIndex]!;
          const cellBlocks = relabeledBlocks(cell.blocks, listItems, measurer);
          if (cellBlocks === cell.blocks) continue;
          cells ??= [...row.cells];
          cells[cellIndex] = { ...cell, blocks: cellBlocks };
        }
        if (!cells) continue;
        rows ??= [...block.rows];
        rows[rowIndex] = { ...row, cells };
      }
      if (rows) replaced = { ...block, rows };
    }
    if (replaced === block) continue;
    next ??= [...blocks];
    next[index] = replaced;
  }
  return next ?? blocks;
}

/**
 * Per list item map, then per page object: the page relabelled against that map. Both keys
 * are weak, so a map a later pass replaced is collected with its items — a page entry that
 * held its map strongly kept one superseded map alive per page.
 */
const relabeledPages = new WeakMap<
  ReadonlyMap<string, ResolvedListItem>,
  WeakMap<PageRecord, PageRecord>
>();

/**
 * `layout` with every body list marker labelled from `listItems`.
 *
 * Returns `layout` itself when no label moved. A page that needs no change keeps its identity,
 * and a page already checked against the same list items is not walked again, so an edit that
 * renumbers nothing costs one lookup per page.
 */
export function relabelListMarkers(
  layout: SemanticLayout,
  listItems: ReadonlyMap<string, ResolvedListItem> | undefined,
  measurer: TextMeasurer | undefined
): SemanticLayout {
  if (!listItems || listItems.size === 0 || !measurer) return layout;
  let checked = relabeledPages.get(listItems);
  if (!checked) relabeledPages.set(listItems, (checked = new WeakMap()));
  let pages: PageRecord[] | null = null;
  for (let index = 0; index < layout.pages.length; index += 1) {
    const page = layout.pages[index]!;
    let next = checked.get(page);
    if (next === undefined) {
      const fragments = relabeledBlocks(page.fragments, listItems, measurer);
      next = fragments === page.fragments ? page : { ...page, fragments };
      checked.set(page, next);
      if (next !== page) {
        checked.set(next, next);
        // Lines, boxes, and ids are the same objects. A caret read, an order walk, or a
        // table lookup on the relabelled page reuses what the old page already answered.
        carryPageLines(page, next);
        carryPageOrder(page, next);
        carryPagePlacedIds(page, next);
        carryPageTableContributions(page, next);
      }
    }
    if (next === page) continue;
    pages ??= [...layout.pages];
    pages[index] = next;
  }
  return pages ? { ...layout, pages } : layout;
}
