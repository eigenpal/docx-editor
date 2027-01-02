import { knownTextLength } from '../store/package/block-facts.ts';
import type { OoxmlNode } from '../store/package/ooxml-tree.ts';
// The internal seam a large open uses to finish its first layout in slices.
//
// The surface mounts with a layout of only the first body blocks and takes input from then
// on. Each step lays out more of the body, resuming from the previous pass, until the limit no
// longer cuts anything; the last step publishes the normal full layout. Kept off the public
// surface contract, like `surface-measurement.ts`.

import { drainLayoutSteps, type LayoutProgress, type LayoutSteps } from '../layout/layout-steps.ts';
import type { LayoutSession } from '../layout/layout-session.ts';
import { snapshotLayoutSession } from '../layout/layout-session-snapshot.ts';
import { caretAt } from '../layout/semantic-interaction.ts';
import type { SemanticPosition } from '../layout/semantic-interaction.ts';
import type { SemanticLayout } from '../layout/semantic-records.ts';
import { isElementNode, type HostTimers } from './host-realm.ts';
import { afterNextPaint } from './surface-composition-commit.ts';
import type { SurfaceHostListeners } from './surface-host-listeners.ts';
import { showOpeningIndicator } from './surface-opening-indicator.ts';

/** Upper bound for the first layout and its font scan. Keep short paragraphs on screen. */
export const PROGRESSIVE_OPEN_FIRST_BLOCKS = 64;

/** A surface's opening step; `force` runs it even while an IME composition is open. */
type OpeningStep = (budgetMs: number, force?: boolean, cut?: MotionCut) => boolean;
interface MotionCut {
  readonly paragraphId: string;
  through?: number;
  published: boolean;
}
const steps = new WeakMap<object, OpeningStep>();
/** What a surface's opening waits for before its next step can go on. */
const waits = new WeakMap<object, () => Promise<void> | null>();
/** How much of the body a surface's opening has laid out. */
const laidOut = new WeakMap<object, () => number>();

/** A reveal waiting for the opening to lay out its target; see {@link revealWhenLaidOut}. */
interface PendingReveal {
  covers(layout: unknown): boolean;
  /** Runs the reveal, unless the reader scrolled away since asking (scrollbar, keyboard). */
  reveal(): void;
}
const pendingReveals = new WeakMap<object, PendingReveal>();

/**
 * The slice length while a reveal waits. Longer slices finish sooner, and a slice still ends
 * early for input, so the page stays responsive while the reader waits for the target.
 */
const REVEAL_SLICE_MS = 48;
let stepCount = 0;

/** @internal How many opening steps have run, for tests that must see the slicing. */
export function progressiveOpenStepCount(): number {
  return stepCount;
}

/** Register `surface`'s opening step. */
export function registerProgressiveOpen(surface: object, step: OpeningStep): void {
  steps.set(surface, step);
}

/**
 * Advance `surface`'s opening layout for about `budgetMs`. True once the full layout is
 * published, and for a surface that opened without slicing.
 */
export function continueProgressiveOpen(surface: object, budgetMs: number): boolean {
  const step = steps.get(surface);
  if (!step) return true;
  stepCount += 1;
  const done = step(budgetMs);
  if (done) steps.delete(surface);
  return done;
}

/**
 * What `surface`'s opening waits for before its next step can go on (fonts or input), or
 * null. A driver runs the next step once it settles, instead of polling a step that only waits.
 */
export function progressiveOpenWait(surface: object): Promise<void> | null {
  return steps.has(surface) ? (waits.get(surface)?.() ?? null) : null;
}

// Without a viewport, publishing a longer prefix builds every page it adds. Give
// consecutive edits a chance to paint before that work. A single key, a reveal,
// and synchronous reads of the full document must never wait for a typing pause.
const TYPING_BURST_MS = 300;
const INPUT_PAINT_MS = 70;

