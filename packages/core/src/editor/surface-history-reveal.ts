// Where undo and redo show their change.
//
// A history step restores the selection its edit was made from. The view must keep that
// change in sight, but it must not move when the change is already on screen. So the unit of
// "in sight" is the body block that holds the restored selection: a paragraph, or a whole
// table (`w:tbl`, CT_Tbl, ECMA-376 Part 1, 17.4.37), which can run across several pages.

import { paragraphIndexIn } from '../layout/document-order.ts';
import { fragmentParagraphs } from '../layout/line-segments.ts';
import { caretAt, type SemanticSelection } from '../layout/semantic-interaction.ts';
import type {
  BlockFragmentRecord,
  SemanticLayout,
  TextMeasurer,
} from '../layout/semantic-records.ts';
import { clampedToDocument, type UnplacedParagraphLength } from './surface-selection-ops.ts';
import { storyContentBox } from './surface-story-geometry.ts';
import { findNode } from '../store/index.ts';
import type { OoxmlNode, OoxmlPart } from '../store/package/ooxml-tree.ts';

/** A vertical band of the pages, in content space (points, before the zoom scale). */
export interface ContentBand {
  readonly top: number;
  readonly height: number;
}

function holds(fragment: BlockFragmentRecord, paragraphId: string): boolean {
  if (fragment.kind === 'paragraph') return fragmentParagraphs(fragment).includes(paragraphId);
  return fragment.rows.some((row) =>
    row.cells.some((cell) => cell.blocks.some((block) => holds(block, paragraphId)))
  );
}

/**
 * The bands of the body block that holds `paragraphId`, one per page fragment, in page order.
 * Empty when the paragraph is not in the body flow, such as a header, a footer, or a note.
 */
export function bodyBlockBands(layout: SemanticLayout, paragraphId: string): ContentBand[] {
  // A table splits into one fragment per page, and only some of them hold the paragraph.
  const keyOf = (fragment: BlockFragmentRecord) =>
    fragment.kind === 'paragraph' ? `p:${fragment.paragraphId}` : `t:${fragment.tableId}`;
  let key: string | null = null;
  for (const page of layout.pages) {
    const found = page.fragments.find((fragment) => holds(fragment, paragraphId));
    if (found) {
      key = keyOf(found);
      break;
    }
  }
  const bands: ContentBand[] = [];
  if (key === null) return bands;
  for (const page of layout.pages) {
    for (const fragment of page.fragments) {
      if (keyOf(fragment) !== key) continue;
      bands.push({ top: page.contentBox.y + fragment.box.y, height: fragment.box.height });
    }
  }
  return bands;
}

function paragraphIdsIn(node: OoxmlNode): string[] {
  const ids: string[] = [];
  const pending: OoxmlNode[] = [node];
  while (pending.length) {
    const next = pending.pop()!;
    if (next.kind === 'textValue') continue;
    if (next.kind === 'paragraph') ids.push(next.id);
    for (let index = next.children.length - 1; index >= 0; index -= 1) {
      pending.push(next.children[index]!);
    }
  }
  return ids;
}

/**
 * The selection that a table edit records for undo and redo when the caret is outside that
 * table: a caret at the start of the table. A border drag or a hover control edits a table
 * without a caret in it, and its undo then shows the table, not the caret elsewhere. Null when
 * the selection is already in the table, or the table is not in `part`.
 */
export function tableHistorySelection(
  part: OoxmlPart,
  tableId: string,
  selection: SemanticSelection
): SemanticSelection | null {
  const table = findNode(part, tableId);
  if (!table || table.kind === 'textValue') return null;
  const ids = paragraphIdsIn(table);
  const first = ids[0];
  if (!first) return null;
  if (ids.includes(selection.anchor.paragraphId) && ids.includes(selection.head.paragraphId))
    return null;
  const caret = { paragraphId: first, offset: 0 };
  return { anchor: caret, head: caret };
}

/**
 * The table caret that a table command records for undo, while the command commits. Only a
 * table in the caret's own story counts: a step restores a selection in one part. Computed
 * once per table, revision, and selection, because one history save reads it several times.
 */
