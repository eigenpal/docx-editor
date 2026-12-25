// A production-only test host, with observers installed by the browser test.
// Generate the input in memory. Report only timings, counts, and fixed case names.
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { visibleTiming, type ActionSample } from '../scripts/bench/action-timing.ts';
import { paintProbe } from './action-profile-paint.ts';
import {
  loadHarness,
  twoFrames,
  EDIT_BROWSER_HUGE_FIXTURE,
  REPO_ROOT,
} from './edit-browser-bench-harness.ts';

async function openGenerated(page: Page) {
  const bytes = execFileSync(process.execPath, [
    join(REPO_ROOT, 'scripts/create-synthetic-tracked-fixture.mjs'),
    '--huge',
    '--stdout',
  ]);
  await page.route('**/' + EDIT_BROWSER_HUGE_FIXTURE, (route) => route.fulfill({ body: bytes }));
  await page.addInitScript(paintProbe, true);
  await loadHarness(page, async () => {}, false, EDIT_BROWSER_HUGE_FIXTURE);
  return page.evaluate((name) => {
    const file = performance
      .getEntriesByType('resource')
      .find((entry) => new URL(entry.name).pathname.endsWith('/' + name)) as
      PerformanceResourceTiming | undefined;
    const painted = performance.getEntriesByName('first-numbered-paragraph', 'mark')[0];
    const pages = document.querySelectorAll('.docx-page').length;
    if (!file || !painted || painted.startTime < file.responseEnd || pages < 1000)
      throw new Error('Opening probe missed the generated document or its first painted paragraph');
    return {
      pages,
      visibleMs: painted.startTime - file.responseEnd,
      readyMs: performance.now() - file.responseEnd,
    };
  }, EDIT_BROWSER_HUGE_FIXTURE);
}