export function openingInputWait(timers: Pick<HostTimers, 'setTimeout'>, now: () => number) {
  let last = -Infinity;
  let resume = -Infinity;
  return {
    typed(): void {
      const at = now();
      if (at - last < TYPING_BURST_MS) resume = at + INPUT_PAINT_MS;
      last = at;
    },
    // Give each extension of a selection in w:body (CT_Body, ECMA-376 Part 1
    // §17.2.2) time to paint. Resume near the end of the published pages
    // so a continuous auto-scroll can reach the rest of the document.
    dragged(pageIndex: number | undefined, pageCount: number): void {
      resume =
        pageIndex !== undefined && pageIndex + 2 < pageCount ? now() + INPUT_PAINT_MS : -Infinity;
    },
    wait(): Promise<void> | null {
      if (resume === -Infinity) return null;
      const delay = resume - now();
      resume = -Infinity;
      return delay > 0 ? new Promise((resolve) => timers.setTimeout(resolve, delay)) : null;
    },
  };
}

/** Whether `surface` is still laying out its opening slices. */
export function progressiveOpenPending(surface: object): boolean {
  return steps.has(surface);
}

/**
 * The share of the body that `surface`'s opening has laid out, from 0 to 1 in hundredths, or
 * null once every page is there. Text measures it, as it sizes the steps, so one long table
 * counts for what it holds. It never goes back when an edit adds blocks.
 */
export function progressiveOpenProgress(surface: object | null): number | null {
  return surface && steps.has(surface) ? (laidOut.get(surface)?.() ?? 0) : null;
}

/**
 * The body text one prefix step adds, in characters, and its bounds in blocks.
 *
 * Sized by CONTENT, never by the time a pass took. Each prefix is its own footnote-reserve
 * problem and seeds the next one, so a schedule that followed the clock published a different
 * pagination on a slower or busier machine. Content is the same on every machine and tracks the
 * work closely enough: a footnoted body lays a step out in one task, so the step bounds the
 * longest pause, and every prefix also walks the blocks before it, so steps must not be tiny.
 */
const PREFIX_STEP_CHARACTERS = 60_000;

/**
 * The usual delay between two shown prefixes. Showing one repaints the visible pages and the
 * comment highlights; doing it after every step took a fifth of the opening. Only what the
 * screen shows follows the clock. A reveal or a pass that reaches the caret can show sooner.
 */
const PREFIX_PUBLISH_INTERVAL_MS = 300;
const MIN_PREFIX_STEP = 16;
const MAX_PREFIX_STEP = 4096;

/**
 * The body block limit after `limit`: at least {@link MIN_PREFIX_STEP} more blocks, then more
 * until the step holds {@link PREFIX_STEP_CHARACTERS} of text, at most {@link MAX_PREFIX_STEP}.
 * This is the normal schedule without an active destination.
 */
export function nextPrefixLimit(
  limit: number,
  total: number,
  blockAt: (index: number) => unknown,
  cut?: MotionCut
): number {
  return openingPrefix(limit, total, blockAt, undefined, cut).limit;
}

/**
 * Size the prefix of w:body (CT_Body, ECMA-376 Part 1 §17.2.2) and find the
 * caret's w:p (CT_P, §17.3.1.22) in the same pass. A caret in a table or
 * outside this step keeps the usual cut. The final pass already shows everything.
 */
