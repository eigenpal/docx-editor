// The review rail's view of one review item, reused while nothing it shows has changed.

import type { ReviewItemPlacement } from '../contracts/editor.ts';
import {
  commentBodyText,
  commentInitials,
  firstReviewRange,
  reviewItemKey,
  type ReviewItem,
  type ReviewRevisionKind,
} from '../layout/index.ts';
import { weakRefOf, type WeakRefOf } from '../store/package/weak-ref.ts';
import { withDisplayedHyphens } from '../store/package/hyphen-text.ts';
import { replacementPairHalves } from './review-replacement-pairs.ts';
import type { ReviewRanking } from './review-ranking.ts';
import { initialsOfAuthor } from './docx-editor-author.ts';
import { dateOfReviewItem } from './docx-editor-review-commands.ts';

/** What a placement reads besides the item itself. */
interface ReviewPlacementInputs {
  readonly anchorY: number | null;
  readonly pageIndex: number | null;
  /**
   * Derived from the two facts activation itself checks, so the flag and the verb cannot
   * disagree. Not from the geometry, which is null for a whole page that has not been laid out
   * yet: an item is addressable long before it has a Y.
   */
  readonly activatable: boolean;
  /** A pair is active when either half is; an open replacement makes both halves active. */
  readonly isActive: boolean;
  /** Whether document protection locks every review decision. */
  readonly locked: boolean;
}

type CachedPlacement = {
  readonly inputs: ReviewPlacementInputs;
  readonly placement: ReviewItemPlacement;
};

const placements = new WeakMap<ReviewItem, CachedPlacement>();
/**
 * Placements without geometry, kept apart. Commands read the queue with `placement: false`
 * between the rail's reads; sharing one slot made each read evict the other, so every
 * keystroke rebuilt every card twice.
 */
const unplacedPlacements = new WeakMap<ReviewItem, CachedPlacement>();

function sameInputs(a: ReviewPlacementInputs, b: ReviewPlacementInputs): boolean {
  return (
    a.anchorY === b.anchorY &&
    a.pageIndex === b.pageIndex &&
    a.activatable === b.activatable &&
    a.isActive === b.isActive &&
    a.locked === b.locked
  );
}

/** The kinds a host leaves out of card activation, and the formatting kinds that `format` means. */
export interface ReviewActivationFilter {
  readonly exclusions: readonly ReviewRevisionKind[] | null;
  readonly formattingKinds: readonly string[] | undefined;
}

/**
 * Whether a click can open the card of `item`: it has an addressable range and a card, and
 * `filter` does not leave its kind out. The placement flag and activation both ask this.
 */
export function reviewItemActivatableUnder(
  item: ReviewItem,
  { exclusions, formattingKinds }: ReviewActivationFilter
): boolean {
  if (firstReviewRange(item) === null || (item.kind === 'custom' && !item.carded)) return false;
  return !(
    item.kind === 'revision' &&
    exclusions !== null &&
    exclusions.includes(item.revisionKind) &&
    (item.revisionKind !== 'format' ||
      formattingKinds === undefined ||
      formattingKinds.includes(item.formattingKind ?? ''))
  );
}

/**
 * The placement of `item`. Review items are stable between revisions, so a selection change,
 * which moves only the active card, hands every other card back as the same object instead of
 * building thousands of them again.
 */
function resolvePlacement(
  slot: WeakMap<ReviewItem, CachedPlacement>,
  cached: CachedPlacement | undefined,
  item: ReviewItem,
  inputs: ReviewPlacementInputs
): ReviewItemPlacement {
  if (cached && sameInputs(cached.inputs, inputs)) return cached.placement;
  const placement = buildPlacement(item, inputs);
  slot.set(item, { inputs, placement });
  return placement;
}

interface PriorQueue {
  readonly locked: boolean;
  readonly keys: ReadonlySet<string>;
  readonly list: WeakRefOf<readonly ReviewItemPlacement[]>;
}

function sameKeys(before: ReadonlySet<string>, after: ReadonlySet<string>): boolean {
  if (before.size !== after.size) return false;
  for (const key of after) if (!before.has(key)) return false;
  return true;
}

/**
 * One editor and one activation policy. A text edit can replace a queue of
 * thousands of w:ins and w:del revisions (CT_RunTrackChange, ECMA-376 Part 1
 * §§17.13.5.18, 17.13.5.14) but change only one item. Try the last card in
 * each position before the individual caches. Commands and the rail alternate
 * reads, so keep separate weak references for queues with and without geometry.
 */
