// Reposition a review queue when one ordinary text span changes length.
import { changedChild, reviewTextPath } from './review-text-path.ts';
import type { OoxmlElement, OoxmlNode, OoxmlPart } from '../package/ooxml-tree.ts';
import { cachedUniqueNode } from '../package/ooxml-edit.ts';
import { reviewCardText, textUnder } from './review-text.ts';
import { paragraphOffsetIndex } from './tree-op-segments.ts';
import { collectRevisionSites } from './tree-op-revisions.ts';
import { isInertMarker } from './revision-marker-content.ts';
import { joinedMembersOf, joinedText, registerJoinedMembers } from './review-table-boundaries.ts';
import {
  carryReviewEndpoints,
  holdsStructuralChange,
  indexReviewEndpoints,
  registerRevisionSiteNodeIds,
  revisionSiteNodeIdsOf,
  type ReviewItem,
  type ReviewPosition,
  type ReviewRange,
  type ReviewRevisionItem,
} from './review-items.ts';

// A w:r with only text, tabs and breaks (CT_R, CT_Br, §§17.3.2.25, 17.3.3.1) holds no
// revision site, and its preview is the text the offset model counts.
const inertRun = (node: OoxmlNode) =>
  node.kind === 'run' &&
  node.children.every(
    (child) =>
      child.kind === 'runProperties' ||
      child.kind === 'text' ||
      child.kind === 'tab' ||
      child.kind === 'hardBreak'
  );

/** Two nodes with the same element, attributes, and content, whatever their node ids. */
function sameContent(a: OoxmlNode, b: OoxmlNode): boolean {
  if (a === b) return true;
  if (a.kind === 'textValue' || b.kind === 'textValue')
    return a.kind === 'textValue' && b.kind === 'textValue' && a.value === b.value;
  return (
    a.kind === b.kind &&
    a.localName === b.localName &&
    a.namespaceUri === b.namespaceUri &&
    a.attributes.length === b.attributes.length &&
    a.attributes.every((attribute, i) => {
      const other = b.attributes[i]!;
      return (
        attribute.namespaceUri === other.namespaceUri &&
        attribute.localName === other.localName &&
        attribute.value === other.value
      );
    }) &&
    a.children.length === b.children.length &&
    a.children.every((child, i) => sameContent(child, b.children[i]!))
  );
}

function plainSpan(a: OoxmlElement, b: OoxmlElement, part: OoxmlPart): boolean {
  // w:rPrChange (CT_RPrChange, §17.13.5.31) spans the whole run. It keeps
  // that range when the original properties stay and only the text changes.
  // An edit can write equal properties under new node ids: they still hold,
  // unless they hold a revision, whose site is named by node id.
  if (inertRun(a) && inertRun(b)) {
    const properties = a.children.filter((child) => child.kind === 'runProperties');
    const next = b.children.filter((child) => child.kind === 'runProperties');
    if (properties.length !== next.length) return false;
    if (properties.every((node, i) => node === next[i])) return true;
    return (
      collectRevisionSites({ ...part, root: a }).length === 0 &&
      properties.every((node, i) => sameContent(node, next[i]!))
    );
  }
  const insertion = (node: OoxmlElement) =>
    node.kind === 'revisionInsert' &&
    node.children.every(inertRun) &&
    collectRevisionSites({ ...part, root: node }).every((site) => site.node === node);
  return insertion(a) && insertion(b);
}

// The w:r that holds a comment's w:commentReference (CT_Markup, §17.13.4.5), beside its range.
const referenceRun = (node: OoxmlNode) =>
  node.kind === 'run' &&
  node.children.some((child) => child.kind === 'commentReference') &&
  node.children.every(
    (child) => child.kind === 'runProperties' || child.kind === 'commentReference'
  );