export function openingPrefix(
  limit: number,
  total: number,
  blockAt: (index: number) => unknown,
  caret?: string,
  cut?: MotionCut
): { limit: number; caret?: string } {
  // A move can start in the last paragraph of the prefix. Include its
  // successor so layout measures the boundary at both ends of the w:p
  // (CT_P, ECMA-376 Part 1 §17.3.1.22) before the key moves the caret.
  if (cut) {
    if (cut.through !== undefined) return { limit: Math.min(cut.through, total) };
    if (limit > 0 && holdsCaret(blockAt(limit - 1), cut)) {
      cut.through = limit + 1;
      return { limit: Math.min(cut.through, total) };
    }
  }
  let characters = 0;
  let next = limit;
  while (
    next < total &&
    next - limit < MAX_PREFIX_STEP &&
    (next - limit < MIN_PREFIX_STEP || characters < PREFIX_STEP_CHARACTERS)
  ) {
    const block = blockAt(next);
    if (cut && holdsCaret(block, cut)) {
      cut.through = next + 2;
      return { limit: Math.min(cut.through, total, limit + MAX_PREFIX_STEP) };
    }
    if (
      caret &&
      typeof block === 'object' &&
      block !== null &&
      'id' in block &&
      block.id === caret
    ) {
      const cut = Math.max(next + 1, limit + MIN_PREFIX_STEP);
      return cut < total ? { limit: cut, caret } : { limit: total };
    }
    characters += bodyBlockWeight(block);
    next += 1;
  }
  return { limit: next };
}

function holdsCaret(block: unknown, cut: MotionCut): boolean {
  return (
    typeof block === 'object' && block !== null && 'id' in block && block.id === cut.paragraphId
  );
}

const blockWeights = new WeakMap<object, number>();

/** A body block's text length, the measure a prefix step is sized by. */
export function bodyBlockWeight(block: unknown): number {
  if (typeof block !== 'object' || block === null) return 1;
  const cached = blockWeights.get(block);
  if (cached !== undefined) return cached;
  let weight = 1;
  const stack: unknown[] = [block];
  while (stack.length > 0) {
    const node = stack.pop() as { kind?: string; value?: string; children?: readonly unknown[] };
    const text = knownTextLength(node as OoxmlNode);
    if (text !== undefined) weight += text;
    else if (node.kind === 'textValue') weight += node.value?.length ?? 0;
    else if (node.children) for (const child of node.children) stack.push(child);
  }
  blockWeights.set(block, weight);
  return weight;
}

/** What the slices need from the surface that is opening. */
export interface OpeningSlicesHost {
  now(): number;
  destroyed(): boolean;
  /** The body block limit of the opening, or null once a full layout ran. */
  limit(): number | null;
  setLimit(limit: number): void;
  /** Restore the last completed prefix and its block boundary. */
  snapshot(): () => void;
  bodyBlockCount(): number | undefined;
  /** A collapsed body caret that can end the next pass early. */
  openingCaret?(): string | undefined;
  /** A prefix layout to `limit` body blocks, as steps that may pause inside a long table. */
  prefixPass(limit: number): LayoutSteps<unknown>;
  /** The normal full layout, resumed from the last prefix; it ends the opening. */
  finish(): void;
  /** The body block at `index` of the last pass, for sizing the next step. */
  bodyBlock(index: number): unknown;
  /** Show a finished prefix layout, so the pages grow while the reader works. */
  publish(layout: unknown): void;
  /**
   * The page count of the layout on screen, and the first page index after the view (or
   * undefined without one). A pass that completes the shown pages publishes them before it
   * ends; see {@link interimDue}. Optional: without it, only finished passes publish.
   */
  shown?(): { readonly pages: number; readonly after: number | undefined };
  /** The pages layer: it takes the reader's input, and moves with the surface. */
  pages(): HTMLElement;
  listeners: SurfaceHostListeners;
  timers: HostTimers;
  /** Whether input waits; a slice then ends early so the input runs first. */
  inputPending(): boolean;
  /**
   * Prepare the font families of the body blocks before `next` before a prefix pass lays them
   * out. `next` is the first block of the last pass's list that the pass leaves out, or null
   * when it lays out the rest. False while the step must wait: `timeUp` ran out, or a font
   * asked for them is on its way (`fontsWaiting`). `force` waits for nothing. Optional:
   * without it, nothing waits.
   */
  fontsAhead?(next: unknown, timeUp: () => boolean, force: boolean): boolean;
  /** Settles when a step that waits for fonts can go on; null when none waits. */
  fontsWaiting?(): Promise<void> | null;
  /** Give typing and selection updates time to paint before laying out more pages. */
  inputWait?(): Promise<void> | null;
  /** The opening ended, by its last prefix or by a full layout. */
  fontsDone?(): void;
  /** Whether an edit's pass is still finishing the prefix; the next step waits for it. */
  busy(): boolean;
  /** Another input has its own pending paint after the opening. */
  inputPendingPaint?(): boolean;
  /** Finish that pass now, for a step that may not wait. */
  finishBusy(): void;
  /**
   * Whether an IME composition is open. The slices wait: a shown prefix repaints the pages,
   * which would replace the text the composition is writing into.
   */
  composing(): boolean;
}

