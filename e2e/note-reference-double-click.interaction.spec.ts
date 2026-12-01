// A double click on a note reference opens the note, and a double click on the number at the
// start of the note returns to the body. One click places the caret beside the reference, a
// triple click does not leave the note again, and a double click slower than the engine's own
// window still opens the note, because the adapter chrome reads the browser's `dblclick`.
// Viewing mode opens no note, and a double click on the open note's own reference does nothing.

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

/**
 * The text of the paragraph that holds the reference, and where the reference sits in it. The
 * composed demo exposes no editor object, so the test reads the painted text.
 */
async function referenceInText(page: Page, scope: string) {
  return page
    .locator(`[data-docx-note-ref][data-docx-note-scope="${scope}"]`)
    .first()
    .evaluate((ref: HTMLElement) => {
      const fragments = [
        ...ref.ownerDocument.querySelectorAll<HTMLElement>(
          `.docx-paragraph-fragment[data-paragraph-id="${ref.dataset.paragraphId}"]`
        ),
      ];
      let index = -1;
      let text = '';
      for (const fragment of fragments) {
        if (fragment.contains(ref)) {
          const before = ref.ownerDocument.createRange();
          before.setStart(fragment, 0);
          before.setEndBefore(ref);
          index = text.length + before.toString().length;
        }
        text += fragment.textContent ?? '';
      }
      return { text, index, length: (ref.textContent ?? '').length };
    });
}

/** The text of the open note. */
async function noteText(page: Page, scope: string): Promise<string> {
  return (
    (await page
      .locator(`[data-docx-note][data-docx-note-scope="${scope}"]`)
      .first()
      .textContent()) ?? ''
  );
}

test('one click places the caret beside the reference; a fast double or triple click opens the note once', async ({
  page,
}) => {
  const ref = await reference(page);
  await page.mouse.click(ref.x, ref.y);
  expect(await openNote(page)).toBeNull();
  // The caret is in the body, on one side of the reference: typed text lands there.
  const before = await referenceInText(page, ref.scope);
  await page.keyboard.type('Q');
  await settle(page);
  const after = (await referenceInText(page, ref.scope)).text;
  const at = (offset: number) => before.text.slice(0, offset) + 'Q' + before.text.slice(offset);
  expect([at(before.index), at(before.index + before.length)]).toContain(after);
  await page.keyboard.press('ControlOrMeta+z');
  await settle(page);
  expect((await referenceInText(page, ref.scope)).text).toBe(before.text);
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

test('a fast third press after a slow double click keeps the caret in the open note', async ({
  page,
}) => {
  // A whole page in view, so opening the note does not scroll the reference away.
  await page.setViewportSize({ width: 1280, height: 2400 });
  const ref = await reference(page);
  await page.mouse.click(ref.x, ref.y);
  await page.waitForTimeout(700);
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.up({ clickCount: 2 });
  expect(await openNote(page)).toBe(ref.scope);
  await page.keyboard.press('End');
  // The third press of the same click run is swallowed: the caret stays at the end of the note.
  await page.mouse.down({ clickCount: 3 });
  await page.mouse.up({ clickCount: 3 });
  expect(await openNote(page)).toBe(ref.scope);
  await page.keyboard.type('Q');
  await settle(page);
  expect((await noteText(page, ref.scope)).trimEnd()).toMatch(/Q$/);
});

test('the hover preview tells how to open the note', async ({ page }) => {
  const ref = await reference(page);
  await page.mouse.move(ref.x, ref.y);
  await expect(page.getByTestId('docx-notes-preview-hint')).toHaveText('Double-click to open');
});

test('a double click on the reference of the open note keeps the caret in the note', async ({
  page,
}) => {
  // A whole page in view, so opening the note does not scroll the reference away.
  await page.setViewportSize({ width: 1280, height: 2400 });
  const ref = await reference(page);
  await page.mouse.dblclick(ref.x, ref.y);
  expect(await openNote(page)).toBe(ref.scope);
  await page.keyboard.press('End');
  await page.waitForTimeout(700);
  await page.mouse.dblclick(ref.x, ref.y);
  expect(await openNote(page)).toBe(ref.scope);
  await page.keyboard.type('Q');
  await settle(page);
  expect((await noteText(page, ref.scope)).trimEnd()).toMatch(/Q$/);
});

test('viewing mode opens no note from a fast or a slow double click', async ({ page }) => {
  const pill = page.getByTestId('editing-mode-trigger').first();
  await pill.click();
  await page.getByTestId('editing-mode-viewing').first().click();
  await expect(pill).toHaveAttribute('data-mode', 'viewing');
  const ref = await reference(page);
  await page.mouse.dblclick(ref.x, ref.y);
  expect(await openNote(page)).toBeNull();
  await page.waitForTimeout(700);
  await page.mouse.click(ref.x, ref.y);
  await page.waitForTimeout(700);
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.up({ clickCount: 2 });
  expect(await openNote(page)).toBeNull();
  await page.mouse.move(ref.x - 200, ref.y - 200);
  await page.mouse.move(ref.x, ref.y);
  await expect(page.getByTestId('docx-notes-preview')).toBeVisible();
  await expect(page.getByTestId('docx-notes-preview-hint')).toHaveCount(0);
});
