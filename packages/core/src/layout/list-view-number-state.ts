// What an All Markup list item shows when tracked changes move its number.
//
// The record lives beside the item, because `ResolvedListItem` is public. Marker geometry,
// table cells, and the relabel of reused pages read it, so it has no layout imports.

import type { OoxmlElement } from '@docx-editor.dev/core/store';
import type { FullContextNumberSource } from './list-counters.ts';
import type { ResolvedListItem } from './list-resolve.ts';
import type { ListMarkerChangeRecord } from './list-view-number.ts';
import { withRevisionMarkupEmphasis } from './revision-markup-style.ts';
import { paragraphMarkRevisionsOf } from './revision-projection.ts';
import type { ResolvedRunStyle } from './run-style.ts';

/** One number a revision view gives the paragraph. */
export interface ViewNumberSide {
  readonly text: string;
  /** The view's counter, so a table cell can say the number in its own language. */
  readonly source?: FullContextNumberSource;
  /** True when revision markup replaced the number with a mark, such as `^` or `#`. */
  readonly replaced?: boolean;
  /** The face revision markup draws the number in, when it sets one. */
  readonly emphasis?: 'bold' | 'italic';
}

/**
 * The numbers an item shows. With `change`, the Original number (`removed`) then the Proposed
 * number (`added`). Without it, one number that both views agree on, in `added`.
 */
export interface ViewNumber {
  readonly change: boolean;
  readonly removed?: ViewNumberSide;
  readonly added?: ViewNumberSide;
}

const viewNumbers = new WeakMap<ResolvedListItem, ViewNumber>();
const changeRecords = new WeakMap<ViewNumber, ListMarkerChangeRecord>();

/** Record that `item` shows the numbers of the revision views. */
export function rememberViewNumber(item: ResolvedListItem, view: ViewNumber): void {
  viewNumbers.set(item, view);
}

/** The numbers `item` shows, or undefined for an item that shows its own counter. */
export function viewNumberOf(item: ResolvedListItem): ViewNumber | undefined {
  return viewNumbers.get(item);
}

/** Give `to`, a copy of `from` with another face, the numbers `from` shows. */
export function carryViewNumber(from: ResolvedListItem, to: ResolvedListItem): void {
  const view = viewNumbers.get(from);
  if (view) viewNumbers.set(to, view);
}

/** Whether `item` shows the numbers of the revision views rather than its own counter. */
export function showsViewNumber(item: ResolvedListItem): boolean {
  return viewNumbers.has(item);
}

/** The marker text of `view`: its sides in logical order. */
export function viewNumberText(view: ViewNumber): string {
  return (view.removed?.text ?? '') + (view.added?.text ?? '');
}

/** The two numbers `item` shows, or undefined for a marker that shows one. */
export function listNumberChangeOf(item: ResolvedListItem): ListMarkerChangeRecord | undefined {
  const view = viewNumbers.get(item);
  if (!view?.change) return undefined;
  let record = changeRecords.get(view);
  if (!record) {
    record = {
      ...(view.removed ? { removed: view.removed.text } : {}),
      ...(view.added ? { added: view.added.text } : {}),
    };
    changeRecords.set(view, record);
  }
  return record;
}

/** The face one side of `item`'s changed number draws in: `style`, or its revision emphasis. */
export function changeSideStyle(
  item: ResolvedListItem,
  side: keyof ListMarkerChangeRecord,
  style: ResolvedRunStyle
): ResolvedRunStyle {
  const emphasis = viewNumbers.get(item)?.[side]?.emphasis;
  return emphasis ? withRevisionMarkupEmphasis(style, emphasis) : style;
}

/** The tracked revisions of an item's own paragraph mark, by side. */
export interface MarkRevisionKinds {
  readonly removal?: 'delete' | 'moveFrom';
  readonly insertion?: 'insert' | 'moveTo';
}

const markRevisionKinds = new WeakMap<ResolvedListItem, MarkRevisionKinds>();

/** Notes the revisions of the mark of `paragraph`, numbered by `item`. */
export function rememberMarkRevisions(item: ResolvedListItem, paragraph: OoxmlElement): void {
  let removal: MarkRevisionKinds['removal'];
  let insertion: MarkRevisionKinds['insertion'];
  for (const { kind } of paragraphMarkRevisionsOf(paragraph)) {
    if (kind === 'delete' || kind === 'moveFrom') removal ??= kind;
    else if (kind === 'insert' || kind === 'moveTo') insertion ??= kind;
  }
  if (removal || insertion) markRevisionKinds.set(item, { removal, insertion });
}

/** The revisions of the mark of `item`'s paragraph. */
export function markRevisionsOf(item: ResolvedListItem): MarkRevisionKinds | undefined {
  return markRevisionKinds.get(item);
}
