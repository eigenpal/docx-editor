// The CONSERVATIVE local review patch: how a one-paragraph local edit updates the
// review queue without re-deriving it from the whole story.
//
// Split out of `tree-session.ts`, which owns the cache and calls these; the rules
// themselves are pure over the queue and read no session state. The bar is deliberately
// high — every predicate here answers "is the fast path still TRUE", and the fallback is
// the full derivation, which is always correct. A patch that keeps a stale card, or drops
// a live one, is worse than a slower keystroke.

import {
  holdsStructuralChange,
  registerRevisionSiteNodeIds,
  revisionSiteNodeIdsOf,
  reviewItemKey,
  reviewItemPositionRank,
  type ReviewCommentItem,
  type ReviewItem,
  type ReviewRevisionItem,
} from '../store/store/review-items.ts';
import { repositionTextReviews } from '../store/store/review-text-change.ts';
import { carryBodyRevisionItems, commentSpanKey } from '../store/store/review-reads.ts';
import { commentMarkersOfParagraph } from '../store/store/comment-reads.ts';
import { paragraphNestsParagraphs } from '../store/store/review-paragraph-order.ts';
import { isInertMarker } from '../store/store/revision-marker-content.ts';
import { cachedUniqueNode } from '../store/package/ooxml-edit.ts';
import { MAX_XML_DEPTH } from '../store/package/xml-reader.ts';
import {
  adjacentTableEdges,
  tableEdgesOf,
  patchTableMember,
} from '../store/store/review-table-boundaries.ts';
import {
  findNode,
  parentNodeOf,
  collectRevisionSites,
  contentControlsIn,
  linkRevisionReplies,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlPackage,
  type OoxmlPart,
  type TreeModelChange,
} from '@docx-editor.dev/core/store';

/** What the queue cache carries that the fast-path decision has to compare against. */
export interface LocalReviewPatchCache {
  readonly bodyRevision: number;
  readonly packageRevision: number;
  readonly commentsPart: OoxmlPart | undefined;
  readonly commentsExtendedPart: OoxmlPart | undefined;
  /** The package the queue was derived or patched from. */
  readonly pkg: OoxmlPackage;
}

/**
 * Turning a paragraph into a list item first writes its list definition here, outside the
 * edit's own transaction. The review queue never reads this part.
 */
const NUMBERING_PART = '/word/numbering.xml';

/**
 * Whether every package input of the queue except the edited story is the same object as
 * before: every part but `storyPartName` and the numbering part, and the relationships and
 * content types that resolve headers, footers, notes, and comments.
 */
export function reviewInputsUnchanged(
  before: OoxmlPackage,
  after: OoxmlPackage,
  storyPartName: string
): boolean {
  if (
    before.relationships !== after.relationships ||
    before.contentTypes !== after.contentTypes ||
    before.parts.size !== after.parts.size
  ) {
    return false;
  }
  for (const [name, part] of after.parts) {
    if (name === storyPartName || name === NUMBERING_PART) continue;
    if (before.parts.get(name) !== part) return false;
  }
  return true;
}

function itemStartParagraphRank(
  item: ReviewItem,
  order: ReadonlyMap<string, number>
): number | null {
  const range = item.kind === 'revision' ? (item.ranges[0] ?? null) : item.range;
  if (!range) return null;
  const rank = order.get(range.start.paragraphId);
  return rank === undefined ? null : rank;
}

