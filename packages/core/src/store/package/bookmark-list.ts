// Every bookmark of one part, with both ends, in document order.
//
// `bookmarks.ts` answers "where does this name jump to", which needs only the start. Listing,
// painting and editing bookmarks need the whole range: the start AND the end marker, paired by
// `@w:id`, hidden names included, and the order the starts appear in.
//
// Markers are not always inside a paragraph. `EG_RangeMarkupElements` also sits between
// block-level siblings, so a bookmark can open before a table and close after it. A start
// between blocks resolves to the beginning of the next paragraph, and an end between blocks to
// the end of the previous one, which are the text positions those markers bound.
//
// Every value here comes from the file, so the walk is bounded: a start without an end is not a
// bookmark and is not listed, a repeated name keeps its first occurrence, and the list stops at
// a fixed count.

import { findNode } from './ooxml-edit.ts';
import { tableAncestorOf } from '../store/tree-op-table-shared.ts';
import { MAX_INLINE_CONTAINER_DEPTH, WML_NAMESPACE_URI } from './ooxml-shared.ts';
import type { OoxmlElement, OoxmlNode, OoxmlParagraphNode, OoxmlPart } from './ooxml-tree.ts';
import { bookmarkMarkerOffset } from '../store/field-range-markers.ts';
import { paragraphOffsetIndex } from '../store/tree-op-segments.ts';
import { currentFieldResultsMode } from './field-result-mode.ts';
import { DESCENDANT_ID, paragraphContentFlags } from './paragraph-content-flags.ts';
import { createRecentRootCache } from '../store/recent-root-cache.ts';
import {
  bookmarkColumns,
  type ColumnRange,
  columnRange,
  type BookmarkColumns,
  type ColumnGrids,
} from './bookmark-columns.ts';
import { bookmarkNameKey, isHiddenBookmarkName } from './bookmark-names.ts';

/** File names longer than this are not listed. Bounds a hostile name, not an authored one. */
const MAX_LISTED_NAME_LENGTH = 256;

/** Ceiling on listed bookmarks per part. */
export const MAX_LISTED_BOOKMARKS = 10_000;

/** Deepest block nesting the walk follows (tables in tables, controls in cells). */
const MAX_BLOCK_DEPTH = 64;

/** A text position: a paragraph's node id and a UTF-16 offset in its text. */
export interface BookmarkPosition {
  readonly paragraphId: string;
  readonly offset: number;
}

/** One bookmark, both ends resolved. */
export interface BookmarkRecord {
  /** The name as the document writes it. */
  readonly name: string;
  /** Names starting with an underscore are hidden. */
  readonly hidden: boolean;
  /** The marker pair's `@w:id`. */
  readonly markerId: string;
  readonly start: BookmarkPosition;
  readonly end: BookmarkPosition;
  /** Node ids of the two markers. */
  readonly startNodeId: string;
  readonly endNodeId: string;
  /**
   * How many marker pairs in the part carry this name, compared without case: 1, or more
   * where concurrent edits left copies. The record is the first; the rest are not listed.
   */
  readonly copies: number;
}

function wmlAttribute(node: OoxmlNode, localName: string): string | undefined {
  if (node.kind === 'textValue') return undefined;
  for (const attribute of node.attributes) {
    if (attribute.namespaceUri === WML_NAMESPACE_URI && attribute.localName === localName) {
      return attribute.value;
    }
  }
  return undefined;
}

