import { expect, test, type Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import {
  editBrowserBenchUrl,
  nonNegativeNumber,
  positiveInteger,
  REPO_ROOT,
  summarize,
  type TimingSummary,
} from './edit-browser-bench-harness.ts';

// The document lifecycle on a long proposal: first load, reload of the same document, save,
// and a refresh update applied as one undoable edit, with 1 and with 9 changed paragraphs, and
// with 9 paragraphs that each gain a tracked insertion (the update then reports located changes).
// Each step reports its longest main-thread task, which is how long the page did not respond,
// and the time until every page is laid out and every picture on screen is painted. An update
// also reports its commit task: the task that commits it, which must not run the layout pass
// that follows (0 means shorter than a long task, 50 ms).
//
// The structural gates do not depend on the machine: the pages lay out, the pictures paint,
// each update is accepted and adds one undo step, and Undo restores the document exactly.
// The regression gate compares each median with `document-lifecycle-baseline.json` and fails
// above DOCUMENT_LIFECYCLE_BENCH_MAX_RATIO times the recorded value (default 3). Set the ratio
// to 0 to turn the gate off on a much slower machine.

const RUNS = positiveInteger(process.env.DOCUMENT_LIFECYCLE_BENCH_RUNS, 3);
const FIXTURE = process.env.DOCUMENT_LIFECYCLE_BENCH_FIXTURE ?? 'synthetic-long-proposal.docx';
const MAX_RATIO = nonNegativeNumber(process.env.DOCUMENT_LIFECYCLE_BENCH_MAX_RATIO, 3);
const BASELINE_PATH = resolve(REPO_ROOT, 'e2e/document-lifecycle-baseline.json');
/** A timing below this is noise on any machine, so the ratio gate does not apply to it. */
const GATE_FLOOR_MS = 100;
const SETTLE_TIMEOUT_MS = 60_000;

declare global {
  interface Window {
    __LIFECYCLE_TASKS__?: { start: number; duration: number }[];
    __LIFECYCLE_PLACEHOLDERS__?: number;
  }
}

type StepName = 'firstLoad' | 'reload' | 'save' | 'edit1' | 'edit9' | 'trackedEdit9';

interface StepSample {
  readonly longestTaskMs: number;
  readonly settledMs: number;
  /** The most picture placeholders painted in one frame during the step. */
  readonly placeholders: number;
  /** The long task that holds `committedAt`, or 0 when that task was not a long task. */
  readonly commitTaskMs: number;
}

interface Baseline {
  readonly fixture: string;
  readonly steps: Record<StepName, { readonly longestTaskMs: number; readonly settledMs: number }>;
}

/** Record long tasks from navigation start, so the first load is inside the window. */
async function installObservers(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.__LIFECYCLE_TASKS__ = [];
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        window.__LIFECYCLE_TASKS__!.push({ start: entry.startTime, duration: entry.duration });
      }
    }).observe({ type: 'longtask', buffered: true });
  });
}

/**
 * Wait until no page waits for layout and every picture on a painted page is decoded, and
 * count the picture placeholders seen on the way.
 */