export function canApplyLocalReviewPatch(
  cached: readonly ReviewItem[],
  localRevisions: readonly ReviewRevisionItem[],
  dirtyParagraphId: string,
  part: OoxmlPart
): boolean {
  const paragraph = findNode(part, dirtyParagraphId);
  if (!paragraph || paragraph.kind !== 'paragraph') return false;
  // An edit can expose a new leading change. Use the complete local decision here:
  // even a later site can hold a locked control. Two tables can own opposite edges.
  let leadingOwned = false;
  let markOwned = false;
  for (const local of localRevisions) {
    if (local.ranges.length === 0) return false;
  }
  const keptRangelessKeys = new Set<string>();
  for (const item of cached) {
    if (item.kind !== 'revision' || item.ranges.length > 0) continue;
    if (isRevisionWhollyInParagraph(item, dirtyParagraphId)) continue;
    keptRangelessKeys.add(reviewItemKey(item));
  }
  for (const local of localRevisions) {
    if (keptRangelessKeys.has(reviewItemKey(local))) return false;
  }
  // A change whose record also sits outside this paragraph (one id shared with a text box, say)
  // is one decision over all its sites, which a walk of the paragraph cannot see. A site the edit
  // removed is simply gone; one that still exists elsewhere needs the whole derivation.
  const localSites = new Set(localRevisions.flatMap((item) => revisionSiteNodeIdsOf(item)));
  for (const item of cached) {
    if (item.kind === 'revision' && revisionAnchoredOutsideParagraph(item, dirtyParagraphId)) {
      const edges = tableEdgesOf(item, paragraph);
      if (!edges || (edges.leading && leadingOwned) || (edges.mark && markOwned)) return false;
      leadingOwned ||= edges.leading;
      markOwned ||= edges.mark;
    }
    if (
      item.kind === 'revision' &&
      isRevisionWhollyInParagraph(item, dirtyParagraphId) &&
      revisionSiteNodeIdsOf(item).some((id) => !localSites.has(id) && findNode(part, id))
    ) {
      return false;
    }
  }
  const edges = adjacentTableEdges(part, paragraph, localRevisions);
  return leadingOwned === edges.leading && markOwned === edges.mark;
}

/**
 * `cached` with the dirty paragraph's revisions replaced by `localRevisions`, or null when the
 * paragraph has no place in `paragraphOrder` and holds a revision. Pieces of a cached
 * group are taken into the group first; `filterLocal` then decides over the rest, so a piece
 * whose group is listed is never decided on its own.
 */
export function patchLocalReviewItems(
  cached: readonly ReviewItem[],
  paragraphOrder: ReadonlyMap<string, number>,
  dirtyParagraphId: string,
  localRevisions: readonly ReviewRevisionItem[],
  filterLocal: (items: readonly ReviewRevisionItem[]) => readonly ReviewRevisionItem[] = (items) =>
    items,
  part?: OoxmlPart
): readonly ReviewItem[] | null {
  // Comments anchored in the paragraph keep their cards, at the offsets its markers now hold.
  const comments = part ? remappedComments(cached, part, dirtyParagraphId) : new Map();
  if (!comments) return null;
  if (comments.size && !canKeepCommentLinks(cached, comments, dirtyParagraphId, paragraphOrder))
    return null;
  // A paragraph outside the story's own order (one in `w:txbxContent`) has no place to splice into.
  // The cached queue still holds only when the paragraph had no card and still has none: a
  // card it held, or a comment whose ends moved, needs the whole derivation instead.
  const dirtyRank = paragraphOrder.get(dirtyParagraphId);
  if (dirtyRank === undefined) {
    const heldCard = cached.some(
      (item) => item.kind === 'revision' && isRevisionWhollyInParagraph(item, dirtyParagraphId)
    );
    return localRevisions.length === 0 && comments.size === 0 && !heldCard ? cached : null;
  }

  const patched: ReviewItem[] = [];
  const patch = absorbedIntoGroups(cached, paragraphOrder, dirtyParagraphId, localRevisions);
  if (!patch) return null;
  const { groups, absorbed } = patch;
  const local = filterLocal(
    absorbed.size > 0 ? localRevisions.filter((item) => !absorbed.has(item)) : localRevisions
  );

  let inserted = local.length === 0;
  const insertLocal = () => {
    // A long paragraph can have more changes than a call can take as arguments.
    for (const revision of local) patched.push(revision);
    inserted = true;
  };

  for (const cachedItem of cached) {
    const item =
      (cachedItem.kind === 'revision' && groups.get(cachedItem)) ||
      (cachedItem.kind === 'comment' && comments.get(cachedItem)) ||
      cachedItem;
    if (item.kind === 'revision' && isRevisionWhollyInParagraph(item, dirtyParagraphId)) {
      if (!inserted) insertLocal();
      continue;
    }
    if (!inserted) {
      const rank = itemStartParagraphRank(item, paragraphOrder);
      if (rank !== null && rank > dirtyRank) insertLocal();
    }
    patched.push(item);
  }
  if (!inserted) insertLocal();
  // The paragraph's own items sit where the derivation puts them: by position, comments and
  // revisions together. A fresh local revision, a group, or a comment whose ends moved can each
  // land between items that kept their place.
  if (local.length > 0 || groups.size > 0 || comments.size > 0) {
    const slots: number[] = [];
    patched.forEach((item, index) => {
      const start = item.kind === 'revision' ? item.ranges[0]?.start : item.range?.start;
      if (start?.paragraphId === dirtyParagraphId) slots.push(index);
    });
    const ordered = slots
      .map((index) => patched[index]!)
      .sort(
        (a, b) =>
          reviewItemPositionRank(a, paragraphOrder) - reviewItemPositionRank(b, paragraphOrder) ||
          // At one position the derivation lists revisions first: it sorts revisions, then
          // comments, with a stable sort (`collectReviewItems`).
          kindRank(a) - kindRank(b)
      );
    slots.forEach((index, at) => (patched[index] = ordered[at]!));
  }
  // Rebuild links that the paragraph alone cannot supply. Several threads can answer
  // one tracked change, in comments.xml order. A sort by page position loses that order.
  const linked = linkRevisionReplies(patched);
  if (!keepRevisionReplyOrder(cached, patched, linked)) return null;
  // The same cards in the same order are the same queue: every cache keyed on the queue (rail
  // order, placements, highlights) then holds across a keystroke that changed no card.
  return linked.length === cached.length && linked.every((item, index) => item === cached[index])
    ? cached
    : linked;
}

