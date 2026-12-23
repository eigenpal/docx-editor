import { errors, type Page } from '@playwright/test';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = 5275;
const FIXTURE = 'synthetic-long-edit.docx';
/**
 * The tough companion fixture: ~170+ pages of NUMBERED clauses with ~310 dense tracked
 * replacements — the paths (list cascade, tracked-run structure, review cards) the plain
 * fixture never exercises.
 */
export const EDIT_BROWSER_TRACKED_FIXTURE = 'synthetic-tracked-numbered.docx';
/**
 * The stress fixture: ~1,000 pages, ~1,060 tracked changes. Deterministic but
 * uncommitted — regenerate with `bun scripts/create-synthetic-tracked-fixture.mjs --huge`.
 */
export const EDIT_BROWSER_HUGE_FIXTURE = 'synthetic-huge-tracked.docx';
/**
 * The pinned 521-page reported reproduction (SHA-256 in
 * `e2e/fixtures/typing-perf-521pp.manifest.json`) — 12,820 paragraphs, 81 sections, tables,
 * drawings, notes and TOCs. The synthetic fixtures above are sized for deterministic gates;
 * this is the shape where per-keystroke costs that scale with the document actually show,
 * and its rows lead the typing-latency table.
 */
export const EDIT_BROWSER_PINNED_HUGE_FIXTURE = 'typing-perf-521pp.docx';
export const REVIEW_RAIL_ENABLED = process.env.EDIT_BROWSER_BENCH_REVIEW_RAIL !== '0';

export function editBrowserBenchUrl(fixture: string = FIXTURE): string {
  return `http://localhost:${PORT}/?perfE2e=1&fixture=${fixture}&reviewRail=${
    REVIEW_RAIL_ENABLED ? '1' : '0'
  }`;
}

export const EDIT_BROWSER_BENCH_URL = editBrowserBenchUrl();

export interface EnginePerf {
  readonly layoutMs: number;
  readonly paintMs: number;
  readonly selectionMs: number;
  readonly placed: number;
  readonly total: number;
  readonly reusedPages: number;
  readonly fullPasses: number;
  readonly staleDiscards: number;
  readonly cancelledRuns: number;
}

/** Engine durations, and the report stage each one feeds. */
export const ENGINE_STAGES = {
  layoutMs: 'layout',
  paintMs: 'paint',
  selectionMs: 'selection',
} as const satisfies Partial<Record<keyof EnginePerf, string>>;

export type EngineStage = (typeof ENGINE_STAGES)[keyof typeof ENGINE_STAGES];
export type EngineWork = Omit<EnginePerf, keyof typeof ENGINE_STAGES>;

const ENGINE_WORK: Readonly<Record<keyof EngineWork, true>> = {
  placed: true,
  total: true,
  reusedPages: true,
  fullPasses: true,
  staleDiscards: true,
  cancelledRuns: true,
};

/**
 * When the engine durations are read. Reports carry this as `config.engineTimings`. A report
 * without it can hold the `paintMs` and `selectionMs` of the paint after the background pages,
 * so do not compare those two. The background pages alone do not change `layoutMs`. A new layout
 * that interrupts them can have to finish them first, and its `layoutMs` includes that time.
 */
export const ENGINE_TIMINGS_READ_AT = 'frame';

/** Fail on a missing or unknown field, so a new engine field cannot leave the report unseen. */
function assertEngineFields(perf: EnginePerf): void {
  const values: Readonly<Record<string, unknown>> = { ...perf };
  const known = [...Object.keys(ENGINE_STAGES), ...Object.keys(ENGINE_WORK)];
  const missing = known.filter((key) => !Number.isFinite(values[key]));
  const unknown = Object.keys(values).filter((key) => !known.includes(key));
  if (missing.length === 0 && unknown.length === 0) return;
  throw new Error(
    `engine fields do not match the benchmark: missing [${missing}], unclassified [${unknown}]. ` +
      'Add each new field to ENGINE_STAGES or ENGINE_WORK.'
  );
}

/** The work counters alone, without the durations. */
export function engineWork(perf: EnginePerf): EngineWork {
  assertEngineFields(perf);
  return Object.fromEntries(
    Object.keys(ENGINE_WORK).map((key) => [key, perf[key as keyof EngineWork]])
  ) as unknown as EngineWork;
}

/**
 * Keep the durations read at the frame, and take the counters from the finished pass.
 *
 * Each duration is the LAST layout, paint, or selection sync before the read. A large edit
 * publishes again when its background pages finish, and that paint replaces the earlier one.
 * A read after it can report a paint that came after the measured frame. The counters
 * are the opposite: they describe the whole pass only once it has finished.
 *
 * So `paintMs` is one paint and not a total. A repaint before the frame read replaces the
 * edit's own paint, and no report field holds a paint that comes after the frame read.
 */
