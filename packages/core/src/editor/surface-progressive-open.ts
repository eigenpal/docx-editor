// The internal seam a large open uses to finish its first layout in slices.
//
// The surface mounts with a layout of only the first body blocks and takes input from then
// on. Each step lays out more of the body, resuming from the previous pass, until the limit no
// longer cuts anything; the last step publishes the normal full layout. Kept off the public
// surface contract, like `surface-measurement.ts`.

import { drainLayoutSteps, type LayoutSteps } from '../layout/layout-steps.ts';
import type { LayoutSession } from '../layout/layout-session.ts';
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
 * The shortest time between two shown prefixes. Showing one repaints the visible pages and the
 * comment highlights; doing it after every step took a fifth of the opening. Only what the
 * screen shows follows the clock: every prefix pass still runs, so the layout is the same.
 */
const PREFIX_PUBLISH_INTERVAL_MS = 300;
const MIN_PREFIX_STEP = 16;
const MAX_PREFIX_STEP = 4096;

/**
 * The body block limit after `limit`: at least {@link MIN_PREFIX_STEP} more blocks, then more
 * until the step holds {@link PREFIX_STEP_CHARACTERS} of text, at most {@link MAX_PREFIX_STEP}.
 * A function of the content alone.
 */
export function nextPrefixLimit(
  limit: number,
  total: number,
  blockAt: (index: number) => unknown,
  cut?: MotionCut
): number {
  // A move can start in the last paragraph of the prefix. Include its
  // successor so layout measures the boundary at both ends of the w:p
  // (CT_P, ECMA-376 Part 1 §17.3.1.22) before the key moves the caret.
  if (cut) {
    if (cut.through !== undefined) return Math.min(cut.through, total);
    if (limit > 0 && holdsCaret(blockAt(limit - 1), cut)) {
      cut.through = limit + 1;
      return Math.min(cut.through, total);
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
      return Math.min(cut.through, total, limit + MAX_PREFIX_STEP);
    }
    characters += bodyBlockWeight(block);
    next += 1;
  }
  return next;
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
    if (node.kind === 'textValue') weight += node.value?.length ?? 0;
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
  /** A prefix layout to `limit` body blocks, as steps that may pause inside a long table. */
  prefixPass(limit: number): LayoutSteps<unknown>;
  /** The normal full layout, resumed from the last prefix; it ends the opening. */
  finish(): void;
  /** The body block at `index` of the last pass, for sizing the next step. */
  bodyBlock(index: number): unknown;
  /** Show a finished prefix layout, so the pages grow while the reader works. */
  publish(layout: unknown): void;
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
  firstGrowth: number
): { finishPaused(intent?: 'replace'): void; stop(): void } {
  let growth = firstGrowth;
  let publishedAt = host.now();
  let pass: LayoutSteps<unknown> | null = null;
  let nextLimit: number | null = null;
  let rollback: (() => void) | null = null;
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
          nextLimit =
            total === undefined
              ? limit + growth
              : nextPrefixLimit(limit, total, (index) => host.bodyBlock(index), cut);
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
        rollback = () => {
          host.setLimit(limit);
          restore();
        };
        host.setLimit(nextLimit);
        pass = host.prefixPass(nextLimit);
        nextLimit = null;
      }
      let result: ReturnType<typeof pass.next>;
      do {
        result = pass.next();
        if (!result.done && result.value?.restorable === false) rollback = null;
      } while (!result.done && host.now() < deadline && !host.inputPending());
      if (!result.done) return false;
      pass = null;
      rollback = null;
      const waiting = pendingReveals.get(surface);
      const reached = waiting?.covers(result.value) === true;
      if (cut?.through !== undefined) {
        const end = host.limit();
        if (end !== null && end >= cut.through && end < (host.bodyBlockCount() ?? 0))
          cut.published = true;
      }
      if (
        host.limit() !== null &&
        (reached || cut?.published || host.now() - publishedAt >= PREFIX_PUBLISH_INTERVAL_MS)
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
      if (cut?.published || host.now() >= deadline || host.inputPending()) return false;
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
