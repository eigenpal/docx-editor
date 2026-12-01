// A double click on a note reference opens the note, and a double click on the number at the
// start of the note returns to the body. One click places the caret, a triple click does not
// leave the note again, and a double click slower than the engine's own window still opens
// the note, because the browser's `dblclick` follows the system double-click speed.

import { expect, test, type Page } from '@playwright/test';
import { PAINTED_PAGE } from './painted-page.ts';

// The composed demo mounts the packaged note chrome: the hover preview and the slow double click.
const URL = 'http://localhost:5273/?fixture=comprehensive-word-element-test.docx';
const FOOTNOTE_TEXT = 'Standard footnote';

async function open(page: Page): Promise<void> {
  await page.goto(URL, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector(`${PAINTED_PAGE} .docx-paragraph-fragment`);
}

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      })
  );
}

/** The note banner shows while a note is open. */
async function openNote(page: Page): Promise<string | null> {
  await settle(page);
  const banner = page.getByTestId('docx-notes-banner');
  return (await banner.count()) === 0 ? null : banner.getAttribute('data-note-scope');
}

/** Pages are virtualized, so wheel down until the reference is painted, then return its center. */
async function reference(page: Page): Promise<{ x: number; y: number; scope: string }> {
  const located = page
    .locator('.docx-paragraph-fragment')
    .filter({ hasText: FOOTNOTE_TEXT })
    .first()
    .locator('[data-docx-note-ref]')
    .first();
  const scroller = page.locator('.docx-editor__scroll-container').first();
  const box = (await scroller.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let attempt = 0; attempt < 80 && (await located.count()) === 0; attempt += 1) {
    await page.mouse.wheel(0, 600);
    await settle(page);
  }
  // A repaint can replace the element while it scrolls into view; the locator finds the new one.
  await expect(async () => {
    await located.scrollIntoViewIfNeeded({ timeout: 2_000 });
  }).toPass();
  await settle(page);
  const rect = (await located.boundingBox())!;
  const scope = (await located.getAttribute('data-docx-note-scope'))!;
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, scope };
}

test.beforeEach(async ({ page }) => {
  await open(page);
});

test('one click places the caret; a fast double or triple click opens the note once', async ({
  page,
}) => {
  const ref = await reference(page);
  await page.mouse.click(ref.x, ref.y);
  expect(await openNote(page)).toBeNull();
  await page.waitForTimeout(700);
  await page.mouse.click(ref.x, ref.y, { clickCount: 3 });
  expect(await openNote(page)).toBe(ref.scope);
});

test('a double click slower than the engine window opens the note', async ({ page }) => {
  const ref = await reference(page);
  await page.mouse.click(ref.x, ref.y);
  await page.waitForTimeout(700);
  // The second press of a system double click: the browser reports click count 2, as it does
  // when the system double-click speed is slower than the engine's window.
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.up({ clickCount: 2 });
  expect(await openNote(page)).toBe(ref.scope);
});

test('the hover preview tells how to open the note', async ({ page }) => {
  const ref = await reference(page);
  await page.mouse.move(ref.x, ref.y);
  await expect(page.getByTestId('docx-notes-preview-hint')).toHaveText('Double-click to open');
});
