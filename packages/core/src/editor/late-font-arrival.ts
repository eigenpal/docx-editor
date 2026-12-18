import {
  lateAnswerFailures,
  lateAnswerHasFaces,
  MAX_DEFERRED_STEPS,
  mergeDeferredAnswer,
  splitDeferredAnswer,
  withoutReportedFailures,
} from '../layout/font-deferred.ts';
import { fontRequestKey } from '../layout/font-resource.ts';
import type { FontConfiguration } from '../contracts/editor.ts';
import type {
  FontConfigurationBase,
  FontConfigurationFragment,
  FontResolutionRequest,
  FontResolver,
} from './font-composition.ts';
import { composeFontOrigins, defineFontResolver } from './font-resolver.ts';
import { hostTimers } from './host-realm.ts';

/**
 * How long late faces may hold `resolving` and the substitution notice. A stalled download
 * must not leave a loading indicator spinning for the whole document. Faces that arrive
 * after this still install.
 */
export const LATE_FONT_WAIT_MS = 10_000;

/**
 * The origins a late installation composes. `full` is the whole composition again, already
 * first-wins, so it leads; faces a live resolution added since only fill what it lacks.
 * Failures were reported when each answer arrived, so neither carries them again.
 */
export function lateFontOrigins(
  full: FontConfigurationFragment,
  installed: FontConfigurationFragment | undefined
): readonly FontConfigurationFragment[] {
  return installed ? [full, withoutReportedFailures(installed)] : [full];
}

/**
 * The answer to one font request: `late` faces over the `installed` ones, a fixed
 * configuration as it is, or the resolver's answer after the faces it gave before.
 */
export async function answerFontRequest(
  configured: FontConfiguration | FontConfigurationFragment | FontResolver | undefined,
  installed: FontConfigurationBase | undefined,
  late: LateFontBatch | undefined,
  request: FontResolutionRequest,
  onOriginFailure: (failure: { cause: unknown }) => void,
  follow: (
    later: Promise<FontConfigurationFragment | undefined>,
    now: FontConfigurationFragment | undefined,
    step: number
  ) => void,
  yieldForInput: () => Promise<void>
) {
  if (late) {
    // Each answer takes precedence over the preceding composition. Keep the validation,
    // budgets and deferred chain of each one. Shape and lay out w:rFonts (CT_Fonts,
    // ECMA-376 Part 1 §17.3.2.26) only once for the faces that reached the same pause.
    let combined = installed;
    let start = performance.now();
    for (const { full, step } of late) {
      if (request.signal?.aborted) return;
      const duplicate = lateFacesInstalled(full, combined);
      const answer = duplicate
        ? full
        : await composeFontOrigins(lateFontOrigins(full, combined), request, { onOriginFailure });
      if (request.signal?.aborted) return;
      const { now, later } = answer ? splitDeferredAnswer(answer) : { now: answer };
      if (later) follow(later, now, step);
      if (!duplicate) combined = now;
      // Hashing several large faces can occupy the browser for many frames. Return
      // control between expensive compositions and before shaping the last one.
      if (late.length > 1 && performance.now() - start >= 8) {
        await yieldForInput();
        start = performance.now();
      }
    }
    return combined;
  }
  if (typeof configured !== 'function') return configured;
  if (!installed) return configured(request);
  const origins = [installed, defineFontResolver((next) => configured(next))];
  return composeFontOrigins(origins, request, { onOriginFailure });
}

/**
 * Whether `installed` already holds every face and substitution `full` would install. A late
 * answer can arrive twice, when a live resolution asked again before the first one landed;
 * the second must not lay the document out again for nothing.
 */
export function lateFacesInstalled(
  full: FontConfigurationFragment,
  installed: FontConfigurationFragment | undefined
): boolean {
  if (!installed) return false;
  try {
    const sources = new Set(
      (installed.sources ?? []).map((entry) => fontRequestKey(entry.request))
    );
    const routes = new Set(
      (installed.substitutions ?? []).map(
        (entry) => `${fontRequestKey(entry.from)}>${fontRequestKey(entry.to)}`
      )
    );
    return (
      (full.sources ?? []).every((entry) => sources.has(fontRequestKey(entry.request))) &&
      (full.substitutions ?? []).every((entry) =>
        routes.has(`${fontRequestKey(entry.from)}>${fontRequestKey(entry.to)}`)
      )
    );
  } catch {
    // A face key this cannot form is left to composition, which reports it.
    return false;
  }
}

/** Late faces queued for installation, with the token that tracks them until they install. */
export interface LateFontDelivery {
  readonly full: FontConfigurationFragment;
  readonly token: object;
  readonly step: number;
}

export type LateFontBatch = readonly LateFontDelivery[];

/**
 * Tracks faces a font origin delivers after the first paint, from the promise to the end of
 * their installation. `pending()` holds until the last one installs, so `resolving` cannot
 * read false between the download and the layout that uses it, and for at most
 * {@link LATE_FONT_WAIT_MS}.
 */
