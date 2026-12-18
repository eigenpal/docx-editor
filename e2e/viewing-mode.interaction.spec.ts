// Viewing mode is for reading. The reader selects and copies text with the pointer and the
// keyboard, but the pages show no caret, select no object, open no note, and refuse every
// write. Links stay live.

import { expect, test, type Locator, type Page } from '@playwright/test';
import { PAINTED_PAGE } from './painted-page.ts';

const URL = 'http://localhost:5273/?e2e=1&fixture=comprehensive-element-test.docx';
const HYPERLINK_TEXT = 'Visit Example.com or Anthropic';
const FOOTNOTE_TEXT = 'Standard footnote';
const INLINE_PICTURES_TEXT = 'Inline:';

async function open(page: Page): Promise<void> {
  await page.goto(URL, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__DOCX_EDITOR_E2E__?.ready() === true);
  await page.waitForSelector(`${PAINTED_PAGE} .docx-paragraph-fragment`);
}

async function setMode(page: Page, mode: 'viewing' | 'editing'): Promise<void> {
  const result = await page.evaluate(
    (mode) => window.__DOCX_EDITOR_E2E__!.getEditor()!.exec({ type: 'setEditingMode', mode }).ok,
    mode
  );
  expect(result).toBe(true);
  await expect(page.locator('.docx-paginated-surface')).toHaveClass(
    mode === 'viewing' ? /docx-paginated-surface--viewing/ : /^(?!.*--viewing).*$/
  );
}

function selection(page: Page) {
  return page.evaluate(() => window.__DOCX_EDITOR_E2E__!.getEditor()!.snapshot().selection);
}

function domSelectionText(page: Page) {
  return page.evaluate(() => document.getSelection()?.toString() ?? '');
}

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      })
  );
}

/** Pages are virtualized, so wheel down until a fragment holding `needle` is painted. */
async function fragment(page: Page, needle: string): Promise<Locator> {
  const located = page.locator('.docx-paragraph-fragment').filter({ hasText: needle }).first();
  const scroller = page.locator('.docx-editor__scroll-container').first();
  const box = (await scroller.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let attempt = 0; attempt < 80 && (await located.count()) === 0; attempt += 1) {
    await page.mouse.wheel(0, 600);
    await settle(page);
  }
  await located.scrollIntoViewIfNeeded();
  await settle(page);
  await expect(located).toBeVisible();
  return located;
}

async function cursorAt(page: Page, x: number, y: number): Promise<string> {
  return page.evaluate(
    ({ x, y }) => {
      const element = document.elementFromPoint(x, y);
      return element ? getComputedStyle(element).cursor : 'none';
    },
    { x, y }
  );
}

