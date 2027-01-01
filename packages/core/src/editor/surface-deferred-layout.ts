// The pages after the screen, laid out after the commit that moved them.
//
// One edit near the top of a long document can move every later page: a paragraph that turns
// into a list item wraps one more line, and everything below shifts. Laying out hundreds of
// shifted pages inside the commit took most of a second. Here the commit runs the same pass
// as steps (`layout-steps.ts`) and stops once it has completed the pages the reader can see.
// It publishes those pages with the previous layout's pages after them, and finishes the same
// pass in short tasks, then publishes the real layout. Until then a page after the screen can
// show where its content stood before the edit.
//
// A newer edit drops the paused pass and restores the session to its state before that pass,
// then lays out from there; any other layout first finishes the paused pass. A pass that
// cannot be put back (several sections, footnotes) is asked to wrap up and finished instead of
// dropped: a footnote search then stops after its current round, and the next pass continues
// it. A pass that finishes within its budget, or that never reports pages, lays out as before.

import { documentOrder, indexPositions } from '../layout/document-order.ts';
import { tableContextAt } from '../layout/semantic-cell-selection.ts';
import { paragraphLinesFor } from '../layout/paragraph-lines.ts';
import type { SemanticSelection } from '../layout/semantic-interaction.ts';
import { authorSlotsOf } from '../output/revision-presentation.ts';
import { drainLayoutSteps, type LayoutProgress, type LayoutSteps } from '../layout/layout-steps.ts';
import type { SemanticLayout } from '../layout/semantic-records.ts';
import { OPENING_FIRST_SCREEN_PAGES } from './surface-progressive-open.ts';
import { tablePreviewPages } from './surface-table-preview.ts';
import { joinPreviewPages } from './surface-format-preview.ts';

/** The foreground budget before a pass may hand its later pages to the background. */
let foregroundMs = 40;
/** Background slice length, in milliseconds: short enough to leave room for a frame. */
const BACKGROUND_SLICE_MS = 12;
/** Fewer pages than this left after the screen are cheaper to finish now. */
const MIN_DEFERRED_PAGES = 8;

let pageAfterViewForTest: number | null = null;

/** @internal Test hook: defer after `page`, with a foreground budget of `budgetMs`. */
export function setDeferredLayoutForTest(page: number | null, budgetMs = 40): () => void {
  const previous = [pageAfterViewForTest, foregroundMs] as const;
  pageAfterViewForTest = page;
  foregroundMs = budgetMs;
  return () => {
    [pageAfterViewForTest, foregroundMs] = previous;
  };
}

export interface DeferredLayoutHost {
  now(): number;
  /** The window the pages paint in: its frames, not the script's, decide "after paint". */
  view?(): Window;
  /** The first page index the commit may leave to the background, or undefined for none. */
  pageAfterView(): number | undefined;
  /** The layout on screen now. */
  current(): SemanticLayout | null;
  selection?(): SemanticSelection;
  /**
   * Whether the layout on screen stops before the end of the document, as during an opening.
   * Its later pages do not exist yet, so a pass defers however few of them there are.
   */
  partial?(): boolean;
  /** All paragraphs retain their offsets across the edit. */
  stablePositions?(): boolean;
  /** A later queued edit supersedes a prepared pass. Resume only the latest. */
  afterInput?(run: () => void): void;
  /** The model revision now; a finished pass for an older one is not published. */
  revision(): number;
  /** Publish a finished layout of the current revision. */
  publish(layout: SemanticLayout): void;
  /** Save the layout session's state before a pass; the answer puts it back. */
  snapshot(): () => void;
  /** Told when a pass starts or stops finishing in the background. */
  pendingChanged?(pending: boolean): void;
  /**
   * Told the milliseconds of main-thread work one pass took, its foreground part and every
   * background slice together, once the pass ends. A pass dropped for a newer edit is not a
   * pass of its own: its time is added to the pass that replaces it.
   */
  passTimed?(ms: number): void;
}