async function settle(page: Page, since: number, committedAt?: number): Promise<StepSample> {
  const settledAt = await page.evaluate(
    ({ timeout }) =>
      new Promise<number>((resolve, reject) => {
        const began = performance.now();
        let placeholders = 0;
        const poll = () => {
          const pages = [...document.querySelectorAll('.docx-page[data-materialized="true"]')];
          // The engine paints the English pending label in this harness (no locale is set).
          const pending = pages.filter((element) =>
            [...element.querySelectorAll('*')].some(
              (node) => node.childElementCount === 0 && node.textContent === 'Loading image'
            )
          ).length;
          placeholders = Math.max(placeholders, pending);
          const images = pages.flatMap((element) => [...element.querySelectorAll('img')]);
          const ready =
            pages.length > 0 &&
            pending === 0 &&
            images.every((image) => image.complete && image.naturalWidth > 0) &&
            !document.querySelector('[data-docx-opening-preview], [data-docx-layout-pending]');
          if (ready) {
            window.__LIFECYCLE_PLACEHOLDERS__ = placeholders;
            requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now())));
            return;
          }
          if (performance.now() - began > timeout) {
            reject(new Error(`did not settle: ${pages.length} pages, ${pending} pending`));
            return;
          }
          requestAnimationFrame(poll);
        };
        poll();
      }),
    { timeout: SETTLE_TIMEOUT_MS }
  );
  // A long task is reported after it ends; give the observer one turn.
  await page.waitForTimeout(50);
  return page.evaluate(
    ({ since, settledAt, committedAt }) => {
      const tasks = (window.__LIFECYCLE_TASKS__ ?? []).filter(
        (task) => task.start + task.duration >= since && task.start <= settledAt
      );
      const commitTask =
        committedAt === null
          ? undefined
          : tasks.find(
              (task) => task.start <= committedAt && committedAt <= task.start + task.duration
            );
      return {
        longestTaskMs: Math.max(0, ...tasks.map((task) => task.duration)),
        settledMs: settledAt - since,
        placeholders: window.__LIFECYCLE_PLACEHOLDERS__ ?? 0,
        commitTaskMs: commitTask?.duration ?? 0,
      };
    },
    { since, settledAt, committedAt: committedAt ?? null }
  );
}

const now = (page: Page) => page.evaluate(() => performance.now());

/**
 * Change `count` body paragraphs spread through the document, as a generated revision does.
 * With `tracked`, each change is a tracked insertion (`w:ins`, 17.13.5.18) before the first run.
 */
function revise(bytes: readonly number[], count: number, round: number, tracked = false): number[] {
  const files = unzipSync(new Uint8Array(bytes));
  const xml = strFromU8(files['word/document.xml']!);
  // Body text paragraphs: one plain run whose text is a full sentence.
  const paragraphs = [
    ...xml.matchAll(/<w:p(?: [^>]*)?><w:r><w:t(?: xml:space="preserve")?>(?=[^<]{80})/g),
  ];
  if (paragraphs.length < count) throw new Error(`only ${paragraphs.length} body paragraphs`);
  const chosen = Array.from(
    { length: count },
    (_, i) => paragraphs[Math.floor(((i + 0.5) * paragraphs.length) / count)]!
  );
  let out = '';
  let last = 0;
  chosen.forEach((match, index) => {
    if (tracked) {
      const runStart = match.index! + match[0].indexOf('<w:r>');
      out +=
        `${xml.slice(last, runStart)}<w:ins w:id="${9000 + index}" w:author="Processor" ` +
        `w:date="2026-01-01T00:00:00Z"><w:r><w:t xml:space="preserve">Revised ${round}: </w:t></w:r></w:ins>`;
      last = runStart;
      return;
    }
    const textStart = match.index! + match[0].length;
    out += `${xml.slice(last, textStart)}Revised ${round}: `;
    last = textStart;
  });
  out += xml.slice(last);
  files['word/document.xml'] = strToU8(out);
  return Array.from(zipSync(files));
}

async function applyEdit(
  page: Page,
  count: number,
  round: number,
  tracked = false
): Promise<StepSample> {
  const before = await page.evaluate(() => window.__DOCX_EDITOR_E2E__!.fingerprint());
  const captured = await page.evaluate(() => window.__DOCX_LIFECYCLE_BENCH__!.capture());
  expect(captured, 'refresh capture').not.toBeNull();
  const revised = revise(captured!, count, round, tracked);
  const since = await now(page);
  const outcome = await page.evaluate(
    (bytes) => window.__DOCX_LIFECYCLE_BENCH__!.applyEdit(bytes),
    revised
  );
  expect(outcome, `edit with ${count} changes`).toMatchObject({ ok: true });
  if (tracked) {
    expect(outcome, 'tracked changes are located').toMatchObject({ available: count });
  }
  const committedAt = outcome.ok ? outcome.committedAt : undefined;
  expect(committedAt, 'the update commits').toBeDefined();
  const sample = await settle(page, since, committedAt);
  expect(await page.evaluate(() => window.__DOCX_EDITOR_E2E__!.canUndo())).toBe(true);
  expect(await page.evaluate(() => window.__DOCX_EDITOR_E2E__!.fingerprint())).not.toBe(before);
  await page.evaluate(() => window.__DOCX_EDITOR_E2E__!.getEditor()!.exec({ type: 'undo' }));
  await settle(page, await now(page));
  expect(await page.evaluate(() => window.__DOCX_EDITOR_E2E__!.fingerprint())).toBe(before);
  return sample;
}