/**
 * A group can claim comments at different positions. If its membership did not change,
 * reuse the authored order from the last read. A new combination needs a fresh read once.
 * The check on comment spans has already ruled out changes to the threads themselves.
 */
function keepRevisionReplyOrder(
  cached: readonly ReviewItem[],
  patched: readonly ReviewItem[],
  linked: ReviewItem[]
): boolean {
  let ownerByReply: Map<string, ReviewRevisionItem> | undefined;
  for (let at = 0; at < linked.length; at++) {
    const item = linked[at]!;
    if (item.kind !== 'revision' || item.ranges.length < 2 || item.replyIds.length < 2) continue;
    // Backspace can extend a tracked deletion (w:del, CT_RunTrackChange, §17.13.5.14).
    // The added range changes the group ID. Its replies still identify the old group.
    if (!ownerByReply) {
      ownerByReply = new Map();
      for (const old of cached) {
        if (old.kind !== 'revision' || old.replyIds.length < 2) continue;
        for (const id of old.replyIds) {
          if (ownerByReply.has(id)) return false;
          ownerByReply.set(id, old);
        }
      }
    }
    const before = ownerByReply.get(item.replyIds[0]!);
    if (!before || before.replyIds.length !== item.replyIds.length) return false;
    for (const id of item.replyIds) {
      if (ownerByReply.get(id) !== before) return false;
      ownerByReply.delete(id);
    }
    if (before === item) continue;
    linked[at] =
      patched[at] === before
        ? before
        : registerRevisionSiteNodeIds(
            { ...item, replyIds: before.replyIds },
            revisionSiteNodeIdsOf(item)
          );
  }
  return true;
}

/**
 * The cached comments anchored in `paragraphId`, each with the ends that sit there read again
 * from the paragraph's markers; null when one cannot be: it has no proper range, or a marker it
 * needs is no longer in the paragraph, and the caller derives the whole queue.
 */
function remappedComments(
  cached: readonly ReviewItem[],
  part: OoxmlPart,
  paragraphId: string
): Map<ReviewCommentItem, ReviewCommentItem> | null {
  const remapped = new Map<ReviewCommentItem, ReviewCommentItem>();
  let ends: ReadonlyMap<string, MarkerEnds> | undefined;
  for (const item of cached) {
    if (item.kind !== 'comment' || !commentTouchesParagraph(item, paragraphId)) continue;
    const range = item.range;
    if (!range || item.orphaned) return null;
    if (!ends) {
      const paragraph = findNode(part, paragraphId);
      if (!paragraph || paragraph.kind !== 'paragraph') return null;
      ends = markerEndsByComment(commentMarkersOfParagraph(paragraph));
    }
    const own = ends.get(item.id);
    const start = range.start.paragraphId === paragraphId ? own?.start : range.start.offset;
    const end = range.end.paragraphId === paragraphId ? own?.end : range.end.offset;
    // A missing marker is undefined. Repeated markers give null.
    if (start == null || end == null) return null;
    if (start === range.start.offset && end === range.end.offset) continue;
    remapped.set(item, {
      ...item,
      range: {
        ...range,
        // The other endpoint can still own a block XML boundary.
        start: start === range.start.offset ? range.start : { ...range.start, offset: start },
        end: end === range.end.offset ? range.end : { ...range.end, offset: end },
      },
    });
  }
  return remapped;
}

