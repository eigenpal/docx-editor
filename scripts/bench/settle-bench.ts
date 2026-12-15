// Keystroke-to-settled latency through the FULL mounted surface, on a huge document.
//
// `bench:edit` measures the store and layout pipeline in isolation; this measures what a
// user feels: one `type()` through the surface's own input, flush, layout, paint and
// selection machinery, until the published state stops moving. It runs headless under
// happy-dom, so absolute paint milliseconds are inflated relative to a browser — compare
// runs on the same machine, and treat the work counters as the hardware-independent part.
// The browser-truth counterpart is `bench:huge:browser` (`typing-url-audit.mjs`).
//
// The default fixture is the pinned 521-page reproduction the browser audit uses, so both
// halves of the huge-document section measure the same bytes. Its SHA-256 is verified
// before a run, and a `--compare` against a baseline taken from different bytes refuses.
//
// Usage:
//   bun scripts/bench/settle-bench.ts [fixture] [--keystrokes 25] [--warmup 3] [--json]
//   bun scripts/bench/settle-bench.ts --json > /tmp/settle-before.json
//   bun scripts/bench/settle-bench.ts --compare /tmp/settle-before.json
//   bun scripts/bench/settle-bench.ts --key enter   # structural keystrokes (splitParagraph)
//   bun scripts/bench/settle-bench.ts --burst 40    # buffered typing under input pressure
//
// Beyond the per-keystroke medians, the report carries `taskGap`: the longest stretches the
// main thread stayed occupied during the measured window, sampled by a setTimeout(0)
// heartbeat. Settle medians say how long the pipeline takes; task gaps say how long a NEW
// keystroke would have waited — the headless proxy for browser input delay. Wall-clock,
// reported and compared, never pinned.
//
// `--burst N` additionally runs N characters through `enqueueType` while a stubbed
// `navigator.scheduling.isInputPending` answers true, which is the only way the surface's
// input-pressure lanes engage under happy-dom. The burst section reports total time,
// observed flush count (published revisions), and the task gaps inside the burst.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { createFixedMeasurer } from '../../packages/core/src/layout/index.ts';
import { mountPaginatedSurface } from '../../packages/core/src/editor/paginated-surface.ts';
import type { PaginatedSurface } from '../../packages/core/src/editor/paginated-surface-contract.ts';
import { DEFAULT_FIXTURE, loadTypingPerfFixtureManifest } from './typing-url-audit-lib.mjs';

interface Args {
  fixture: string;
  keystrokes: number;
  warmup: number;
  json: boolean;
  compare?: string;
  /** 'enter' sends a structural keystroke (splitParagraph) instead of typing 'x'. */
  key: 'x' | 'enter';
  /** When positive, also run this many buffered characters under stubbed input pressure. */
  burst: number;
}

interface TimingSummary {
  medianMs: number;
  p95Ms: number;
}

interface KeyTiming {
  keystroke: number;
  settleMs: number;
  layoutMs: number;
  paintMs: number;
  selectionMs: number;
  pagesBefore: number;
  pagesAfter: number;
}

interface TaskGapSummary {
  p95Ms: number;
  maxMs: number;
}

interface BurstReport {
  keys: number;
  totalMs: number;
  /** Commit-revision advances during the burst — how often the buffer flushed. */
  flushes: number;
  /** How often the surface consulted the stubbed isInputPending; zero fails the run. */
  pressureChecks: number;
  taskGap: TaskGapSummary;
}

