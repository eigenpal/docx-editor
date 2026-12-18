import { expect, test } from '@playwright/test';
import { bodyCompositionFixture } from './empty-line-composition-fixture.ts';
import { loadHarness, summarize, twoFrames } from './edit-browser-bench-harness.ts';

const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';

// A first-page drag should not read a later w:tbl (CT_Tbl, ECMA-376 §17.4.37)
// for each toolbar update. Removing each w:bookmarkStart (CT_Bookmark, §17.13.6.2)
// and w:bookmarkEnd (CT_MarkupRange, §17.13.6.1) must not rescan the table either.
function selectionDocument() {
  const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
  const paragraphs = Array.from(
    { length: 1024 },
    (_, i) =>
      `<w:p>${run(`Paragraph ${i} has enough text to drag across several lines and pages.`)}</w:p>`
  );
  const rows = Array.from({ length: 6000 }, (_, i) => {
    const cells = Array.from(
      { length: 8 },
      (_, j) => `<w:tc><w:p>${run(`${i}.${j}`)}</w:p></w:tc>`
    );
    return `<w:tr>${cells.join('')}</w:tr>`;
  });
  const grid = '<w:gridCol w:w="1170"/>'.repeat(8);
  const bookmarks = Array.from(
    { length: 128 },
    (_, i) =>
      `<w:p><w:bookmarkStart w:id="${i}" w:name="Item${i}"/>${run(`Item ${i}`)}</w:p><w:bookmarkEnd w:id="${i}"/>`
  );
  return bodyCompositionFixture(
    paragraphs.join('') +
      `<w:tbl><w:tblGrid>${grid}</w:tblGrid>${rows.join('')}</w:tbl>` +
      bookmarks.join('') +
      '<w:p/>'
  );
}

test('drag, auto-scroll and clear a long document with bookmarks', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const body = selectionDocument();
  await page.route('**/selection-bench.docx', (route) => route.fulfill({ body }));
  await loadHarness(page, async () => {}, false, 'selection-bench.docx');
  // Opening assigns paragraph ids. Compare with the loaded document and keep
  // both large fingerprints in the browser, outside the measured input.
  const restored = await page.evaluateHandle(() => {
    const editor = window.__DOCX_EDITOR_E2E__!;
    const original = editor.fingerprint();
    return () => original !== null && editor.fingerprint() === original;
  });
  const pages = page.locator('.docx-page');
  const pageCount = await pages.count();
  expect(pageCount).toBeGreaterThan(100);
  const scroller = page.locator('.docx-editor__scroll-container');
  const scrollTop = () => scroller.evaluate((el) => el.scrollTop);
  const bottom = await scroller.evaluate(
    (el) => Math.min(innerHeight, el.getBoundingClientRect().bottom) - 1
  );
  const line = await page
    .locator('.docx-page [data-paragraph-id][data-start]:not([data-docx-hf] *)')
    .first()
    .boundingBox();
  if (!line) throw new Error('Missing first paragraph');
  const x = line.x + 3;
  const y = line.y + line.height / 2;
  await page.mouse.move(x, y);
  // Measure frame gaps inside Chromium, including the first update. Pointer moves
  // have no PerformanceEventTiming entry. Use the same clock for keyboard feedback.
  const timings = await page.evaluateHandle(() => {
    const gaps: number[] = [];
    let last = performance.now();
    function frame() {
      const now = performance.now();
      gaps.push(now - last);
      last = now;
      handle = requestAnimationFrame(frame);
    }
    let handle = requestAnimationFrame(frame);
    const keys: Promise<number>[] = [];
    window.addEventListener(
      'keydown',
      (event) => {
        if (['Control', 'Meta', 'Shift'].includes(event.key)) return;
        keys.push(
          new Promise<number>((resolve) =>
            requestAnimationFrame(() =>
              setTimeout(() => resolve(performance.now() - event.timeStamp), 0)
            )
          )
        );
      },
      true
    );
    return {
      keys,
      stop: () => {
        cancelAnimationFrame(handle);
        return gaps;
      },
    };
  });
  await page.mouse.down();
  await page.mouse.move(x + 190, y + 100, { steps: 20 });
  const length = () => page.evaluate(() => getSelection()?.toString().length ?? 0);
  const selected = await length();
  expect(selected).toBeGreaterThan(0);
  const initial = await scrollTop();
  await page.mouse.move(x + 190, bottom);
  await page.waitForTimeout(1200);
  await page.mouse.up();
  await twoFrames(page);
  const frames = summarize(await timings.evaluate((t) => t.stop()));
  const stopped = await scrollTop();
  expect(stopped).toBeGreaterThan(initial);
  expect(await length()).toBeGreaterThan(selected);
  await twoFrames(page);
  expect(await scrollTop()).toBe(stopped);

  const press = async (keys: string) => {
    await page.keyboard.press(keys);
    return timings.evaluate((t) => t.keys.shift()!);
  };
  const selectAll = await press(`${modifier}+a`);
  const backspace = await press('Backspace');
  expect(await pages.count()).toBe(1);
  expect(await page.locator('.docx-page [data-start]').count()).toBe(0);
  const undo = await press(`${modifier}+z`);
  expect(await pages.count()).toBe(pageCount);
  expect(await restored.evaluate((matches) => matches())).toBe(true);
  const first = page
    .locator('.docx-page [data-paragraph-id][data-start]:not([data-docx-hf] *)')
    .first();
  const bold = async () => first.evaluate((el) => Number(getComputedStyle(el).fontWeight) >= 600);
  const home = await press('Control+Home');
  const top = await scrollTop();
  const pageDown = await press('PageDown');
  expect(await scrollTop()).toBeGreaterThan(top);
  await press('Control+Home');
  const selectAgain = await press(`${modifier}+a`);
  expect(await bold()).toBe(false);
  const applyBold = await press(`${modifier}+b`);
  expect(await bold()).toBe(true);
  const cancelBold = await press(`${modifier}+z`);
  expect(await bold()).toBe(false);
  const type = await press('q');
  expect(await pages.count()).toBe(1);
  expect(await first.textContent()).toBe('q');
  const undoType = await press(`${modifier}+z`);
  expect(await restored.evaluate((matches) => matches())).toBe(true);
  expect(errors).toEqual([]);
  const times = {
    drag: frames.maxMs,
    selectAll,
    backspace,
    undo,
    home,
    pageDown,
    selectAgain,
    applyBold,
    cancelBold,
    type,
    undoType,
  };
  console.log(JSON.stringify({ pageCount, frames, ...times }));
  for (const [action, ms] of Object.entries(times)) expect(ms, action).toBeLessThan(200);
});
