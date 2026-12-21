import { expect, test, type Page } from '@playwright/test';
import { unzipSync, zipSync } from 'fflate';
import { bodyCompositionFixture } from './empty-line-composition-fixture.ts';
import {
  editBrowserBenchUrl,
  loadHarness,
  summarize,
  twoFrames,
} from './edit-browser-bench-harness.ts';

// ECMA-376 Part 1: w:hyperlink (CT_Hyperlink, §17.16.22) names a w:bookmarkStart
// (CT_Bookmark, §17.13.6.2) with a matching w:bookmarkEnd (CT_MarkupRange, §17.13.6.1).
// Navigate from a break-only w:p (CT_P, §17.3.1.22) past another w:br (CT_Br, §17.3.3.1).
function jumpDocument(kind: 'page' | 'column', count: number) {
  const filler = '<w:p><w:r><w:t>Filler</w:t></w:r></w:p>'.repeat(count);
  const br = '<w:br w:type="' + kind + '"/>';
  return bodyCompositionFixture(
    '<w:p><w:hyperlink w:anchor="destination"><w:r><w:t>Jump</w:t></w:r></w:hyperlink></w:p>' +
      filler +
      '<w:p><w:bookmarkStart w:id="1" w:name="destination"/><w:r>' +
      br +
      '</w:r></w:p>' +
      '<w:p><w:r>' +
      br +
      '<w:t>Destination</w:t></w:r><w:bookmarkEnd w:id="1"/></w:p>' +
      filler
  );
}

for (const kind of ['page', 'column'] as const) {
  test('keep input on the editor during a pending ' + kind + ' jump', async ({ page }) => {
    // Store the parts without compression to exercise progressive opening.
    const body = Buffer.from(zipSync(unzipSync(jumpDocument(kind, 4096)), { level: 0 }));
    await page.route('**/pending-jump.docx', (route) => route.fulfill({ body }));
    await page.goto(editBrowserBenchUrl('pending-jump.docx'), { waitUntil: 'domcontentloaded' });
    // Activate a focused link before the next layout slice can remove it.
    // Waiting for a stable click target here can miss the pending state.
    const focus = await page.waitForFunction(
      () => {
        const link = document.querySelector<HTMLAnchorElement>(
          'a.docx-hyperlink[href="#destination"]'
        );
        if (!link || !document.querySelector('[data-docx-layout-pending]')) return false;
        const pages = link.closest('.docx-pages');
        link.focus();
        const focusedLink = document.activeElement === link;
        link.click();
        return { focusedLink, editorFocused: pages !== null && document.activeElement === pages };
      },
      null,
      { timeout: 10000 }
    );
    expect(await focus.jsonValue()).toEqual({ focusedLink: true, editorFocused: true });
    await focus.dispose();
    await page.keyboard.press('x');
    await page.waitForFunction(
      () =>
        window.__DOCX_EDITOR_E2E__?.ready() && !document.querySelector('[data-docx-layout-pending]')
    );
    expect(
      await page.evaluate(() => {
        const editor = window.__DOCX_EDITOR_E2E__!;
        const selection = editor.benchmarkSelection()!;
        return {
          anchor: selection.anchor.offset,
          head: selection.head.offset,
          sameParagraph: selection.head.paragraphId === selection.anchor.paragraphId,
          text: editor.benchmarkParagraphModelText(selection.head.paragraphId),
        };
      })
    ).toEqual({
      anchor: 2,
      head: 2,
      sameParagraph: true,
      text: (kind === 'page' ? '\f' : '\n') + 'xDestination',
    });
    await expect(page.getByText('xDestination', { exact: true })).toBeInViewport();
    expect(await page.pageErrors()).toEqual([]);
  });
}