/**
 * One comment's ends among a paragraph's markers: the offset of its only start or end marker,
 * null when that marker appears more than once, and absent when the paragraph has none.
 */
interface MarkerEnds {
  start?: number | null;
  end?: number | null;
}

/**
 * The paragraph's markers (`w:commentRangeStart`, ECMA-376 Part 1 §17.13.4.4, and
 * `w:commentRangeEnd`, §17.13.4.3, both `CT_MarkupRange`) indexed by `@w:id`, in one pass.
 * Each comment looks up its own ends without a second scan.
 */
function markerEndsByComment(
  markers: ReturnType<typeof commentMarkersOfParagraph>
): ReadonlyMap<string, MarkerEnds> {
  const ends = new Map<string, MarkerEnds>();
  for (const point of markers) {
    let own = ends.get(point.commentId);
    if (!own) ends.set(point.commentId, (own = {}));
    // A repeated marker leaves the end unknown, and the caller derives the whole queue.
    own[point.kind] = own[point.kind] === undefined ? point.offset : null;
  }
  return ends;
}

const kindRank = (item: ReviewItem): number => (item.kind === 'revision' ? 0 : 1);

/**
 * The queue can keep inferred replies only if the same comments share each nonempty span.
 * Identify each group by its first member in the old queue, even when only the end moved
 * and the start lies in another paragraph. A newly tied start also needs comments.xml order.
 */
function canKeepCommentLinks(
  cached: readonly ReviewItem[],
  remapped: ReadonlyMap<ReviewCommentItem, ReviewCommentItem>,
  paragraphId: string,
  order: ReadonlyMap<string, number>
): boolean {
  const starts = new Map<number, number>();
  const oldGroups = new Map<string, ReviewCommentItem>();
  const newGroups = new Map<string, ReviewCommentItem>();
  for (const original of cached) {
    if (original.kind !== 'comment' || !commentTouchesParagraph(original, paragraphId)) continue;
    const updated = remapped.get(original) ?? original;
    if (original.range!.start.paragraphId === paragraphId) {
      const now = reviewItemPositionRank(updated, order);
      const then = reviewItemPositionRank(original, order);
      const previous = starts.get(now);
      if (previous !== undefined && previous !== then) return false;
      starts.set(now, then);
    }
    const before = commentSpanKey(original.range!);
    const after = commentSpanKey(updated.range!);
    const oldGroup = before === null ? undefined : oldGroups.get(before);
    const newGroup = after === null ? undefined : newGroups.get(after);
    if (oldGroup !== newGroup) return false;
    if (!oldGroup && before !== null) oldGroups.set(before, original);
    if (!newGroup && after !== null) newGroups.set(after, original);
  }
  return true;
}

function isRevisionWhollyInParagraph(item: ReviewRevisionItem, paragraphId: string): boolean {
  return (
    item.ranges.length > 0 &&
    item.ranges.every(
      (range) => range.start.paragraphId === paragraphId && range.end.paragraphId === paragraphId
    )
  );
}

/**
 * A paragraph-property change that spans paragraphs, as one review decision. A text-local edit
 * leaves every paragraph's properties as they were, so the group still holds.
 */
function isParagraphPropertyGroup(item: ReviewRevisionItem): boolean {
  return item.revisionKind === 'format' && item.formattingKind === 'pPrChange';
}

/**
 * The cached table and paragraph-property groups that cross the dirty paragraph, with that
 * paragraph's fresh ranges, and the local items they take in. A paragraph walk sees only its
 * own part of such a group, as an item of its own; the cached group already holds it.
 */
