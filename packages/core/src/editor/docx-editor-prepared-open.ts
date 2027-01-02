// Bytes opened ahead of their mount by the open scheduler's `prepare` task.
//
// Each editor owns its preparation. Editors can share the input bytes, but a session
// carries its editor's review model and mutable state. A mount takes its session once.
// If an open is cancelled, the entry can be collected with the bytes or the editor.

import {
  type OpenTreeSessionViewResult,
  openTreeSessionViewFromPackage,
  type OpenTreeSessionOptions,
} from '../binding/tree-session.ts';
import type { EditorModuleRegistry } from '../contracts/modules.ts';
import { readDocumentSteps, roomDocument } from './room-document.ts';
import type { TreeDocxSessionView } from '../binding/tree-session-contract.ts';
import { nodeIndexSteps } from '../store/package/ooxml-edit.ts';
import type { OoxmlPackage, OoxmlPackagePrefixListener } from '../store/package/ooxml-package.ts';
import { contentLockPolicyOf } from '../store/store/content-lock-policy.ts';
import {
  bodyBlocksOf,
  firstOpeningLimit,
  glyphFontWarmCalls,
} from './resolver-glyph-font-families.ts';
import { setOpeningIndicatorHost, type OpeningIndicatorHost } from './surface-opening-indicator.ts';
import type { OpeningFontScan } from './opening-font-scan.ts';
import type { PaginatedSurfaceRuntimeOptions } from './surface-runtime-options.ts';

/** About how long one font warm-up step runs, in milliseconds. */
const FONT_WARM_STEP_MS = 40;

/**
 * About how long one read step runs while the first page waits for its fonts, in milliseconds.
 * The fonts arrive over several short tasks, and each of them waits for the read step before it.
 */
const FONT_WAIT_STEP_MS = 4;

/** What font resolution reads from a session, whether prepared or mounted. */
export type FontSession = Pick<
  TreeDocxSessionView,
  'embeddedFonts' | 'currentPackage' | 'stylesRoot' | 'documentThemeFonts'
>;

interface PreparedEntry {
  readonly opened: OpenTreeSessionViewResult;
  readonly options: PreparedOpenOptions;
}

/** The budgets of `limits` as one comparable string, in a fixed field order. */
function limitsKey(limits: OpenTreeSessionOptions['limits']): string {
  if (!limits) return '';
  const { zip, xml } = limits;
  return [
    limits.maxXmlParts,
    limits.maxRelationships,
    zip?.maxEntries,
    zip?.maxTotalBytes,
    zip?.maxRatio,
    xml?.maxBytes,
    xml?.maxElements,
  ].join(',');
}

/** Whether a session opened with `a` reads and locks as one opened with `b` would. */
function sameOpenOptions(
  a: Pick<OpenTreeSessionOptions, 'contentLockPolicy' | 'limits'>,
  b: Pick<OpenTreeSessionOptions, 'contentLockPolicy' | 'limits'>
): boolean {
  const lock = (options: typeof a) =>
    JSON.stringify(contentLockPolicyOf(options.contentLockPolicy) ?? {});
  return limitsKey(a.limits) === limitsKey(b.limits) && lock(a) === lock(b);
}

/** The session options a prepared open must share with the mount it stands in for. */
export type PreparedOpenOptions = Pick<
  OpenTreeSessionOptions,
  'reviewModel' | 'contentLockPolicy' | 'limits'
>;

/**
 * The session options of one mount: `review` plus the host's lock policy and package limits. The
 * prepared open of a large document takes the same, or its session would ignore the policy or
 * the limits the mount was given.
 */
export function sessionOpenOptions(
  review: Pick<OpenTreeSessionOptions, 'reviewModel'>,
  config: Pick<OpenTreeSessionOptions, 'contentLockPolicy' | 'limits'>
): PreparedOpenOptions {
  const contentLockPolicy = contentLockPolicyOf(config.contentLockPolicy);
  return {
    ...review,
    ...(contentLockPolicy ? { contentLockPolicy } : {}),
    ...(config.limits ? { limits: config.limits } : {}),
  };
}

/**
 * Prepared sessions belong to one editor, even when two editors open the same file. When a
 * collaboration session of `modules` offers its document, an open reads that document in place
 * of the file the room wrote. `sessionOptions` are the session options of the next mount.
 */
