import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { unzipSync, strFromU8 } from 'fflate';
import { loadHarness, positiveInteger, summarize } from './edit-browser-bench-harness.ts';

// Whole-document formatting on a long document: Select All, Bold, Undo, and Redo through
// trusted keyboard input in the real React adapter. Each step reports its longest main-thread
// task, which is how long the page did not respond, and the time until the pages after the
// screen finish laying out in the background.
//
// The structural gates do not depend on the machine: Bold reaches every text run, Bold does not
// lay out every page inside the keystroke (the pages after the screen finish later), and Undo
// restores the document exactly. The timing gate is opt-in, because shared runners are noisy:
// set WHOLE_DOCUMENT_FORMAT_BENCH_MAX_TASK_MS to fail on a longest task above that value.

const RUNS = positiveInteger(process.env.WHOLE_DOCUMENT_FORMAT_BENCH_RUNS, 3);
const FIXTURE = process.env.WHOLE_DOCUMENT_FORMAT_BENCH_FIXTURE ?? 'synthetic-long-edit.docx';
const MAX_TASK_MS = process.env.WHOLE_DOCUMENT_FORMAT_BENCH_MAX_TASK_MS
  ? Number(process.env.WHOLE_DOCUMENT_FORMAT_BENCH_MAX_TASK_MS)
  : null;
/** Below this many pages a fixture may lay out every page inside the keystroke budget. */
const DEFERRAL_MIN_PAGES = 50;
const MODIFIER = process.platform === 'darwin' ? 'Meta' : 'Control';

declare global {
  interface Window {
    __FORMAT_BENCH_TASKS__?: number[];
  }
}

interface StepSample {
  /** The longest main-thread task from the key press until the layout settles. */
  readonly longestTaskMs: number;
  /** All main-thread tasks over 50 ms in that window. */
  readonly longTaskMs: readonly number[];
  /** From the key press until no page waits for the background layout. */
  readonly settledMs: number;
  /** Whether the pages after the screen were still laid out after the key press returned. */
  readonly deferred: boolean;
}

async function installLongTaskObserver(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.__FORMAT_BENCH_TASKS__ = [];
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) window.__FORMAT_BENCH_TASKS__!.push(entry.duration);
    }).observe({ type: 'longtask' });
  });
}

async function step(page: Page, keys: string): Promise<StepSample> {
  await page.evaluate(() => {
    window.__FORMAT_BENCH_TASKS__ = [];
  });
  const began = await page.evaluate(() => performance.now());
  await page.keyboard.press(keys);
  const deferred = await page.evaluate(
    () => !!document.querySelector('[data-docx-layout-pending]')
  );
  const settled = await page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const poll = () => {
          if (document.querySelector('[data-docx-layout-pending]')) {
            requestAnimationFrame(poll);
            return;
          }
          // Two frames, so the paint of the settled layout is inside the window.
          requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now())));
        };
        poll();
      })
  );
  // A long task is reported after it ends; give the observer one turn.
  await page.waitForTimeout(50);
  const longTaskMs = await page.evaluate(() => window.__FORMAT_BENCH_TASKS__ ?? []);
  return {
    longestTaskMs: Math.max(0, ...longTaskMs),
    longTaskMs: longTaskMs.map((ms) => Math.round(ms)),
    settledMs: settled - began,
    deferred,
  };
}

function documentXml(bytes: readonly number[]): string {
  const entry = unzipSync(new Uint8Array(bytes))['word/document.xml'];
  if (!entry) throw new Error('saved package has no word/document.xml');
  return strFromU8(entry);
}

/** Text runs without bold in their run properties, outside table-of-contents rows. */
function runsWithoutBold(xml: string): number {
  let count = 0;
  for (const paragraph of xml.match(/<w:p[ >][\s\S]*?<\/w:p>/g) ?? []) {
    // A generated table of contents is read-only: formatting skips its rows.
    if (/<w:pStyle w:val="TOC\d"\/>/.test(paragraph)) continue;
    for (const run of paragraph.match(/<w:r[ >][\s\S]*?<\/w:r>/g) ?? []) {
      if (!/<w:t[ >]/.test(run)) continue;
      if (!/<w:b\/>|<w:b w:val="(?:1|true|on)"\/>/.test(run)) count += 1;
    }
  }
  return count;
}

test('whole-document formatting keeps the page responsive', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Long Tasks timing uses Chromium');
  test.setTimeout(300_000);
  const runtimeErrors: string[] = [];
  page.on('pageerror', (error) => runtimeErrors.push(error.message));
  await loadHarness(page, async () => undefined, false, FIXTURE);
  await installLongTaskObserver(page);
  const pages = await page.locator('.docx-page').count();
  const fingerprint = await page.evaluate(() => window.__DOCX_EDITOR_E2E__!.fingerprint());
  expect(fingerprint).not.toBeNull();
  await page.locator('[data-paragraph-id] [data-start]').first().click();

  const samples: Record<'selectAll' | 'bold' | 'undo' | 'redo', StepSample[]> = {
    selectAll: [],
    bold: [],
    undo: [],
    redo: [],
  };
  for (let round = 0; round < RUNS; round += 1) {
    samples.selectAll.push(await step(page, `${MODIFIER}+a`));
    samples.bold.push(await step(page, `${MODIFIER}+b`));
    if (round === 0) {
      const saved = await page.evaluate(async () =>
        Array.from((await window.__DOCX_EDITOR_E2E__!.saveBytes()) ?? [])
      );
      expect(runsWithoutBold(documentXml(saved)), 'text runs left without bold').toBe(0);
    }
    samples.undo.push(await step(page, `${MODIFIER}+z`));
    expect(await page.evaluate(() => window.__DOCX_EDITOR_E2E__!.fingerprint())).toBe(fingerprint);
    samples.redo.push(await step(page, `${MODIFIER}+Shift+z`));
    await step(page, `${MODIFIER}+z`);
    expect(await page.evaluate(() => window.__DOCX_EDITOR_E2E__!.fingerprint())).toBe(fingerprint);
  }

  const report = {
    fixture: FIXTURE,
    pages,
    runs: RUNS,
    steps: Object.fromEntries(
      Object.entries(samples).map(([name, list]) => [
        name,
        {
          longestTask: summarize(list.map((sample) => sample.longestTaskMs)),
          settled: summarize(list.map((sample) => sample.settledMs)),
          deferred: list.map((sample) => sample.deferred),
          longTasks: list.map((sample) => sample.longTaskMs),
        },
      ])
    ),
  };
  console.log(JSON.stringify(report, null, 2));
  if (process.env.WHOLE_DOCUMENT_FORMAT_BENCH_OUTPUT) {
    writeFileSync(process.env.WHOLE_DOCUMENT_FORMAT_BENCH_OUTPUT, JSON.stringify(report, null, 2));
  }

  // Bold changes no text position, so the pages after the screen must not hold the keystroke.
  // A short document lays out within the foreground budget and has nothing to defer.
  if (pages >= DEFERRAL_MIN_PAGES) {
    expect(
      samples.bold.every((sample) => sample.deferred),
      'Bold laid out every page inside the keystroke'
    ).toBe(true);
  }
  if (MAX_TASK_MS !== null) {
    for (const [name, list] of Object.entries(samples)) {
      const median = summarize(list.map((sample) => sample.longestTaskMs)).medianMs;
      expect(median, `${name} longest task median`).toBeLessThanOrEqual(MAX_TASK_MS);
    }
  }
  expect(runtimeErrors).toEqual([]);
});
