// Optional development probe. Keep per-frame checks outside the shipped editor.
import { test, expect } from '@playwright/test';
import { paintProbe } from './action-profile-paint.ts';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { visibleTiming, type ActionSample } from '../scripts/bench/action-timing.ts';
import {
  EDIT_BROWSER_FIXTURE,
  REPO_ROOT,
  REVIEW_RAIL_ENABLED,
  heapBytes,
  loadHarness,
  summarize,
} from './edit-browser-bench-harness.ts';

import { pair } from './action-profile-pair.ts';

const trace = process.env.ACTION_TRACE === '1';
const controlled = process.env.ACTION_CONTROLLED === '1';
const selfTest = process.env.ACTION_SELF_TEST === '1';
const production = controlled || selfTest || trace;
const fixture = join(REPO_ROOT, 'e2e/fixtures', EDIT_BROWSER_FIXTURE);

function bundleBytes() {
  const dir = join(
    REPO_ROOT,
    'examples/vite/node_modules/.cache/action-profile' + (trace ? '-trace' : ''),
    'assets'
  );
  let bytes = 0;
  let found = false;
  for (const file of readdirSync(dir)) {
    if (!file.endsWith('.js')) continue;
    const source = readFileSync(join(dir, file));
    found ||= source.includes('__ACTION_LAYOUT_PROBE__');
    bytes += source.byteLength;
  }
  expect(bytes).toBeGreaterThan(0);
  expect(found).toBe(trace);
  return bytes;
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
  expect(await page.evaluate(() => !!window.__ACTION_LAYOUT_PROBE__)).toBe(trace);
  await pair(page, { keys: 'xy', warmup: true });
  const before = await heapBytes(page);
  const samples: ActionSample[] = [];
  const completion: number[] = [];
  for (const keys of corpus) {
    const result = await pair(page, { keys });
    for (const sample of result.samples) samples.push({ ...sample, sequence: samples.length + 1 });
    completion.push(result.completeMs);
  }
  const passes = await page.evaluate(() => window.__ACTION_LAYOUT_PROBE__?.finish());
  if (trace)
    expect([...new Set(passes!.map((pass) => pass.sequence))]).toEqual(
      samples.map((s) => s.sequence)
    );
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
      build: production ? 'production' : 'development',
      scriptBytes: production ? bundleBytes() : null,
      trace,
      passes,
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
  if (selfTest && !trace) {
    for (const delay of ['first', 'next'] as const) {
      const injected = visibleTiming(
        (await pair(page, { keys: delay === 'first' ? 'kl' : 'mn', delay })).samples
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
  const paint = await page.evaluateHandle(paintProbe, false);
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
  const paint = await page.evaluateHandle(paintProbe, false);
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