/** The one w:r an edit replaced in place, also under a new id; every other child the same. */
function changedRun(a: OoxmlElement, b: OoxmlElement): [OoxmlElement, OoxmlElement] | null {
  if (a.children.length !== b.children.length) return null;
  let pair: [OoxmlElement, OoxmlElement] | null = null;
  for (let i = 0; i < a.children.length; i++) {
    const left = a.children[i]!;
    const right = b.children[i]!;
    if (left === right) continue;
    if (pair || left.kind !== 'run' || right.kind !== 'run') return null;
    pair = [left, right];
  }
  return pair;
}

// A w:del within w:ins (CT_RunTrackChange, ECMA-376 Part 1 §§17.13.5.14,
// 17.13.5.18) has its own range, and a comment or bookmark marker in it its own end
// (w:commentRangeStart, w:commentRangeEnd, w:bookmarkEnd: CT_MarkupRange, §§17.13.4.4,
// 17.13.4.3, 17.13.6.1; w:bookmarkStart: CT_Bookmark, §17.13.6.2). Keep them, and the
// run with the comment's reference, intact and move
// only the endpoints at or after the changed w:r (CT_R, §17.3.2.25).
function changedText(span: [OoxmlElement, OoxmlElement], part: OoxmlPart) {
  if (plainSpan(span[0], span[1], part)) return span;
  if (
    span[0].kind !== 'revisionInsert' ||
    !span[0].children.every(
      (child) =>
        child.kind === 'revisionDelete' ||
        inertRun(child) ||
        referenceRun(child) ||
        isInertMarker(child)
    )
  )
    return null;
  const run = changedChild(span[0], span[1]) ?? changedRun(span[0], span[1]);
  return run && inertRun(run[0]) && plainSpan(run[0], run[1], part) ? run : null;
}

// A paragraph-mark insertion (w:ins, CT_TrackChange, §17.13.5.20)
// appends one newline to the preview at the end of its paragraph.
function endsAtMark(
  sites: readonly string[],
  insertion: string,
  part: OoxmlPart,
  paragraph: OoxmlElement
): boolean {
  if (sites.length !== 2) return false;
  const mark = sites[0] === insertion ? sites[1] : sites[0];
  return collectRevisionSites({ ...part, root: paragraph }).some(
    (site) => site.paragraphMark && site.node.localName === 'ins' && site.node.id === mark
  );
}

// A tracked w:tr (CT_Row, §17.4.78) shows all its paragraphs, separated by newlines.
// Reproduce that exact preview before replacing a paragraph. A nested row end,
// mixed group or independent marker can have different ranges and needs a full read.
function rowPreview(
  part: OoxmlPart,
  item: ReviewRevisionItem,
  old: OoxmlElement,
  next: OoxmlElement,
  oldLength: number
): string | null {
  const lines: string[] = [];
  let at = -1;
  for (const { partName, start, end } of item.ranges) {
    if (partName !== part.name || start.paragraphId !== end.paragraphId || start.offset !== 0)
      return null;
    // The text operation moved the id index to the new root. All other
    // paragraphs retain their identity. Never rebuild the old index.
    const original =
      start.paragraphId === old.id ? old : cachedUniqueNode(part.root, start.paragraphId);
    if (original?.kind !== 'paragraph') return null;
    if (start.paragraphId === old.id) {
      if (at !== -1 || end.offset !== oldLength) return null;
      at = lines.length;
    }
    lines.push(textUnder(original));
  }
  if (at === -1 || lines.join('\n') !== item.text) return null;
  lines[at] = textUnder(next);
  return lines.join('\n');
}

/**
 * A text member's preview with one insertion (w:ins, CT_RunTrackChange, §17.13.5.18) changed.
 * The member shows its insertions' text in document order, and a newline for each inserted
 * paragraph mark (§17.13.5.20). Rebuild that text from the member's sites, paragraph by
 * paragraph in its ranges' order; only when it equals the member's preview is the changed
 * insertion's place certain. Otherwise answer null for the full derivation. `part` is the
 * part after the edit: the edit moved the id index to its root, and every paragraph but the
 * changed one keeps its identity. The changed paragraph is read as it was (`old`).
 */