function absorbedIntoGroups(
  cached: readonly ReviewItem[],
  paragraphOrder: ReadonlyMap<string, number>,
  dirtyParagraphId: string,
  localRevisions: readonly ReviewRevisionItem[]
): {
  readonly groups: ReadonlyMap<ReviewRevisionItem, ReviewRevisionItem>;
  readonly absorbed: ReadonlySet<ReviewRevisionItem>;
} | null {
  const groups = new Map<ReviewRevisionItem, ReviewRevisionItem>();
  const absorbed = new Set<ReviewRevisionItem>();
  const groupOfSite = new Map<string, ReviewRevisionItem>();
  for (const item of cached) {
    if (item.kind === 'revision' && revisionAnchoredOutsideParagraph(item, dirtyParagraphId)) {
      const patch = patchTableMember(item, localRevisions, dirtyParagraphId, paragraphOrder);
      if (!patch || absorbed.has(patch.member)) return null;
      absorbed.add(patch.member);
      groups.set(item, patch.group);
      continue;
    }
    if (
      item.kind === 'revision' &&
      isParagraphPropertyGroup(item) &&
      revisionCrossesParagraphBoundary(item, dirtyParagraphId)
    ) {
      for (const id of revisionSiteNodeIdsOf(item)) groupOfSite.set(id, item);
    }
  }
  if (groupOfSite.size === 0) return { groups, absorbed };
  for (const local of localRevisions) {
    const ids = revisionSiteNodeIdsOf(local);
    const group = ids.length > 0 ? groupOfSite.get(ids[0]!) : undefined;
    if (!group || !ids.every((id) => groupOfSite.get(id) === group)) continue;
    absorbed.add(local);
    const base = groups.get(group) ?? group;
    const ranges = [
      ...base.ranges.filter((range) => range.start.paragraphId !== dirtyParagraphId),
      ...local.ranges,
    ].sort(
      (a, b) =>
        (paragraphOrder.get(a.start.paragraphId) ?? 0) -
          (paragraphOrder.get(b.start.paragraphId) ?? 0) || a.start.offset - b.start.offset
    );
    groups.set(
      group,
      registerRevisionSiteNodeIds({ ...base, ranges }, revisionSiteNodeIdsOf(group))
    );
  }
  return { groups, absorbed };
}

export function commentTouchesParagraph(item: ReviewCommentItem, paragraphId: string): boolean {
  if (!item.range) return false;
  return item.range.start.paragraphId === paragraphId || item.range.end.paragraphId === paragraphId;
}

/**
 * True for a revision ANCHORED to this paragraph whose markup lives outside it.
 *
 * A tracked ROW is the case: `w:trPr/w:ins` and any `w:cellIns` beside it sit on the row and
 * its cells, and the site index anchors all of them to the row's FIRST paragraph so the card
 * has somewhere to point. The patch replaces every cached revision "wholly inside" the dirty
 * paragraph with what a walk of that paragraph's SUBTREE finds — which holds none of those
 * markers. So typing in that first cell dropped the row's card while the row stayed painted
 * as a proposal: a change on screen with nothing left to accept it by.
 */
export function revisionAnchoredOutsideParagraph(
  item: ReviewRevisionItem,
  paragraphId: string
): boolean {
  return (
    holdsStructuralChange(item) &&
    item.ranges.some(
      (range) => range.start.paragraphId === paragraphId || range.end.paragraphId === paragraphId
    )
  );
}

export function revisionCrossesParagraphBoundary(
  item: ReviewRevisionItem,
  paragraphId: string
): boolean {
  if (item.ranges.length === 0) return false;
  const touches = item.ranges.some(
    (range) => range.start.paragraphId === paragraphId || range.end.paragraphId === paragraphId
  );
  if (!touches) return false;
  return !item.ranges.every(
    (range) => range.start.paragraphId === paragraphId && range.end.paragraphId === paragraphId
  );
}

/** The inputs a carried queue depends on, at the time of `change`. */
export interface ReviewPatchInputs {
  readonly part: OoxmlPart;
  readonly commentsPart: OoxmlPart | undefined;
  readonly commentsExtendedPart: OoxmlPart | undefined;
  readonly currentPackageRevision: number;
  readonly currentPackage: OoxmlPackage;
  readonly changePackage: OoxmlPackage | null;
}

/** Whether `change` is one body commit after `cache`, with every other queue input unchanged. */
export function onlyBodyChanged(
  change: TreeModelChange,
  cache: LocalReviewPatchCache,
  inputs: ReviewPatchInputs
): boolean {
  if (change.fromRevision !== cache.bodyRevision) return false;
  // Body text-local edits bump package revision by exactly one. A header/footer or package
  // write can move package revision without moving the body revision — patching against a
  // queue derived before that would keep stale furniture cards by reference. A list
  // definition written just before the edit moves it too; that write is allowed only when
  // the edit was the last write and every other input is the same object.
  if (
    inputs.currentPackageRevision !== cache.packageRevision + 1 &&
    (inputs.changePackage !== inputs.currentPackage ||
      !reviewInputsUnchanged(cache.pkg, inputs.currentPackage, inputs.part.name))
  ) {
    return false;
  }
  if (change.story !== undefined && change.story.kind !== 'body') return false;
  if (change.impact === 'global') return false;
  return (
    cache.commentsPart === inputs.commentsPart &&
    cache.commentsExtendedPart === inputs.commentsExtendedPart
  );
}