// A single w:t (CT_Text, ECMA-376 Part 1 §17.3.3.31) can span many pages.
// Test both the pasted end and the next trusted key before waiting for layout.
async function pastePair(page: Page, marker: string) {
  const target = await page.evaluate(() =>
    window.__DOCX_EDITOR_E2E__!.prepareEditBenchmark(0.5, 'edit')
  );
  if (!target || target.offset !== 0)
    throw new Error('Missing paste target at the start of a paragraph');
  await twoFrames(page);
  const paint = await page.evaluateHandle(paintProbe, false);
  const probe = await page.evaluateHandle(
    ({ id, marker, paint }) => {
      const editor = window.__DOCX_EDITOR_E2E__!;
      const original = editor.benchmarkParagraphModelText(id);
      const drawn = editor.benchmarkParagraphText(id);
      if (!original || !drawn) throw new Error('Missing original paste text');
      const text = 'word '.repeat(9999) + marker;
      const transfer = new DataTransfer();
      transfer.setData('text/plain', text);
      const pending = () => !!document.querySelector('[data-docx-layout-pending]');
      const controller = new AbortController();
      let pasteStart = 0;
      let throughNextMs: number | undefined;
      function inspect(index: 0 | 1) {
        const suffix = index ? 'q' : '';
        const offset = text.length + index;
        const selection = editor.benchmarkSelection();
        if (
          !selection ||
          [selection.anchor, selection.head].some(
            (p) => p.paragraphId !== id || p.offset !== offset
          )
        )
          return 'selection';
        if (editor.benchmarkParagraphModelText(id) !== text + suffix + original)
          return 'model text';
        // The trusted key can wrap. Both the pasted marker and the key must be visible.
        if (!paint.at(id, offset, marker + suffix))
          return 'painted paste ending and caret position';
        return null;
      }
      async function visible(
        index: 0 | 1,
        start: number,
        pendingAtInput: boolean
      ): Promise<ActionSample> {
        const input = index ? 'next' : 'first';
        while (!controller.signal.aborted) {
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
          const reason = inspect(index);
          if (performance.now() - start > 5000)
            throw new Error('Large paste ' + input + ' stalled at ' + (reason ?? 'presentation'));
          if (reason) continue;
          const pendingAtFrame = pending();
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
          if (!inspect(index)) {
            const end = performance.now();
            if (index) throughNextMs = end - pasteStart;
            return {
              sequence: index + 1,
              input,
              visibleMs: end - start,
              pendingAtInput,
              pendingAtFrame,
            };
          }
        }
        throw new Error('Paste probe cancelled');
      }
      let next: Promise<ActionSample> | undefined;
      window.addEventListener(
        'keydown',
        (event) => {
          if (event.isTrusted && event.key === 'q' && !next)
            next = visible(1, event.timeStamp, pending());
        },
        { capture: true, signal: controller.signal }
      );
      return {
        async paste() {
          const layer = document.querySelector('.docx-pages')!;
          const event = new ClipboardEvent('paste', {
            bubbles: true,
            cancelable: true,
            clipboardData: transfer,
          });
          const held = pending();
          pasteStart = performance.now();
          layer.dispatchEvent(event);
          if (!event.defaultPrevented) throw new Error('Editor did not handle the clipboard event');
          return visible(0, pasteStart, held);
        },
        async next() {
          if (!next) throw new Error('Missing the trusted key after paste');
          const sample = await next;
          if (
            !Number.isFinite(throughNextMs) ||
            throughNextMs === undefined ||
            throughNextMs < sample.visibleMs
          )
            throw new Error('Missing the time from paste to the next visible key');
          return { sample, throughNextMs };
        },
        verify() {
          const reason = inspect(1);
          if (reason || editor.benchmarkParagraphText(id) !== text + 'q' + drawn)
            throw new Error('Stale large paste after layout at ' + (reason ?? 'layout text'));
        },
        restored(keepPaste: boolean) {
          const prefix = keepPaste ? text : '';
          const selection = editor.benchmarkSelection();
          return (
            !!selection &&
            [selection.anchor, selection.head].every(
              (p) => p.paragraphId === id && p.offset === prefix.length
            ) &&
            paint.at(id, prefix.length, keepPaste ? marker : drawn[0]!) &&
            editor.benchmarkParagraphModelText(id) === prefix + original &&
            editor.benchmarkParagraphText(id) === prefix + drawn
          );
        },
        dispose() {
          controller.abort();
        },
      };
    },
    { id: target.paragraphId, marker, paint }
  );
  try {
    const first = await probe.evaluate((p) => p.paste());
    await page.keyboard.press('q');
    const next = await probe.evaluate((p) => p.next());
    const settle = () =>
      page.waitForFunction(() => !document.querySelector('[data-docx-layout-pending]'));
    await settle();
    await probe.evaluate((p) => p.verify());
    for (let i = 0; i < 2; i++) {
      expect(await page.evaluate(() => window.__DOCX_EDITOR_E2E__!.undoBenchmarkEdit())).toBe(true);
      await settle();
      await twoFrames(page);
      expect(
        await probe.evaluate((p, keepPaste) => p.restored(keepPaste), i === 0),
        'Each Undo must restore the previous text, layout, selection, and visible caret'
      ).toBe(true);
    }
    return { first, ...next };
  } finally {
    await probe.evaluate((p) => p.dispose());
    await probe.dispose();
    await paint.dispose();
  }
}

test('first page, large clipboard paste, next input and undo', async ({ page, browser }) => {
  const opening = await openGenerated(page);
  const samples: ActionSample[] = [];
  const throughNextMs: number[] = [];
  for (const marker of ['ALPHA', 'BRAVO', 'DELTA']) {
    const pair = await pastePair(page, marker);
    for (const sample of [pair.first, pair.sample])
      samples.push({ ...sample, sequence: samples.length + 1 });
    // Include the wait for the real key. Never add separate medians.
    expect(pair.throughNextMs).toBeGreaterThanOrEqual(pair.first.visibleMs);
    throughNextMs.push(pair.throughNextMs);
  }
  const paste = visibleTiming(samples);
  const issues = [
    ...(opening.visibleMs >= 200 ? [{ input: 'open', visibleMs: opening.visibleMs }] : []),
    ...paste.breaches,
  ];
  process.stdout.write(
    JSON.stringify({
      scenario: 'open-paste-50000',
      browser: browser.version(),
      opening,
      paste,
      throughNextMs,
      issues,
    }) + '\n'
  );
  expect(await page.pageErrors()).toEqual([]);
  if (process.env.ACTION_CONTROLLED === '1')
    expect(issues, 'Visible results must take less than 200 ms').toEqual([]);
});