test.describe('viewing mode', () => {
  test.beforeEach(async ({ page }) => {
    await open(page);
  });

  test('a drag, a double click and the keyboard select text, and writes refuse', async ({
    page,
  }) => {
    const body = page.locator('.docx-paragraph-fragment').nth(2);
    const box = (await body.boundingBox())!;
    const x = box.x + 12;
    const y = box.y + box.height / 2;

    await setMode(page, 'viewing');
    const before = await selection(page);
    expect(await cursorAt(page, x, y)).toBe('text');

    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 200, y + 60, { steps: 8 });
    await page.mouse.up();
    await settle(page);
    expect(await selection(page)).not.toEqual(before);
    expect((await domSelectionText(page)).length).toBeGreaterThan(0);
    const dragged = await page.evaluate(() =>
      window.__DOCX_EDITOR_E2E__!.getEditor()!.query({ type: 'selectedText' })
    );
    expect(dragged.length).toBeGreaterThan(0);

    await page.mouse.dblclick(x + 30, y);
    await settle(page);
    const word = await page.evaluate(() =>
      window.__DOCX_EDITOR_E2E__!.getEditor()!.query({ type: 'selectedText' })
    );
    expect(word.trim()).toMatch(/^\S+$/);
    expect(
      await page.evaluate(() => window.__DOCX_EDITOR_E2E__!.getEditor()!.getSelectionPlacement())
    ).not.toBeNull();

    // A press focuses the pages, so the keys that select reach them.
    await page.mouse.click(x, y);
    await page.keyboard.press('Shift+End');
    await settle(page);
    expect((await domSelectionText(page)).length).toBeGreaterThan(0);

    const text = await body.textContent();
    await page.keyboard.press('Backspace');
    await page.keyboard.type('x');
    await page.keyboard.press('ControlOrMeta+x');
    await settle(page);
    await expect(body).toHaveText(text!);
    expect(
      await page.evaluate(() => window.__DOCX_EDITOR_E2E__!.getEditor()!.snapshot().canUndo)
    ).toBe(false);
    // No painted caret.
    await expect(page.locator('.docx-editor-one-surface__caret')).toHaveCount(0);
  });

  test('a find match still paints its highlight', async ({ page }) => {
    await setMode(page, 'viewing');
    const body = page.locator(`${PAINTED_PAGE} .docx-paragraph-fragment:visible`).nth(2);
    await expect(body).toBeVisible();
    const word = (await body.textContent())!.trim().split(/\s+/)[0]!;
    expect(word.length).toBeGreaterThan(2);
    const selected = await page.evaluate((query) => {
      const editor = window.__DOCX_EDITOR_E2E__!.getEditor()!;
      const match = editor.findMatches(query)[0];
      return match ? editor.selectMatch(match).ok : false;
    }, word);
    expect(selected).toBe(true);
    await settle(page);
    expect(await domSelectionText(page)).toContain(word);
  });

  test('pictures and note references are not selected or entered', async ({ page }) => {
    await setMode(page, 'viewing');

    const pictures = await fragment(page, INLINE_PICTURES_TEXT);
    const picture = pictures.locator('.docx-drawing').first();
    await expect(picture).toBeVisible();
    await picture.click();
    await settle(page);
    expect(
      await page.evaluate(() => window.__DOCX_EDITOR_E2E__!.getEditor()!.getSelectedImage())
    ).toBeNull();

    const notes = await fragment(page, FOOTNOTE_TEXT);
    const reference = notes.locator('[data-docx-note-ref]').first();
    await expect(reference).toBeVisible();
    // One click places the caret and a double click opens a note in edit mode. Viewing mode
    // opens no story for either.
    await reference.click();
    await settle(page);
    expect(
      await page.evaluate(() => window.__DOCX_EDITOR_E2E__!.getEditor()!.snapshot().scope.kind)
    ).toBe('body');
    await reference.dblclick();
    await settle(page);
    expect(
      await page.evaluate(() => window.__DOCX_EDITOR_E2E__!.getEditor()!.snapshot().scope.kind)
    ).toBe('body');
  });

  // The popover itself is covered on the full demo in `hyperlinks.interaction.spec.ts`; this
  // harness mounts no popover part.
  test('links keep the pointer', async ({ page }) => {
    await setMode(page, 'viewing');
    const paragraph = await fragment(page, HYPERLINK_TEXT);
    const link = paragraph.locator('a.docx-hyperlink[href^="https://example.com"]').first();
    await expect(link).toBeVisible();
    const box = (await link.boundingBox())!;
    expect(await cursorAt(page, box.x + box.width / 2, box.y + box.height / 2)).toBe('pointer');
  });

  test('returning to editing restores the I-beam and caret placement', async ({ page }) => {
    await setMode(page, 'viewing');
    await setMode(page, 'editing');
    const body = page.locator('.docx-paragraph-fragment').nth(2);
    const box = (await body.boundingBox())!;
    const x = box.x + 12;
    const y = box.y + box.height / 2;
    expect(await cursorAt(page, x, y)).toBe('text');
    const before = await selection(page);
    await page.mouse.click(x, y);
    await settle(page);
    expect(await selection(page)).not.toEqual(before);
  });
});

// Both adapters' demos: a drag selects text in viewing, and typing over it changes nothing.
for (const [adapter, url] of [
  ['React', 'http://localhost:5273/'],
  ['Vue', 'http://localhost:5274/'],
] as const) {
  test(`${adapter}: a drag selects text in viewing and typing changes nothing`, async ({
    page,
  }) => {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector(`${PAINTED_PAGE} .docx-paragraph-fragment`);
    const pill = page.getByTestId('editing-mode-trigger').first();
    await pill.click();
    await page.getByTestId('editing-mode-viewing').first().click();
    await expect(pill).toHaveAttribute('data-mode', 'viewing');
    const body = page.locator(`${PAINTED_PAGE} .docx-paragraph-fragment:visible`).nth(2);
    await expect(body).toBeVisible();
    // The full layout can replace or move a paragraph after the mode switch.
    // Wait for the pointer to hit this fragment before testing the cursor and the drag.
    let point!: { x: number; y: number; text: string | null; inside: boolean };
    await expect(async () => {
      await body.hover({ trial: true });
      point = await body.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const x = box.x + 12;
        const y = box.y + box.height / 2;
        const hit = element.ownerDocument.elementFromPoint(x, y);
        return { x, y, text: element.textContent, inside: element.contains(hit) };
      });
      expect(point.inside).toBe(true);
    }).toPass({ timeout: 10_000 });
    const { x, y, text } = point;
    expect(await cursorAt(page, x, y)).toBe('text');
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 200, y, { steps: 8 });
    await page.mouse.up();
    await settle(page);
    expect((await domSelectionText(page)).length).toBeGreaterThan(0);
    await page.keyboard.type('zz');
    await page.keyboard.press('Backspace');
    await settle(page);
    await expect(body).toHaveText(text!);
  });
}
