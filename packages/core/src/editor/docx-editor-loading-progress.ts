// `snapshot().loadingProgress`: one number for a whole load, from the moment the open is
// scheduled to the last page.
//
// A load has two halves. Before the mount the document is read, its fonts are found, and its
// first pages are laid out. No step knows how much work is left there, so the value is an
// estimate from the time it took so far: it starts above zero, slows down, and never reaches
// the share of the second half. After the mount, the text that has pages is counted
// (`progressiveOpenProgress`).

import type { OpenScheduler } from './docx-editor-open-scheduler.ts';
import { progressiveOpenProgress } from './surface-progressive-open.ts';

/** What a load reports at once, so a bar is visible in the first frame. */
const LOAD_START = 0.02;
/** What a load reports when its first pages are there. About their share of a long load. */
const FIRST_PAGES = 0.3;
/** The time after which the estimate is halfway to {@link FIRST_PAGES}, in milliseconds. */
const HALFWAY_MS = 600;

const hundredths = (value: number): number => Math.round(value * 100) / 100;

/** The progress of a load `elapsedMs` after it was scheduled, while no page is mounted. */
export function preparingProgress(elapsedMs: number): number {
  const share = elapsedMs / (elapsedMs + HALFWAY_MS);
  return hundredths(LOAD_START + (FIRST_PAGES - LOAD_START) * share);
}

/**
 * How far the current load is, from 0 to 1, or null when nothing loads. A scheduled mount
 * replaces `surface`, so its own progress counts and not that of the pages still on screen.
 */
export function loadingProgressOf(
  scheduler: Pick<OpenScheduler, 'progress' | 'isWaitingForMount'>,
  surface: object | null
): number | null {
  const laidOut = scheduler.isWaitingForMount() ? null : progressiveOpenProgress(surface);
  if (laidOut === null) return scheduler.progress();
  return hundredths(FIRST_PAGES + (1 - FIRST_PAGES) * laidOut);
}
