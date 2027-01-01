// The font-family scan of a large open, spread over the opening.
//
// A large open lays out its first body blocks (the blocks of `w:body`, `CT_Body`, ECMA-376
// Part 1 §17.2.2, in document order) at mount and the rest in slices. Its font request needs
// only the faces of those first blocks: reading the whole body for faces before the mount
// delayed the first page by the scan of every later page. So the prepare task reads the first
// blocks, and each opening slice reads the blocks of its next prefix before that prefix lays
// out. When a slice finds a face not asked for yet, the editor asks for it and the slices wait
// for the answer, so later pages lay out in their own faces too. The waits of one opening share
// one bound. A face that arrives after the bound relays out the pages, as every late font does.

import type { TreeDocxSessionView } from '../binding/tree-session-contract.ts';
import { PREPARED_WORK_WAIT_MS } from './docx-editor-open-scheduler.ts';
import {
  bodyBlockIndexOf,
  bodyBlocksOf,
  firstOpeningLimit,
  glyphFontWarmCalls,
} from './resolver-glyph-font-families.ts';

/** What the scan reads from the editor. */
export interface OpeningFontScanHost {
  /**
   * Whether the next font resolution asks for a family that no resolution asked for yet. Only
   * the families the request names count: a family past the request's cap, or one the request
   * leaves out, is never asked for, so no slice waits for it.
   */
  fresh(): boolean;
  /** Queue a font resolution; it asks for the families not asked for yet. */
  request(): void;
  /** Settles once no font resolution is queued or in flight. */
  settled(): Promise<void>;
  /** The scan finished, a microtask later: answers that waited for the whole body can settle. */
  finished(): void;
  /** The longest the slices of one opening wait for fonts in all; `PREPARED_WORK_WAIT_MS`. */
  readonly waitBudgetMs?: number;
}

/** The opening's scan state, and the hooks its slices call. */
export interface OpeningFontScan {
  /**
   * The body blocks whose faces are known, or undefined once the whole body is read. Pass it to
   * `liveFontFamilies` as its `bodyLimit`. It counts the blocks of `bodyBlocksOf`.
   */
  limit(): number | undefined;
  /** Moves each time the limit grows; see `familiesEpoch` in `createLiveFontResolution`. */
  epoch(): number;
  /**
   * A large open of `session` begins: only its first blocks are read before the mount. The
   * scan belongs to `session` from now on; see `hooksFor`.
   */
  begin(session: TreeDocxSessionView): void;
  /**
   * Read the faces of the body blocks before `next` before an opening slice lays them out.
   * `next` is the first block of the layout's list that the slice leaves out, or null when the
   * slice lays out the rest of the body. False while the slice must wait: the deadline passed
   * (`timeUp`), or a font asked for them is still on its way (see `waiting`). `force` reads all
   * and never waits.
   */
  ahead(next: unknown, timeUp: () => boolean, force: boolean): boolean;
  /** Settles when the slices can go on after a wait for fonts; null when no slice waits. */
  waiting(): Promise<void> | null;
  /** The opening ended: the rest of the body counts from now on. */
  done(): void;
  /** Forget the scan: a new document, or a mount without a sliced opening. */
  clear(): void;
  /**
   * The slice hooks of the surface that shows `session`. They act only while the scan belongs
   * to `session`: a surface still opening while the next document prepares must not read its
   * blocks into, or end, the scan of that next document.
   */
  hooksFor(
    session: TreeDocxSessionView
  ): Pick<OpeningFontScan, 'ahead' | 'waiting' | 'done'> & { restart(): void };
}

/** A wait for fonts: it settles with the resolution, or when the opening's bound runs out. */
interface FontWait {
  readonly started: number;
  readonly promise: Promise<void>;
  over: boolean;
}