interface SettleReport {
  schema: 1;
  fixture: string;
  fixtureSha256: string;
  pages: number;
  paragraphs: number;
  /** Synchronous mount and the subsequent settle are separate measurements. */
  mountMs: number;
  openMs: number;
  key: Args['key'];
  warmup: number;
  keystrokes: number;
  settle: TimingSummary;
  layout: TimingSummary;
  paint: TimingSummary;
  selection: TimingSummary;
  samples: KeyTiming[];
  /** A single repagination can fall above p95. Keep its actual stage times together. */
  slowest: KeyTiming;
  /** Main-thread occupancy during the measured keystrokes; absent in baselines that predate it. */
  taskGap?: TaskGapSummary;
  burst?: BurstReport;
  work: {
    placed: number;
    total: number;
    reusedPages: number;
    fullPasses: number;
    staleDiscards: number;
    cancelledRuns: number;
  };
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    fixture: resolve(import.meta.dir, '../../e2e/fixtures', DEFAULT_FIXTURE),
    keystrokes: 25,
    warmup: 3,
    json: false,
    key: 'x',
    burst: 0,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index]!;
    if (value === '--json') args.json = true;
    else if (value === '--keystrokes') args.keystrokes = Number(argv[++index]);
    else if (value === '--warmup') args.warmup = Number(argv[++index]);
    else if (value === '--compare') args.compare = argv[++index]!;
    else if (value === '--key') {
      const key = argv[++index];
      if (key !== 'x' && key !== 'enter')
        throw new Error(`--key must be 'x' or 'enter', got ${key}`);
      args.key = key;
    } else if (value === '--burst') args.burst = Number(argv[++index]);
    else if (!value.startsWith('--')) args.fixture = resolve(value);
    else throw new Error(`unknown option ${value}`);
  }
  if (!Number.isInteger(args.keystrokes) || args.keystrokes < 1) {
    throw new Error('--keystrokes must be a positive integer');
  }
  if (!Number.isInteger(args.warmup) || args.warmup < 0) {
    throw new Error('--warmup must be a non-negative integer');
  }
  if (!Number.isInteger(args.burst) || args.burst < 0) {
    throw new Error('--burst must be a non-negative integer');
  }
  return args;
}

/**
 * Gaps below this are heartbeat cadence, not occupancy: the settle loops add ~25 idle
 * sub-millisecond ticks per keystroke, which would put every real stall above the 95th
 * percentile and make `p95Ms` a number about the timer queue. Only occupancy gaps are
 * recorded, so the summary quantifies stalls — and an empty list means none happened.
 */
const OCCUPANCY_GAP_FLOOR_MS = 5;

/**
 * A setTimeout(0) heartbeat: the gap between consecutive fires is how long the main thread
 * stayed occupied — the time a keystroke arriving in that window would have waited. The
 * settle loop pumps the same timer queue, so the heartbeat interleaves with it and a long
 * flush task shows up as one long gap.
 */
function startTaskGapSampler(): { stop: () => void; gaps: number[] } {
  const gaps: number[] = [];
  let last = performance.now();
  let stopped = false;
  let handle: ReturnType<typeof setTimeout>;
  const beat = (): void => {
    if (stopped) return;
    const nowMs = performance.now();
    const gap = nowMs - last;
    if (gap >= OCCUPANCY_GAP_FLOOR_MS) gaps.push(gap);
    last = nowMs;
    handle = setTimeout(beat, 0);
  };
  handle = setTimeout(beat, 0);
  return {
    stop: () => {
      stopped = true;
      clearTimeout(handle);
    },
    gaps,
  };
}

function taskGapSummary(gaps: readonly number[]): TaskGapSummary {
  if (gaps.length === 0) return { p95Ms: 0, maxMs: 0 };
  let max = 0;
  for (const gap of gaps) if (gap > max) max = gap;
  return { p95Ms: p95(gaps), maxMs: max };
}

const tick = (): Promise<void> => new Promise((done) => setTimeout(done, 0));

/** Keys enqueued per macrotask during a burst. The type-flush timer and this loop's own
 * tick share the timer queue, and the flush timer is armed first — one key per task would
 * therefore flush every key alone and never exercise the multi-character buffer. Several
 * keys per task is also what hardware key repeat produces when a flush holds the thread. */
const BURST_KEYS_PER_TASK = 3;

/**
 * Buffered typing under asserted input pressure: `enqueueType` several characters per task
 * while a stubbed `navigator.scheduling.isInputPending` answers true, release the pressure,
 * then settle. This is the scenario where the surface's pressure-aware lanes (deferred
 * paint, and any future flush split) actually engage under happy-dom.
 */