/**
 * Completed pages the first layout of an opening shows before its pass ends. A long w:tbl
 * (CT_Tbl, ECMA-376 Part 1 §17.4.37) near the start then shows its first pages without a
 * measure of every later w:tr (CT_Row, §17.4.78). The opening slices finish the same pass.
 */
export const OPENING_FIRST_SCREEN_PAGES = 2;

/** The first prefix pass of an opening, paused after it showed its first pages. */
export interface PausedOpeningPass {
  readonly steps: LayoutSteps<unknown>;
  /** Puts the layout session back as it was before the pass. */
  readonly restore: () => void;
  /** The completed pages the shown layout holds. */
  readonly shownPages: number;
}

/**
 * Run the first prefix pass of an opening until it has completed
 * {@link OPENING_FIRST_SCREEN_PAGES} pages, or to its end. A pass that reports no completed
 * pages from inside a long table, such as one of short paragraphs, runs to its end as before.
 * The interim layout holds only completed pages: the pass places nothing on them again, so the
 * final layout shows the same pages. Fields that count pages show their final values when the
 * pass ends.
 */
export function firstOpeningLayout<T>(
  steps: LayoutSteps<T>,
  restore: () => void
): { readonly layout: T; readonly paused: PausedOpeningPass | null } {
  let restorable = true;
  for (;;) {
    const next = steps.next();
    if (next.done) return { layout: next.value, paused: null };
    const progress = next.value;
    if (progress?.restorable === false) restorable = false;
    if (
      restorable &&
      progress?.finalize &&
      progress.inTable &&
      !progress.settled &&
      !progress.wrapUp
    ) {
      const shownPages = progress.pages.length;
      if (shownPages >= OPENING_FIRST_SCREEN_PAGES) {
        const layout = progress.finalize([...progress.pages]) as T;
        return { layout, paused: { steps, restore, shownPages } };
      }
    }
  }
}

/**
 * A surface's first opening pass. With slices, `layout` shows the pages of
 * {@link firstOpeningLayout} and holds the pass until the slices `take` it. Before then,
 * `finish` releases it for another layout of the session, as the slices' `finishPaused` does.
 */
export function createOpeningFirstPass(session: LayoutSession) {
  let paused: PausedOpeningPass | null = null;
  const take = (): PausedOpeningPass | null => {
    const first = paused;
    paused = null;
    return first;
  };
  return {
    /** The first layout, to the opening's block `limit` or, without one, of the whole body. */
    layout<T>(limit: number | null, steps: (limit?: number) => LayoutSteps<T>): T {
      if (limit === null) return drainLayoutSteps(steps());
      // This is the first pass. There is no earlier body cut or list count
      // to restore. Keep the completed w:numPr (CT_NumPr, ECMA-376 Part 1
      // §17.3.1.19) count for the blocks already on screen. The next edit
      // validates it against its scope, numbering definitions, and styles.
      const restore = snapshotLayoutSession(session);
      const first = firstOpeningLayout(steps(limit), restore);
      paused = first.paused;
      return first.layout;
    },
    finish(intent?: 'replace'): void {
      const first = take();
      if (first && intent === 'replace') first.restore();
      else if (first) drainLayoutSteps(first.steps);
    },
    take,
  };
}