export function createPreparedOpens(
  modules?: Pick<EditorModuleRegistry, 'collaboration'>,
  sessionOptions: () => PreparedOpenOptions = () => ({})
) {
  const room = modules?.collaboration?.session;
  const prepared = new WeakMap<Uint8Array, PreparedEntry>();

  /** Open `bytes` in one task. */
  function openNow(bytes: Uint8Array, options: PreparedOpenOptions): OpenTreeSessionViewResult {
    const reader = readDocumentSteps(bytes, room, options.limits);
    let next = reader.next();
    while (!next.done) next = reader.next();
    return openTreeSessionViewFromPackage(next.value, options);
  }

  /** Open `bytes` now with the session options the mount will pass, and return the result. */
  function prepareOpen(bytes: Uint8Array, options: PreparedOpenOptions): OpenTreeSessionViewResult {
    const opened = openNow(bytes, options);
    prepared.set(bytes, { opened, options });
    return opened;
  }

  /**
   * {@link prepareOpen} in steps of about {@link FONT_WARM_STEP_MS}: the package is read in
   * short tasks (a long part reads in many), then the session opens and `then` decides the
   * steps after it. A large document parsed in one task for seconds. `early` hears the first
   * blocks of a very long document, and its tasks run between those of the read.
   */
  function prepareOpenSteps(
    bytes: Uint8Array,
    options: PreparedOpenOptions,
    then: (opened: OpenTreeSessionViewResult) => ReturnType<Step>,
    early?: EarlyPageTasks
  ): Step {
    const reader = readDocumentSteps(bytes, room, options.limits, early?.onPrefix);
    const step: Step = () => {
      if (early?.runNext()) return step;
      const deadline =
        performance.now() + (early?.isWaiting() ? FONT_WAIT_STEP_MS : FONT_WARM_STEP_MS);
      for (;;) {
        const next = reader.next();
        if (next.done) {
          const opened = openTreeSessionViewFromPackage(next.value, options);
          prepared.set(bytes, { opened, options });
          return then(opened);
        }
        if (early?.isDue() || performance.now() >= deadline) return step;
      }
    };
    return step;
  }

  /**
   * The mount options for a prepared open of `bytes`, or nothing. Removes the entry. A prepared
   * open is a large one, so its first layout also runs in slices after the mount, and the slices
   * read the later blocks' font families (`fonts`). An entry opened with another lock policy or
   * other package limits than `config` is not taken: the mount opens the bytes itself, with its
   * own, and has the whole body read. A room's document opens here, because the mount has no
   * bytes for it.
   */
  function takePreparedOpen(
    bytes: Uint8Array,
    config: Pick<OpenTreeSessionOptions, 'contentLockPolicy' | 'limits'> = {},
    fonts?: Pick<OpeningFontScan, 'hooksFor' | 'clear'>
  ): Pick<PaginatedSurfaceRuntimeOptions, 'openedSession' | 'progressiveOpen' | 'openingFonts'> {
    const entry = prepared.get(bytes);
    if (entry === undefined || !sameOpenOptions(entry.options, config)) {
      fonts?.clear();
      return room?.openingPackage ? { openedSession: openNow(bytes, sessionOptions()) } : {};
    }
    prepared.delete(bytes);
    const openedSession = entry.opened;
    return {
      openedSession,
      progressiveOpen: true,
      // The hooks act for this session only: see `hooksFor`.
      ...(fonts && openedSession.ok ? { openingFonts: fonts.hooksFor(openedSession.session) } : {}),
    };
  }

  /**
   * The open scheduler's `prepare` hook: read `bytes` in steps, let `adopt` claim the opened
   * session for font work (null declines), then warm fonts and reads while it stays current.
   * `earlyPage` answers how to show the first page of `bytes` before the whole of it is read,
   * or null when this open shows none.
   */
  function preparedOpenHook(
    adopt: (bytes: Uint8Array, session: TreeDocxSessionView) => (() => boolean) | null,
    startFonts: () => void | Promise<unknown>,
    earlyPage?: (bytes: Uint8Array) => ((opened: OpenTreeSessionViewResult) => void) | null
  ): (bytes: Uint8Array) => Step {
    return (bytes) => {
      const options = sessionOptions();
      const show = earlyPage?.(bytes);
      return prepareOpenSteps(
        bytes,
        options,
        (opened) => {
          const current = opened.ok ? adopt(bytes, opened.session) : null;
          return opened.ok && current ? openSteps(opened.session, current, startFonts) : undefined;
        },
        show
          ? earlyPageTasks(options, (session) => adopt(bytes, session), startFonts, show)
          : undefined
      );
    };
  }

  return {
    prepareOpen,
    prepareOpenSteps,
    preparedOpenHook,
    takePreparedOpen,
    /** What an editor without a document of its own opens; see `roomDocument`. */
    roomDocument: () => roomDocument(room),
  };
}

