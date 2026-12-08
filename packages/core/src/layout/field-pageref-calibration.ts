// The PAGEREF calibration verdict: whether one field paints the page number that layout computes
// or its stored result.
//
// A `PAGEREF` field (ECMA-376 Part 1, §17.16.5.45) names a bookmark in its field code
// (`w:instrText`, §17.16.23). Its stored result is the text between the `separate` and `end`
// `w:fldChar` (CT_FldChar, §17.16.18). Split from `field-page-furniture.ts`, which owns the
// finalize pass that asks for the verdict.

/** Ceiling on the stored texts one field remembers as failed (file-derived input). */
const MAX_REJECTED_TEXTS = 8;

/** One field's calibration state. */
interface PageRefCalibration {
  /** The revision of the live latch, or undefined when the field paints its stored result. */
  latchRevision: number | undefined;
  /** Stored texts that a layout pass compared and found different from the computed number. */
  rejected: string[];
  /** The result text that an undo or redo put back, as the last layout pass read it. */
  restored: object | undefined;
}

/**
 * Sticky PAGEREF calibration state, keyed weakly on each field's calibration cell.
 *
 * The cell (minted and carried across passes by `field-ref.ts`) is the identity; the state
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
 * The verdict is kept per stored text, as REF verdicts are (`field-ref.ts`). A stored text that
 * failed calibration stays rejected: when an undo restores it, the latch ends and the field
 * paints that text again. Any other change of the stored text keeps the latch. So a save that
 * writes the painted number, a concurrent refresh that merges two equal results, and an editor
 * that receives several of these writes in one update all keep the same verdict.
 *
 * An undo or redo that puts a stored result back also ends the latch, whatever the stored
 * text is: the field then shows the stored result, as it does on open, until a later field
 * update. `restored` names the result text that the history step put back
 * (`field-pageref-restore.ts`). Collaboration marks the text that an undo puts back for every
 * participant, so an editor that joined after the update ends the latch too. A field that
 * first meets a restored result has no latch to end and calibrates as on open.
 */
const pageRefCalibrations = new WeakMap<object, PageRefCalibration>();

/** True when this cell's field painted its computed number in the last layout pass. */
export function pageRefLatched(cell: object): boolean {
  return pageRefCalibrations.get(cell)?.latchRevision !== undefined;
}

function reject(state: PageRefCalibration, cached: string): void {
  if (state.rejected.includes(cached)) return;
  if (state.rejected.length >= MAX_REJECTED_TEXTS) state.rejected.shift();
  state.rejected.push(cached);
}

/**
 * Whether one PAGEREF field paints its computed number, taking the calibration against a
 * non-empty cache under the rules above. Shared with the save-time result refresh so the
 * exported bytes and the painted pages read the same verdict; the refresh passes `NaN` as
 * its revision, which can neither latch-collide with nor change a layout pass's state.
 */
export function pageRefCalibrationVerdict(
  cell: object,
  cached: string,
  computed: string,
  revision: number,
  restored?: object
): boolean {
  const layoutPass = Number.isFinite(revision);
  let state = pageRefCalibrations.get(cell);
  let latch = state?.latchRevision;
  // An undo or redo put a stored result back since the last pass: calibrate it again. A pass
  // that reads no restored result forgets the last one, so a later undo that puts the same
  // text back again counts too.
  const putBack = state !== undefined && restored !== undefined && restored !== state.restored;
  if (state && layoutPass) state.restored = restored;
  if (state && putBack) {
    if (layoutPass) state.latchRevision = undefined;
    latch = undefined;
  }
  // A stored text that failed calibration before ends the latch: an undo restored it.
  if (state && latch !== undefined && cached.length > 0 && state.rejected.includes(cached)) {
    if (layoutPass) state.latchRevision = undefined;
    latch = undefined;
  }
  if (state && latch !== undefined) {
    if (cached.length > 0 && computed !== cached && latch === revision) {
      state.latchRevision = undefined;
      reject(state, cached);
      return false;
    }
    return true;
  }
  const live = cached.length === 0 || cached === computed;
  // Only a real layout revision may change the state: a save-time (NaN) latch could never be
  // revoked by the note pass, so it must stay a one-shot answer.
  if (!layoutPass) return live;
  if (!state) {
    state = { latchRevision: undefined, rejected: [], restored };
    pageRefCalibrations.set(cell, state);
  }
  if (live) {
    state.latchRevision = revision;
    const index = state.rejected.indexOf(cached);
    if (index >= 0) state.rejected.splice(index, 1);
  } else {
    reject(state, cached);
  }
  return live;
}
