// List numbers that tracked changes move, in All Markup.
//
// A tracked deletion of a paragraph mark (`w:del`, CT_TrackChange, ECMA-376 Part 1
// §17.13.5.15, in `w:pPr/w:rPr`, CT_ParaRPr, §17.3.1.29) joins the paragraph to the next one
// when it is accepted. A deleted list paragraph then has no number, and each later item of its
// list moves up one. An inserted mark (§17.13.5.20) and a move (§17.13.5.21, §17.13.5.26) move
// numbers in the same way. So does a tracked change to a paragraph's own `w:numPr` (CT_NumPr,
// §17.3.1.19, in `w:pPrChange`, §17.13.5.29), but that paragraph shows its new marker plain,
// because that change shows as formatting.
//
// The standard does not say how a view that shows the changes shows these numbers. All Markup
// shows the number of the Original view struck, then the number of the Proposed view
// underlined: `c.a.`. The All Markup walk counts every paragraph it shows, so its own number is in neither
// view. This module counts the body's lists in both views and gives each All Markup item the
// `w:lvlText` (CT_LevelText, §17.9.11) text of those numbers. Header, footer, and note stories
// keep their own walk. The walk reads table cells in their stored form in every view (see
// `walkStoryParagraphs`), so a change inside a cell, or a tracked row, moves no number yet.

import type { OoxmlElement, OoxmlNode, OoxmlPart } from '@docx-editor.dev/core/store';
import { WML_NAMESPACE_URI } from '../store/package/ooxml-shared.ts';
import { holdsRevisionContainer } from '../store/store/revision-container-presence.ts';
import { carryListMarkerSource } from './cell-list-marker.ts';
import { framedTokenJoin } from './framed-token.ts';
import { markerComplexStyle, rememberMarkerComplexStyle } from './list-marker-complex-face.ts';
import { carryListItemShape, registerListGeometry } from './list-marker-reuse.ts';
import { copyListItemsWithListNum } from './list-resolve-listnum.ts';
import { viewListItems, type ResolvedListItem } from './list-resolve.ts';
import {
  holdsInsertedMark,
  rememberViewNumber,
  type ListMarkerChangeRecord,
} from './list-view-number.ts';
import type { NumberingIndex } from './numbering-index.ts';
import {
  numberingParagraphProperties,
  withNumberingParagraphProperties,
} from './numbering-paragraph-properties.ts';
import {
  paragraphMarkRevisionsOf,
  type RevisionAuthorFilter,
  type RevisionDisplayMode,
} from './revision-projection.ts';
import type { TextMeasurer } from './semantic-records.ts';
import type { StyleCascadeTable } from './style-cascade.ts';
import { storyBlocks } from './story-roots.ts';

/** The inputs of the body's own list walk, which the two views count with too. */
interface ListWalkInputs {
  /** Items a caller resolved itself, which no view can recount. */
  readonly listItems?: ReadonlyMap<string, ResolvedListItem>;
  readonly numberingIndex?: NumberingIndex;
  readonly styleCascade?: StyleCascadeTable;
  readonly isFontAvailable?: (family: string) => boolean;
  readonly measurer?: TextMeasurer;
}

export interface TrackedListNumbersContext {
  readonly part: OoxmlPart;
  readonly displayMode: RevisionDisplayMode;
  readonly authorFilter: RevisionAuthorFilter | undefined;
  /** The All Markup blocks the body's walk counted. */
  readonly blocks: readonly OoxmlElement[];
  /** The layout session, which keeps each view's walk for the next pass. */
  readonly session: object | undefined;
}

/** Whether a paragraph's mark, or its own properties, is a tracked change. */
function paragraphChangesItsPlace(paragraph: OoxmlElement): boolean {
  if (paragraphMarkRevisionsOf(paragraph).length) return true;
  const pPr = paragraph.children.find((child) => child.kind === 'paragraphProperties');
  return (
    pPr !== undefined &&
    pPr.kind !== 'textValue' &&
    pPr.children.some(
      (child) =>
        child.kind !== 'textValue' &&
        child.localName === 'pPrChange' &&
        child.namespaceUri === WML_NAMESPACE_URI
    )
  );
}

const movingContainers = new WeakMap<OoxmlElement, boolean>();

/**
 * Whether `node` holds a change that can move a list number. Text changes cannot, and a table
 * cannot, because the views read cells as stored.
 */
function movesListNumbers(node: OoxmlNode): boolean {
  if (node.kind === 'textValue' || node.kind === 'table') return false;
  if (node.kind === 'paragraph') return paragraphChangesItsPlace(node);
  if (!holdsRevisionContainer(node)) return false;
  let known = movingContainers.get(node);
  if (known === undefined) {
    known = node.children.some(movesListNumbers);
    movingContainers.set(node, known);
  }
  return known;
}

/** {@link movesListNumbers} for a story, per blocks array. */
const movingStories = new WeakMap<readonly OoxmlElement[], boolean>();

function storyMovesListNumbers(blocks: readonly OoxmlElement[]): boolean {
  let moves = movingStories.get(blocks);
  if (moves === undefined) {
    moves = blocks.some(movesListNumbers);
    movingStories.set(blocks, moves);
  }
  return moves;
}

/** Each session's memo owners for the two view walks. */
const viewOwners = new WeakMap<object, { readonly original: object; readonly proposed: object }>();

function viewOwnersOf(session: object | undefined) {
  if (!session) return undefined;
  let owners = viewOwners.get(session);
  if (!owners) viewOwners.set(session, (owners = { original: {}, proposed: {} }));
  return owners;
}

