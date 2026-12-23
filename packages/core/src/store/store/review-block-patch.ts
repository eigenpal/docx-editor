// Recompute whole review decisions near an edit to a run or paragraph break.
import { cachedUniqueNode } from '../package/ooxml-edit.ts';
import {
  DESCENDANT_ID,
  DRAWING,
  FIELD,
  MOVE_START,
  NESTED_PARAGRAPH,
  paragraphContentFlags,
} from '../package/paragraph-content-flags.ts';
import {
  WML_NAMESPACE_URI,
  type OoxmlBodyNode,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlPart,
} from '../package/ooxml-tree.ts';
import { sameCard } from './review-item-identity.ts';
import { holdsStructuralChange, type ReviewRevisionItem } from './review-items.ts';
import { changedChild, plainRun, reviewTextPath } from './review-text-path.ts';
import { holdsMoveNode, holdsRevisionContainer } from './revision-container-presence.ts';
import { isInertMarker } from './revision-marker-content.ts';
import { paragraphsWithOrdinaryMoves } from './revision-move-ranges.ts';
import { movedMarkOf } from './revision-table-moved-rows.ts';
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

function revisionId(node: OoxmlElement): string | undefined {
  for (const attr of node.attributes)
    if (attr.localName === 'id' && attr.namespaceUri === WML_NAMESPACE_URI) return attr.value;
}

// Accepting or rejecting a w:rPrChange (CT_RPrChange, §17.13.5.31)
// can remove a link in a chain of formatting decisions. Limit the patch
// to direct w:r (CT_R, §17.3.2.25) whose text stays in place. The new
// w:rPr (CT_RPr, §17.3.2.28) must introduce no records of its own.
function decidedRunFormatting(a: OoxmlElement, b: OoxmlElement): boolean {
  if (a.children.length !== b.children.length) return false;
  let decided = false;
  for (let i = 0; i < a.children.length; i++) {
    const before = a.children[i]!;
    const after = b.children[i]!;
    if (before === after) continue;
    if (
      before.kind !== 'run' ||
      after.kind !== 'run' ||
      before.id !== after.id ||
      before.attributes !== after.attributes ||
      before.namespaceBindings !== after.namespaceBindings ||
      !removedRunRecord(before, after)
    )
      return false;
    decided = true;
  }
  return decided && !holdsMoveNode(a) && !holdsMoveNode(b);
}

function removedRunRecord(before: OoxmlElement, after: OoxmlElement): boolean {
  const props = before.children[0];
  if (props?.kind !== 'runProperties' || before.children.length < 2) return false;
  const next = after.children[0];
  const offset = next?.kind === 'runProperties' ? 0 : 1;
  if (after.children.length !== before.children.length - offset) return false;
  for (let i = 1; i < before.children.length; i++) {
    const text = before.children[i]!;
    if (text.kind !== 'text' || text !== after.children[i - offset]) return false;
  }
  if (
    next?.kind === 'runProperties' &&
    (holdsRevisionContainer(next) ||
      holdsMoveNode(next) ||
      next.children.some(
        (n) => n.kind !== 'generic' || n.children.length > 0 || revisionId(n) !== undefined
      ))
  )
    return false;
  return props.children.some(
    (node) => node.namespaceUri === WML_NAMESPACE_URI && node.localName === 'rPrChange'
  );
}

// A later split can use the proof for its old root. Never keep a set of
// all revision ids for each undo entry or infer uniqueness for a new id.
const verifiedOrder = new WeakMap<OoxmlElement, boolean>();

// A repeated address can connect remote sites, or assign a new suffix to a
// later card. Keep the story's ordering rule even when a row marker lies outside.
function storyOrder(part: OoxmlPart, added?: OoxmlElement): boolean | undefined {
  const known = verifiedOrder.get(part.root);
  if (known !== undefined && added?.kind !== 'revisionInsert') return known;
  const ids = new Set<string>();
  if (added?.kind === 'revisionInsert') {
    const id = revisionId(added);
    if (id === undefined) return;
    ids.add(id);
  }
  let sorted = false;
  for (const site of collectRevisionSites(part)) {
    const id = revisionId(site.node);
    if (id === undefined) return;
    const count = ids.size;
    ids.add(id);
    if (ids.size === count) return;
    if (
      site.node.kind === 'moveFromRangeStart' ||
      site.node.kind === 'moveToRangeStart' ||
      (site.parent?.localName === 'trPr' &&
        (site.node.localName === 'ins' || site.node.localName === 'del'))
    )
      sorted = true;
  }
  verifiedOrder.set(part.root, sorted);
  return sorted;
}

/**
 * Include both neighbours of the edit. A w:del or w:ins on a paragraph
 * mark (CT_TrackChange, §§17.13.5.15, 17.13.5.20) can join the next
 * paragraph. Only adjacency at the edit can change. Follow the
 * old decisions out to their ends, and always keep whole tables together.
 */