export function withSettledWork(frame: EnginePerf, settled: EnginePerf | null): EnginePerf {
  assertEngineFields(frame);
  return settled ? { ...frame, ...engineWork(settled) } : frame;
}

export function summarizeEngineStages(
  samples: readonly EnginePerf[]
): Record<EngineStage, TimingSummary> {
  return Object.fromEntries(
    Object.entries(ENGINE_STAGES).map(([key, stage]) => [
      stage,
      summarize(samples.map((perf) => perf[key as keyof typeof ENGINE_STAGES])),
    ])
  ) as Record<EngineStage, TimingSummary>;
}

export interface BrowserSample {
  readonly inputTaskMs: number;
  readonly frameMs: number;
  readonly eventDurationMs: number | null;
  readonly eventDelayMs: number | null;
  readonly engine: EnginePerf;
  readonly domNodes: number;
  readonly materializedPages: number;
  readonly selectionSpans: number;
}

export interface TimingSummary {
  readonly medianMs: number;
  readonly p95Ms: number;
  readonly minMs: number;
  readonly maxMs: number;
}

export function positiveInteger(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1)
    throw new Error(`expected positive integer: ${value}`);
  return parsed;
}

export function nonNegativeNumber(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0)
    throw new Error(`expected non-negative number: ${value}`);
  return parsed;
}

export function summarize(values: readonly number[]): TimingSummary {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    medianMs: sorted[Math.floor(sorted.length / 2)]!,
    p95Ms: sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)]!,
    minMs: sorted[0]!,
    maxMs: sorted[sorted.length - 1]!,
  };
}

export function summarizeOptional(values: readonly (number | null)[]): TimingSummary | null {
  const present = values.filter((value): value is number => value !== null);
  return present.length > 0 ? summarize(present) : null;
}

export async function twoFrames(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      })
  );
}

export async function heapBytes(page: Page): Promise<number | null> {
  return page.evaluate(() => {
    const collect = (globalThis as typeof globalThis & { gc?: () => void }).gc;
    collect?.();
    const memory = (
      performance as Performance & {
        memory?: { readonly usedJSHeapSize: number };
      }
    ).memory;
    return memory?.usedJSHeapSize ?? null;
  });
}

export function percentChange(next: number, before: number): number {
  return before === 0 ? 0 : ((next - before) / before) * 100;
}

export async function delay(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/** How long an open may take to finish its complete layout before the harness gives up. */
const LAYOUT_TIMEOUT_MS = 60_000;

export async function loadHarness(
  page: Page,
  installMeasurementProbe: (page: Page) => Promise<void>,
  measurementProbe = true,
  fixture: string = FIXTURE
): Promise<void> {
  await page.goto(editBrowserBenchUrl(fixture), { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !!window.__DOCX_EDITOR_E2E__?.ready());
  await page.waitForFunction(() => window.__DOCX_EDITOR_E2E__?.fontMeasurer() === 'shaped');
  // A materialized first page can precede the remaining pagination during progressive open.
  // Keep the existing preparation budget, and start measurement after the complete layout.
  try {
    await page.waitForFunction(
      () => {
        const materialized = document.querySelector('.docx-page[data-materialized="true"]');
        if (!materialized) return false;
        const bounds = materialized.getBoundingClientRect();
        return (
          getComputedStyle(materialized).visibility === 'visible' &&
          bounds.width > 0 &&
          bounds.height > 0 &&
          !document.querySelector('[data-docx-opening-preview], [data-docx-layout-pending]')
        );
      },
      undefined,
      { timeout: LAYOUT_TIMEOUT_MS }
    );
  } catch (error) {
    if (!(error instanceof errors.TimeoutError)) throw error;
    // Say what was still pending, so a timeout is not mistaken for a slow benchmark.
    // A blocked page must not hold the report until the test timeout.
    const state = await Promise.race([
      page.evaluate(() => ({
        pages: document.querySelectorAll('.docx-page').length,
        materializedPages: document.querySelectorAll('.docx-page[data-materialized="true"]').length,
        openingPreview: !!document.querySelector('[data-docx-opening-preview]'),
        layoutPending: !!document.querySelector('[data-docx-layout-pending]'),
      })),
      delay(5_000).then(() => null),
    ]).catch(() => null);
    throw new Error(
      `${fixture} did not finish layout in ${LAYOUT_TIMEOUT_MS / 1000} s: ${JSON.stringify(state)}`,
      {
        cause: error,
      }
    );
  }
  if (measurementProbe) await installMeasurementProbe(page);
}

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const EDIT_BROWSER_FIXTURE = FIXTURE;