interface TrackedListNumbers {
  readonly listItems: ReadonlyMap<string, ResolvedListItem>;
  readonly original: ReadonlyMap<string, ResolvedListItem> | undefined;
  readonly proposed: ReadonlyMap<string, ResolvedListItem> | undefined;
  readonly result: ReadonlyMap<string, ResolvedListItem>;
}

/** The last result per All Markup item map, so a pass that changed no number keeps its map. */
const lastResults = new WeakMap<ReadonlyMap<string, ResolvedListItem>, TrackedListNumbers>();

/**
 * `resolved` with each All Markup list item that tracked changes move replaced by one that
 * shows the numbers of the Original and Proposed views. Returns `resolved` itself in the other
 * views, for a story without tracked changes, and when no number moves.
 */
export function withTrackedListNumbers<T extends ListWalkInputs>(
  resolved: T,
  inputs: ListWalkInputs,
  context: TrackedListNumbersContext
): T {
  const listItems = resolved.listItems;
  if (context.displayMode !== 'all-markup' || inputs.listItems || !listItems?.size) return resolved;
  if (!storyMovesListNumbers(context.blocks)) return resolved;
  const owners = viewOwnersOf(context.session);
  const view = (mode: RevisionDisplayMode, owner: object | undefined) =>
    viewListItems(
      inputs,
      storyBlocks(
        context.part,
        mode,
        context.authorFilter,
        inputs.styleCascade,
        inputs.numberingIndex
      ),
      owner
    );
  const original = view('original', owners?.original);
  const proposed = view('proposed', owners?.proposed);
  const last = lastResults.get(listItems);
  const result =
    last && last.original === original && last.proposed === proposed
      ? last.result
      : changedListItems(listItems, original, proposed);
  lastResults.set(listItems, { listItems, original, proposed, result });
  if (result === listItems) return resolved;
  // Only a session keys layout on marker geometry: it relabels the markers it reuses.
  if (context.session) registerListGeometry(result, resolved.measurer);
  return { ...resolved, listItems: result };
}

/** `listItems` with the items whose shown number moves replaced, or itself when none moves. */
function changedListItems(
  listItems: ReadonlyMap<string, ResolvedListItem>,
  original: ReadonlyMap<string, ResolvedListItem> | undefined,
  proposed: ReadonlyMap<string, ResolvedListItem> | undefined
): ReadonlyMap<string, ResolvedListItem> {
  let result: Map<string, ResolvedListItem> | null = null;
  for (const [id, item] of listItems) {
    const shown = shownItem(item, original?.get(id), proposed?.get(id));
    if (shown === item) continue;
    // A copy keeps the LISTNUM values the walk recorded for the map.
    result ??= copyListItemsWithListNum(listItems);
    result.set(id, shown);
  }
  return result ?? listItems;
}

/** The number a view shows, or undefined for none. */
function viewNumber(item: ResolvedListItem | undefined): string | undefined {
  return item && item.markerText.length > 0 ? item.markerText : undefined;
}

/**
 * The item that shows `item`'s numbers in the two views. When both views give the paragraph
 * the same number, it shows that number without a change. A paragraph neither view numbers,
 * whose mark is both inserted and deleted, keeps the All Markup number.
 */
function shownItem(
  item: ResolvedListItem,
  original: ResolvedListItem | undefined,
  proposed: ResolvedListItem | undefined
): ResolvedListItem {
  if (item.picBullet || original?.picBullet || proposed?.picBullet) return item;
  // A tracked `w:numPr` change on the paragraph itself, not a number that moved.
  const ownNumberingChanged = original
    ? proposed !== undefined &&
      (original.numId !== proposed.numId || original.ilvl !== proposed.ilvl)
    : proposed !== undefined && !holdsInsertedMark(item);
  if (ownNumberingChanged) return item;
  const removed = viewNumber(original);
  const added = viewNumber(proposed);
  if (removed === added) {
    return removed === undefined || removed === item.markerText
      ? item
      : derivedItem(item, removed, null);
  }
  const change = {
    ...(removed === undefined ? {} : { removed }),
    ...(added === undefined ? {} : { added }),
  };
  return derivedItem(item, (removed ?? '') + (added ?? ''), change);
}

/** Per All Markup item, its last derived item, so a number that stays keeps its item. */
const derivedItems = new WeakMap<
  ResolvedListItem,
  { readonly key: string; readonly derived: ResolvedListItem }
>();

function derivedItem(
  item: ResolvedListItem,
  markerText: string,
  change: ListMarkerChangeRecord | null
): ResolvedListItem {
  const key = framedTokenJoin([markerText, change?.removed ?? '', change?.added ?? '']);
  const cached = derivedItems.get(item);
  if (cached?.key === key) return cached.derived;
  const derived: ResolvedListItem = {
    ...item,
    markerText,
    cacheToken: framedTokenJoin([item.cacheToken, 'view-number', key]),
  };
  // What the walk recorded beside the item: its counter and level properties, its
  // right-to-left face, the numbering's paragraph properties, and the shape layout keys read.
  carryListMarkerSource(item, derived);
  rememberMarkerComplexStyle(derived, markerComplexStyle(item));
  withNumberingParagraphProperties(derived, numberingParagraphProperties(item));
  carryListItemShape(item, derived);
  rememberViewNumber(derived, change);
  derivedItems.set(item, { key, derived });
  return derived;
}
