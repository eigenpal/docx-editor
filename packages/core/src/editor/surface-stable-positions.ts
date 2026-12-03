// Whether text positions on the screen still hold after the commits since the last full layout.
//
// The deferred pass (`surface-deferred-layout.ts`) lays out the pages the reader sees, then
// shows the previous layout's pages after them until the pass finishes. The pages that hold the
// selection's ends count as seen, because the browser selection maps through the painted
// `data-paragraph-id`/`data-start` attributes: a page painted from the previous layout with
// moved offsets would map a selection read back from the DOM to the wrong model position.
//
// After Select All the selection ends on the last page, so a whole-document format change laid
// out every page inside the commit. A format change moves no offset, though: run properties
// (`w:rPr`, CT_RPr, §17.3.2.28), paragraph properties (`w:pPr`, CT_PPr, §17.3.1.26), and the
// paragraph mark's run properties (§17.3.1.29) change how text looks, not where it is. When
// every commit since the last full layout was of that kind, a previous page still maps each
// offset to the same text, and the selection's ends need not hold the pass in the foreground.

import type { TreeDocOp } from '../store/store/tree-op-types.ts';

/** Ops that never change a paragraph id or a text offset. */
const POSITION_STABLE_OPS: ReadonlySet<TreeDocOp['op']> = new Set([
  'setRunProperties',
  'setParagraphProperties',
  'setParagraphMarkProperties',
]);

export interface StablePositions {
  /** Record one committed transaction, from the package revision before it to the one after. */
  noteCommit(ops: readonly TreeDocOp[], before: number, after: number): void;
  /** Record a published layout; `complete` when it holds every page of its revision. */
  noteLayout(layout: { readonly revision: number }, complete: boolean): void;
  /**
   * True when every revision from the last full layout to `revision` came from commits noted
   * here with position-stable ops only. Any other commit (undo, a peer, a structural edit)
   * breaks the chain, so the answer is false until the next full layout.
   */
  stableAt(revision: number): boolean;
}

export function createStablePositions(): StablePositions {
  let complete = -1;
  /** The contiguous run of revisions that position-stable commits produced. */
  let span: { from: number; to: number } | null = null;
  return {
    noteCommit(ops, before, after) {
      if (after === before) return;
      if (ops.length === 0 || !ops.every((op) => POSITION_STABLE_OPS.has(op.op))) {
        span = null;
        return;
      }
      if (span && span.to === before) span.to = after;
      else span = { from: before, to: after };
    },
    noteLayout({ revision }, full) {
      if (!full) return;
      complete = revision;
      if (span && span.to <= revision) span = null;
    },
    stableAt(revision) {
      if (revision === complete) return true;
      return span !== null && span.from <= complete && span.to === revision;
    },
  };
}