async function runBurst(surface: PaginatedSurface, keys: number): Promise<BurstReport> {
  let pressure = true;
  let pressureChecks = 0;
  const nav = globalThis.navigator as Navigator & {
    scheduling?: { isInputPending?: (options?: { includeContinuous?: boolean }) => boolean };
  };
  const hadScheduling = Object.prototype.hasOwnProperty.call(nav, 'scheduling');
  const previous = nav.scheduling;
  Object.defineProperty(nav, 'scheduling', {
    value: {
      isInputPending: () => {
        pressureChecks += 1;
        return pressure;
      },
    },
    configurable: true,
  });

  const sampler = startTaskGapSampler();
  try {
    // The revision is the commit clock (one flush commits once), so counting by DELTA
    // catches two flushes landing between two observations. Deferred paint never moves it,
    // which is why the settle tail below also watches the published paint timing.
    let revision = surface.state().revision;
    let flushes = 0;
    let enqueued = 0;
    const startedAt = performance.now();
    while (enqueued < keys) {
      const chunk = Math.min(BURST_KEYS_PER_TASK, keys - enqueued);
      for (let key = 0; key < chunk; key += 1) surface.enqueueType('x');
      enqueued += chunk;
      await tick();
      const next = surface.state().revision;
      if (next > revision) {
        flushes += next - revision;
        revision = next;
      }
    }
    pressure = false;
    // The shared settle, watching the paint clock too: under pressure the render defers to
    // a task that never moves the commit revision, and totalMs must include that paint.
    const settledAt = await settle(surface, {
      watchPaint: true,
      onRevisionAdvance: (delta) => {
        flushes += delta;
      },
    });
    if (pressureChecks === 0) {
      throw new Error(
        'the isInputPending stub was never consulted; the pressure lanes did not engage'
      );
    }
    return {
      keys,
      totalMs: settledAt - startedAt,
      flushes,
      pressureChecks,
      taskGap: taskGapSummary(sampler.gaps),
    };
  } finally {
    sampler.stop();
    if (hadScheduling) {
      Object.defineProperty(nav, 'scheduling', { value: previous, configurable: true });
    } else {
      delete (nav as { scheduling?: unknown }).scheduling;
    }
  }
}

interface SettleOptions {
  quiet?: number;
  maxMs?: number;
  /** Count each commit-revision advance; the delta catches commits between observations. */
  onRevisionAdvance?: (delta: number) => void;
  /** Also treat a published paint (perf.paintMs move) as a change: under input pressure the
   * render defers to a task that never bumps the commit revision, and a caller timing the
   * whole pipeline must include it. */
  watchPaint?: boolean;
}

/**
 * Wait until the surface state stops changing for `quiet` consecutive macrotasks, and
 * return the timestamp of the LAST observed change — the moment the keystroke settled.
 * The quiet tail itself is idle waiting, not latency, so it is excluded from the sample.
 * Every settle in a report goes through this ONE definition of "stopped changing".
 */
async function settle(surface: PaginatedSurface, options: SettleOptions = {}): Promise<number> {
  const quiet = options.quiet ?? 25;
  const maxMs = options.maxMs ?? 120_000;
  const start = performance.now();
  let lastRevision = surface.state().revision;
  let lastPaintMs = surface.state().perf.paintMs;
  let lastChangeAt = performance.now();
  let quietTicks = 0;
  while (quietTicks < quiet) {
    if (performance.now() - start > maxMs) throw new Error('settle timeout');
    await tick();
    const state = surface.state();
    let moved = false;
    if (state.revision !== lastRevision) {
      if (state.revision > lastRevision) options.onRevisionAdvance?.(state.revision - lastRevision);
      lastRevision = state.revision;
      moved = true;
    }
    if (options.watchPaint && state.perf.paintMs !== lastPaintMs) {
      lastPaintMs = state.perf.paintMs;
      moved = true;
    }
    if (moved) {
      lastChangeAt = performance.now();
      quietTicks = 0;
    } else {
      quietTicks += 1;
    }
  }
  return lastChangeAt;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

function p95(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)]!;
}