function memberPreview(
  part: OoxmlPart,
  item: ReviewRevisionItem,
  sites: readonly string[],
  old: OoxmlElement,
  span: readonly [OoxmlElement, OoxmlElement]
): string | null {
  const own = new Set(sites);
  const seen = new Set<string>();
  let text = '';
  let at = -1;
  let length = 0;
  for (const range of item.ranges) {
    const id = range.start.paragraphId;
    if (seen.has(id) || range.partName !== part.name) continue;
    seen.add(id);
    const paragraph = id === old.id ? old : cachedUniqueNode(part.root, id);
    if (paragraph?.kind !== 'paragraph') return null;
    // The mark's properties come first in the paragraph, but the mark ends it.
    let mark = '';
    for (const site of collectRevisionSites({ ...part, root: paragraph })) {
      if (!own.has(site.node.id)) continue;
      if (site.paragraphMark) {
        mark = '\n';
        continue;
      }
      const piece = reviewCardText([site.node]);
      if (site.node.id === span[0].id) {
        at = text.length;
        length = piece.length;
      }
      text += piece;
    }
    text += mark;
  }
  if (at === -1 || text !== item.text) return null;
  return text.slice(0, at) + reviewCardText([span[1]]) + text.slice(at + length);
}

/**
 * A direct w:r or w:ins (CT_RunTrackChange, ECMA-376 Part 1 §17.13.5.18)
 * stays nonempty. Every review endpoint lies outside it or on its boundaries.
 * Moving the right boundary preserves order, coincidence and adjacency, even
 * for a decision that continues into another paragraph. Creating or removing
 * the last character can split or join decisions and needs the full derivation.
 */
