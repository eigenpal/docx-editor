// Ending a round of the footnote reserve walk at a page.
//
// The walk reads a few pages past the page it decides, so a round needs no block after them.
// Cutting the block list instead changes the section's preparation with every cut, so the cut
// has to be coarse, and a round then lays out up to a quarter of a long section past the pages
// the walk reads. With one round for each page with a w:footnoteReference (CT_FtnEdnRef,
// ECMA-376 Part 1, 17.11.14) after an edit, that work grew with the square of the document.
//
// A round with a page stop ends before the first block that opens after the pages it needs. The
// session then holds a layout of the blocks before that one, with the flow checkpoint to go on
// from, so the next round starts where this one ended.

import { flowCheckpointsMatch } from './flow-checkpoint.ts';
import { convergedCheckpoints, type FlowCheckpoint, type LayoutSession } from './layout-session.ts';
import type { PageRecord } from './semantic-records.ts';

/** The page a round may end at, and what the pass answers. */
export interface NoteRoundPageStop {
  /** The round needs the document pages before this index complete. */
  readonly page: number;
  /** Set by the body run: it ended at `page`, and left out the blocks after its pages. */
  stopped: boolean;
}

interface PageStopOptions {
  readonly noteRoundBlockLimit?: number;
  readonly noteRoundPageStop?: NoteRoundPageStop;
}

/** Whether a finished body run left out blocks, so page fields finalize in a later run. */
export function isPartialRound(options: PageStopOptions): boolean {
  return options.noteRoundBlockLimit !== undefined || options.noteRoundPageStop?.stopped === true;
}

/** `options` for a pass that lays out every block. */
export function withoutPageStop<Options extends PageStopOptions>(options: Options): Options {
  return options.noteRoundPageStop ? { ...options, noteRoundPageStop: undefined } : options;
}

/** The fewest pages a stopped section holds: the section loop reads its first two. */
const MIN_STOPPED_PAGES = 2;

/**
 * The section-local page count at which the pass may end, or undefined. A multi-column section
 * never resumes, and wrapped text settles over passes that compare the zones of every page, so
 * those lay out all their blocks.
 */
export function sectionPageStop(
  options: PageStopOptions & {
    readonly drawingExclusionZonesByPage?: ReadonlyMap<number, unknown>;
  },
  pageIndexStart: number,
  columnCount: number,
  floatingTables: boolean
): number | undefined {
  const stop = options.noteRoundPageStop;
  if (!stop || columnCount > 1 || floatingTables || options.drawingExclusionZonesByPage?.size) {
    return undefined;
  }
  return Math.max(MIN_STOPPED_PAGES, stop.page - pageIndexStart);
}

/**
 * Whether the section loop ends after a section, with `pageCount` document pages so far. The
 * last of them may still take the content of a continuous section, so it is not complete.
 */
export function stopsAfterSection(
  options: PageStopOptions,
  section: { readonly stopped?: true },
  pageCount: number,
  isLast: boolean
): boolean {
  const stop = options.noteRoundPageStop;
  if (!stop || (!section.stopped && (isLast || pageCount <= stop.page))) return false;
  stop.stopped = true;
  return true;
}

/** Ends the keys of a stopped pass: no block has this key, so no later pass takes its tail. */
const STOPPED_FLOW_KEY = '\u0000stopped-at-page';

/** The session keys of a pass that ended before block `stoppedAt`. */
export function stoppedFlowKeys(keys: readonly string[], stoppedAt: number): string[] {
  return [...keys.slice(0, stoppedAt), STOPPED_FLOW_KEY];
}

/**
 * Whether the session holds a pass that ended at a page. It is not the layout of a whole block
 * list: a later pass resumes from its checkpoints, or rejoins it (`rejoinStoppedPass`) and goes
 * on from its last checkpoint.
 */
export function holdsStoppedPass(
  session: { readonly keys: readonly string[] } | undefined
): boolean {
  return session !== undefined && session.keys[session.keys.length - 1] === STOPPED_FLOW_KEY;
}

/**
 * A pass with a page stop may rejoin the session's stopped pass before each block below this
 * index: 0 when the first `sameKeys` blocks are not all the blocks of that pass.
 */
export function rejoinLimit(session: LayoutSession | undefined, sameKeys: number): number {
  return holdsStoppedPass(session) && sameKeys === session!.keys.length - 1 ? sameKeys : 0;
}

/**
 * The pages a stopped pass completed after block `index`, and its last checkpoint, when the
 * flow before that block is the flow it had there. The answer also puts the stopped pass's
 * later checkpoints into `checkpoints`. The caller compares the blocks and the reserves.
 */
export function rejoinStoppedPass(
  session: LayoutSession,
  checkpoints: FlowCheckpoint[],
  index: number
): { readonly checkpoint: FlowCheckpoint; readonly pages: readonly PageRecord[] } | undefined {
  const mark = session.checkpoints[index]!;
  const current = checkpoints[index]!;
  if (mark.pageCount !== current.pageCount || !flowCheckpointsMatch(mark, current)) {
    return undefined;
  }
  const joined = convergedCheckpoints(checkpoints, session.checkpoints, {
    at: index,
    removedBlocks: 0,
    pageDelta: 0,
  });
  for (let at = index; at < joined.length; at += 1) checkpoints[at] = joined[at]!;
  const checkpoint = joined[joined.length - 1]!;
  return {
    checkpoint,
    pages: session.previous!.pages.slice(mark.pageCount, checkpoint.pageCount),
  };
}