async function run(args: Args): Promise<SettleReport> {
  const bytes = new Uint8Array(readFileSync(args.fixture));
  const fixtureSha256 = createHash('sha256').update(bytes).digest('hex');
  if (args.fixture.endsWith(DEFAULT_FIXTURE)) {
    const { entry } = loadTypingPerfFixtureManifest();
    if (entry.sha256 !== fixtureSha256) {
      throw new Error(
        `the pinned fixture's bytes moved: expected sha256 ${entry.sha256}, got ${fixtureSha256}`
      );
    }
  }

  const container = document.createElement('div');
  document.body.append(container);
  // The fixed measurer, not happy-dom's canvas: pagination stays deterministic across
  // environments, so the work counters can be pinned and compared.
  const mountStart = performance.now();
  const mounted = mountPaginatedSurface(container, bytes, {
    scale: 1,
    measurer: createFixedMeasurer(6, 14),
  });
  const mountMs = performance.now() - mountStart;
  if (!mounted.ok) throw new Error(`mount refused: ${mounted.reason} ${mounted.detail ?? ''}`);
  const surface = mounted.surface;

  try {
    const openStart = performance.now();
    await settle(surface);
    const openMs = performance.now() - openStart;

    const ids = surface.session.paragraphIds();
    const middle = ids[Math.floor(ids.length / 2)]!;
    surface.setSelection({
      anchor: { paragraphId: middle, offset: 0 },
      head: { paragraphId: middle, offset: 0 },
    });
    await settle(surface);

    const press = (): void => {
      // The same call the surface keymap makes for an unmodified Enter.
      if (args.key === 'enter') surface.splitParagraph();
      else surface.type('x');
    };

    for (let index = 0; index < args.warmup; index += 1) {
      press();
      await settle(surface);
    }

    const samples: KeyTiming[] = [];
    let pagesBefore = surface.state().pageCount;
    const sampler = startTaskGapSampler();
    try {
      for (let index = 0; index < args.keystrokes; index += 1) {
        const typedAt = performance.now();
        press();
        const settledAt = await settle(surface);
        const { perf, pageCount } = surface.state();
        samples.push({
          keystroke: index + 1,
          settleMs: settledAt - typedAt,
          layoutMs: perf.layoutMs,
          paintMs: perf.paintMs,
          selectionMs: perf.selectionMs,
          pagesBefore,
          pagesAfter: pageCount,
        });
        pagesBefore = pageCount;
      }
    } finally {
      // A settle timeout must not leave the self-rescheduling heartbeat firing during unwind.
      sampler.stop();
    }

    // Snapshot BEFORE the burst: `work` and `pages` are the measured keystrokes' evidence,
    // and a burst-run baseline must stay comparable to a burst-free one.
    const state = surface.state();

    const burst = args.burst > 0 ? await runBurst(surface, args.burst) : undefined;
    const timing = (key: 'settleMs' | 'layoutMs' | 'paintMs' | 'selectionMs') => {
      const values = samples.map((sample) => sample[key]);
      return { medianMs: median(values), p95Ms: p95(values) };
    };
    return {
      schema: 1,
      fixture: args.fixture,
      fixtureSha256,
      pages: state.pageCount,
      paragraphs: ids.length,
      mountMs: Math.round(mountMs),
      openMs: Math.round(openMs),
      key: args.key,
      warmup: args.warmup,
      keystrokes: args.keystrokes,
      settle: timing('settleMs'),
      layout: timing('layoutMs'),
      paint: timing('paintMs'),
      selection: timing('selectionMs'),
      samples,
      slowest: samples.reduce((a, b) => (a.settleMs >= b.settleMs ? a : b)),
      taskGap: taskGapSummary(sampler.gaps),
      ...(burst ? { burst } : {}),
      work: {
        placed: state.perf.placed,
        total: state.perf.total,
        reusedPages: state.perf.reusedPages,
        fullPasses: state.perf.fullPasses,
        staleDiscards: state.perf.staleDiscards,
        cancelledRuns: state.perf.cancelledRuns,
      },
    };
  } finally {
    surface.destroy();
    container.remove();
  }
}

function printHuman(report: SettleReport): void {
  const line = (label: string, timing: TimingSummary): string =>
    `  ${label} median ${timing.medianMs.toFixed(1)} ms, p95 ${timing.p95Ms.toFixed(1)} ms`;
  console.log(`fixture ${report.fixture}`);
  console.log(
    `pages ${report.pages}, paragraphs ${report.paragraphs}, mount ${report.mountMs} ms, ` +
      `post-mount settle ${report.openMs} ms, ${report.keystrokes} keystrokes (${report.key}), ` +
      `${report.warmup} warmup`
  );
  console.log(line('settle', report.settle));
  console.log(line('layout', report.layout));
  console.log(line('paint ', report.paint));
  console.log(line('selection', report.selection));
  const slow = report.slowest;
  console.log(
    `  slowest key ${slow.keystroke} took ${slow.settleMs.toFixed(1)} ms, ` +
      `pages ${slow.pagesBefore} -> ${slow.pagesAfter}, layout ${slow.layoutMs.toFixed(1)} ms, ` +
      `paint ${slow.paintMs.toFixed(1)} ms, selection ${slow.selectionMs.toFixed(1)} ms`
  );
  if (report.taskGap) {
    console.log(
      `  task gap p95 ${report.taskGap.p95Ms.toFixed(1)} ms, max ${report.taskGap.maxMs.toFixed(1)} ms`
    );
  }
  if (report.burst) {
    console.log(
      `  burst ${report.burst.keys} keys in ${report.burst.totalMs.toFixed(1)} ms, ` +
        `${report.burst.flushes} flushes, ${report.burst.pressureChecks} pressure checks, ` +
        `task gap p95 ${report.burst.taskGap.p95Ms.toFixed(1)} ms, ` +
        `max ${report.burst.taskGap.maxMs.toFixed(1)} ms`
    );
  }
  const work = report.work;
  console.log(
    `  work  placed ${work.placed}/${work.total}, reused ${work.reusedPages} pages, ` +
      `full passes ${work.fullPasses}, stale discards ${work.staleDiscards}`
  );
}

