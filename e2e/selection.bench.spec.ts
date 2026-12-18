import { checked } from '../scripts/bench/action-evidence.ts';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { bodyCompositionFixture } from './empty-line-composition-fixture.ts';
import { dispatchClipboard } from './edit-browser-burst.ts';
import {
  editBrowserBenchUrl,
  loadHarness,
  summarize,
  twoFrames,
} from './edit-browser-bench-harness.ts';

const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';

// A first-page drag should not read a later w:tbl (CT_Tbl, ECMA-376 §17.4.37)
// for each toolbar update. Removing each w:bookmarkStart (CT_Bookmark, §17.13.6.2)
// and w:bookmarkEnd (CT_MarkupRange, §17.13.6.1) must not rescan the table either.
function selectionDocument(preferredWidths = false) {
  const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
  const paragraphs = Array.from(
    { length: 1024 },
    (_, i) =>
      `<w:p>${run(`Paragraph ${i} has enough text to drag across several lines and pages.`)}</w:p>`
  );
  // w:tcW (CT_TblWidth, ECMA-376 §17.4.71) gives the editor a preferred cell width.
  const width = preferredWidths ? '<w:tcPr><w:tcW w:w="1170" w:type="dxa"/></w:tcPr>' : '';
  const rows = Array.from({ length: 6000 }, (_, i) => {
    const cells = Array.from(
      { length: 8 },
      (_, j) => `<w:tc>${width}<w:p>${run(`${i}.${j}`)}</w:p></w:tc>`
    );
    return `<w:tr>${cells.join('')}</w:tr>`;
  });
  const grid = '<w:gridCol w:w="1170"/>'.repeat(8);
  const bookmarks = Array.from(
    { length: 128 },
    (_, i) =>
      `<w:p><w:bookmarkStart w:id="${i}" w:name="Item${i}"/>${run(`Item ${i}`)}</w:p><w:bookmarkEnd w:id="${i}"/>`
  );
  const tables = [];
  const rowsPerTable = preferredWidths ? 2000 : rows.length;
  for (let i = 0; i < rows.length; i += rowsPerTable) {
    const content = rows.slice(i, i + rowsPerTable).join('');
    tables.push(`<w:tbl><w:tblGrid>${grid}</w:tblGrid>${content}</w:tbl>`);
  }
  return bodyCompositionFixture(
    paragraphs.join('') + tables.join('<w:p/>') + bookmarks.join('') + '<w:p/>'
  );
}

// Record input in the page. Node round trips and Playwright's locator checks
// must stay outside the measured interval. Name the same intervals in Chromium.
async function measureKeys(page: Page, times: Record<string, number>) {
  const events = await page.evaluateHandle(() => {
    const keys: Promise<{ start: number; duration: number }>[] = [];
    window.addEventListener(
      'keydown',
      (event) => {
        if (['Control', 'Meta', 'Shift', 'Alt'].includes(event.key)) return;
        const start = event.timeStamp;
        keys.push(
          new Promise((resolve) =>
            requestAnimationFrame(() =>
              setTimeout(() => resolve({ start, duration: performance.now() - start }), 0)
            )
          )
        );
      },
      true
    );
    return async (label: string) => {
      const timing = await keys.shift();
      if (!timing) throw new Error('Missing key event for ' + label);
      performance.measure(label, timing);
      return timing.duration;
    };
  });
  return async (name: string, keys: string) => {
    await page.keyboard.press(keys);
    times[name] = await events.evaluate((read, label) => read(label), name);
  };
}

async function openSelectionDocument(page: Page) {
  const body = selectionDocument();
  await page.route('**/selection-bench.docx', (route) => route.fulfill({ body }));
  await loadHarness(page, async () => {}, false, 'selection-bench.docx');
}

// Coverage runs only the gesture and its deterministic checks. Keep the
// complete standalone benchmark and all its timing checks separate.
if (process.env.ACTION_EVIDENCE_DIR) {
  test('check generated drag coverage', async ({ page }) => {
    await openSelectionDocument(page);
    await exerciseDrag(page, {});
    expect(await page.pageErrors()).toEqual([]);
    checked('drag', ['handler:surface-pointer.ts:onPointerMove']);
  });
}

test('edit a long document with tables and bookmarks', async ({ page }, testInfo) => {
  await openSelectionDocument(page);
  await measureActions(page, testInfo, exerciseDocument);
});

