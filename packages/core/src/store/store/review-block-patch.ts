// Starting a run can split or join a review decision across paragraph marks.
import { cachedUniqueNode } from '../package/ooxml-edit.ts';
import {
  WML_NAMESPACE_URI,
  type OoxmlBodyNode,
  type OoxmlElement,
  type OoxmlPart,
} from '../package/ooxml-tree.ts';
import { sameCard } from './review-item-identity.ts';
import type { ReviewRevisionItem } from './review-items.ts';
import { plainRun, reviewTextPath } from './review-text-path.ts';
import { holdsMoveNode, holdsRevisionContainer } from './revision-container-presence.ts';
import { isInertMarker } from './revision-marker-content.ts';
import { paragraphIdsWithin } from './tree-op-blocks.ts';
import { collectRevisionSites } from './tree-op-revisions.ts';

// Bound speculative work. The normal derivation handles larger groups.
const MAX_DISTANCE = 48;
const MAX_EXPANSIONS = 8;
const MAX_ITEMS = 2048;

// When a writer types inside someone else's w:ins (CT_RunTrackChange,
// ECMA-376 Part 1 §17.13.5.18), the old insertion splits around a new
// decision. Both halves retain its address. All original children, including
// any nested w:del (§17.13.5.14), must stay in their original order.
function splitInsertion(a: OoxmlElement, b: OoxmlElement, at: number): boolean {
  const original = a.children[at];
  const left = b.children[at];
  const right = b.children[at + 2];
  if (
    original?.kind !== 'revisionInsert' ||
    left?.kind !== 'revisionInsert' ||
    right?.kind !== 'revisionInsert' ||
    b.children[at + 1]?.kind !== 'revisionInsert' ||
    left.id !== original.id ||
    left.children.length === 0 ||
    right.children.length === 0 ||
    left.children.length + right.children.length !== original.children.length
  )
    return false;
  for (const half of [left, right]) {
    if (
      half.attributes !== original.attributes ||
      half.namespaceBindings !== original.namespaceBindings
    )
      return false;
  }
  return original.children.every(
    (child, i) =>
      child ===
      (i < left.children.length ? left.children[i] : right.children[i - left.children.length])
  );
}

function newRun(a: OoxmlElement, b: OoxmlElement): OoxmlElement | undefined {
  const growth = b.children.length - a.children.length;
  if (growth !== 1 && growth !== 2) return;
  const index = b.children.findIndex((node, i) => node !== a.children[i]);
  if (index < 0) return;
  const split = growth === 2;
  if (split && !splitInsertion(a, b, index)) return;
  for (let i = split ? index + 1 : index; i < a.children.length; i++) {
    if (a.children[i] !== b.children[i + growth]) return;
  }
  const added = b.children[index + (split ? 1 : 0)];
  if (!added || (added.kind !== 'run' && added.kind !== 'revisionInsert')) return;
  // w:ins (CT_RunTrackChange, ECMA-376 Part 1 §17.13.5.18) may hold
  // exactly one new plain run here. A copied format revision needs a full read.
  const run =
    added.kind === 'run' ? added : added.children.length === 1 ? added.children[0] : undefined;
  if (
    !run ||
    run.kind !== 'run' ||
    !plainRun(run) ||
    holdsRevisionContainer(run) ||
    holdsMoveNode(run)
  )
    return;
  if (
    !run.children.some(
      (node) =>
        node.kind === 'text' &&
        node.children.some((c) => c.kind === 'textValue' && c.value.length > 0)
    )
  )
    return;
  return added;
}

const revisionId = (node: OoxmlElement) =>
  node.attributes.find((attr) => attr.localName === 'id' && attr.namespaceUri === WML_NAMESPACE_URI)
    ?.value;

// A repeated address can connect remote sites, or assign a new suffix to a
// later card. Keep the story's ordering rule even when a row marker lies outside.
function storyOrder(part: OoxmlPart, added: OoxmlElement): boolean | undefined {
  const ids = new Set<string>();
  if (added.kind === 'revisionInsert') {
    const id = revisionId(added);
    if (id === undefined) return;
    ids.add(id);
  }
  let sorted = false;
  for (const site of collectRevisionSites(part)) {
    const id = revisionId(site.node);
    if (id === undefined || ids.has(id)) return;
    ids.add(id);
    if (
      site.node.kind === 'moveFromRangeStart' ||
      site.node.kind === 'moveToRangeStart' ||
      (site.parent?.localName === 'trPr' &&
        (site.node.localName === 'ins' || site.node.localName === 'del'))
    )
      sorted = true;
  }
  return sorted;
}

/**
 * Include both neighbours of the edit. A w:del or w:ins on a paragraph
 * mark (CT_TrackChange, §§17.13.5.15, 17.13.5.20) can join the next
 * paragraph. Only adjacency at the edit can change. Follow the
 * old decisions out to their ends, and always keep whole tables together.
 */