async function response(page: Page, action: 'jump' | 'type') {
  const probe = await page.evaluateHandle((action) => {
    const editor = window.__DOCX_EDITOR_E2E__!;
    const expected = action === 'jump' ? 'Destination' : 'xDestination';
    const offset = action === 'jump' ? 1 : 2;
    const controller = new AbortController();
    let elapsed = -1;
    let frame = 0,
      timer = 0;
    function correct() {
      const selection = editor.benchmarkSelection();
      if (
        !selection ||
        selection.head.offset !== offset ||
        selection.anchor.offset !== offset ||
        selection.head.paragraphId !== selection.anchor.paragraphId
      )
        return false;
      const id = selection.head.paragraphId;
      if (editor.benchmarkParagraphModelText(id) !== '\f' + expected) return false;
      const selector = '[data-paragraph-id="' + CSS.escape(id) + '"][data-start]';
      let text = '';
      for (const span of document.querySelectorAll<HTMLElement>(selector)) {
        if (!span.textContent || Number(span.dataset.start) !== text.length + 1) continue;
        const box = span.getBoundingClientRect();
        const clip = span.closest('.docx-editor__scroll-container')?.getBoundingClientRect();
        if (
          !clip ||
          !box.width ||
          !box.height ||
          box.bottom <= Math.max(0, clip.top) ||
          box.top >= Math.min(innerHeight, clip.bottom) ||
          box.right <= Math.max(0, clip.left) ||
          box.left >= Math.min(innerWidth, clip.right) ||
          !span.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
        )
          return false;
        text += span.textContent;
      }
      return text === expected;
    }
    function start(event: Event) {
      if (!event.isTrusted) return;
      const input = event.timeStamp;
      function check() {
        if (!correct()) {
          frame = requestAnimationFrame(check);
          return;
        }
        timer = window.setTimeout(() => {
          if (correct()) elapsed = performance.now() - input;
          else frame = requestAnimationFrame(check);
        });
      }
      frame = requestAnimationFrame(check);
    }
    window.addEventListener(action === 'jump' ? 'pointerdown' : 'keydown', start, {
      capture: true,
      once: true,
      signal: controller.signal,
    });
    return {
      elapsed: () => elapsed,
      stop() {
        controller.abort();
        cancelAnimationFrame(frame);
        clearTimeout(timer);
      },
    };
  }, action);
  try {
    if (action === 'jump') await page.locator('a.docx-hyperlink[href="#destination"]').click();
    else await page.keyboard.press('x');
    await page.waitForFunction((probe) => probe.elapsed() >= 0, probe, {
      timeout: 5000,
      polling: 1,
    });
    return await probe.evaluate((probe) => probe.elapsed());
  } finally {
    await probe.evaluate((probe) => probe.stop());
    await probe.dispose();
  }
}

test('show the bookmarked text and accept the next input after leading breaks', async ({
  page,
  browser,
}) => {
  const body = jumpDocument('page', 2048);
  await page.route('**/jump.docx', (route) => route.fulfill({ body }));
  const open: number[] = [],
    jump: number[] = [],
    next: number[] = [];
  for (let run = 0; run < 5; run++) {
    await loadHarness(page, async () => {}, false, 'jump.docx');
    open.push(await page.evaluate(() => performance.now()));
    await twoFrames(page);
    expect(await page.locator('.docx-page').count()).toBeGreaterThan(80);
    jump.push(await response(page, 'jump'));
    next.push(await response(page, 'type'));
    await page.waitForFunction(() => !document.querySelector('[data-docx-layout-pending]'));
    expect(
      await page.evaluate(() => {
        const editor = window.__DOCX_EDITOR_E2E__!;
        const selection = editor.benchmarkSelection()!;
        return editor.benchmarkParagraphText(selection.head.paragraphId);
      })
    ).toBe('\fxDestination');
    expect(await page.pageErrors()).toEqual([]);
  }
  const breaches = Object.entries({ jump, next }).flatMap(([action, values]) =>
    values.flatMap((ms, i) => (ms >= 200 ? [{ action, sample: i + 1, ms }] : []))
  );
  process.stdout.write(
    JSON.stringify({
      browser: browser.version(),
      build: 'production',
      samples: jump.length,
      breaches,
      open: summarize(open),
      jump: summarize(jump),
      next: summarize(next),
    }) + '\n'
  );
  if (process.env.NAVIGATION_CONTROLLED === '1') expect(breaches).toEqual([]);
});