/**
 * Whether a paused prefix pass should show its completed pages now. A long w:tbl (CT_Tbl,
 * ECMA-376 Part 1 §17.4.37) reports each completed page at a w:tr (CT_Row, §17.4.78)
 * boundary. Those pages are final for the pass, which resumes from where it paused, so
 * showing them early changes no result. Show them only while the screen reaches the last
 * shown page, which can be open, and only when they cover every shown page. Pages below the
 * screen wait for the end of the pass, as before.
 */
export function interimDue(
  progress: LayoutProgress | void,
  interimPages: number,
  host: Pick<OpeningSlicesHost, 'shown'>
): boolean {
  if (!progress?.finalize || !progress.inTable || progress.settled || progress.wrapUp) return false;
  const completed = progress.pages.length;
  if (completed <= interimPages) return false;
  // Reading the viewport can force browser layout. Check only a new, completed page.
  const shown = host.shown?.();
  return !!shown && completed >= shown.pages && shown.pages <= (shown.after ?? 1);
}

/**
 * Lay a mounted surface's body out in growing prefixes (see {@link PREFIX_STEP_CHARACTERS}):
 * each extends the prefix and resumes from the previous one, and a prefix pass pauses between the
 * rows of a long table instead of laying it out in one task. Marks `container` while it runs,
 * so the loading overlay steps aside, and shows the loading indicator below the laid-out pages.
 *
 * Before another layout uses the session, call `finishPaused`. A replacement
 * can discard work after the last complete prefix. A reader that needs the
 * result finishes that work. A destroyed surface drops it with `stop`.
 */
