// The Paragraph dialog — the one thing only a real browser can hold.
//
// The rest of the dialog is covered by the unit suites. CI runs this spec in the browser job,
// so the focus and scroll checks below guard every push.
//
// What it guards:
//
//   1. Closing must not MOVE the user. A restore that scrolls the caret into view after a
//      repaginating write throws the reader away from the paragraph they just edited.
//   2. Closing must not leave a SELECTION behind. A caret restored as a whole-paragraph
//      range makes the next keystroke replace the paragraph.
//   3. OK returns focus to the document, so typing and undo work at once. Cancel returns it
//      where it was before the dialog opened: here the document, because the toolbar keeps it.
//
// Each test runs on the React demo and on the Vue demo.
//
// It cannot live with the unit tests. happy-dom does not reproduce what a browser does to a
// selection or the scroll position on focus.
//
//   bunx playwright test --config e2e/editor-smoke.config.ts e2e/paragraph-dialog.interaction.spec.ts
//
// To run it beside a dev server on the default ports, set `EDITOR_SMOKE_REACT_PORT` and
// `EDITOR_SMOKE_VUE_PORT`.

import { expect, test, type Page } from '@playwright/test';
import { PAINTED_PAGE } from './painted-page.ts';

type Adapter = 'react' | 'vue';

/** The React or Vue demo, on the port that `editor-smoke.config.ts` starts it on. */
const demoUrl = (adapter: Adapter): string =>
  `http://localhost:${test.info().config.metadata[`${adapter}Port`]}/`;

/**
 * Wait for two animation frames. A restore that scrolls runs in a frame after the close, so a
 * scroll read right after the close could miss it.
 */
async function afterTwoFrames(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}
const DIALOG = '[role="dialog"][aria-label="Paragraph"]';

interface CaretState {
  readonly paragraph: string | null;
  readonly collapsed: boolean;
  readonly selectedText: string;
}

/**
 * Where the caret is AND how wide it is.
 *
 * The width is the point. A restore that puts the caret back in the right paragraph but
 * spanning the whole of it is worse than losing it: the next keystroke replaces the
 * paragraph instead of typing into it. An earlier version of this test asserted only the
 * paragraph id and passed while exactly that shipped.
 */
async function caretState(page: Page): Promise<CaretState> {
  return page.evaluate(() => {
    const selection = window.getSelection();
    const node = selection?.anchorNode ?? null;
    const element = node?.nodeType === 3 ? node.parentElement : (node as Element | null);
    return {
      paragraph: element?.closest('[data-paragraph-id]')?.getAttribute('data-paragraph-id') ?? null,
      collapsed: selection?.isCollapsed ?? true,
      selectedText: selection?.toString() ?? '',
    };
  });
}

/**
 * Click into a paragraph that is ACTUALLY painted on screen.
 *
 * Pages are virtualized, so the first match in document order is usually not where the user
 * is looking — and a click that lands nowhere leaves no caret to lose.
 */
async function clickIntoVisibleParagraph(page: Page): Promise<void> {
  const point = await page.evaluate(() => {
    const painted = [...document.querySelectorAll('[data-paragraph-id]')].filter((node) => {
      const rect = node.getBoundingClientRect();
      return (
        rect.top > 120 &&
        rect.bottom < window.innerHeight - 80 &&
        rect.width > 100 &&
        (node.textContent ?? '').trim().length > 20
      );
    });
    const target = painted[Math.min(2, painted.length - 1)];
    if (!target) return null;
    const rect = target.getBoundingClientRect();
    return { x: rect.x + 40, y: rect.y + rect.height / 2 };
  });
  expect(point, 'no paragraph painted on screen to click into').not.toBeNull();
  await page.mouse.click(point!.x, point!.y);
}

async function openParagraphDialog(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Line spacing', exact: true }).click();
  await page.getByRole('menuitem', { name: /Line spacing options/ }).click();
  await page.waitForSelector(DIALOG);
}

