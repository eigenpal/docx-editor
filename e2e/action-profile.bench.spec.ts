// Optional development probe. Keep per-frame checks outside the shipped editor.
import { test, expect, type Page } from '@playwright/test';
import { paintProbe } from './action-profile-paint.ts';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { visibleTiming, type ActionSample } from '../scripts/bench/action-timing.ts';
import {
  EDIT_BROWSER_FIXTURE,
  REPO_ROOT,
  REVIEW_RAIL_ENABLED,
  heapBytes,
  loadHarness,
  summarize,
  twoFrames,
} from './edit-browser-bench-harness.ts';

type Delay = 'none' | 'first' | 'next';
const controlled = process.env.ACTION_CONTROLLED === '1';
const fixture = join(REPO_ROOT, 'e2e/fixtures', EDIT_BROWSER_FIXTURE);
async function pair(page: Page, keys: string, delay: Delay = 'none') {
  const target = await page.evaluate(() =>
    window.__DOCX_EDITOR_E2E__!.prepareEditBenchmark(0.5, 'edit')
  );
  if (!target || target.pageCount < 100) throw new Error('Missing generated benchmark document');
  await twoFrames(page);
  // All document-derived data stays in this closure. Each listener belongs to
  // one pair. Never infer the owner of a later callback from the latest input.
  const paint = await page.evaluateHandle(paintProbe);
  const probe = await page
    .evaluateHandle(
      ({ id, delay, keys, paint }) => {
        const editor = window.__DOCX_EDITOR_E2E__!;
        const original = editor.benchmarkParagraphModelText(id);
        if (!original) throw new Error('Missing original paragraph');
        const pending = () => !!document.querySelector('[data-docx-layout-pending]');
        let firstCaret: number | undefined;
        const samples: ActionSample[] = [];
        let start = 0,
          frame = 0,
          timer = 0,
          active = true;
        const controller = new AbortController();
        function correct(prefix: string, final = false) {
          const selection = editor.benchmarkSelection();
          if (
            !selection ||
            [selection.anchor, selection.head].some(
              (p) => p.paragraphId !== id || p.offset !== prefix.length
            )
          )
            return false;
          const expected = prefix + original;
          if (editor.benchmarkParagraphModelText(id) !== expected) return false;
          const caret = paint.caret();
          if (!caret || !paint.text(id, final ? expected : prefix + original.charAt(0), final))
            return false;
          if (!paint.at(id, prefix.length, prefix.charAt(prefix.length - 1))) return false;
          if (prefix.length === 1) firstCaret = caret.left;
          return prefix.length === 1 || (firstCaret !== undefined && caret.left > firstCaret);
        }
        function measure(event: KeyboardEvent) {
          if (!event.isTrusted || event.key !== keys[samples.length]) return;
          const index = samples.length;
          const prefix = keys.slice(0, index + 1);
          const input = index === 0 ? 'first' : 'next';
          const started = event.timeStamp;
          if (!index) start = started;
          const pendingAtInput = pending();
          if (delay === input) {
            const until = performance.now() + 215;
            while (performance.now() < until) {
              /* Synthetic delay for the self-test only. */
            }
          }
          function check() {
            if (!active) return;
            if (!correct(prefix)) {
              frame = requestAnimationFrame(check);
              return;
            }
            const pendingAtFrame = pending();
            // Queue a task after the rendering opportunity. DOM mutation time alone
            // does not show when the browser could present the correct result.
            timer = window.setTimeout(() => {
              if (!active) return;
              if (!correct(prefix)) {
                frame = requestAnimationFrame(check);
                return;
              }
              samples.push({
                sequence: index + 1,
                input,
                visibleMs: performance.now() - started,
                pendingAtInput,
                pendingAtFrame,
              });
            }, 0);
          }
          frame = requestAnimationFrame(check);
        }
        document.addEventListener('keydown', measure, { capture: true, signal: controller.signal });
        return {
          count: () => samples.length,
          finish() {
            if (
              samples.length !== 2 ||
              pending() ||
              !correct(keys, true) ||
              editor.benchmarkParagraphText(id) !== keys + original
            )
              throw new Error('Incomplete or stale typing result');
            return { samples, completeMs: performance.now() - start };
          },
          dispose() {
            active = false;
            controller.abort();
            cancelAnimationFrame(frame);
            clearTimeout(timer);
          },
        };
      },
      { id: target.paragraphId, delay, keys, paint }
    )
    .finally(() => paint.dispose());
  try {
    await page.keyboard.press(keys[0]!);
    await page.waitForFunction((state) => state.count() === 1, probe, {
      polling: 1,
      timeout: 5000,
    });
    // Do not wait for final layout before sending the next input.
    await page.keyboard.press(keys[1]!);
    await page.waitForFunction(
      (state) => state.count() === 2 && !document.querySelector('[data-docx-layout-pending]'),
      probe,
      { polling: 1, timeout: 5000 }
    );
    return await probe.evaluate((state) => state.finish());
  } finally {
    await probe.evaluate((state) => state.dispose());
    await probe.dispose();
  }
}