/**
 * The paragraph whose mark a formatting change in `paragraphId` can continue from: the previous
 * sibling, or for a cell's first paragraph the previous cell's last one, or for the first cell
 * of a table the paragraph just before the table.
 */
function formattingPredecessor(part: OoxmlPart, paragraphId: string): OoxmlNode | undefined {
  const owner = parentNodeOf(part, paragraphId);
  if (!owner) return undefined;
  const index = owner.children.findIndex((child) => child.id === paragraphId);
  if (owner.kind !== 'tableCell' || owner.children.slice(0, index).some(isBlockChild)) {
    const previous = previousContent(owner.children, index);
    return previous?.kind === 'paragraph' ? previous : undefined;
  }
  const row = parentNodeOf(part, owner.id);
  if (!row) return undefined;
  const cells = row.children.filter((child) => child.kind === 'tableCell');
  const at = cells.indexOf(owner);
  if (at > 0) {
    const cell = cells[at - 1]!;
    const last = cell.kind === 'textValue' ? undefined : cell.children.filter(isBlockChild).at(-1);
    return last?.kind === 'paragraph' ? last : undefined;
  }
  const table = parentNodeOf(part, row.id);
  if (!table || table.children.find((child) => child.kind === 'tableRow') !== row) return undefined;
  const outer = parentNodeOf(part, table.id);
  if (!outer) return undefined;
  const before = previousContent(
    outer.children,
    outer.children.findIndex((child) => child.id === table.id)
  );
  return before?.kind === 'paragraph' ? before : undefined;
}
/** The child before `index`, past position markers such as bookmarks, as the grouping reads it. */
function previousContent(children: readonly OoxmlNode[], index: number): OoxmlNode | undefined {
  for (let at = index - 1; at >= 0; at -= 1) {
    const child = children[at]!;
    if (child.kind !== 'textValue' && !isInertMarker(child)) return child;
  }
  return undefined;
}
const isBlockChild = (node: OoxmlNode): boolean =>
  node.kind === 'paragraph' ||
  node.kind === 'table' ||
  (node.kind === 'generic' && (node.localName === 'sdt' || node.localName === 'customXml'));

/**
 * Whether an edit in `paragraphId` can join a decision before it: the paragraph a formatting
 * change continues from holds a mark revision, or the paragraph follows a table with a tracked
 * row (w:trPr/w:ins or w:del, CT_TrackChange, ECMA-376 Part 1 §§17.13.5.17, 17.13.5.12). A whole
 * tracked table joins the edit that starts the next paragraph (`review-table-boundaries.ts`).
 */
export function previousHoldsMarkRevision(part: OoxmlPart, paragraphId: string): boolean {
  const paragraph = findNode(part, paragraphId);
  return (
    !paragraph ||
    paragraph.kind !== 'paragraph' ||
    adjacentTableEdges(part, paragraph).leading ||
    followsTrackedMark(part, paragraphId)
  );
}

function followsTrackedMark(part: OoxmlPart, paragraphId: string): boolean {
  const previous = formattingPredecessor(part, paragraphId);
  return (
    previous !== undefined &&
    previous.kind !== 'textValue' &&
    collectRevisionSites({ ...part, root: previous }).some((site) => site.paragraphMark)
  );
}

/** Carry a queue only when its decisions and membership cannot change. */
export function carriedReviewItems(
  change: TreeModelChange,
  cache: LocalReviewPatchCache,
  items: readonly ReviewItem[],
  inputs: ReviewPatchInputs
): readonly ReviewItem[] | null {
  if (!onlyBodyChanged(change, cache, inputs)) return null;
  if (change.splitJoin.length)
    return reviewQueueKeptByStructure(change, items, inputs) ? items : null;
  if (
    change.impact !== 'text-local' ||
    !items.length ||
    change.dirty.length !== 1 ||
    change.created.length ||
    change.deleted.length
  )
    return null;
  const old = cache.pkg.parts.get(inputs.part.name);
  if (!old) return null;
  const id = change.dirty[0]!;
  const moved = repositionTextReviews(old, inputs.part, id, items);
  if (moved) carryBodyRevisionItems(old, inputs.part, id);
  return moved;
}