export function createOpeningFontScan(host: OpeningFontScanHost): OpeningFontScan {
  const waitBudget = host.waitBudgetMs ?? PREPARED_WORK_WAIT_MS;
  let limit: number | undefined;
  let epoch = 0;
  /** Blocks read into the subtree caches; may run ahead of `limit` within one slice. */
  let scanned = 0;
  /** The session `begin` received: the scan reads its blocks only. */
  let owner: TreeDocxSessionView | null = null;
  let queue: (() => void)[] = [];
  let queuedTo = 0;
  let wait: FontWait | null = null;
  /** The time this opening's slices waited for fonts, in milliseconds. */
  let waited = 0;
  /** Forget the wait. One that has not settled yet counts until now. */
  const endWait = (): void => {
    if (wait && !wait.over) waited += performance.now() - wait.started;
    wait = null;
  };
  const startWait = (): void => {
    const budget = waitBudget - waited;
    let timer: ReturnType<typeof globalThis.setTimeout> | undefined;
    // Any window's timer will do: it only bounds a wait, and paints nothing.
    const bound = new Promise<void>((resolve) => (timer = globalThis.setTimeout(resolve, budget)));
    const entry: FontWait = {
      started: performance.now(),
      over: false,
      promise: Promise.race([host.settled(), bound]).then(() => {
        globalThis.clearTimeout(timer);
        // The wait counts until it settled, not until the next slice runs: a held input
        // method, a busy edit, or a throttled tab can delay that slice by seconds.
        if (wait === entry) waited += performance.now() - entry.started;
        entry.over = true;
      }),
    };
    wait = entry;
  };
  const settle = (next: number | undefined): void => {
    limit = next;
    epoch += 1;
    queue = [];
    host.request();
    // Not from inside the slice: a reader that finishes the opening at once (a page count, a
    // save) must not hear a change in the middle of its own render.
    if (next === undefined) queueMicrotask(host.finished);
  };
  const scan: OpeningFontScan = {
    limit: () => limit,
    epoch: () => epoch,
    begin(session) {
      const blocks = bodyBlocksOf(session).length;
      owner = session;
      const first = firstOpeningLimit(session);
      limit = blocks > first ? first : undefined;
      // The early page of the same document asked for its own blocks, which can be fewer.
      epoch += 1;
      scanned = queuedTo = limit ?? blocks;
      queue = [];
      wait = null;
      waited = 0;
    },
    ahead(next, timeUp, force) {
      if (wait) {
        if (!wait.over && !force) return false;
        endWait();
      }
      const session = owner;
      if (limit === undefined || !session) return true;
      const blocks = bodyBlocksOf(session);
      // The layout's list flattens content controls and merges paragraphs, so its index is not
      // an index into `blocks`: the block's id places it.
      const end = next === null ? blocks.length : bodyBlockIndexOf(session, next);
      // A block the scan cannot place (an edit removed it) reads nothing now. The read of the
      // whole body at the end of the opening asks for any face this leaves out.
      if (end <= limit) return true;
      // An edit can remove blocks; the scan then resumes from the shorter body.
      scanned = Math.min(scanned, end);
      if (queuedTo !== end) {
        queue = glyphFontWarmCalls(session, blocks, Math.min(scanned, limit), end);
        queuedTo = end;
      }
      while (queue.length > 0) {
        queue.shift()!();
        if (!force && queue.length > 0 && timeUp()) return false;
      }
      scanned = end;
      settle(end >= blocks.length ? undefined : end);
      if (force || waited >= waitBudget || !host.fresh()) return true;
      // The request runs in a microtask; the slices go on once it settles (`waiting`).
      startWait();
      return false;
    },
    waiting: () => (wait && !wait.over ? wait.promise : null),
    done() {
      if (limit !== undefined) settle(undefined);
      endWait();
    },
    clear() {
      queue = [];
      queuedTo = 0;
      endWait();
      // A scan that stops early still has families to ask for: the rest of the body counts.
      if (limit !== undefined) settle(undefined);
    },
    hooksFor(session) {
      const mine = () => owner === session;
      return {
        // Undo can restore a w:body (CT_Body, ECMA-376 §17.2.2) that was
        // still opening. Resume discovery with the same bounded first read.
        restart: () => {
          if (!mine()) return;
          scan.begin(session);
          // Deleting into a long w:tbl (CT_Tbl, §17.4.37) can move it to
          // the first screen. Its fonts were already requested. Start the
          // rescan before this table so ahead() can yield between rows.
          const blocks = bodyBlocksOf(session);
          const end = limit ?? blocks.length;
          for (let i = 0; i < end; i++) {
            const block = blocks[i]!;
            if (block.kind === 'table' && block.children.length >= 256) {
              limit = scanned = queuedTo = i;
              break;
            }
          }
        },
        ahead: (next, timeUp, force) => !mine() || scan.ahead(next, timeUp, force),
        waiting: () => (mine() ? scan.waiting() : null),
        done: () => void (mine() && scan.done()),
      };
    },
  };
  return scan;
}