// Reports from before the per-key diagnostics lack these fields.
type Diagnostics = 'mountMs' | 'key' | 'warmup' | 'selection' | 'slowest' | 'samples';
type Baseline = Omit<SettleReport, Diagnostics> & Partial<Pick<SettleReport, Diagnostics>>;

function printComparison(baseline: Baseline, current: SettleReport): void {
  if (baseline.fixtureSha256 !== current.fixtureSha256) {
    throw new Error('the baseline was taken from different document bytes; refusing to compare');
  }
  // Optional-field presence handles additive growth WITHIN a schema; a schema move means a
  // field was renamed or re-scoped, and diffing across it would print numbers from
  // mismatched shapes.
  if (baseline.schema !== current.schema) {
    throw new Error(
      `the baseline is schema ${baseline.schema} and this run is schema ${current.schema}; refusing to compare`
    );
  }
  for (const option of ['key', 'warmup', 'keystrokes'] as const) {
    if (baseline[option] !== undefined && baseline[option] !== current[option]) {
      throw new Error(`the baseline used a different --${option} value`);
    }
  }
  const delta = (before: number, after: number): string =>
    `${(((after - before) / before) * 100).toFixed(1)}%`;
  console.log('comparison (negative is faster):');
  console.log(`  settle ${delta(baseline.settle.medianMs, current.settle.medianMs)}`);
  console.log(`  layout ${delta(baseline.layout.medianMs, current.layout.medianMs)}`);
  console.log(`  paint  ${delta(baseline.paint.medianMs, current.paint.medianMs)}`);
  if (baseline.selection && baseline.selection.medianMs > 0) {
    console.log(`  selection ${delta(baseline.selection.medianMs, current.selection.medianMs)}`);
  }
  if (baseline.slowest && baseline.slowest.settleMs > 0) {
    console.log(`  slowest key ${delta(baseline.slowest.settleMs, current.slowest.settleMs)}`);
  }
  if (baseline.taskGap && current.taskGap) {
    // A zero baseline p95 means no occupancy stall crossed the floor there; a percentage
    // against zero is meaningless, so print the absolute values instead of a ratio.
    if (baseline.taskGap.p95Ms > 0) {
      console.log(`  task gap p95 ${delta(baseline.taskGap.p95Ms, current.taskGap.p95Ms)}`);
    } else {
      console.log(
        `  task gap p95 ${baseline.taskGap.p95Ms.toFixed(1)} -> ${current.taskGap.p95Ms.toFixed(1)} ms (baseline had no stalls; no ratio)`
      );
    }
  } else {
    console.log('  task gap    (baseline predates the sampler; no comparison)');
  }
  const before = baseline.work;
  const after = current.work;
  console.log(
    `  work   placed ${after.placed - before.placed >= 0 ? '+' : ''}${after.placed - before.placed}, ` +
      `reused ${after.reusedPages - before.reusedPages >= 0 ? '+' : ''}${after.reusedPages - before.reusedPages}, ` +
      `full passes ${after.fullPasses - before.fullPasses >= 0 ? '+' : ''}${after.fullPasses - before.fullPasses}`
  );
}

const args = parseArgs(process.argv.slice(2));
const report = await run(args);
if (args.json) {
  console.log(JSON.stringify(report, null, 2));
} else {
  printHuman(report);
  if (args.compare) {
    const baseline = JSON.parse(readFileSync(resolve(args.compare), 'utf8')) as Baseline;
    printComparison(baseline, report);
  }
}
process.exit(0);