export interface DeferredLayout {
  /**
   * Lay out `steps` for `revision`: the finished layout, or an interim one. A pass with
   * `timed: false` reports no time through `passTimed`.
   */
  run(
    steps: LayoutSteps<SemanticLayout>,
    revision: number,
    timed?: boolean,
    initial?: SemanticLayout,
    changedParagraphs?: number,
    editedParagraph?: string
  ): SemanticLayout;
  /** Finish a deferred pass now. Its layout is published only if still current. */
  finish(): void;
  /**
   * Drop a deferred pass and put the session back as it was before the pass, so a newer
   * edit lays out from there instead of first paying for the rest of an outdated pass.
   */
  abandon(): void;
  /** Whether a pass is still finishing in the background. */
  pending(): boolean;
  /** Drop a deferred pass without finishing it: for teardown only. */
  cancel(): void;
}

function queueTask(run: () => void, view?: Window): void {
  if (typeof MessageChannel === 'function') {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      run();
    };
    channel.port2.postMessage(null);
    return;
  }
  (view ?? globalThis).setTimeout(run, 0);
}

/**
 * Run after the next frame paints, so the edit shows before any background work.
 *
 * The frame is the pages' window's: a frame requested from a hidden opener never comes.
 */
function afterPaint(run: () => void, view?: Window): void {
  const frames = view ?? globalThis;
  if (typeof frames.requestAnimationFrame === 'function') {
    frames.requestAnimationFrame(() => queueTask(run, view));
    return;
  }
  queueTask(run, view);
}

// Formatting the whole body replaces most page records. Do not combine
// the last layout slice, rebuilding every page index, and painting in one
// task. The session is final here. A newer edit can drop these reads.
function* preparePaint(
  steps: LayoutSteps<SemanticLayout>,
  host: DeferredLayoutHost
): LayoutSteps<SemanticLayout> {
  const layout = yield* steps;
  if (layout.pages.length < 64 || !host.selection) return layout;
  yield { pages: layout.pages, settled: true };
  authorSlotsOf(layout);
  yield;
  const { head, anchor } = host.selection();
  if (head.paragraphId !== anchor.paragraphId) {
    indexPositions(documentOrder(layout));
    yield;
  }
  tableContextAt(layout, head.paragraphId);
  yield;
  paragraphLinesFor(layout, head.paragraphId);
  yield;
  return layout;
}

// An opening table can still have hundreds of rows below the last visible page.
// If the caret is already above that page's bottom, a first key needs no extra
// page of w:tr rows (CT_Row, ECMA-376 Part 1 §17.4.78) as a buffer. At a wrap,
// wait for the following page unless the line itself proves the caret fits.
function openingCaretShown(
  host: DeferredLayoutHost,
  progress: LayoutProgress,
  revision: number
): boolean {
  const selection = host.selection?.();
  if (!selection) return false;
  const { head, anchor } = selection;
  if (head.paragraphId !== anchor.paragraphId || head.offset !== anchor.offset) return false;
  const { pages } = progress;
  return paragraphLinesFor({ revision, pages }, head.paragraphId).some(
    ({ line, pageIndex }) =>
      line.range.paragraphId === head.paragraphId &&
      line.range.start <= head.offset &&
      (head.offset < line.range.end ||
        (head.offset === line.range.end && pageIndex + 1 < pages.length))
  );
}

// A paste can extend a single w:p (CT_P, ECMA-376 Part 1 §17.3.1.22)
// beyond the viewport. If its last completed line stops before the new
// caret, the old pages cannot show the pasted w:t (CT_Text, §17.3.3.31).
// Read only the trailing line, never the paragraph index of a growing pass.
function caretBeyondLastLine(host: DeferredLayoutHost, progress: LayoutProgress): boolean {
  const selection = host.selection?.();
  if (!selection) return false;
  const { anchor, head } = selection;
  if (anchor.paragraphId !== head.paragraphId || anchor.offset !== head.offset) return false;
  const fragment = progress.pages.at(-1)?.fragments?.at(-1);
  if (fragment?.kind !== 'paragraph' || fragment.paragraphEnd) return false;
  const range = fragment.lines.at(-1)?.range;
  return !!range && range.paragraphId === head.paragraphId && head.offset >= range.end;
}

