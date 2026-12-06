// The font-family scan of a large open, spread over the opening.
//
// A large open lays out its first body blocks (the block-level children of `w:body`, `CT_Body`,
// ECMA-376 Part 1 §17.2.2, in document order) at mount and the rest in slices. Its font request
// needs only the faces of those first blocks: reading the whole body for faces before the mount
// delayed the first page by the scan of every later page. So the prepare task reads the first
// blocks, and each opening slice reads the blocks of its next prefix before that prefix lays
// out. When a slice finds a face not asked for yet, the editor asks for it and the slices wait
// for the answer, up to a bound, so later pages lay out in their own faces too. A face that
// arrives after the bound relays out the pages, as every late font does.

import type { TreeDocxSessionView } from '../binding/tree-session-contract.ts';
import { PREPARED_WORK_WAIT_MS } from './docx-editor-open-scheduler.ts';
import {
  bodyBlocksOf,
  glyphFontWarmCalls,
  resolverGlyphFontFamilies,
} from './resolver-glyph-font-families.ts';
import { PROGRESSIVE_OPEN_FIRST_BLOCKS } from './surface-progressive-open.ts';

/** What the scan reads from the editor. */
export interface OpeningFontScanHost {
  /** The opening document's session: the prepared one, then the mounted one. */
  session(): TreeDocxSessionView | null;
  /** Whether this document's font resolution already asked for `family`. */
  asked(family: string): boolean;
  /** Whether a font resolution is in flight. */
  resolving(): boolean;
  /** Queue a font resolution; it asks for the families not asked for yet. */
  request(): void;
  /** The scan finished, a microtask later: answers that waited for the whole body can settle. */
  finished(): void;
}

/** The opening's scan state, and the hooks its slices call. */
export interface OpeningFontScan {
  /**
   * The body blocks whose faces are known, or undefined once the whole body is read. Pass it to
   * `liveFontFamilies` as its `bodyLimit`.
   */
  limit(): number | undefined;
  /** Moves each time the limit grows; see `familiesEpoch` in `createLiveFontResolution`. */
  epoch(): number;
  /** A large open of `session` begins: only its first blocks are read before the mount. */
  begin(session: TreeDocxSessionView): void;
  /**
   * Read the faces of body blocks up to `to` before an opening slice lays them out. False while
   * the slice must wait: the deadline passed (`timeUp`), or a font asked for them is still on its
   * way. `force` reads all and never waits.
   */
  ahead(to: number, timeUp: () => boolean, force: boolean): boolean;
  /** The opening ended: the rest of the body counts from now on. */
  done(): void;
  /** Forget the scan: a new document, or a mount without a sliced opening. */
  clear(): void;
}

export function createOpeningFontScan(host: OpeningFontScanHost): OpeningFontScan {
  let limit: number | undefined;
  let epoch = 0;
  /** Blocks read into the subtree caches; may run ahead of `limit` within one slice. */
  let scanned = 0;
  let queue: (() => void)[] = [];
  let queuedTo = 0;
  let waitUntil: number | null = null;
  const settle = (next: number | undefined): void => {
    limit = next;
    epoch += 1;
    queue = [];
    waitUntil = null;
    host.request();
    // Not from inside the slice: a reader that finishes the opening at once (a page count, a
    // save) must not hear a change in the middle of its own render.
    if (next === undefined) queueMicrotask(host.finished);
  };
  return {
    limit: () => limit,
    epoch: () => epoch,
    begin(session) {
      const blocks = bodyBlocksOf(session).length;
      limit = blocks > PROGRESSIVE_OPEN_FIRST_BLOCKS ? PROGRESSIVE_OPEN_FIRST_BLOCKS : undefined;
      scanned = queuedTo = limit ?? blocks;
      queue = [];
      waitUntil = null;
    },
    ahead(to, timeUp, force) {
      if (waitUntil !== null) {
        if (!force && performance.now() < waitUntil && host.resolving()) return false;
        waitUntil = null;
      }
      if (limit === undefined) return true;
      const session = host.session();
      if (!session) return true;
      const blocks = bodyBlocksOf(session);
      const end = Math.min(to, blocks.length);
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
      const next = end >= blocks.length ? undefined : end;
      const fresh = resolverGlyphFontFamilies(session, next).some((family) => !host.asked(family));
      settle(next);
      if (!fresh || force) return true;
      // The request runs in a microtask; the slice looks again in its next task.
      waitUntil = performance.now() + PREPARED_WORK_WAIT_MS;
      return false;
    },
    done() {
      if (limit !== undefined) settle(undefined);
      waitUntil = null;
    },
    clear() {
      limit = undefined;
      queue = [];
      queuedTo = 0;
      waitUntil = null;
    },
  };
}