export function createReviewQueuePlacer(canActivate: (item: ReviewItem) => boolean) {
  let placed: PriorQueue | undefined;
  let unplaced: PriorQueue | undefined;
  return (
    items: readonly ReviewItem[],
    ranking: Pick<ReviewRanking, 'anchors' | 'geometries' | 'order'>,
    activeKeys: ReadonlySet<string>,
    locked: boolean
  ): readonly ReviewItemPlacement[] => {
    if (!items.length) return [];
    const last = ranking.anchors ? placed : unplaced;
    const previous =
      last && last.locked === locked && sameKeys(last.keys, activeKeys)
        ? last.list.deref()
        : undefined;
    const result = placeReviewQueue(items, ranking, activeKeys, locked, canActivate, previous);
    const next = { locked, keys: activeKeys, list: weakRefOf(result) };
    if (ranking.anchors) placed = next;
    else unplaced = next;
    return result;
  };
}

/** A queue read can follow every keystroke. Reuse the item's stable key and
 * only inspect the halves of an actual replacement (w:del and w:ins,
 * CT_RunTrackChange, ECMA-376 Part 1 §§17.13.5.14, 17.13.5.18). */
function placeReviewQueue(
  items: readonly ReviewItem[],
  { geometries, order }: Pick<ReviewRanking, 'geometries' | 'order'>,
  activeKeys: ReadonlySet<string>,
  locked: boolean,
  canActivate: (item: ReviewItem) => boolean,
  previous?: readonly ReviewItemPlacement[]
): readonly ReviewItemPlacement[] {
  const result: ReviewItemPlacement[] = [];
  for (const position of order) {
    const item = items[position]!;
    const geometry = geometries[position];
    const prior = previous?.[result.length];
    if (
      prior?.item === item &&
      prior.anchorY === (geometry?.y ?? null) &&
      prior.pageIndex === (geometry?.pageIndex ?? null)
    ) {
      result.push(prior);
      continue;
    }
    const slot = geometry ? placements : unplacedPlacements;
    const cached = slot.get(item);
    const halves = replacementPairHalves(item);
    const activatable =
      canActivate(item) &&
      (!halves || (canActivate(halves.deletion) && canActivate(halves.insertion)));
    const isActive =
      activeKeys.size > 0 &&
      (activeKeys.has(cached?.placement.key ?? reviewItemKey(item)) ||
        (!!halves &&
          (activeKeys.has(reviewItemKey(halves.deletion)) ||
            activeKeys.has(reviewItemKey(halves.insertion)))));
    result.push(
      resolvePlacement(slot, cached, item, {
        anchorY: geometry?.y ?? null,
        pageIndex: geometry?.pageIndex ?? null,
        activatable,
        isActive,
        locked,
      })
    );
  }
  return result;
}

function buildPlacement(item: ReviewItem, inputs: ReviewPlacementInputs): ReviewItemPlacement {
  const date = dateOfReviewItem(item);
  const shared = {
    key: reviewItemKey(item),
    id: item.id,
    ...(date !== undefined ? { date } : {}),
    activatable: inputs.activatable,
    anchorY: inputs.anchorY,
    pageIndex: inputs.pageIndex,
    isActive: inputs.isActive,
  };
  if (item.kind === 'comment') {
    return {
      ...shared,
      kind: 'comment',
      author: item.comment.author,
      initials: commentInitials(item.comment),
      text: commentBodyText(item.comment),
      resolved: item.resolved,
      ...(item.parentId !== undefined ? { parentId: item.parentId } : {}),
      ...(item.parentRevisionId !== undefined ? { parentRevisionId: item.parentRevisionId } : {}),
      replyIds: item.replyIds,
      readOnly: false,
      item,
    };
  }
  if (item.kind === 'revision') {
    return {
      ...shared,
      kind: 'revision',
      revisionKind: item.revisionKind,
      author: item.author,
      initials: initialsOfAuthor(item.author),
      text: withDisplayedHyphens(item.text),
      ...(item.replacedText ? { replacedText: withDisplayedHyphens(item.replacedText) } : {}),
      replyIds: item.replyIds,
      readOnly: item.readOnly || inputs.locked,
      item,
    };
  }
  // A custom card is informational: nothing to accept, reject, or reply to.
  return {
    ...shared,
    kind: 'custom',
    author: '',
    initials: '',
    text: item.detail ?? item.text,
    replyIds: [],
    readOnly: true,
    item,
  };
}