test('edit table cells and search in the full editor', async ({ page }, testInfo) => {
  const body = selectionDocument(process.env.SELECTION_BENCH_AUTO_WIDTH !== '1');
  await page.route('**/editing-bench.docx', (route) => route.fulfill({ body }));
  // The performance harness omits the navigation pane. Use the complete demo for Find.
  const url = new URL(editBrowserBenchUrl('editing-bench.docx'));
  url.searchParams.delete('perfE2e');
  url.searchParams.delete('reviewRail');
  await page.goto(url.href, { waitUntil: 'domcontentloaded' });
  await page
    .locator('.docx-page [data-paragraph-id][data-start]:not([data-docx-hf] *)')
    .first()
    .waitFor();
  await page.waitForFunction(
    () => !document.querySelector('[data-docx-layout-pending],[data-docx-opening-preview]'),
    undefined,
    { timeout: 120_000 }
  );
  await twoFrames(page);
  await measureActions(page, testInfo, exerciseTableAndSearch);
});

async function measureActions(
  page: Page,
  testInfo: TestInfo,
  exercise: (page: Page, times: Record<string, number>) => Promise<void>
) {
  const browser = page.context().browser()!;
  const trace = process.env.SELECTION_BENCH_TRACE === '1';
  if (trace) {
    await browser.startTracing(page, {
      path: testInfo.outputPath('interactions.json'),
      categories: [
        'blink.user_timing',
        'devtools.timeline',
        'v8',
        'disabled-by-default-v8.cpu_profiler',
      ],
    });
  }
  const times: Record<string, number> = {};
  try {
    await exercise(page, times);
    expect(await page.pageErrors()).toEqual([]);
  } finally {
    if (trace) await browser.stopTracing();
    console.log(JSON.stringify(times));
  }
  for (const [action, ms] of Object.entries(times)) expect.soft(ms, action).toBeLessThan(200);
}

async function exerciseDrag(page: Page, times: Record<string, number>) {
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
  // have no PerformanceEventTiming entry.
  const timings = await page.evaluateHandle(() => {
    const gaps: number[] = [];
    const start = performance.now();
    let last = start;
    function frame() {
      const now = performance.now();
      gaps.push(now - last);
      last = now;
      handle = requestAnimationFrame(frame);
    }
    let handle = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(handle);
      performance.measure('drag and auto-scroll', { start });
      return gaps;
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
  const frames = summarize(await timings.evaluate((stop) => stop()));
  times.drag = frames.maxMs;
  console.log(JSON.stringify({ pageCount, frames }));
  const stopped = await scrollTop();
  expect(stopped).toBeGreaterThan(initial);
  expect(await length()).toBeGreaterThan(selected);
  await twoFrames(page);
  expect(await scrollTop()).toBe(stopped);
  return { pages, pageCount, scrollTop, length };
}

async function exerciseDocument(page: Page, times: Record<string, number>) {
  const press = await measureKeys(page, times);
  // Opening assigns paragraph ids. Compare with the loaded document and keep
  // both large fingerprints in the browser, outside the measured input.
  const restored = await page.evaluateHandle(() => {
    const editor = window.__DOCX_EDITOR_E2E__!;
    const original = editor.fingerprint();
    return () => original !== null && editor.fingerprint() === original;
  });
  const { pages, pageCount, scrollTop, length } = await exerciseDrag(page, times);

  const all = modifier + '+a';
  const undo = modifier + '+z';
  const redo = modifier + '+Shift+z';
  const first = page
    .locator('.docx-page [data-paragraph-id][data-start]:not([data-docx-hf] *)')
    .first();
  const matches = () => restored.evaluate((check) => check());
  await press('selectAll', all);
  await press('backspace', 'Backspace');
  expect(await pages.count()).toBe(1);
  expect(await page.locator('.docx-page [data-start]').count()).toBe(0);
  await press('undo', undo);
  expect(await pages.count()).toBe(pageCount);
  expect(await matches()).toBe(true);
  await press('redo', redo);
  expect(await pages.count()).toBe(1);
  await press('undoRedo', undo);
  await press('home', 'Control+Home');
  const top = await scrollTop();
  await press('pageDown', 'PageDown');
  expect(await scrollTop()).toBeGreaterThan(top);
  await press('pageUp', 'PageUp');
  await press('selectPage', 'Shift+PageDown');
  expect(await length()).toBeGreaterThan(0);
  await press('end', 'Control+End');
  expect(await scrollTop()).toBeGreaterThan(top);
  await press('selectToStart', 'Control+Shift+Home');
  expect(await length()).toBeGreaterThan(0);
  await press('returnHome', 'Control+Home');

  const bold = () => first.evaluate((el) => Number(getComputedStyle(el).fontWeight) >= 600);
  await press('selectAgain', all);
  expect(await bold()).toBe(false);
  await press('applyBold', modifier + '+b');
  expect(await bold()).toBe(true);
  await press('cancelBold', undo);
  expect(await bold()).toBe(false);
  await press('type', 'q');
  expect(await pages.count()).toBe(1);
  await expect(first).toHaveText('q');
  await press('undoType', undo);
  expect(await matches()).toBe(true);

  // The next command can arrive while w:rPr (CT_RPr, §17.3.2.28)
  // is still changing on later pages. Verify the visible result and Undo.
  await press('selectForFormat', all);
  await press('applyItalic', modifier + '+i');
  await expect(first).toHaveCSS('font-style', 'italic');
  await press('boldOverItalic', modifier + '+b');
  expect(await bold()).toBe(true);
  await press('underline', modifier + '+u');
  await press('undoUnderline', undo);
  await press('undoBold', undo);
  expect(await bold()).toBe(false);
  await press('undoItalic', undo);
  expect(await matches()).toBe(true);

  // Use only event data. No command in this test needs the system clipboard.
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        // A native write waits for its blobs. An immediate resolution
        // would report success before the HTML was available.
        write: async ([item]: ClipboardItem[]) => {
          await item!.getType('text/html');
        },
        writeText: async () => {},
      },
    });
  });
  await press('selectForCut', all);
  const cut = await dispatchClipboard(page, 'cut');
  times.cut = cut.frameMs;
  expect(cut.defaultPrevented).toBe(true);
  expect(cut.text).toContain('Item 127');
  expect(await pages.count()).toBe(1);
  const paste = await dispatchClipboard(page, 'paste', cut.text);
  times.paste = paste.frameMs;
  expect(paste.defaultPrevented).toBe(true);
  expect(await matches()).toBe(true);

  await press('wordHome', 'Control+Home');
  await press('moveWord', 'Control+ArrowRight');
  await press('selectWord', 'Control+Shift+ArrowRight');
  const copy = await dispatchClipboard(page, 'copy');
  times.copy = copy.frameMs;
  expect(copy.defaultPrevented).toBe(true);
  expect(copy.text.trim()).toBe('0');
  await press('deleteWord', 'Backspace');
  await press('undoWord', undo);
  expect(await matches()).toBe(true);

  await restored.dispose();
}

