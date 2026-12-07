// The PAGEREF calibration verdict: whether one field paints the page number that layout computes
// or its stored result.
//
// A `PAGEREF` field (ECMA-376 Part 1, §17.16.5.45) names a bookmark in its field code
// (`w:instrText`, §17.16.23). Its stored result is the text between the `separate` and `end`
// `w:fldChar` (CT_FldChar, §17.16.18). Split from `field-page-furniture.ts`, which owns the
// finalize pass that asks for the verdict.

/**
 * One sticky latch: the revision it was taken at, the stored text it was taken against, and the
 * page number the field showed last.
 */
interface PageRefLatch {
  revision: number;
  cached: string;
  shown: string;
}

/**
 * Sticky PAGEREF calibration latches, keyed weakly on each field's calibration cell.
 *
 * The cell (minted and carried across passes by `field-ref.ts`) is the identity; the latch
 * lives here so writing it never mutates a span marker that fragment signatures serialize.
 * The latch records the REVISION it was taken at because one document revision can finalize
 * more than once — the body pass first, then the note pass after overflow sheets shifted
 * body pages — and only the pass's LAST word is the pagination the calibration rule speaks
 * about. So the latch is provisional within its own revision (a same-revision re-finalize
 * whose computed number no longer reproduces the cache revokes it) and sticky across
 * revisions (after an edit the live value diverges from the cache by design, and re-comparing
 * would flip every fresh TOC number back to stale). A compare that FAILS re-checks on later
 * finalizes, so a field whose cache matches only the post-note numbering still goes live.
 *
 * The latch holds only while the stored result keeps the text it was taken against. A changed
 * stored result (an update, its undo or redo, or a write from another editor) calibrates again,
 * so every editor that sees the same tree and pagination paints the same text. One exception
 * keeps this independent of when an editor lays out: a stored result that changes to the number
 * the field already shows (a save that writes the painted number) keeps the latch.
 */
const pageRefLiveLatches = new WeakMap<object, PageRefLatch>();

/** True when this cell's field painted its computed number in the last layout pass. */
export function pageRefLatched(cell: object): boolean {
  return pageRefLiveLatches.has(cell);
}

/**
 * Whether one PAGEREF field paints its computed number, taking the calibration against a
 * non-empty cache under the rules above. Shared with the save-time result refresh so the
 * exported bytes and the painted pages read the same verdict; the refresh passes `NaN` as
 * its revision, which can neither latch-collide with, move, nor revoke a layout pass's latch.
 */
export function pageRefCalibrationVerdict(
  cell: object,
  cached: string,
  computed: string,
  revision: number
): boolean {
  const layoutPass = Number.isFinite(revision);
  let latch = pageRefLiveLatches.get(cell);
  if (latch && latch.cached !== cached) {
    if (cached === latch.shown) {
      if (layoutPass) latch.cached = cached;
    } else {
      if (layoutPass) pageRefLiveLatches.delete(cell);
      latch = undefined;
    }
  }
  if (latch) {
    if (cached.length > 0 && computed !== cached && latch.revision === revision) {
      pageRefLiveLatches.delete(cell);
      return false;
    }
    if (layoutPass) latch.shown = computed;
    return true;
  }
  const live = cached.length === 0 || cached === computed;
  // Only a real layout revision may latch: a save-time (NaN) latch could never be revoked
  // by the note pass, so it must stay a one-shot answer.
  if (live && layoutPass) pageRefLiveLatches.set(cell, { revision, cached, shown: computed });
  return live;
}