test('the paste probe rejects stale text, wrong offsets and misplaced carets', async ({ page }) => {
  await page.setContent(`<div class="docx-editor__scroll-container">
    <span data-paragraph-id="probe" data-start="49995">ALPHA<b>q</b></span><i
      data-docx-caret style="display:inline-block;width:2px;height:12px"></i>
  </div>`);
  const paint = await page.evaluateHandle(paintProbe, false);
  try {
    expect(
      await paint.evaluate((probe) => {
        const cursor = document.querySelector<HTMLElement>('[data-docx-caret]')!;
        const end = () => probe.at('probe', 50001, 'ALPHAq');
        const results = [
          end(),
          probe.at('probe', 50000, 'ALPHAq'),
          probe.at('probe', 50001, 'DELTAq'),
        ];
        cursor.style.transform = 'translateX(-20px)';
        results.push(end());
        cursor.style.transform = 'translateY(60px)';
        results.push(end());
        cursor.style.transform = 'none';
        cursor.style.opacity = '0';
        results.push(end());
        cursor.style.opacity = '1';
        const glyph = document.querySelector('b')!;
        glyph.style.visibility = 'hidden';
        results.push(end());
        glyph.style.visibility = 'visible';
        document.querySelector<HTMLElement>('span')!.style.visibility = 'hidden';
        results.push(end());
        return results;
      })
    ).toEqual([true, false, false, false, false, false, false, false]);
  } finally {
    await paint.dispose();
  }
});

test('a wrapped key must follow the visible paste marker at the expected offset', async ({
  page,
}) => {
  await page.setContent(`<div class="docx-editor__scroll-container" style="height:200px">
    <span id="marker" data-paragraph-id="probe" data-start="49995">ALPHA</span><br>
    <span data-paragraph-id="probe" data-start="50000">q</span><i
      data-docx-caret style="display:inline-block;width:2px;height:12px"></i>
  </div>`);
  const paint = await page.evaluateHandle(paintProbe, false);
  try {
    const check = () => paint.evaluate((probe) => probe.at('probe', 50001, 'ALPHAq'));
    const marker = page.locator('#marker');
    expect(await check()).toBe(true);
    await marker.evaluate((node) => {
      const hidden = document.createElement('b');
      hidden.style.visibility = 'hidden';
      hidden.textContent = node.textContent;
      node.replaceChildren(hidden);
    });
    expect.soft(await check(), 'hidden marker text').toBe(false);
    await marker.evaluate((node) => {
      node.textContent = 'ALPHA';
      node.style.cssText = 'display:inline-block;transform:translateY(100px)';
    });
    expect.soft(await check(), 'marker below the next key').toBe(false);
    await marker.evaluate((node) => (node.style.cssText = ''));
    expect(await check()).toBe(true);
    await marker.evaluate((node) => (node.textContent = 'DELTA'));
    expect(await check()).toBe(false);
    await marker.evaluate((node) => {
      node.textContent = 'ALPHA';
      node.setAttribute('data-start', '49994');
    });
    expect(await check()).toBe(false);
    await marker.evaluate((node) => {
      node.setAttribute('data-start', '49995');
      node.style.visibility = 'hidden';
    });
    expect(await check()).toBe(false);
  } finally {
    await paint.dispose();
  }
});

