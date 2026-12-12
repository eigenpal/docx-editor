import type { OffsetSpan } from './tree-op-segments.ts';

/**
 * Whether a control's own characters overlap the offsets an op addresses.
 *
 * THE TWO EDGES ARE DIFFERENT PLACES. The applier gives a boundary offset to the run that starts
 * there, so a point op that writes content at a control's leading edge lands in the control's
 * first run, and the same op at its trailing edge lands in whatever follows. A point that writes
 * nothing — a comment marker, a paragraph split — is beside the control at either edge.
 *
 * A non-empty range that so much as touches the inside is refused WHOLE: a partial edit that
 * clipped itself to the unlocked side would silently do something other than what was asked.
 */
export function intersects(span: OffsetSpan | null, range: OffsetSpan, writes: boolean): boolean {
  if (span === null) return false;
  if (range.end <= range.start) {
    return writes
      ? range.start >= span.start && range.start < span.end
      : range.start > span.start && range.start < span.end;
  }
  return range.start < span.end && range.end > span.start;
}

/** Whether an op addresses only characters this control holds — the "filling in a field" case. */
export function encloses(span: OffsetSpan | null, range: OffsetSpan, writes: boolean): boolean {
  if (span === null) return false;
  if (range.end <= range.start) return intersects(span, range, writes);
  return range.start >= span.start && range.end <= span.end;
}