export function startOpeningSlices(
  surface: object,
  container: () => HTMLElement,
  host: OpeningSlicesHost,
  firstGrowth: number,
  first: PausedOpeningPass | null = null
): { finishPaused(intent?: 'replace'): void; stop(): void } {
  let growth = firstGrowth;
  let priority: string | undefined;
  let publishedAt = host.now();
  // The first pass keeps its limit on an edit: its pages are already on screen.
  let pass: LayoutSteps<unknown> | null = first?.steps ?? null;
  let nextLimit: number | null = null;
  let rollback: (() => void) | null = first?.restore ?? null;
  /** Completed pages of the paused pass already on screen; 0 before it showed any. */
  let interimPages = first?.shownPages ?? 0;
  /** The screen shows blocks of the paused pass that its previous cut left out. */
  let showsNewBlocks = false;
  /** That previous cut; null for the first pass, which keeps its cut on an edit. */
  let rollbackLimit: number | null = null;
  /** The weight of each body block, read once in short turns; an edit later moves it little. */
  const weights: number[] = [];
  let bodyWeight = 0;
  let weighed = false;
  let counted = 0;
  let laidOutWeight = 0;
  let reached = 0;
  /** Weigh the body for {@link progressiveOpenProgress}. Sizing the steps reuses each weight. */
  const weighBody = (deadline: number): boolean => {
    const total = host.bodyBlockCount() ?? 0;
    const start = weights.length;
    while (weights.length < total) {
      const turn = weights.length > start && (weights.length - start) % 64 === 0;
      if (turn && (host.now() >= deadline || host.inputPending())) return false;
      const weight = bodyBlockWeight(host.bodyBlock(weights.length));
      weights.push(weight);
      bodyWeight += weight;
    }
    return (weighed = true);
  };
  const finishPaused = (intent?: 'replace'): void => {
    const paused = pass;
    if (!paused) return;
    pass = null;
    // A keystroke edits the current w:body (CT_Body, ECMA-376 Part 1
    // §17.2.2). Only a completed prefix can reach publish(). Restore
    // its cut so a key does not finish the next pages of the old revision.
    if (intent === 'replace' && rollback) rollback();
    else drainLayoutSteps(paused);
    rollback = null;
  };
  const step = (budgetMs: number, force = false, cut?: MotionCut): boolean => {
    if (!force && host.composing()) return false;
    const deadline =
      host.now() + (pendingReveals.has(surface) ? Math.max(budgetMs, REVEAL_SLICE_MS) : budgetMs);
    if (!force && !weighBody(deadline)) return false;
    while (host.limit() !== null && !host.destroyed()) {
      if (!pass) {
        if (host.busy()) {
          if (!force) return false;
          host.finishBusy();
        }
        const limit = host.limit()!;
        const total = host.bodyBlockCount();
        if (total !== undefined && limit >= total) {
          host.fontsDone?.();
          host.finish();
          // The final flush can itself leave later pages to a background pass; a reader of
          // the whole pagination needs those too.
          if (force && host.busy()) host.finishBusy();
          return true;
        }
        // A pending font request may hold a larger step. Choose the shorter
        // prefix of w:body (CT_Body, §17.2.2) before forcing that request.
        if (nextLimit === null || cut) {
          if (total === undefined) {
            nextLimit = limit + growth;
            priority = undefined;
          } else {
            const caret = force ? undefined : host.openingCaret?.();
            const plan = openingPrefix(limit, total, (index) => host.bodyBlock(index), caret, cut);
            nextLimit = plan.limit;
            priority = plan.caret;
          }
        }
        // An edit during font discovery can move the cut past the chosen limit.
        if (nextLimit <= host.limit()!) {
          nextLimit = null;
          continue;
        }
        // The fonts of the new blocks are asked for before they lay out, so later pages lay out
        // in their own faces rather than once in a fallback and again when the faces arrive.
        const timeUp = (): boolean => host.now() >= deadline || host.inputPending();
        const count = host.bodyBlockCount();
        const next = count !== undefined && nextLimit >= count ? null : host.bodyBlock(nextLimit);
        if (host.fontsAhead && !host.fontsAhead(next, timeUp, force)) return false;
        const restore = host.snapshot();
        const passLimit = nextLimit;
        interimPages = 0;
        showsNewBlocks = false;
        rollbackLimit = limit;
        // Once the screen shows blocks past the previous cut, an edit that replaces this pass
        // keeps its cut. Its own pass then lays those blocks out again, so they stay shown.
        rollback = () => {
          host.setLimit(showsNewBlocks ? passLimit : limit);
          restore();
        };
        host.setLimit(nextLimit);
        pass = host.prefixPass(nextLimit);
        nextLimit = null;
      }
      let result: ReturnType<typeof pass.next>;
      do {
        result = pass.next();
        if (result.done) break;
        if (result.value?.restorable === false) rollback = null;
        if (rollback && interimDue(result.value, interimPages, host)) {
          interimPages = result.value!.pages.length;
          const interim = result.value!.finalize!([...result.value!.pages]);
          const previous = rollbackLimit;
          showsNewBlocks ||=
            previous !== null && layoutShowsBlock(interim, host.bodyBlock(previous));
          host.publish(interim);
          publishedAt = host.now();
        }
      } while (host.now() < deadline && !host.inputPending());
      if (!result.done) return false;
      pass = null;
      interimPages = 0;
      rollback = null;
      const waiting = pendingReveals.get(surface);
      const reached = waiting?.covers(result.value) === true;
      if (cut?.through !== undefined) {
        const end = host.limit();
        if (end !== null && end >= cut.through && end < (host.bodyBlockCount() ?? 0))
          cut.published = true;
      }
      // The caret can move during font discovery or layout. A stale target must
      // not publish early or override a cancelled reveal.
      const showCaret = !force && priority !== undefined && host.openingCaret?.() === priority;
      priority = undefined;
      if (
        host.limit() !== null &&
        (reached ||
          showCaret ||
          cut?.published ||
          host.now() - publishedAt >= PREFIX_PUBLISH_INTERVAL_MS)
      ) {
        host.publish(result.value);
        publishedAt = host.now();
      }
      if (reached) {
        pendingReveals.delete(surface);
        waiting!.reveal();
      }
      // Before the first pass reports the block count, steps double; see the constants above.
      growth = Math.min(MAX_PREFIX_STEP, growth * 2);
      // Give the page and the next key a turn before starting another pass.
      if (showCaret || cut?.published || host.now() >= deadline || host.inputPending())
        return false;
    }
    // A replacement may have cleared the limit between steps. A normal
    // completion already finished the font scan before the final layout.
    if (!host.destroyed()) host.fontsDone?.();
    return true;
  };
  container().removeAttribute('data-docx-opening-preview');
  if (host.limit() === null) return { finishPaused, stop: () => undefined };
  // The later pages are still to come, as after an edit whose pass finishes in the background.
  // The host element can change when the surface moves, so it is read at each use.
  container().setAttribute('data-docx-opening-preview', '');
  container().setAttribute('data-docx-layout-pending', '');
  const indicator = showOpeningIndicator(surface, container());
  // The reader moved on: a reveal still waiting must not pull the view back later. The pages
  // layer takes the input and moves with the surface.
  const dropReveal = (): void => void pendingReveals.delete(surface);
  const inputs = ['pointerdown', 'keydown', 'wheel'] as const;
  const target = host.pages();
  for (const type of inputs) target.addEventListener(type, dropReveal, { capture: true });
  // A background task can run between an event and the frame that shows its
  // result. Leave that frame to the key or control, including toolbar siblings
  // of the pages. Listen only for this opening and follow the host window.
  let feedback: Promise<void> | null = null;
  const allowPaint = (event: Event): void => {
    if (feedback) return;
    const root = container();
    const here = event
      .composedPath()
      .some(
        (node) =>
          node === root ||
          (isElementNode(node) && node.classList.contains('docx-editor') && node.contains(root))
      );
    if (!here) return;
    feedback = new Promise((resolve) => {
      afterNextPaint(host.timers, () => {
        feedback = null;
        resolve();
      });
    });
  };
  const gestures = ['pointerdown', 'keydown', 'beforeinput', 'click'] as const;
  const removals = gestures.map((type) => host.listeners.onDocument(type, allowPaint, true));
  let stopped = false;
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    steps.delete(surface);
    waits.delete(surface);
    laidOut.delete(surface);
    // Release the paused pass, which keeps the old revision alive.
    pass = null;
    rollback = null;
    nextLimit = null;
    for (const type of inputs) target.removeEventListener(type, dropReveal, true);
    for (const remove of removals) remove();
    container().removeAttribute('data-docx-opening-preview');
    if (!host.busy() && !host.inputPendingPaint?.())
      container().removeAttribute('data-docx-layout-pending');
    indicator.remove();
  };
  laidOut.set(surface, () => {
    // A part of the body is no measure: its laid-out share would be too high, and stay.
    if (!weighed || bodyWeight === 0) return 0;
    // A paused pass has only its previous cut complete, and the first pass has none.
    const done = (pass ? rollbackLimit : host.limit()) ?? 0;
    while (counted < done && counted < weights.length) laidOutWeight += weights[counted++]!;
    reached = Math.max(reached, laidOutWeight / bodyWeight);
    return Math.floor(reached * 100) / 100;
  });
  waits.set(surface, () => {
    const fonts = host.fontsWaiting?.();
    if (fonts) return fonts;
    if (pendingReveals.has(surface)) return null;
    return host.inputWait?.() ?? feedback;
  });
  registerProgressiveOpen(surface, (budgetMs, force, cut) => {
    const done = step(budgetMs, force, cut);
    if (!done) {
      indicator.place();
      return false;
    }
    stop();
    const waiting = pendingReveals.get(surface);
    pendingReveals.delete(surface);
    if (!host.destroyed()) waiting?.reveal();
    return true;
  });
  return { finishPaused, stop };
}

