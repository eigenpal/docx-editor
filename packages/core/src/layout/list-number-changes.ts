import { knownToOmit, MARK_CHANGE } from '../store/package/paragraph-content-flags.ts';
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
// keep their own walk. Every view reads a cell's paragraph marks, and tracked rows, as stored
// (see `walkStoryParagraphs`), so they move no number yet. A cell paragraph's tracked
// properties do.

import type { OoxmlElement, OoxmlNode, OoxmlPart } from '@docx-editor.dev/core/store';
import { WML_NAMESPACE_URI } from '../store/package/ooxml-shared.ts';
import { revisionMarkupStyle, type ResolvedRevisionMarkup } from '../contracts/revision-markup.ts';
import { carryListMarkerSource, listItemNumberSource } from './cell-list-marker.ts';
import { framedTokenJoin } from './framed-token.ts';
import { listCountingBlocks } from './hidden-paragraph-mark.ts';
import { markerComplexStyle, rememberMarkerComplexStyle } from './list-marker-complex-face.ts';
import { carryListItemShape, registerListGeometry } from './list-marker-reuse.ts';
import { copyListItemsWithListNum } from './list-resolve-listnum.ts';
import { viewListItems, type ResolvedListItem } from './list-resolve.ts';
import {
  markRevisionsOf,
  ownRevisionsOf,
  rememberViewNumber,
  viewNumberText,
  type ViewNumber,
  type ViewNumberSide,
} from './list-view-number-state.ts';
import type { NumberingIndex } from './numbering-index.ts';
import {
  numberingParagraphProperties,
  withNumberingParagraphProperties,
} from './numbering-paragraph-properties.ts';
import {
  paragraphMarkRevisionsOf,
  revisionMarkupVisible,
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
  /** The blocks of `blocks` that the pass lays out. */
  readonly laidOut: readonly OoxmlElement[];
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

/** Per paragraph and container: whether it holds a change that can move a list number. */
const movingNodes = new WeakMap<OoxmlElement, boolean>();

/**
 * Whether `node` holds a change that can move a list number. Text changes cannot. A table can:
 * the views read a cell's paragraph marks as stored, but they apply a cell paragraph's tracked
 * properties (`w:pPrChange`), which can number it or take its number away.
 *
 * A tracked paragraph mark and a `w:pPrChange` both sit in `w:pPr`, so the check never reads a
 * paragraph's content. Nodes are immutable, so each is read once: after an edit, the check reads
 * the nodes the edit replaced and looks up the rest.
 */
function movesListNumbers(node: OoxmlNode): boolean {
  if (node.kind === 'textValue') return false;
  let known = movingNodes.get(node);
  if (known === undefined) {
    if (knownToOmit(node, MARK_CHANGE)) return false;
    known =
      node.kind === 'paragraph'
        ? paragraphChangesItsPlace(node)
        : node.children.some(movesListNumbers);
    movingNodes.set(node, known);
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
  readonly filter: RevisionAuthorFilter | undefined;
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
  // The count reads the paragraphs a hidden mark takes out of the flow, so the check does too.
  if (!storyMovesListNumbers(listCountingBlocks(context.blocks))) return resolved;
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
  const filter = context.authorFilter;
  const last = lastResults.get(listItems);
  const result =
    last &&
    last.original === original &&
    last.proposed === proposed &&
    sameFilter(last.filter, filter)
      ? last.result
      : changedListItems(listItems, original, proposed, filter);
  lastResults.set(listItems, { listItems, original, proposed, filter, result });
  if (result === listItems) return resolved;
  // Only a session keys layout on marker geometry: it relabels the markers it reuses.
  if (context.session) {
    registerListGeometry(
      result,
      resolved.measurer,
      context.laidOut === context.blocks
        ? undefined
        : { blocks: context.laidOut, styleCascade: inputs.styleCascade }
    );
  }
  return { ...resolved, listItems: result };
}

/** Whether two filters show the same revisions with the same markup settings. */
const sameFilter = (a: RevisionAuthorFilter | undefined, b: RevisionAuthorFilter | undefined) =>
  a === b || (a?.cacheKey === b?.cacheKey && a?.revisionMarkup === b?.revisionMarkup);

/** `listItems` with the items whose shown number moves replaced, or itself when none moves. */
function changedListItems(
  listItems: ReadonlyMap<string, ResolvedListItem>,
  original: ReadonlyMap<string, ResolvedListItem> | undefined,
  proposed: ReadonlyMap<string, ResolvedListItem> | undefined,
  filter: RevisionAuthorFilter | undefined
): ReadonlyMap<string, ResolvedListItem> {
  let result: Map<string, ResolvedListItem> | null = null;
  for (const [id, item] of listItems) {
    const shown = shownItem(item, original?.get(id), proposed?.get(id), filter);
    if (shown === item) continue;
    // A copy keeps the LISTNUM values the walk recorded for the map.
    result ??= copyListItemsWithListNum(listItems);
    result.set(id, shown);
  }
  return result ?? listItems;
}

/** The number a view shows, with its counter, or undefined for none. */
function viewSide(item: ResolvedListItem | undefined): ViewNumberSide | undefined {
  if (!item || item.markerText.length === 0) return undefined;
  const source = listItemNumberSource(item);
  return source ? { text: item.markerText, source } : { text: item.markerText };
}

/**
 * `side` as revision markup shows it (CT_TrackChange marks, §17.13.5): hidden, a `^` or `#`
 * in its place, in bold or italic, or itself. Other marks are lines and colors that paint draws.
 */
function markedSide(
  side: ViewNumberSide | undefined,
  kind: 'delete' | 'moveFrom' | 'insert' | 'moveTo',
  markup: ResolvedRevisionMarkup | undefined
): ViewNumberSide | undefined {
  if (!side || !markup) return side;
  const mark = revisionMarkupStyle(markup, kind).mark;
  if (mark === 'hidden') return undefined;
  if (mark === 'caret' || mark === 'pound')
    return { text: mark === 'caret' ? '^' : '#', replaced: true };
  // Bold and italic change the face, so layout measures and places the side in it.
  return mark === 'bold' || mark === 'italic' ? { ...side, emphasis: mark } : side;
}

/** Whether the view marks a tracked change to `item`'s own paragraph mark or numbering. */
function ownChangeShows(item: ResolvedListItem, filter: RevisionAuthorFilter | undefined): boolean {
  return ownRevisionsOf(item).some((own) => revisionMarkupVisible(own, 'all-markup', filter));
}

/**
 * The item that shows `item`'s numbers in the two views. When both views give the paragraph
 * the same number, it shows that number without a change. A paragraph neither view numbers,
 * whose mark is both inserted and deleted, keeps the All Markup number. With
 * `markRenumberedListItems` off, an item without its own change shows its Proposed number plain.
 */
function shownItem(
  item: ResolvedListItem,
  original: ResolvedListItem | undefined,
  proposed: ResolvedListItem | undefined,
  filter: RevisionAuthorFilter | undefined
): ResolvedListItem {
  if (item.picBullet) return item;
  // Revision markup settings can replace or hide a removed number (`deletions.mark`).
  const markup = filter?.revisionMarkup;
  const marks = markRevisionsOf(item);
  const added = viewSide(proposed);
  // A tracked `w:numPr` change on the paragraph itself, not a number that moved. It shows as
  // formatting, so the paragraph shows its Proposed number without marks.
  const ownNumberingChanged = original
    ? proposed !== undefined &&
      (original.numId !== proposed.numId || original.ilvl !== proposed.ilvl)
    : proposed !== undefined && !marks?.insertion;
  if (ownNumberingChanged) return proposed?.picBullet ? item : single(item, added);
  // A picture bullet has no number to strike or underline.
  if (original?.picBullet || proposed?.picBullet) return item;
  const removed = viewSide(original);
  if (removed?.text === added?.text) return single(item, removed);
  if (
    markup?.markRenumberedListItems === false &&
    removed &&
    added &&
    !ownChangeShows(item, filter)
  )
    return single(item, added);
  // A number that only moved shows as a deletion and an insertion with no author.
  const shownRemoved = markedSide(removed, marks?.removal ?? 'delete', markup);
  const shownAdded = markedSide(added, marks?.insertion ?? 'insert', markup);
  return derivedItem(item, {
    change: true,
    ...(shownRemoved ? { removed: shownRemoved } : {}),
    ...(shownAdded ? { added: shownAdded } : {}),
  });
}

/** `item` showing the one number `side`, or `item` itself when it already shows it. */
function single(item: ResolvedListItem, side: ViewNumberSide | undefined): ResolvedListItem {
  return !side || side.text === item.markerText
    ? item
    : derivedItem(item, { change: false, added: side });
}

/** Per All Markup item, its last derived item, so a number that stays keeps its item. */
const derivedItems = new WeakMap<
  ResolvedListItem,
  { readonly key: string; readonly derived: ResolvedListItem }
>();

function derivedItem(item: ResolvedListItem, view: ViewNumber): ResolvedListItem {
  const markerText = viewNumberText(view);
  const key = framedTokenJoin([
    view.change ? 'change' : 'single',
    view.removed?.text ?? '',
    view.removed?.emphasis ?? '',
    view.added?.text ?? '',
    view.added?.emphasis ?? '',
  ]);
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
  rememberViewNumber(derived, view);
  derivedItems.set(item, { key, derived });
  return derived;
}