/**
 * Whether a paragraph split or join leaves the cached queue exactly as it is.
 *
 * Enter and a join move no review markup when neither paragraph holds any and no card starts
 * or ends in them: every card keeps its paragraphs and offsets. A tracked split writes a
 * paragraph-mark revision into the first paragraph, so it fails this check.
 */
function reviewQueueKeptByStructure(
  change: TreeModelChange,
  items: readonly ReviewItem[],
  inputs: ReviewPatchInputs
): boolean {
  if (change.splitJoin.length !== 1) return false;
  const entry = change.splitJoin[0]!;
  let involved: readonly string[];
  let survivors: readonly string[];
  if ('split' in entry) {
    if (change.deleted.length > 0) return false;
    if (change.created.length !== 1 || change.created[0] !== entry.split.tail) return false;
    involved = survivors = [entry.split.from, entry.split.tail];
  } else {
    if (change.created.length > 0) return false;
    if (change.deleted.length !== 1 || change.deleted[0] !== entry.join.removed) return false;
    involved = [entry.join.kept, entry.join.removed];
    survivors = [entry.join.kept];
  }
  for (const id of survivors) {
    const paragraph = findNode(inputs.part, id);
    if (!paragraph || paragraph.kind !== 'paragraph') return false;
    if (collectRevisionSites({ ...inputs.part, root: paragraph }).length > 0) return false;
  }
  if (previousHoldsMarkRevision(inputs.part, survivors[0]!)) return false;
  const touches = (paragraphId: string | undefined) =>
    paragraphId !== undefined && involved.includes(paragraphId);
  for (const item of items) {
    const ranges = item.kind === 'revision' ? item.ranges : item.range ? [item.range] : [];
    for (const range of ranges) {
      if (touches(range.start.paragraphId) || touches(range.end.paragraphId)) return false;
    }
  }
  return true;
}

/**
 * Where `node` sits among `siblings`, or -1. A parsed id ends with the position at the open, so
 * the search moves outward from there and reads about twice the blocks added or removed before
 * the node since then. An id with no position, such as a split's, costs at most one pass.
 */
function siblingIndex(siblings: readonly OoxmlNode[], node: OoxmlNode): number {
  const named = Number(node.id.slice(node.id.lastIndexOf('.') + 1));
  let after = Number.isInteger(named) ? Math.min(Math.max(named, 0), siblings.length) : 0;
  let before = after - 1;
  while (after < siblings.length || before >= 0) {
    if (after < siblings.length && siblings[after++] === node) return after - 1;
    if (before >= 0 && siblings[before--] === node) return before + 1;
  }
  return -1;
}

/**
 * The node at `node`'s place in the previous tree, when each step there has the same id. The
 * edit moved the node index to `part`, so a lookup by id in the previous tree indexes all of it.
 */
function previousAtSamePlace(
  previousRoot: OoxmlElement,
  part: OoxmlPart,
  node: OoxmlNode,
  depth = 0
): OoxmlNode | undefined {
  if (node === part.root) return previousRoot.id === node.id ? previousRoot : undefined;
  const parent = depth < MAX_XML_DEPTH ? parentNodeOf(part, node.id) : null;
  const previous = parent && previousAtSamePlace(previousRoot, part, parent, depth + 1);
  if (!parent || !previous || previous.kind === 'textValue') return undefined;
  const child = previous.children[siblingIndex(parent.children, node)];
  return child?.id === node.id ? child : undefined;
}

/**
 * Whether the paragraph holds a control (inline `w:sdt`, `CT_SdtRun`, ECMA-376 Part 1
 * §17.5.2.31) that is not the same object it was in `before`. A caller that already holds the
 * previous paragraph passes it.
 */
export function controlsChangedIn(
  before: OoxmlPackage,
  part: OoxmlPart,
  paragraph: OoxmlNode,
  known?: OoxmlNode
): boolean {
  const now = contentControlsIn(paragraph);
  if (now.length === 0) return false;
  const previousPart = before.parts.get(part.name);
  if (!previousPart) return true;
  // The index can lose its mark that IDs are unique, as after a vertical cell merge. Then, and
  // for a paragraph that moved, look the ID up. That indexes the previous tree once, which can
  // cost less than the complete review list that the answer "changed" asks for.
  const previous =
    (cachedUniqueNode(part.root, paragraph.id) === paragraph &&
      (known ?? previousAtSamePlace(previousPart.root, part, paragraph))) ||
    findNode(previousPart, paragraph.id);
  if (!previous) return true;
  const kept = new Set(contentControlsIn(previous).map((entry) => entry.node));
  return now.some((entry) => !kept.has(entry.node));
}