export function createLateFontArrival(options: {
  readonly deliver: (generation: number, batch: LateFontBatch) => void;
  readonly changed: () => void;
  /** Failures a raw resolver's late answer carries; a composition reported its own. */
  readonly report: (cause: unknown) => void;
  /** Overrides {@link LATE_FONT_WAIT_MS}; for tests. */
  readonly waitMs?: number;
  /**
   * When this user last changed the document (`performance.now()`). An install lays the
   * document out again, so late faces wait for a pause in editing (`whenEditsPause`), for at
   * most {@link EDIT_PAUSE_MAX_MS}. Omitted, they install when they arrive.
   */
  readonly editedAt?: () => number;
  /** Read the current mount when scheduling work, including after a move to a pop-out. */
  readonly node?: () => Node | null | undefined;
}) {
  const timers = new Map<object, ReturnType<typeof globalThis.setTimeout>>();
  /** Stop waiting for `token`; `quiet` when the caller announces the change itself. */
  const settle = (token: object, quiet = false): void => {
    const timer = timers.get(token);
    if (timer === undefined) return;
    globalThis.clearTimeout(timer);
    timers.delete(token);
    if (!quiet) options.changed();
  };
  type Arrival = { delivery: LateFontDelivery; current: () => boolean };
  const waiting = new Map<number, Arrival[]>();
  const scheduler = hostTimers(options.node ?? (() => null));
  const enqueue = (generation: number, arrival: Arrival): void => {
    if (!options.editedAt) return options.deliver(generation, [arrival.delivery]);
    const pending = waiting.get(generation);
    if (pending) {
      pending.push(arrival);
      return;
    }
    // A continuous edit must not cause a separate three-second timer and a full layout
    // for every download. The first ready face sets the deadline for the whole batch.
    const group = [arrival];
    waiting.set(generation, group);
    void whenEditsPause(options.editedAt).then(() => {
      if (waiting.get(generation) !== group) return;
      waiting.delete(generation);
      const batch: LateFontDelivery[] = [];
      for (const { current, delivery } of group) {
        if (current()) batch.push(delivery);
        else settle(delivery.token);
      }
      if (batch.length) options.deliver(generation, batch);
    });
  };
  return {
    yieldForInput: () => new Promise<void>((resume) => scheduler.setTimeout(resume, 0)),
    /** A fully installed batch must not switch the editor back to the resolving state. */
    skipInstalled(
      batch: LateFontBatch | undefined,
      installed: FontConfigurationFragment | undefined,
      generation: number,
      current: () => boolean
    ): boolean {
      if (!batch?.every(({ full }) => lateFacesInstalled(full, installed))) return false;
      for (const { full, step } of batch) {
        const { now, later } = splitDeferredAnswer(full);
        if (later) this.track(later, now, generation, current, step);
      }
      return true;
    },
    pending: (): boolean => timers.size > 0,
    /** Forget every load's late faces; a new document or font configuration starts with none. */
    clear: (): void => {
      for (const timer of timers.values()) globalThis.clearTimeout(timer);
      timers.clear();
      for (const group of waiting.values()) group.length = 0;
      waiting.clear();
    },
    /**
     * Stop waiting for `delivery`, quietly: call it just BEFORE installing it, so the one
     * announcement the installation makes already reads `resolving` and the notice correctly.
     */
    settle: (batch: LateFontBatch | undefined): void => {
      for (const delivery of batch ?? []) settle(delivery.token, true);
    },
    /**
     * Queue `later` for installation once it lands, unless the load moved on (`current`). It
     * merges into `installed`, the answer it was split from, so a raw resolver's late faces
     * install with its immediate ones. An arrival with nothing in it installs nothing and
     * lays nothing out. A host promise that rejects counts as nothing arriving.
     */
    track(
      later: Promise<FontConfigurationFragment | undefined>,
      installed: FontConfigurationFragment | undefined,
      generation: number,
      current: () => boolean,
      previousSteps = 0
    ): void {
      if (previousSteps >= MAX_DEFERRED_STEPS) {
        options.report(
          new RangeError(`Font loading stopped after ${MAX_DEFERRED_STEPS} deferred steps`)
        );
        return;
      }
      const token = {};
      timers.set(
        token,
        // A timer, not DOM work: any window's clock will do.
        globalThis.setTimeout(() => settle(token), options.waitMs ?? LATE_FONT_WAIT_MS)
      );
      later.then(
        (arrived) => {
          if (!current()) return settle(token);
          let full: FontConfigurationFragment;
          try {
            // A raw resolver's late answer is untrusted shape: anything but an object is
            // nothing arriving, and one that cannot merge is a failure to report, never an
            // unhandled rejection with the wait left holding.
            if (typeof arrived !== 'object' || arrived === null) return settle(token);
            for (const cause of lateAnswerFailures(arrived)) options.report(cause);
            if (!lateAnswerHasFaces(arrived)) return settle(token);
            full = mergeDeferredAnswer(installed, arrived) as FontConfigurationFragment;
          } catch (cause) {
            options.report(cause);
            return settle(token);
          }
          const delivery = { full, token, step: previousSteps + 1 };
          enqueue(generation, { delivery, current });
        },
        () => settle(token)
      );
    },
  };
}

/** How long editing must pause before late faces install. */
export const EDIT_PAUSE_MS = 1000;

/** The longest late faces wait for a pause: text that needs them must not wait forever. */
export const EDIT_PAUSE_MAX_MS = 3000;

/**
 * Resolves once `changedAt()` (a `performance.now()` time) is `pauseMs` in the past, or after
 * `maxMs` at most.
 */
export function whenEditsPause(
  changedAt: () => number,
  pauseMs = EDIT_PAUSE_MS,
  maxMs = EDIT_PAUSE_MAX_MS
): Promise<void> {
  const deadline = performance.now() + maxMs;
  return new Promise((resolve) => {
    const check = (): void => {
      const wait = Math.min(changedAt() + pauseMs, deadline) - performance.now();
      // A timer, not DOM work: any window's clock will do.
      if (wait > 0) globalThis.setTimeout(check, wait);
      else resolve();
    };
    check();
  });
}