export function createHistoryTableCaret(deps: {
  revision(): number;
  selection(): SemanticSelection;
  partOf(nodeId: string): OoxmlPart | undefined;
  defaultPart(): OoxmlPart;
}): {
  /** Set the table that the committing command edits; returns the previous one. */
  swap(tableId: string | null): string | null;
  caret(): SemanticSelection | null;
} {
  let tableId: string | null = null;
  let memo: {
    readonly tableId: string;
    readonly revision: number;
    readonly selection: SemanticSelection;
    readonly caret: SemanticSelection | null;
  } | null = null;
  return {
    swap(next) {
      const previous = tableId;
      tableId = next;
      return previous;
    },
    caret() {
      if (!tableId) return null;
      const revision = deps.revision();
      const selection = deps.selection();
      if (memo?.tableId === tableId && memo.revision === revision && memo.selection === selection)
        return memo.caret;
      const part = deps.partOf(selection.head.paragraphId) ?? deps.defaultPart();
      const caret =
        deps.partOf(tableId) === part ? tableHistorySelection(part, tableId, selection) : null;
      memo = { tableId, revision, selection, caret };
      return caret;
    },
  };
}

/**
 * The endpoint of a selection that comes first in the story's paragraph order. A selection in
 * one paragraph needs no lookup. Both ends name the same paragraph. Other selections
 * use the same position index (`paragraphIndexIn`) as the other readers of this order.
 * Paragraphs are w:p (CT_P, ECMA-376 Part 1, 17.3.1.22).
 */
export function selectionStart(
  order: readonly string[],
  selection: SemanticSelection
): SemanticSelection['head'] {
  const { anchor, head } = selection;
  if (anchor.paragraphId === head.paragraphId) return anchor;
  return paragraphIndexIn(order, anchor.paragraphId) <= paragraphIndexIn(order, head.paragraphId)
    ? anchor
    : head;
}

/** Whether any band shows in the scroller, at `scale` pixels per point below `offsetTop`. */
export function bandsOnScreen(
  bands: readonly ContentBand[],
  scroller: HTMLElement,
  scale: number,
  offsetTop: number
): boolean {
  const viewTop = scroller.scrollTop;
  const viewBottom = viewTop + scroller.clientHeight;
  return bands.some((band) => {
    const top = band.top * scale + offsetTop;
    return top < viewBottom && top + band.height * scale > viewTop;
  });
}

/** The selection mark a history step records: a range in one paragraph, or a selection. */
export type HistoryMark =
  | { readonly paragraphId: string; readonly start: number; readonly end: number }
  | SemanticSelection;

/**
 * The selection a history step restores in the story being edited, whose paragraphs are
 * `order`. `inStory` is false when the mark names no paragraph of that story, such as a header
 * edit undone from the body. The reader's own selection then stays, clamped to the restored
 * tree, instead of a fallback at the start of the story, and the view does not move. A shared
 * session, or a mark that leaves the story at one end, clamps the mark to the story.
 */
export function historySelectionIn(
  layout: SemanticLayout,
  order: readonly string[],
  mark: HistoryMark | null,
  current: SemanticSelection,
  shared: boolean,
  unplaced?: UnplacedParagraphLength
): { readonly selection: SemanticSelection; readonly inStory: boolean } {
  const restored: SemanticSelection | null =
    mark === null || 'anchor' in mark
      ? mark
      : {
          anchor: { paragraphId: mark.paragraphId, offset: mark.start },
          head: { paragraphId: mark.paragraphId, offset: mark.end },
        };
  // Commands without selection metadata still need a caret within the restored tree.
  if (!restored)
    return { selection: clampedToDocument(layout, order, current, unplaced), inStory: true };
  // A body w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) past the laid-out prefix of an opening is
  // still in the story. Without this, undo after a jump moved the caret to the story start.
  const inOrder = (id: string) =>
    paragraphIndexIn(order, id) >= 0 || (unplaced !== undefined && unplaced(id) !== null);
  // The same paragraph can hold both ends of a selection.
  const anchorIn = inOrder(restored.anchor.paragraphId);
  const headIn =
    restored.head.paragraphId === restored.anchor.paragraphId
      ? anchorIn
      : inOrder(restored.head.paragraphId);
  if (!anchorIn && !headIn)
    return { selection: clampedToDocument(layout, order, current, unplaced), inStory: false };
  const local = !shared && anchorIn && headIn;
  return {
    selection: local ? restored : clampedToDocument(layout, order, restored, unplaced),
    inStory: true,
  };
}

/**
 * The band of the caret at `head` in an open header, footer, or note, in content space, on the
 * page `preferredPageIndex` names when the story repeats on several pages. Null when layout
 * does not place the head.
 */
export function storyCaretBand(
  layout: SemanticLayout,
  head: SemanticSelection['head'],
  preferredPageIndex: number | undefined,
  measurer: TextMeasurer
): ContentBand | null {
  const caret = caretAt(layout, head, {
    measurer,
    ...(preferredPageIndex !== undefined ? { preferredPageIndex } : {}),
  });
  const page = caret && layout.pages.find((entry) => entry.index === caret.pageIndex);
  if (!caret || !page) return null;
  return { top: storyContentBox(page, head.paragraphId).y + caret.y, height: caret.height };
}
