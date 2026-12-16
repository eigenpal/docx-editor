// Reposition a review queue when one ordinary text span changes length.
import { changedChild, plainRun, reviewTextPath } from './review-text-path.ts';
import type { OoxmlElement, OoxmlPart } from '../package/ooxml-tree.ts';
import { cachedUniqueNode } from '../package/ooxml-edit.ts';
import { reviewCardText, textUnder } from './review-text.ts';
import { paragraphOffsetIndex } from './tree-op-segments.ts';
import { collectRevisionSites } from './tree-op-revisions.ts';
import {
  carryReviewEndpoints,
  indexReviewEndpoints,
  registerRevisionSiteNodeIds,
  revisionSiteNodeIdsOf,
  type ReviewItem,
  type ReviewPosition,
  type ReviewRange,
  type ReviewRevisionItem,
} from './review-items.ts';

function plainSpan(a: OoxmlElement, b: OoxmlElement, part: OoxmlPart): boolean {
  // w:rPrChange (CT_RPrChange, §17.13.5.31) spans the whole run. It keeps
  // that range when the original properties stay and only the text changes.
  if (plainRun(a) && plainRun(b)) {
    const properties = a.children.filter((child) => child.kind === 'runProperties');
    const next = b.children.filter((child) => child.kind === 'runProperties');
    return properties.length === next.length && properties.every((node, i) => node === next[i]);
  }
  const insertion = (node: OoxmlElement) =>
    node.kind === 'revisionInsert' &&
    node.children.every(plainRun) &&
    collectRevisionSites({ ...part, root: node }).every((site) => site.node === node);
  return insertion(a) && insertion(b);
}

// A w:del within w:ins (CT_RunTrackChange, ECMA-376 Part 1 §§17.13.5.14,
// 17.13.5.18) has its own range. Keep that deletion intact and move only
// the endpoints at or after the changed w:r (CT_R, §17.3.2.25).
function changedText(span: [OoxmlElement, OoxmlElement], part: OoxmlPart) {
  if (plainSpan(span[0], span[1], part)) return span;
  if (
    span[0].kind !== 'revisionInsert' ||
    !span[0].children.every((child) => child.kind === 'revisionDelete' || plainRun(child))
  )
    return null;
  const run = changedChild(span[0], span[1]);
  return run && plainRun(run[0]) && plainSpan(run[0], run[1], part) ? run : null;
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
  const span = changedChild(old, next);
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
  let result: ReviewItem[] | undefined;
  const index = indexReviewEndpoints(items);
  const slots = index ? (index.endpoints.get(id) ?? []) : undefined;
  const count = slots?.length ?? items.length;
  for (let at = 0; at < count; at++) {
    const i = slots ? slots[at]! : at;
    const item = items[i]!;
    if (item.kind !== 'revision') {
      if (item.range?.start.paragraphId === id || item.range?.end.paragraphId === id) return null;
      continue;
    }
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
    if (!ranges) continue;
    const sites = revisionSiteNodeIdsOf(item);
    let text = item.text;
    if (rowMarker !== undefined && sites.includes(rowMarker)) {
      if (item.revisionKind !== 'structural' || item.readOnly) return null;
      const updated = rowPreview(after, item, old, next, previous.length);
      if (updated === null) return null;
      text = updated;
      rowMarker = undefined;
      if (insertion && sites.includes(span[0].id)) insertion = false;
    } else if (insertion && sites.includes(span[0].id)) {
      if (item.revisionKind !== 'insert') return null;
      if (sites.length !== 1 && !endsAtMark(sites, span[0].id, before, old)) return null;
      const suffix = sites.length === 1 ? '' : '\n';
      if (text !== reviewCardText([span[0]]) + suffix) return null;
      text = reviewCardText([span[1]]) + suffix;
      insertion = false;
    }
    result ??= items.slice();
    result[i] = registerRevisionSiteNodeIds({ ...item, ranges, text }, sites);
  }
  if (insertion || rowMarker !== undefined) return null;
  if (index && result) carryReviewEndpoints(result, index);
  return result ?? items;
}