// Reuse pairs during selection previews and validation. A change to either
// w:bookmarkStart (CT_Bookmark, ECMA-376 Part 1 §17.13.6.2) or w:bookmarkEnd
// (CT_MarkupRange, §17.13.6.1) replaces the root. Field mode affects offsets.
//
// A scan keeps its records in a ledger. A root that only lost whole pairs gets a view of that
// ledger with those pairs removed, so a range deletion that drops many enclosed bookmarks one
// op at a time reads one scan, not one scan per op (`retainBookmarkPairsWithout`).
//
// An end pairs with the open start of its w:id (§17.13.6.1). The scan keeps at most one open
// start per w:id, and a later start of an open w:id is ignored. So a w:id has no open start
// after one of its ends. A listed pair is "detachable" when its start is the first marker of
// its w:id or follows an end of it, and its end is the next marker of that w:id. Then no open
// start exists before the pair or after it, and its removal pairs no other marker differently.
// Removing a detachable pair keeps every other detachable pair detachable. Other pairs, such as
// one whose start follows any start of its w:id, leave op by op with a full scan for each root.
interface PairLedger {
  /** Every record of the scanned root, with copies counted at that root. */
  readonly base: readonly BookmarkRecord[];
  /** Base index of each record, by its start marker's node id. */
  readonly byStart: ReadonlyMap<string, number>;
  /** Base index of each detachable pair. Empty for a capped scan. */
  readonly detachable: ReadonlySet<number>;
  /** Base index of each removed record, mapped to its removal sequence number. */
  readonly removed: Map<number, number>;
}

interface PairView {
  readonly ledger: PairLedger;
  /** Removals at this root: the entries of `ledger.removed` with a lower sequence number. */
  readonly removedCount: number;
  list?: readonly BookmarkRecord[];
  /** One bounded grid read per bookmarked table, including tables without w:tblPr. */
  grids?: ColumnGrids;
}

const pairsByMode = {
  atomic: createRecentRootCache<PairView>(8),
  editable: createRecentRootCache<PairView>(8),
};

let pairScans = 0;

/** @internal Count complete pair scans in tests and action checks. */
export function bookmarkPairScanTestRecorder(): { readonly scans: number; reset(): void } {
  return {
    get scans() {
      return pairScans;
    },
    reset() {
      pairScans = 0;
    },
  };
}

function isRemoved(view: PairView, index: number): boolean {
  const at = view.ledger.removed.get(index);
  return at !== undefined && at < view.removedCount;
}

/** The view's records, with copies recounted when names lost pairs. */
function materialize(view: PairView): readonly BookmarkRecord[] {
  const { base } = view.ledger;
  if (view.removedCount === 0) return base;
  const kept = base.filter((_, index) => !isRemoved(view, index));
  const copies = new Map<string, number>();
  for (const record of kept) {
    const key = bookmarkNameKey(record.name);
    copies.set(key, (copies.get(key) ?? 0) + 1);
  }
  return Object.freeze(
    kept.map((record) => {
      const count = copies.get(bookmarkNameKey(record.name)) ?? 1;
      return count === record.copies ? record : Object.freeze({ ...record, copies: count });
    })
  );
}

function pairView(part: OoxmlPart): PairView {
  const cache = pairsByMode[currentFieldResultsMode()];
  const cached = cache.get(part.root);
  if (cached) return cached;
  const view = scanBookmarkPairs(part);
  cache.set(part.root, view);
  return view;
}

/**
 * The pair a start and end marker form in this part, or undefined when they form none. Reads
 * the cached pairs by start marker, so a removal can check its pair without a list search.
 * `copies` counts the pairs at the last scan.
 *
 * @internal
 */
export function bookmarkPairAt(
  part: OoxmlPart,
  startNodeId: string,
  endNodeId: string
): BookmarkRecord | undefined {
  const view = pairView(part);
  const index = view.ledger.byStart.get(startNodeId);
  if (index === undefined || isRemoved(view, index)) return undefined;
  const record = view.ledger.base[index]!;
  return record.endNodeId === endNodeId ? record : undefined;
}

/** Base indexes of these pairs when each is a distinct detachable pair listed at this root. */
function detachablePairIndexes(view: PairView, startNodeIds: readonly string[]): number[] | null {
  const { ledger } = view;
  const indexes: number[] = [];
  const seen = new Set<number>();
  for (const startNodeId of startNodeIds) {
    const index = ledger.byStart.get(startNodeId);
    if (index === undefined || seen.has(index) || isRemoved(view, index)) return null;
    if (!ledger.detachable.has(index)) return null;
    seen.add(index);
    indexes.push(index);
  }
  return indexes;
}