test('opening needs a visible list number and its paragraph', async ({ page }) => {
  await page.setContent(`<div class="docx-editor__scroll-container" style="height:200px">
    <div class="docx-page" data-materialized="true">
      <div class="docx-paragraph-fragment"><span data-paragraph-id="heading" data-start="0">Schedule 1 — generated</span></div>
      <div class="docx-paragraph-fragment">
        <span class="docx-list-marker"><span>1.</span></span>
        <span data-paragraph-id="p" data-start="0">The Supplier shall ensure</span>
      </div>
    </div>
  </div>`);
  const paint = await page.evaluateHandle(paintProbe, false);
  try {
    expect(
      await paint.evaluate((probe) => {
        const glyph = document.querySelector<HTMLElement>('.docx-list-marker > span')!;
        const body = document.querySelector<HTMLElement>('[data-paragraph-id="p"]')!;
        const title = document.querySelector<HTMLElement>('[data-paragraph-id="heading"]')!;
        const results = [probe.numbered()];
        title.textContent = 'Schedule 10 — generated';
        results.push(probe.numbered());
        title.textContent = 'Schedule 1 — generated';
        const overlay = document.body.appendChild(document.createElement('div'));
        overlay.style.cssText = 'position:fixed;inset:0;background:white;z-index:10';
        results.push(probe.numbered());
        overlay.remove();
        title.style.opacity = '0';
        results.push(probe.numbered());
        title.style.opacity = '1';
        glyph.style.visibility = 'hidden';
        results.push(probe.numbered());
        glyph.style.visibility = 'visible';
        glyph.textContent = '2.';
        results.push(probe.numbered());
        glyph.textContent = '1.';
        body.style.opacity = '0';
        results.push(probe.numbered());
        body.style.opacity = '1';
        glyph.style.display = 'inline-block';
        glyph.style.transform = 'translateY(100px)';
        results.push(probe.numbered());
        glyph.style.transform = 'translateY(400px)';
        results.push(probe.numbered());
        glyph.style.transform = 'none';
        glyph.dataset.docxMarkerText = '1.';
        glyph.textContent = '';
        glyph.style.width = '15px';
        glyph.style.height = '15px';
        results.push(probe.numbered());
        const css = document.head.appendChild(document.createElement('style'));
        css.textContent = '[data-docx-marker-text]::before { content: "2." }';
        results.push(probe.numbered());
        css.textContent =
          '[data-docx-marker-text]::before { content: attr(data-docx-marker-text) }';
        results.push(probe.numbered());
        glyph.parentElement!.remove();
        results.push(probe.numbered());
        return results;
      })
    ).toEqual([
      true,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      true,
      false,
    ]);
  } finally {
    await paint.dispose();
  }
});

test('large copy delivers the selected text and formatted clipboard data', async ({
  page,
  browser,
}) => {
  await openGenerated(page);
  const samples = await page.evaluate(async () => {
    const editor = window.__DOCX_EDITOR_E2E__!;
    const selection = editor.prepareClipboardBenchmark(0, 1);
    const pages = document.querySelector('.docx-pages');
    if (!pages || !selection) throw new Error('Missing copy selection');
    const expected = selection.expectedText;
    const samples = [];
    for (let index = 0; index < 5; index++) {
      // Capture the actual ClipboardItem promises. Never read or write the system clipboard.
      const written = new Promise<[Blob, Blob]>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Missing formatted copy')), 10_000);
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true,
          value: {
            async write([item]: ClipboardItem[]) {
              const data = Promise.all([item!.getType('text/plain'), item!.getType('text/html')]);
              data.then(resolve, reject).finally(() => clearTimeout(timer));
              await data;
            },
          },
        });
      });
      const transfer = new DataTransfer();
      const event = new ClipboardEvent('copy', {
        bubbles: true,
        cancelable: true,
        clipboardData: transfer,
      });
      const start = performance.now();
      pages.dispatchEvent(event);
      const eventMs = performance.now() - start;
      if (!event.defaultPrevented) throw new Error('The editor did not handle copy');
      const [text, html] = await written;
      const formattedMs = performance.now() - start;
      const markup = await html.text();
      if (
        transfer.getData('text/plain') !== expected ||
        (await text.text()) !== expected ||
        !markup.includes('data-docx-fragment=') ||
        !markup.includes('<li')
      )
        throw new Error('Missing selected text, embedded fragment, or list formatting');
      samples.push({ eventMs, formattedMs });
    }
    return samples;
  });
  const issues = samples.filter(({ formattedMs }) => formattedMs >= 200);
  process.stdout.write(
    JSON.stringify({ scenario: 'copy-formatted', browser: browser.version(), samples, issues }) +
      '\n'
  );
  expect(await page.pageErrors()).toEqual([]);
  if (process.env.ACTION_CONTROLLED === '1') expect(issues).toEqual([]);
});