export function createDeferredLayout(host: DeferredLayoutHost): DeferredLayout {
  type Paused = {
    readonly steps: LayoutSteps<SemanticLayout>;
    readonly revision: number;
    readonly restore: () => void;
    /** Main-thread milliseconds the pass has taken so far. */
    spent: number;
    readonly timed: boolean;
    /** False when the pass advances state in place: it is finished, never put back. */
    restorable: boolean;
    /** Asks a pass that is not restorable to end early; see {@link LayoutProgress.wrapUp}. */
    wrapUp: (() => void) | undefined;
    /** Only the pass's answer is left to finish; see {@link LayoutProgress.settled}. */
    settled: boolean;
  };
  let paused: Paused | null = null;
  /** Time of dropped passes, owed to the next pass. */
  let carried = 0;
  const report = (timed: boolean, ms: number): void => {
    if (timed) host.passTimed?.(ms);
  };
  const setPaused = (next: Paused | null): void => {
    const changed = (paused === null) !== (next === null);
    paused = next;
    if (changed) host.pendingChanged?.(next !== null);
  };

  const settle = (layout: SemanticLayout, revision: number): void => {
    if (host.revision() === revision) host.publish(layout);
  };

  const drive = (): void => {
    const pass = paused;
    if (!pass) return;
    const began = host.now();
    const deadline = began + BACKGROUND_SLICE_MS;
    for (;;) {
      const next = pass.steps.next();
      if (!next.done && next.value) {
        if (next.value.wrapUp) pass.wrapUp = next.value.wrapUp;
        if (next.value.restorable === false) pass.restorable = false;
        if (next.value.settled) pass.settled = true;
      }
      if (next.done) {
        setPaused(null);
        settle(next.value, pass.revision);
        report(pass.timed, pass.spent + host.now() - began);
        return;
      }
      if (host.now() >= deadline) break;
    }
    pass.spent += host.now() - began;
    queueTask(drive, host.view?.());
  };

  const finish = (): void => {
    const pass = paused;
    if (!pass) return;
    const began = host.now();
    setPaused(null);
    settle(drainLayoutSteps(pass.steps), pass.revision);
    report(pass.timed, pass.spent + host.now() - began);
  };

  return {
    run(steps, revision, timed = true, initial, changedParagraphs = 0, editedParagraph) {
      const restore = host.snapshot();
      const began = host.now();
      // Only the report takes the replaced passes' time; the budget below starts now, so
      // measuring never changes when a pass defers.
      const owed = timed ? carried : 0;
      if (timed) carried = 0;
      // A prepared edit already has the first screen. Even discovering the
      // widths and styles of every changed table can take several frames.
      if (initial) {
        setPaused({
          steps: preparePaint(steps, host),
          revision,
          restore,
          spent: owed,
          timed,
          restorable: true,
          wrapUp: undefined,
          settled: false,
        });
        const current = paused;
        const resume = () =>
          afterPaint(() => {
            if (paused === current) drive();
          }, host.view?.());
        if (host.afterInput) host.afterInput(resume);
        else resume();
        return { ...initial, revision };
      }
      // A large command such as Replace All already spent part of this frame
      // editing the tree. Stop at the visible pages as soon as possible.
      const deadline =
        began +
        (changedParagraphs > 128 ? Math.min(foregroundMs, BACKGROUND_SLICE_MS) : foregroundMs);
      // Once every body page and the visible w:hdr and w:ftr are ready
      // (CT_HdrFtr, ECMA-376 Part 1 §§17.10.4, 17.10.3), only offscreen
      // projections such as NUMPAGES (§17.16.5.42) remain. Give that work
      // the shorter background budget, measured from the same start.
      const shortDeadline = Math.min(deadline, began + BACKGROUND_SLICE_MS);
      const after = pageAfterViewForTest ?? host.pageAfterView();
      const previous = host.current();
      const partial = host.partial?.() === true;
      let progress: LayoutProgress | null = null;
      let openingTable = false;
      let caretDeadline: number | undefined;
      for (;;) {
        const next = steps.next();
        if (next.done) {
          report(timed, owed + host.now() - began);
          return next.value;
        }
        if (next.value) {
          progress = next.value;
          openingTable =
            partial &&
            after !== undefined &&
            after <= OPENING_FIRST_SCREEN_PAGES &&
            previous?.pages.length === after &&
            progress.pages.length === after &&
            progress.pages.at(-1)?.fragments.at(-1)?.kind === 'table' &&
            progress.restorable !== false &&
            !progress.wrapUp &&
            !progress.settled &&
            openingCaretShown(host, progress, revision);
        }
        if (
          after === undefined ||
          !progress?.finalize ||
          !previous ||
          host.now() <
            (openingTable || progress.settled || progress.screenReady ? shortDeadline : deadline)
        )
          continue;
        const selection = editedParagraph ? host.selection?.() : undefined;
        const shiftedTable =
          next.value &&
          selection &&
          !partial &&
          !progress.settled &&
          !progress.screenReady &&
          progress.restorable !== false &&
          previous.pages.length - after >= MIN_DEFERRED_PAGES &&
          Math.abs(progress.pages.length - after) >= MIN_DEFERRED_PAGES &&
          selection.head.paragraphId === editedParagraph
            ? tablePreviewPages(previous.pages, progress.pages, after, selection)
            : undefined;
        if (
          !shiftedTable &&
          !progress.screenReady &&
          ((!openingTable && progress.pages.length <= after) ||
            (!partial &&
              !progress.settled &&
              previous.pages.length - progress.pages.length < MIN_DEFERRED_PAGES))
        )
          continue;
        // Spend at most one extra slice on the caret. A very long paragraph
        // must still give control back to the browser.
        if (!partial && !progress.settled && caretBeyondLastLine(host, progress)) {
          const now = host.now();
          caretDeadline ??= now + BACKGROUND_SLICE_MS;
          if (now < caretDeadline) continue;
        }
        // A synchronous format can precede a keyboard gesture. Preserve
        // its full selection, just as on the first screen of a staged edit.
        // Joining by page number can omit or repeat entire paragraphs.
        const pages =
          shiftedTable ??
          (progress.settled
            ? progress.pages
            : !partial &&
                !progress.screenReady &&
                changedParagraphs > 128 &&
                host.stablePositions?.()
              ? joinPreviewPages(previous, progress.pages).pages
              : [...progress.pages, ...previous.pages.slice(progress.pages.length)]);
        setPaused({
          steps,
          revision,
          restore,
          spent: owed + host.now() - began,
          timed,
          restorable: progress.restorable !== false,
          wrapUp: progress.wrapUp,
          settled: progress.settled === true,
        });
        afterPaint(drive, host.view?.());
        return progress.finalize(pages);
      }
    },
    finish,
    abandon() {
      const pass = paused;
      if (!pass) return;
      // The session already holds the end of a settled pass: there is nothing to put back.
      if (pass.settled) {
        setPaused(null);
        if (pass.timed) carried += pass.spent;
        return;
      }
      // Several sections or footnotes advance their session state in place, so the snapshot
      // taken before the pass cannot put it back: such a pass ends here instead, and its
      // layout reaches the screen only if no newer edit arrived meanwhile.
      if (!pass.restorable) {
        pass.wrapUp?.();
        return finish();
      }
      setPaused(null);
      pass.restore();
      if (pass.timed) carried += pass.spent;
    },
    pending: () => paused !== null,
    cancel() {
      setPaused(null);
    },
  };
}