function affectedBlocks(body: OoxmlBodyNode, index: number, items: readonly ReviewRevisionItem[]) {
  const blocks = body.children;
  const table = blocks[index]!.kind === 'table';
  let left = table ? index : Math.max(0, index - 1);
  let right = table ? index : Math.min(blocks.length - 1, index + 1);
  // The neighbour is the next paragraph across position markers, including
  // w:bookmarkStart and w:bookmarkEnd (CT_Bookmark, CT_MarkupRange,
  // §§17.13.6.2, 17.13.6.1). Use the same rule as followingSiblingParagraphs.
  while (left > 0 && isInertMarker(blocks[left]!)) left--;
  while (right + 1 < blocks.length && isInertMarker(blocks[right]!)) right++;
  if (index - left > MAX_DISTANCE || right - index > MAX_DISTANCE) return;
  // A move (w:moveFrom/w:moveTo, CT_RunTrackChange, §§17.13.5.22, 17.13.5.25)
  // may have its other half in a different table. Keep both halves or decline.
  const moves = holdsMoveNode(blocks[index]!);
  const owner = new Map<string, number>();
  const firstBlock = moves ? 0 : Math.max(0, index - MAX_DISTANCE);
  const lastBlock = moves ? blocks.length : Math.min(blocks.length, index + MAX_DISTANCE + 1);
  for (let i = firstBlock; i < lastBlock; i++) {
    const node = blocks[i]!;
    if (moves && holdsMoveNode(node)) {
      if (Math.abs(i - index) > MAX_DISTANCE) return;
      left = Math.min(i, left);
      right = Math.max(i, right);
    }
    if (Math.abs(i - index) > MAX_DISTANCE) continue;
    if (node.kind === 'paragraph') owner.set(node.id, i);
    else if (
      node.kind === 'table' &&
      ((i >= left && i <= right) || (moves && holdsMoveNode(node)))
    ) {
      if (node.children.length > MAX_ITEMS) return;
      for (const id of paragraphIdsWithin(node)) owner.set(id, i);
    }
  }
  const inside = (id: string) => {
    const at = owner.get(id);
    return at !== undefined && at >= left && at <= right;
  };
  for (let turn = 0; turn < MAX_EXPANSIONS; turn++) {
    let lo = left,
      hi = right,
      first = -1,
      last = -1;
    for (let i = 0; i < items.length; i++) {
      const ranges = items[i]!.ranges;
      if (!ranges.some((range) => inside(range.start.paragraphId) || inside(range.end.paragraphId)))
        continue;
      if (first < 0) first = i;
      last = i;
      for (const range of ranges) {
        const block = owner.get(range.start.paragraphId);
        if (block === undefined || range.end.paragraphId !== range.start.paragraphId) return;
        lo = Math.min(lo, block);
        hi = Math.max(hi, block);
      }
    }
    if (first < 0 || last - first + 1 > MAX_ITEMS || 2 * (last - first + 1) > items.length) return;
    if (lo === left && hi === right) {
      for (let i = left; i <= right; i++) {
        const block = blocks[i]!;
        if (
          (block.kind !== 'paragraph' && block.kind !== 'table' && !isInertMarker(block)) ||
          (!moves && holdsMoveNode(block))
        )
          return;
      }
      return { left, right, first, last };
    }
    left = lo;
    right = hi;
  }
}

export function reviewItemsAfterNewRun(
  before: OoxmlPart,
  after: OoxmlPart,
  previous: readonly ReviewRevisionItem[],
  derive: (part: OoxmlPart, sort: boolean) => readonly ReviewRevisionItem[]
): readonly ReviewRevisionItem[] | undefined {
  // For short queues the extra two reads cost more than one full derivation.
  if (previous.length < 64 || before.root.kind !== 'document' || after.root.kind !== 'document')
    return;
  const body = before.root.children[0],
    nextBody = after.root.children[0];
  if (body?.kind !== 'body' || nextBody?.kind !== 'body' || before.root.children.length !== 1)
    return;
  const path = reviewTextPath(before, after);
  if (!path) return;
  const added = newRun(path.old, path.next);
  if (!added || cachedUniqueNode(after.root, added.id) !== added) return;
  const index = body.children.findIndex((b) => b === path.block);
  if (index < 0) return;
  const affected = affectedBlocks(body, index, previous);
  if (!affected) return;
  const sorted = storyOrder(before, added);
  if (sorted === undefined) return;
  const { left, right, first, last } = affected;
  const original = before.root;
  const read = (source: OoxmlBodyNode) =>
    derive(
      {
        ...before,
        root: {
          ...original,
          children: [{ ...source, children: source.children.slice(left, right + 1) }],
        },
      },
      sorted
    );
  // The old slice must reproduce every card, in order, with all site ids.
  // A hidden, unlocated or nonlocal dependency invalidates the whole patch.
  const old = read(body);
  if (
    old.length !== last - first + 1 ||
    !old.every((item, i) => sameCard(previous[first + i]!, item))
  )
    return;
  const next = read(nextBody);
  const known = new Map(old.map((item, i) => [item.id, previous[first + i]!]));
  const out = previous.slice(0, first);
  for (const item of next) {
    const prior = known.get(item.id);
    out.push(prior && sameCard(prior, item) ? prior : item);
  }
  for (let i = last + 1; i < previous.length; i++) out.push(previous[i]!);
  return out;
}