async function exerciseTableAndSearch(page: Page, times: Record<string, number>) {
  const press = await measureKeys(page, times);
  const pages = page.locator('.docx-page');
  const pageCount = await pages.count();
  expect(pageCount).toBeGreaterThan(100);
  const scroller = page.locator('.docx-editor__scroll-container');
  // Exercise a materialized w:tc (CT_Tc, §17.4.65) well beyond page one.
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight / 2;
  });
  const cell = pages
    .nth(Math.floor(pageCount / 2))
    .locator('[data-table-id] [data-paragraph-id][data-start]')
    .first();
  await cell.click();
  const original = await cell.textContent();
  await press('typeInCell', 'v');
  await expect(cell).toContainText('v');
  await press('backspaceInCell', 'Backspace');
  await expect(cell).toHaveText(original!);
  await press('splitInCell', 'Enter');
  await press('undoSplit', modifier + '+z');
  await expect(cell).toHaveText(original!);
  const selected = () => page.evaluate(() => getSelection()?.toString().trim());
  await press('nextCell', 'Tab');
  expect(await selected()).toMatch(/^\d+\.\d+$/);
  expect(await selected()).not.toBe(original);
  await press('previousCell', 'Shift+Tab');
  expect(await selected()).toBe(original);

  // The emulated browser platform can differ from the host platform.
  const shortcut = await page
    .locator('[aria-keyshortcuts$="+F"]')
    .first()
    .getAttribute('aria-keyshortcuts');
  expect(shortcut).toMatch(/^(Control|Meta)\+F$/);
  await press('openFind', shortcut!.replace('+F', '+f'));
  const query = page.locator('.docx-nav__search-input[type="search"]:visible');
  await expect(query).toBeFocused();
  for (const ch of 'item') await press('find-' + ch, ch);
  await expect(query).toHaveValue('item');
  await press('findNext', 'Enter');
  const active = page.locator('.docx-nav__result--active');
  await expect(active).toContainText('Item');
  const next = await active.textContent();
  await press('findPrevious', 'Shift+Enter');
  await expect(active).toContainText('Item');
  expect(await active.textContent()).not.toBe(next);
  await press('closeFind', 'Escape');
  await expect(query).not.toBeVisible();
}