function report(samples: Record<StepName, StepSample[]>, pages: number) {
  const steps = {} as Record<
    StepName,
    {
      longestTask: TimingSummary;
      settled: TimingSummary;
      commitTask: TimingSummary;
      placeholders: number[];
    }
  >;
  for (const [name, list] of Object.entries(samples) as [StepName, StepSample[]][]) {
    steps[name] = {
      longestTask: summarize(list.map((sample) => sample.longestTaskMs)),
      settled: summarize(list.map((sample) => sample.settledMs)),
      commitTask: summarize(list.map((sample) => sample.commitTaskMs)),
      placeholders: list.map((sample) => sample.placeholders),
    };
  }
  return { fixture: FIXTURE, pages, runs: RUNS, steps };
}

test('long document load, reload, save, and refresh stay responsive', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Long Tasks timing uses Chromium');
  test.setTimeout(600_000);
  const runtimeErrors: string[] = [];
  page.on('pageerror', (error) => runtimeErrors.push(error.message));
  await installObservers(page);
  const samples: Record<StepName, StepSample[]> = {
    firstLoad: [],
    reload: [],
    save: [],
    edit1: [],
    edit9: [],
    trackedEdit9: [],
  };
  let pages = 0;
  for (let round = 0; round < RUNS; round += 1) {
    await page.goto(editBrowserBenchUrl(FIXTURE).replace('reviewRail=1', 'reviewRail=0'), {
      waitUntil: 'domcontentloaded',
    });
    await page.waitForFunction(() => !!window.__DOCX_LIFECYCLE_BENCH__);
    samples.firstLoad.push(await settle(page, 0));
    pages = await page.locator('.docx-page').count();

    let since = await now(page);
    const saved = await page.evaluate(() => window.__DOCX_LIFECYCLE_BENCH__!.save());
    expect(saved, 'save').not.toBeNull();
    samples.save.push(await settle(page, since));

    since = await now(page);
    expect(
      await page.evaluate((bytes) => window.__DOCX_LIFECYCLE_BENCH__!.reload(bytes), saved!.bytes)
    ).toMatchObject({ ok: true });
    samples.reload.push(await settle(page, since));
    expect(await page.locator('.docx-page').count()).toBe(pages);

    samples.edit1.push(await applyEdit(page, 1, round));
    samples.edit9.push(await applyEdit(page, 9, round));
    samples.trackedEdit9.push(await applyEdit(page, 9, round, true));
  }

  const result = report(samples, pages);
  console.log(JSON.stringify(result, null, 2));
  if (process.env.DOCUMENT_LIFECYCLE_BENCH_OUTPUT) {
    writeFileSync(process.env.DOCUMENT_LIFECYCLE_BENCH_OUTPUT, JSON.stringify(result, null, 2));
  }
  expect(runtimeErrors).toEqual([]);
  if (MAX_RATIO === 0 || FIXTURE !== 'synthetic-long-proposal.docx') return;
  const baseline = JSON.parse(readFileSync(BASELINE_PATH, 'utf8')) as Baseline;
  for (const name of Object.keys(samples) as StepName[]) {
    for (const metric of ['longestTaskMs', 'settledMs'] as const) {
      const recorded = baseline.steps[name][metric];
      const measured =
        metric === 'longestTaskMs'
          ? result.steps[name].longestTask.medianMs
          : result.steps[name].settled.medianMs;
      const limit = Math.max(GATE_FLOOR_MS, recorded * MAX_RATIO);
      expect(measured, `${name} ${metric} median (baseline ${recorded} ms)`).toBeLessThanOrEqual(
        limit
      );
    }
  }
});