test('first correct frame and next input on the generated long document', async ({
  page,
  browser,
}) => {
  // The production example does not package benchmark documents.
  await page.route('**/' + EDIT_BROWSER_FIXTURE, (route) => route.fulfill({ path: fixture }));
  await loadHarness(page, async () => {}, false);
  // A stale painted prefix must never satisfy the next pair.
  const corpus = ['ab', 'cd', 'ef', 'gh', 'ij'];
  await pair(page, 'xy');
  const before = await heapBytes(page);
  const samples: ActionSample[] = [];
  const completion: number[] = [];
  for (const keys of corpus) {
    const result = await pair(page, keys);
    for (const sample of result.samples) samples.push({ ...sample, sequence: samples.length + 1 });
    completion.push(result.completeMs);
  }
  const after = await heapBytes(page);
  const report = visibleTiming(samples);
  const hash = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
  process.stdout.write(
    JSON.stringify({
      browser: browser.version(),
      viewport: page.viewportSize(),
      scale: await page.evaluate(() => devicePixelRatio),
      reducedMotion: await page.evaluate(
        () => matchMedia('(prefers-reduced-motion: reduce)').matches
      ),
      build: controlled ? 'production' : 'development',
      measurer: 'shaped',
      review: REVIEW_RAIL_ENABLED,
      warmupPairs: 1,
      fixture: hash(readFileSync(fixture)),
      corpus: hash(corpus.join('')),
      fraction: 0.5,
      caretOffset: 0,
      machine: process.platform + '-' + process.arch,
      controlled,
      ...report,
      completion: summarize(completion),
      heapChangeBytes: after !== null && before !== null ? after - before : null,
    }) + '\n'
  );
  if (controlled) expect(report.breaches).toEqual([]);
  if (process.env.ACTION_SELF_TEST === '1') {
    for (const delay of ['first', 'next'] as const) {
      const injected = visibleTiming(
        (await pair(page, delay === 'first' ? 'kl' : 'mn', delay)).samples
      );
      expect(injected.breaches.some((sample) => sample.input === delay)).toBe(true);
    }
  }
  expect(await page.pageErrors()).toEqual([]);
});

test('the paint check rejects a stale suffix and a hidden caret', async ({ page }) => {
  await page.setContent(
    '<div class="docx-editor__scroll-container"><span data-paragraph-id="p" data-start="0">abc stale</span><span data-docx-caret>|</span></div>'
  );
  const paint = await page.evaluateHandle(paintProbe);
  try {
    expect(await paint.evaluate((p) => p.text('p', 'abc', false))).toBe(true);
    expect(await paint.evaluate((p) => p.text('p', 'abc correct', true))).toBe(false);
    expect(await paint.evaluate((p) => p.text('p', 'abc stale', true))).toBe(true);
    expect(await paint.evaluate((p) => !!p.caret())).toBe(true);
    await page.addStyleTag({ content: '[data-docx-caret] { opacity: 0 }' });
    expect(await paint.evaluate((p) => p.caret())).toBeNull();
    await page.addStyleTag({
      content:
        '.docx-editor__scroll-container { height: 1px; overflow: hidden } span { position: relative; top: 20px }',
    });
    expect(await paint.evaluate((p) => p.text('p', 'abc', false))).toBe(false);
  } finally {
    await paint.dispose();
  }
});

test('the caret must touch the correct glyph and line after a split', async ({ page }) => {
  await page.setContent(`<div class="docx-editor__scroll-container" style="height:500px">
    <span data-paragraph-id="p" data-start="0">abc</span><i
      data-docx-caret style="display:inline-block;width:2px;height:12px"></i>
  </div>`);
  const paint = await page.evaluateHandle(paintProbe);
  try {
    expect(
      await paint.evaluate((probe) => {
        const cursor = document.querySelector<HTMLElement>('[data-docx-caret]')!;
        const text = document.querySelector('span')!;
        const results = [probe.at('p', 3, 'c'), probe.at('p', 2, 'b'), probe.at('p', 0, 'a')];
        cursor.style.transform = 'translateY(400px)';
        results.push(!!probe.caret(), probe.at('p', 3, 'c'));
        cursor.style.transform = 'translateX(-' + text.getBoundingClientRect().width + 'px)';
        results.push(probe.at('p', 0, 'a'), probe.at('p', 0, 'z'));
        return results;
      })
    ).toEqual([true, false, false, true, false, true, false]);
  } finally {
    await paint.dispose();
  }
});