/** Whether a control the queue lists as a custom node encloses the paragraph. */
export function insideCustomNode(
  part: OoxmlPart,
  paragraphId: string,
  items: readonly ReviewItem[]
): boolean {
  const custom = new Set(items.flatMap((item) => (item.kind === 'custom' ? [item.id] : [])));
  if (custom.size === 0) return false;
  for (let node = parentNodeOf(part, paragraphId); node; node = parentNodeOf(part, node.id)) {
    if (node.kind === 'contentControl' && custom.has(node.id)) return true;
  }
  return false;
}

/** The one paragraph a patch may rebuild, or null to fall back to the full derivation. */
export function localReviewPatchParagraphId(
  change: TreeModelChange,
  cache: LocalReviewPatchCache,
  items: readonly ReviewItem[],
  inputs: ReviewPatchInputs
): string | null {
  if (!onlyBodyChanged(change, cache, inputs)) return null;
  if (change.dirty.length !== 1) return null;
  if (change.created.length > 0 || change.deleted.length > 0 || change.splitJoin.length > 0) {
    return null;
  }
  const { part } = inputs;
  const paragraphId = change.dirty[0]!;
  const paragraph = findNode(part, paragraphId);
  if (!paragraph || paragraph.kind !== 'paragraph') return null;
  // Text box content (`w:txbxContent`) in the paragraph: its cards name its own paragraphs,
  // which a walk of this paragraph lists again under this one. The full derivation lists them once.
  if (paragraphNestsParagraphs(paragraph)) return null;
  if (change.impact !== 'text-local') {
    // A property or list edit can add a formatting change that folds into a neighbor's card.
    // Only a paragraph left with no revision markup at all is sure to need no card of its own.
    if (collectRevisionSites({ ...part, root: paragraph }).length > 0) return null;
    // A list edit moves the flow, and a paragraph in a table has row and cell markup outside
    // it. Only a paragraph directly in the body has nothing above it to hold a card.
    if (
      change.impact === 'flow-structural' &&
      parentNodeOf(part, paragraphId)?.localName !== 'body'
    ) {
      return null;
    }
  }

  // The patch re-derives revisions only, so a control the edit added or changed would keep the
  // custom-node item it had before, or stay without one. Typing beside a control leaves it the
  // same object, and keeps the fast path.
  if (controlsChangedIn(cache.pkg, part, paragraph)) return null;
  // A BLOCK custom node around the paragraph changes with every edit inside it, and its item has
  // no range to match below. Only a control the queue lists as a custom node is asked about.
  if (insideCustomNode(part, paragraphId, items)) return null;

  // A local edit can CREATE a cross-paragraph group. The cached queue cannot prove
  // that boundary safe: before typing after Enter, only the preceding mark exists.
  // Check table membership in canApplyLocalReviewPatch after reading the paragraph.
  if (followsTrackedMark(part, paragraphId)) return null;
  for (const item of items) {
    if (item.kind === 'comment') {
      // Typing moves a comment's ends within the paragraph; the patch reads them again from
      // its markers (`remappedComments`). Any other edit can move markers between paragraphs.
      if (commentTouchesParagraph(item, paragraphId) && change.impact !== 'text-local') return null;
      continue;
    }
    // A custom node's item is refreshed by the FULL derivation only; a local revision
    // patch on its paragraph could go stale, so refuse the fast path when one touches it.
    if (item.kind === 'custom') {
      if (item.range?.start.paragraphId === paragraphId) return null;
      continue;
    }
    // A row marker itself is outside the paragraph walk. Only the table's existing
    // text member can be refreshed here, when all of its boundaries still hold.
    if (revisionAnchoredOutsideParagraph(item, paragraphId)) {
      if (change.impact !== 'text-local') return null;
      continue;
    }
    if (
      revisionCrossesParagraphBoundary(item, paragraphId) &&
      !(change.impact === 'text-local' && isParagraphPropertyGroup(item))
    )
      return null;
  }
  return paragraphId;
}