function affectedBlocks(
  body: OoxmlBodyNode,
  index: number,
  items: readonly ReviewRevisionItem[],
  join: boolean
) {
  const blocks = body.children;
  const table = blocks[index]!.kind === 'table';
  let left = table ? index : Math.max(0, index - 1);
  let right = table ? index : Math.min(blocks.length - 1, index + (join ? 2 : 1));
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

// Splitting inside one plain w:r (CT_R, §17.3.2.25) replaces its
// w:t (CT_Text, §17.3.3.31) with two pieces. A copied w:rPrChange
// (CT_RPrChange, §17.13.5.31) could also duplicate a revision address.
function plainText(node: OoxmlNode | undefined): string | undefined {
  if (node?.kind !== 'run' || holdsRevisionContainer(node)) return;
  const start = node.children[0]?.kind === 'runProperties' ? 1 : 0;
  const text = node.children[start];
  if (node.children.length !== start + 1 || text?.kind !== 'text') return;
  const value = text.children[0];
  if (text.children.length === 1 && value?.kind === 'textValue') return value.value;
}

// A split of w:p (CT_P, ECMA-376 Part 1 §17.3.1.22), or
// the inverse join. All original content must survive in
// order. Re-read w:pPr (CT_PPr, §17.3.1.26) on both sides: its mark
// can move to a new paragraph or become part of a different decision.
function breakIndex(before: OoxmlPart, after: OoxmlPart): number | undefined {
  const pair = changedChild(before.root, after.root);
  if (!pair) return;
  const [whole, split] =
    pair[0].children.length < pair[1].children.length ? pair : [pair[1], pair[0]];
  const a = whole.children,
    b = split.children;
  if (b.length !== a.length + 1) return;
  let index = 0;
  while (index < a.length && a[index] === b[index]) index++;
  const original = a[index],
    head = b[index],
    tail = b[index + 1];
  if (
    original?.kind !== 'paragraph' ||
    head?.kind !== 'paragraph' ||
    tail?.kind !== 'paragraph' ||
    head.id !== original.id
  )
    return;
  for (let i = index + 1; i < a.length; i++) if (a[i] !== b[i + 1]) return;
  const moves = paragraphsWithOrdinaryMoves(before.root);
  for (const paragraph of [original, head, tail]) {
    if (
      paragraphContentFlags(paragraph) & (DRAWING | FIELD | NESTED_PARAGRAPH) ||
      holdsMoveNode(paragraph) ||
      movedMarkOf(paragraph) ||
      moves === 'everywhere' ||
      moves.has(paragraph.id)
    )
      return;
  }
  const contentStart = (p: OoxmlElement) => (p.children[0]?.kind === 'paragraphProperties' ? 1 : 0);
  let at = contentStart(original);
  let i = contentStart(head);
  while (i < head.children.length && head.children[i] === original.children[at]) {
    i++;
    at++;
  }
  let j = contentStart(tail);
  if (i < head.children.length) {
    if (i !== head.children.length - 1) return;
    const text = plainText(original.children[at++]);
    const left = plainText(head.children[i]);
    const right = plainText(tail.children[j++]);
    if (
      !text ||
      !left ||
      !right ||
      left.length + right.length !== text.length ||
      !text.startsWith(left) ||
      !text.endsWith(right)
    )
      return;
  }
  for (; j < tail.children.length; j++) if (tail.children[j] !== original.children[at++]) return;
  return at === original.children.length ? index : undefined;
}

// A split or join between unmarked neighbours cannot touch a decision.
// Check both neighbours because a paragraph mark reads the next w:p.
// A non-paragraph (including a range boundary) needs the full adjacency check.
function unmarkedBreak(body: OoxmlBodyNode, index: number, split: boolean): boolean {
  for (let i = index - 1; i <= index + (split ? 2 : 1); i++) {
    const node = body.children[i];
    if (node && paragraphContentFlags(node) & (DESCENDANT_ID | MOVE_START | NESTED_PARAGRAPH))
      return false;
  }
  return true;
}

export function reviewItemsAfterBlockEdit(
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
  const delta = nextBody.children.length - body.children.length;
  let index: number | undefined;
  let added: OoxmlElement | undefined;
  if (delta) {
    index = breakIndex(before, after);
    if (index === undefined) return;
    if (unmarkedBreak(body, index, delta < 0) && unmarkedBreak(nextBody, index, delta > 0))
      return previous;
  } else {
    const path = reviewTextPath(before, after, decidedRunFormatting);
    if (!path) return;
    added = newRun(path.old, path.next);
    if (added) {
      if (cachedUniqueNode(after.root, added.id) !== added) return;
    } else if (!path.formatting) return;
    index = body.children.findIndex((b) => b === path.block);
    if (index < 0) return;
  }
  const affected = affectedBlocks(body, index, previous, delta < 0);
  if (!affected) return;
  const sorted = storyOrder(before, added);
  if (sorted === undefined || (!added && storyOrder(after) !== sorted)) return;
  const { left, right, first, last } = affected;
  const original = before.root;
  const read = (source: OoxmlBodyNode, end: number) =>
    derive(
      {
        ...before,
        root: {
          ...original,
          children: [{ ...source, children: source.children.slice(left, end + 1) }],
        },
      },
      sorted
    );
  // The old slice must reproduce every card, in order, with all site ids.
  // A hidden, unlocated or nonlocal dependency invalidates the whole patch.
  const old = read(body, right);
  if (
    old.length !== last - first + 1 ||
    !old.every((item, i) => sameCard(previous[first + i]!, item))
  )
    return;
  const next = read(nextBody, right + delta);
  if (!added && next.some((item) => !item.ranges.length || holdsStructuralChange(item))) return;
  const known = new Map(old.map((item, i) => [item.id, previous[first + i]!]));
  const out = previous.slice(0, first);
  for (const item of next) {
    const prior = known.get(item.id);
    out.push(prior && sameCard(prior, item) ? prior : item);
  }
  for (let i = last + 1; i < previous.length; i++) out.push(previous[i]!);
  return out;
}