/**
 * Whether the pairs that start at these markers are distinct, listed in this part, and each
 * detachable: the start is the first marker of its w:id or follows an end of it, and the end is
 * the next marker of that w:id. Removing such pairs pairs no other marker differently
 * (§17.13.6.1), so each removal is the same in any order. False for a capped scan.
 *
 * @internal
 */
export function bookmarkPairsRemovableTogether(
  part: OoxmlPart,
  startNodeIds: readonly string[]
): boolean {
  return detachablePairIndexes(pairView(part), startNodeIds) !== null;
}

/**
 * Record that `after` is `before` without the pairs that start at `startNodeIds`, and has no
 * other change that a pair scan reads. Markers have no width, so every other record keeps its
 * positions. Pairs match by w:id (§17.13.6.1), so removing detachable pairs cannot pair any
 * other marker differently, and every other detachable pair stays detachable. A pair that is
 * not detachable, or a scan that reached the listing cap, leaves `after` to a full scan.
 *
 * @internal
 */
export function retainBookmarkPairsWithout(
  before: OoxmlPart,
  after: OoxmlPart,
  startNodeIds: readonly string[]
): void {
  for (const cache of [pairsByMode.atomic, pairsByMode.editable]) {
    const view = cache.get(before.root);
    if (!view || cache.get(after.root)) continue;
    const indexes = detachablePairIndexes(view, startNodeIds);
    if (!indexes) continue;
    const { ledger } = view;
    // Removals append to one shared map. A second edit of an older root copies its prefix.
    const shared = view.removedCount === ledger.removed.size;
    const next: PairLedger = shared
      ? ledger
      : {
          ...ledger,
          removed: new Map([...ledger.removed].filter(([, at]) => at < view.removedCount)),
        };
    let removedCount = view.removedCount;
    for (const index of indexes) next.removed.set(index, removedCount++);
    cache.set(after.root, { ledger: next, removedCount });
  }
}

// A w:tbl (CT_Tbl, ECMA-376 Part 1 §17.4.37) without markers only
// resolves pending starts at its first w:p (CT_P, §17.3.1.22) and supplies
// its last paragraph for a following end. Reuse those edges across edits.
interface TableEdges {
  readonly depth: number;
  readonly first: OoxmlParagraphNode;
  readonly last: OoxmlParagraphNode;
}
const unmarkedTables = new WeakMap<OoxmlNode, TableEdges>();

// Clearing text keeps every paragraph id and cannot introduce a marker.
// The first edge always has offset zero. The last edge uses the text
// length, so rescan if the edit reached the final paragraph.
export function retainUnmarkedTable(
  before: OoxmlNode,
  after: OoxmlNode,
  cleared: ReadonlySet<string>
): void {
  const edges = unmarkedTables.get(before);
  if (edges && !cleared.has(edges.last.id)) unmarkedTables.set(after, edges);
}

// Keep marker coordinates for removing the actual XML pair. Consumers that
// select text resolve the grid limits separately, without a second part walk.
interface PairedBookmark extends BookmarkRecord {
  readonly columns?: BookmarkColumns;
}

export function hasBookmarkColumns(pair: PairedBookmark): boolean {
  return pair.columns !== undefined;
}

export function bookmarkColumnRange(part: OoxmlPart, pair: PairedBookmark) {
  if (!pair.columns) return undefined;
  const view = pairView(part);
  view.grids ??= { purpose: 'bookmark', tables: new Map() };
  return columnRange(part, pair, pair.columns, view.grids);
}

// A w:gridCol (CT_TblGridCol, §17.4.16) moves with its cells. The
// w:bookmarkStart limits (CT_BookmarkRange, §17.13.6.2) are ordinals,
// not cell ids. Refuse changes that silently assign different cells to
// those ordinals or remove either marker. Ordinary bookmarks are unaffected.
export function affectsColumnBookmark(
  part: OoxmlPart,
  tableId: string,
  affected: (range: ColumnRange, pair: BookmarkRecord) => boolean
): boolean {
  const table = findNode(part, tableId);
  if (!table || table.kind !== 'table' || unmarkedTables.has(table)) return false;
  return listBookmarkPairs(part).some((pair) => {
    if (!hasBookmarkColumns(pair) || tableAncestorOf(part, pair.startNodeId)?.id !== tableId)
      return false;
    const range = bookmarkColumnRange(part, pair);
    // Structural commands must see the actual children, never a flattened grid.
    return (
      range === null ||
      (range !== undefined && (range.table.topology.table !== table || affected(range, pair)))
    );
  });
}