/**
 * Finish `surface`'s opening layout now, for a reader of the whole pagination (a page count,
 * TOC page numbers), even while an IME composition is open. True when there was one to finish.
 */
export function completeProgressiveOpen(surface: object): boolean {
  return drainOpening(surface);
}

/** Publish a complete prefix for an arrow key. An already started pass can go farther. */
export function openThroughCaret(
  surface: object,
  caret: SemanticPosition | null,
  session: LayoutSession
): void {
  // A note beyond these pages can change the space for the body. Keep
  // the full layout for w:footnoteReference (§17.11.14) and
  // w:endnoteReference (§17.11.7), both CT_FtnEdnRef.
  if (!caret || session.notes !== null || session.notePageBottomReserves !== null) return;
  drainOpening(surface, { paragraphId: caret.paragraphId, published: false });
}

function drainOpening(surface: object, cut?: MotionCut): boolean {
  if (!steps.has(surface)) return false;
  while (!steps.get(surface)?.(Number.POSITIVE_INFINITY, true, cut) && steps.has(surface)) {
    if (cut?.published) break;
  }
  return true;
}

/** Forget a waiting reveal: a newer one went ahead at once. */
export function dropPendingReveal(surface: object): void {
  pendingReveals.delete(surface);
}

/**
 * Reveal a target the opening has not laid out yet, once it has: a page index, or a position
 * in a body paragraph that `exists`. `reveal` runs after the first prefix that holds the target
 * is shown, or after the full layout when none did, and only while the scroller is where it
 * was when asked. A newer reveal replaces a waiting one.
 * False when `surface` is not opening or the paragraph does not exist, so the caller answers
 * at once.
 */