export function repositionTextReviews(
  before: OoxmlPart,
  after: OoxmlPart,
  id: string,
  items: readonly ReviewRevisionItem[]
): readonly ReviewRevisionItem[] | null;
export function repositionTextReviews(
  before: OoxmlPart,
  after: OoxmlPart,
  id: string,
  items: readonly ReviewItem[]
): readonly ReviewItem[] | null;
export function repositionTextReviews(
  before: OoxmlPart,
  after: OoxmlPart,
  id: string,
  items: readonly ReviewItem[]
): readonly ReviewItem[] | null {
  const path = reviewTextPath(before, after);
  if (!path || path.old.id !== id) return null;
  const { old, next } = path;
  let { rowMarker } = path;
  let span = changedChild(old, next);
  // A w:hyperlink (CT_Hyperlink, §17.16.22) with the same attributes holds the change: the
  // changed w:r or w:ins in it moves offsets as it does directly in the paragraph.
  while (span?.[0].kind === 'hyperlink') span = changedChild(span[0], span[1]);
  if (!span) return null;
  const changed = changedText(span, before);
  if (!changed) return null;
  const previous = paragraphOffsetIndex(old);
  const current = paragraphOffsetIndex(next);
  // reviewItemPositionRank clamps larger offsets, which can change sort ties.
  if (previous.length >= 1_000_000 || current.length >= 1_000_000) return null;
  const a = previous.spanOf(changed[0]);
  const b = current.spanOf(changed[1]);
  if (!a || !b || a.start !== b.start || a.end <= a.start || b.end <= b.start) return null;
  const delta = b.end - a.end;
  if (!delta || current.length - previous.length !== delta) return null;
  const move = (point: ReviewPosition) =>
    point.paragraphId !== id || point.offset <= a.start
      ? point
      : point.offset >= a.end
        ? { ...point, offset: point.offset + delta }
        : null;

  let insertion = span[0].kind === 'revisionInsert';
  /**
   * The item with its endpoints in this paragraph moved, and its preview updated: the item
   * itself when nothing moved, null when only the full derivation can tell. A joined decision
   * (`review-table-boundaries.ts`) updates each member the same way and splices the changed
   * member's text in at that member's place in the joined preview.
   */
  const update = (item: ReviewRevisionItem, member = false): ReviewRevisionItem | null => {
    let ranges: ReviewRange[] | undefined;
    for (let j = 0; j < item.ranges.length; j++) {
      const range = item.ranges[j]!;
      if (range.start.paragraphId !== id && range.end.paragraphId !== id) continue;
      if (range.partName !== after.name) return null;
      const start = move(range.start);
      const end = move(range.end);
      if (!start || !end) return null;
      if (start !== range.start || end !== range.end) {
        ranges ??= item.ranges.slice();
        ranges[j] = { ...range, start, end };
      }
    }
    if (!ranges) return item;
    const sites = revisionSiteNodeIdsOf(item);
    const members = joinedMembersOf(item);
    if (members) {
      if (item.readOnly) return null;
      const moved: ReviewRevisionItem[] = [];
      for (const member of members) {
        const next = update(member.item, true);
        if (!next) return null;
        moved.push(next);
      }
      // A member's text can gain or lose its last line break, which decides the separator.
      const { text, layout } = joinedText(moved);
      return registerJoinedMembers(
        registerRevisionSiteNodeIds({ ...item, ranges, text }, sites),
        layout
      );
    }
    // A decision that holds a table's rows with other edits, but no member list, is read again.
    if (item.revisionKind !== 'structural' && holdsStructuralChange(item)) return null;
    let text = item.text;
    if (rowMarker !== undefined && sites.includes(rowMarker)) {
      if (item.revisionKind !== 'structural' || item.readOnly) return null;
      const updated = rowPreview(after, item, old, next, previous.length);
      if (updated === null) return null;
      text = updated;
      rowMarker = undefined;
      if (insertion && sites.includes(span[0].id)) insertion = false;
    } else if (insertion && sites.includes(span[0].id) && member && sites.length > 1) {
      // A text member of a joined decision can hold several insertions and paragraph marks.
      if (item.revisionKind !== 'insert' || item.readOnly) return null;
      const updated = memberPreview(after, item, sites, old, span);
      if (updated === null) return null;
      text = updated;
      insertion = false;
    } else if (insertion && sites.includes(span[0].id)) {
      if (item.revisionKind !== 'insert') return null;
      if (sites.length !== 1 && !endsAtMark(sites, span[0].id, before, old)) return null;
      const suffix = sites.length === 1 ? '' : '\n';
      if (text !== reviewCardText([span[0]]) + suffix) return null;
      text = reviewCardText([span[1]]) + suffix;
      insertion = false;
    }
    return registerRevisionSiteNodeIds({ ...item, ranges, text }, sites);
  };

  let result: ReviewItem[] | undefined;
  const index = indexReviewEndpoints(items);
  const slots = index ? (index.endpoints.get(id) ?? []) : undefined;
  const count = slots?.length ?? items.length;
  for (let at = 0; at < count; at++) {
    const i = slots ? slots[at]! : at;
    const item = items[i]!;
    if (item.kind !== 'revision') {
      const range = item.range;
      if (range?.start.paragraphId !== id && range?.end.paragraphId !== id) continue;
      // A comment's ends are w:commentRangeStart and w:commentRangeEnd (CT_MarkupRange,
      // §§17.13.4.4, 17.13.4.3), siblings of the changed w:r or w:ins, never inside it: they
      // move as revision ends do. Other items are read again.
      if (item.kind !== 'comment' || !range || range.partName !== after.name) return null;
      const start = move(range.start);
      const end = move(range.end);
      if (!start || !end) return null;
      if (start === range.start && end === range.end) continue;
      result ??= items.slice();
      result[i] = { ...item, range: { ...range, start, end } };
      continue;
    }
    const updated = update(item);
    if (!updated) return null;
    if (updated === item) continue;
    result ??= items.slice();
    result[i] = updated;
  }
  if (insertion || rowMarker !== undefined) return null;
  if (index && result) carryReviewEndpoints(result, index);
  return result ?? items;
}