interface OpenStart {
  readonly columns?: BookmarkColumns;
  readonly name: string;
  readonly nodeId: string;
  readonly start: BookmarkPosition | null;
  /** No marker of the w:id precedes this start, or an end does. */
  readonly afterEnd: boolean;
}

/**
 * List the bookmarks of a part in the document order of their starts.
 *
 * @internal Includes each duplicate pair so range edits address only the enclosed markers.
 */
export function listBookmarkPairs(part: OoxmlPart): readonly BookmarkRecord[] {
  const view = pairView(part);
  return (view.list ??= materialize(view));
}

/** One complete walk of the part, bounded by the listing cap and the depth limits. */
function scanBookmarkPairs(part: OoxmlPart): PairView {
  pairScans += 1;
  /** The last visited marker of each w:id, listed or not. */
  const lastMarker = new Map<string, OoxmlNode>();
  let capped = false;
  const open = new Map<string, OpenStart>();
  /** Starts between blocks, waiting for the paragraph that follows them. */
  const pendingStarts: string[] = [];
  const closed: {
    readonly order: number;
    readonly key: string;
    readonly detachable: boolean;
    readonly record: Omit<PairedBookmark, 'copies'>;
  }[] = [];
  const copies = new Map<string, number>();
  const startOrder = new Map<string, number>();
  let order = 0;
  let previous: OoxmlParagraphNode | null = null;
  let table: { first?: OoxmlParagraphNode; marked: boolean } | undefined;
  const previousEnd = (): BookmarkPosition | null =>
    previous && { paragraphId: previous.id, offset: paragraphOffsetIndex(previous).length };

  const openStart = (node: OoxmlNode, at: BookmarkPosition | null): void => {
    if (table) table.marked = true;
    const id = wmlAttribute(node, 'id');
    const before = id === undefined ? undefined : lastMarker.get(id);
    if (id !== undefined) lastMarker.set(id, node);
    if (open.size >= MAX_LISTED_BOOKMARKS || closed.length >= MAX_LISTED_BOOKMARKS) {
      capped = true;
      return;
    }
    const name = wmlAttribute(node, 'name');
    if (id === undefined || name === undefined) return;
    if (name.length === 0 || name.length > MAX_LISTED_NAME_LENGTH) return;
    if (open.has(id)) return;
    const columns = table && node.kind === 'bookmarkStart' ? bookmarkColumns(node) : undefined;
    const afterEnd = before === undefined || before.kind === 'bookmarkEnd';
    open.set(id, { name, nodeId: node.id, start: at, afterEnd, columns });
    startOrder.set(id, order++);
    if (at === null) pendingStarts.push(id);
  };

  const closeEnd = (node: OoxmlNode, at: BookmarkPosition | null): void => {
    const id = wmlAttribute(node, 'id');
    if (id === undefined) return;
    if (table) table.marked = true;
    const before = lastMarker.get(id);
    lastMarker.set(id, node);
    const started = open.get(id);
    if (!started) return;
    open.delete(id);
    const detachable = started.afterEnd && before?.id === started.nodeId;
    const start = started.start ?? at;
    const end = at ?? started.start;
    if (!start || !end) return;
    const key = bookmarkNameKey(started.name);
    copies.set(key, (copies.get(key) ?? 0) + 1);
    closed.push({
      order: startOrder.get(id) ?? 0,
      key,
      detachable,
      record: {
        name: started.name,
        hidden: isHiddenBookmarkName(started.name),
        markerId: id,
        ...(started.columns ? { columns: started.columns } : {}),
        start,
        end,
        startNodeId: started.nodeId,
        endNodeId: node.id,
      },
    });
  };

  const resolvePending = (at: BookmarkPosition): void => {
    for (const id of pendingStarts.splice(0)) {
      const started = open.get(id);
      if (started && started.start === null) open.set(id, { ...started, start: at });
    }
  };

  const visitParagraph = (paragraph: OoxmlParagraphNode): void => {
    if (table) table.first ??= paragraph;
    if (pendingStarts.length) resolvePending({ paragraphId: paragraph.id, offset: 0 });
    // Both markers require w:id (CT_Bookmark, §17.13.6.2 and
    // CT_MarkupRange, §17.13.6.1). Reuse the paragraph scan from layout.
    if (!(paragraphContentFlags(paragraph) & DESCENDANT_ID)) {
      previous = paragraph;
      return;
    }
    const positionOf = (marker: OoxmlNode): BookmarkPosition => ({
      paragraphId: paragraph.id,
      offset: bookmarkMarkerOffset(paragraph, marker) ?? 0,
    });
    const walk = (node: OoxmlNode, depth: number): void => {
      if (node.kind === 'textValue' || depth > MAX_INLINE_CONTAINER_DEPTH) return;
      if (node.kind === 'bookmarkStart') return openStart(node, positionOf(node));
      if (node.kind === 'bookmarkEnd') return closeEnd(node, positionOf(node));
      // A text box's paragraphs are paragraphs of their own, with their own offsets.
      if (node.kind === 'paragraph') return visitParagraph(node);
      for (const child of node.children) walk(child, depth + 1);
    };
    for (const child of paragraph.children) walk(child, 0);
    previous = paragraph;
  };

  const visitBlock = (node: OoxmlNode, depth: number): void => {
    if (node.kind === 'textValue' || depth > MAX_BLOCK_DEPTH) return;
    if (node.kind === 'paragraph') return visitParagraph(node);
    if (node.kind === 'bookmarkStart') return openStart(node, null);
    if (node.kind === 'bookmarkEnd') return closeEnd(node, previousEnd());
    if (node.kind === 'table' && !table) {
      const edges = unmarkedTables.get(node);
      if (edges?.depth === depth) {
        if (pendingStarts.length) resolvePending({ paragraphId: edges.first.id, offset: 0 });
        previous = edges.last;
        return;
      }
      table = { marked: false };
      visitChildren(node, depth);
      if (!table.marked && table.first && previous) {
        unmarkedTables.set(node, { depth, first: table.first, last: previous });
      }
      table = undefined;
      return;
    }
    visitChildren(node, depth);
  };
  const visitChildren = ({ children }: OoxmlElement, depth: number): void => {
    for (let index = 0; index < children.length; index += 1)
      visitBlock(children[index]!, depth + 1);
  };

  visitBlock(part.root, 0);
  // Starts that no paragraph followed close against the last paragraph in the part.
  if (pendingStarts.length && previous) resolvePending(previousEnd()!);
  closed.sort((a, b) => a.order - b.order);
  const pairs = Object.freeze(
    closed.map(({ record, key }) =>
      Object.freeze({
        ...record,
        start: Object.freeze(record.start),
        end: Object.freeze(record.end),
        copies: copies.get(key) ?? 1,
      })
    )
  );
  // A capped scan dropped starts that a removal could expose, so nothing derives from it.
  const detachable = new Set<number>();
  if (!capped) closed.forEach((entry, index) => entry.detachable && detachable.add(index));
  const byStart = new Map(pairs.map((record, index) => [record.startNodeId, index]));
  return {
    ledger: { base: pairs, byStart, detachable, removed: new Map() },
    removedCount: 0,
    list: pairs,
  };
}

/** List each name once, using its first marker pair in document order. @public */
export function listBookmarks(part: OoxmlPart): readonly BookmarkRecord[] {
  const seen = new Set<string>();
  return Object.freeze(
    listBookmarkPairs(part).filter((record) => {
      const key = bookmarkNameKey(record.name);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
  );
}