export { progressiveOpenPending as stillOpening } from './surface-progressive-open.ts';
export { loadingProgressOf as loadingOf } from './docx-editor-loading-progress.ts';

/** The host's opening indicator, kept across the surfaces the facade mounts. */
export function openingIndicatorChrome(current: () => object | null) {
  let host: OpeningIndicatorHost | null = null;
  return {
    set(next: OpeningIndicatorHost | null): void {
      host = next;
      const surface = current();
      if (surface) setOpeningIndicatorHost(surface, next);
    },
    adopt: (surface: object): void => setOpeningIndicatorHost(surface, host),
  };
}

type Step = () => void | Promise<unknown> | Step;

/** The tasks that show a first page early, run between the steps of the read. */
interface EarlyPageTasks {
  readonly onPrefix: OoxmlPackagePrefixListener;
  /** Whether a task waits, so a read step ends early for it. */
  isDue(): boolean;
  /** Whether the page waits for its fonts, so a read step leaves them the main thread. */
  isWaiting(): boolean;
  /** Run the next task when one is due, and answer whether one ran. */
  runNext(): boolean;
}

/**
 * Open the first blocks as a session, ask for their fonts, and `show` them once the fonts are
 * in. The read goes on in between. When it ends first, the document itself is the first page:
 * its session is adopted then, and this one is not current any more.
 */
function earlyPageTasks(
  options: PreparedOpenOptions,
  adopt: (session: TreeDocxSessionView) => (() => boolean) | null,
  startFonts: () => void | Promise<unknown>,
  show: (opened: OpenTreeSessionViewResult) => void
): EarlyPageTasks {
  let next: (() => void) | null = null;
  let waiting = false;
  const open = (prefix: OoxmlPackage): void => {
    const opened = openTreeSessionViewFromPackage({ ok: true, package: prefix }, options);
    const current = opened.ok ? adopt(opened.session) : null;
    if (!opened.ok || !current) return;
    for (const read of firstFontCalls(opened.session)) read();
    const ready = (): void => {
      waiting = false;
      next = () => {
        if (current()) show(opened);
      };
    };
    const fonts = startFonts();
    if (!fonts) return ready();
    waiting = true;
    void fonts.then(ready, ready);
  };
  return {
    onPrefix: (prefix) => {
      next = () => open(prefix);
    },
    isDue: () => next !== null,
    isWaiting: () => waiting,
    runNext() {
      const task = next;
      if (!task) return false;
      next = null;
      try {
        task();
      } catch {
        // The early page is an extra. The document is still being read, and its mount reports
        // what cannot be shown.
      }
      return true;
    },
  };
}

/** Font work for the blocks the mount lays out, in calls a deadline can fall between. */
function firstFontCalls(session: TreeDocxSessionView): (() => void)[] {
  const blocks = bodyBlocksOf(session);
  return glyphFontWarmCalls(
    session,
    blocks,
    0,
    Math.min(blocks.length, firstOpeningLimit(session))
  );
}

/**
 * Scan fonts for the first blocks in short tasks. Start the font work, then build
 * the node index and review items while fonts load. Stop when a newer open replaces this one.
 */
export function openSteps(
  session: TreeDocxSessionView,
  current: () => boolean,
  startFonts: () => void | Promise<unknown>
): Step {
  // The later blocks are read by the opening slices, before the pass that lays them out
  // (`opening-font-scan.ts`), so the first page does not wait for the scan of the whole body.
  const fontCalls = firstFontCalls(session);
  let scanned = 0;
  let fontsStarted = false;
  let fonts: void | Promise<unknown> = undefined;
  const indexStep = nodeIndexSteps(session.part().root);
  // Each read answers true once done; the node index takes several steps on a long part.
  const reads: (() => boolean)[] = [
    () => {
      const deadline = performance.now() + FONT_WARM_STEP_MS;
      return indexStep(() => performance.now() >= deadline);
    },
    () => {
      session.reviewItems();
      return true;
    },
  ];
  const step: Step = () => {
    if (!current()) return;
    const deadline = performance.now() + FONT_WARM_STEP_MS;
    if (!fontsStarted) {
      while (scanned < fontCalls.length && performance.now() < deadline) fontCalls[scanned++]!();
      if (scanned < fontCalls.length) return step;
      fontsStarted = true;
      fonts = startFonts();
      return step;
    }
    const read = reads[0];
    if (!read) return fonts;
    if (read()) reads.shift();
    return step;
  };
  return step;
}