export function revealWhenLaidOut(
  surface: object,
  target: number | SemanticPosition,
  reveal: () => void,
  exists: (paragraphId: string) => boolean,
  scrollTop: () => number
): boolean {
  if (!steps.has(surface)) return false;
  if (typeof target !== 'number' && !exists(target.paragraphId)) return false;
  const covers = (layout: unknown): boolean =>
    typeof target === 'number'
      ? (layout as SemanticLayout).pages.length > target
      : caretAt(layout as SemanticLayout, target) !== null;
  const asked = scrollTop();
  pendingReveals.set(surface, {
    covers,
    reveal: () => {
      if (Math.abs(scrollTop() - asked) < 1) reveal();
    },
  });
  return true;
}

/** What the reveal helpers below read from their surface. */
export interface OpeningRevealHost {
  flushLayout(): void;
  paragraphIds(): readonly string[];
  scroller(): HTMLElement | null;
}

/**
 * A surface's reveal helpers during an opening. `begin` starts every reveal: it lands pending
 * layout and drops a waiting reveal, which a newer one replaces even when it goes at once.
 * `later` makes a reveal of a target not laid out yet wait for it; see
 * {@link revealWhenLaidOut}. It needs a scroller, as every reveal does.
 */
export function openingReveals(surface: () => object, host: OpeningRevealHost) {
  return {
    begin(): void {
      host.flushLayout();
      dropPendingReveal(surface());
    },
    later(target: number | SemanticPosition, reveal: () => void): boolean {
      return (
        host.scroller() !== null &&
        revealWhenLaidOut(
          surface(),
          target,
          reveal,
          (id) => host.paragraphIds().includes(id),
          () => host.scroller()?.scrollTop ?? 0
        )
      );
    },
  };
}

/**
 * Whether `layout` shows `block`, a w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) or w:tbl (CT_Tbl,
 * §17.4.37) of the body block list. Unknown answers true, so a caller keeps more blocks.
 */
function layoutShowsBlock(layout: unknown, block: unknown): boolean {
  const id =
    typeof block === 'object' && block !== null && 'id' in block
      ? String((block as { readonly id: unknown }).id)
      : undefined;
  if (id === undefined) return true;
  return (layout as SemanticLayout).pages.some((page) =>
    page.fragments.some((fragment) =>
      fragment.kind === 'paragraph'
        ? fragment.paragraphId === id
        : fragment.kind === 'table' && fragment.tableId === id
    )
  );
}