for (const adapter of ['react', 'vue'] as const) {
  test(`${adapter}: closing the dialog moves neither the document nor the text`, async ({
    page,
  }) => {
    // An ordinary 13" viewport: the buttons have to be reachable without scrolling the form.
    await page.setViewportSize({ width: 1440, height: 778 });
    await page.goto(demoUrl(adapter), { waitUntil: 'domcontentloaded' });
    await page.waitForSelector(PAINTED_PAGE, { timeout: 30_000 });
    // A large open paints its first page, then lays out the rest in slices and waits for the
    // fonts of later pages. Scroll only after the whole document is laid out, so the click
    // lands on the paragraph at that position and not on the first pages.
    await page.waitForFunction(
      () => !document.querySelector('[data-docx-opening-preview], [data-docx-layout-pending]'),
      undefined,
      { timeout: 30_000 }
    );

    // Deep enough into the document that a jump to the top is unmistakable.
    const scroller = page.locator('.docx-editor__scroll-container').first();
    await scroller.evaluate((element) => {
      element.scrollTop = 3000;
    });
    await page.waitForTimeout(300);
    await clickIntoVisibleParagraph(page);

    const before = await caretState(page);
    expect(before.paragraph).not.toBeNull();
    expect(before.collapsed).toBe(true);
    const paragraphText = await page.evaluate(
      (id) =>
        document.querySelector(`[data-paragraph-id="${CSS.escape(id!)}"]`)?.textContent ?? null,
      before.paragraph
    );
    const scrollBefore = await scroller.evaluate((element) => element.scrollTop);

    // ── OK, having typed, which is what moves the selection into a field ──────────────
    await openParagraphDialog(page);
    await expect(page.getByRole('button', { name: 'OK', exact: true })).toBeInViewport();
    await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeInViewport();
    await page.getByLabel('Before', { exact: true }).fill('24');
    await page.getByRole('button', { name: 'OK', exact: true }).click();
    await expect(page.locator(DIALOG)).toHaveCount(0);
    // The user is still looking at what they were looking at.
    await afterTwoFrames(page);
    expect(
      await scroller.evaluate((element) => element.scrollTop),
      'OK scrolled the document'
    ).toBe(scrollBefore);
    // Focus is back in the document, on the caret the user left, so typing and undo work.
    await expect(page.locator('.docx-pages').first()).toBeFocused();
    const afterOk = await caretState(page);
    expect(afterOk.collapsed, 'OK left a selection behind').toBe(true);
    expect(afterOk.paragraph).toBe(before.paragraph);
    // The paragraph the dialog formatted still holds its text.
    expect(
      await page.evaluate(
        (id) =>
          document.querySelector(`[data-paragraph-id="${CSS.escape(id!)}"]`)?.textContent ?? null,
        before.paragraph
      )
    ).toBe(paragraphText);
    // Typing reaches the caret, and undo reaches the document.
    await page.keyboard.type('Q');
    await expect
      .poll(() =>
        page.evaluate(
          (id) => document.querySelector(`[data-paragraph-id="${CSS.escape(id!)}"]`)?.textContent,
          before.paragraph
        )
      )
      .toContain('Q');
    await page.keyboard.press('ControlOrMeta+z');
    // The second undo takes back the spacing: the dialog opens on the value from before OK.
    await page.keyboard.press('ControlOrMeta+z');
    await openParagraphDialog(page);
    await expect(page.getByLabel('Before', { exact: true })).not.toHaveValue('24');

    // ── Cancel, also having typed ─────────────────────────────────────────────────────
    await page.getByLabel('Before', { exact: true }).fill('36');
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page.locator(DIALOG)).toHaveCount(0);
    await afterTwoFrames(page);
    expect(
      await scroller.evaluate((element) => element.scrollTop),
      'Cancel scrolled the document'
    ).toBe(scrollBefore);
    expect((await caretState(page)).collapsed, 'Cancel left a selection behind').toBe(true);
    // Cancel returns focus where it was: the toolbar keeps focus in the document, so the
    // document takes it back, and typing reaches the caret.
    await expect(page.locator('.docx-pages').first()).toBeFocused();
    expect((await caretState(page)).paragraph).toBe(before.paragraph);
  });

  test(`${adapter}: OK from the Format menu returns focus to the document, so undo works`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 778 });
    await page.goto(demoUrl(adapter), { waitUntil: 'domcontentloaded' });
    await page.waitForSelector(PAINTED_PAGE, { timeout: 30_000 });
    await clickIntoVisibleParagraph(page);
    const before = await caretState(page);

    await page.getByRole('menuitem', { name: 'Format', exact: true }).click();
    await page.locator('[data-slot="paragraph.dialog"]').click();
    await page.waitForSelector(DIALOG);
    const opened = await page.getByLabel('Before', { exact: true }).inputValue();
    await page.getByLabel('Before', { exact: true }).fill('24');
    await page.getByRole('button', { name: 'OK', exact: true }).click();
    await expect(page.locator(DIALOG)).toHaveCount(0);

    await expect(page.locator('.docx-pages').first()).toBeFocused();
    expect((await caretState(page)).paragraph).toBe(before.paragraph);
    await page.keyboard.press('ControlOrMeta+z');
    await page.getByRole('menuitem', { name: 'Format', exact: true }).click();
    await page.locator('[data-slot="paragraph.dialog"]').click();
    await expect(page.getByLabel('Before', { exact: true })).toHaveValue(opened);
  });
}
